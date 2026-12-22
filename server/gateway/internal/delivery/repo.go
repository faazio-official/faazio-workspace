package delivery

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/jackc/pgx/v5"
)

// Repo is the Postgres store for the delivery context.
type Repo struct {
	pool        *db.Pool
	onDelivered func(ctx context.Context, tx pgx.Tx, customerOrderID string) error
}

// New returns a delivery repo.
func New(pool *db.Pool) *Repo { return &Repo{pool: pool} }

// WithDeliveredHook attaches the referral payout that rides the delivery drop transaction. The
// rewards context owns that ledger; the composition root wires the two together so delivery never
// imports a sibling context. Nil is safe (no referral is credited).
func (r *Repo) WithDeliveredHook(fn func(context.Context, pgx.Tx, string) error) *Repo {
	r.onDelivered = fn
	return r
}

func shortID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func (r *Repo) ready() error {
	if r.pool == nil {
		return fmt.Errorf("delivery: database not configured")
	}
	return nil
}

// CreateApplication upserts a rider application in PENDING_REVIEW and replaces its document/bank
// rows. An ACTIVE/VERIFIED/SUSPENDED/BLACKLISTED rider cannot re-apply through this path; a
// CHANGES_REQUESTED rider can (0249) — that is the fix-and-resubmit half of the review loop, and
// the resubmission lands back in PENDING_REVIEW with the admin's note cleared.
//
// 0241: only the SHA-256 hash and masked tail of the DL, RC and bank account are stored; a
// credential already held by another non-rejected rider is a conflict (409 DUPLICATE_CREDENTIAL)
// caught by the partial unique indexes. Completing the application never enrolls the face: the
// rider lands in PENDING_REVIEW and an admin cannot approve them until the anchor exists.
func (r *Repo) CreateApplication(ctx context.Context, phone, userID string, req ApplyRequest, cred CredentialHashes) (Rider, error) {
	if err := r.ready(); err != nil {
		return Rider{}, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Rider{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var riderID string
	var existingStatus string
	err = tx.QueryRow(ctx, `select rider_id, status::text from delivery.delivery_boys where phone = $1`, phone).
		Scan(&riderID, &existingStatus)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		riderID = "rider-" + shortID()
		_, err = tx.Exec(ctx, `
			insert into delivery.delivery_boys
			  (rider_id, user_id, phone, full_name, state_code, hub_zone, address, city,
			   pincode, emergency_contact, vehicle_type, max_capacity, email, status,
			   district_code, dl_number_hash, rc_number_hash, bank_account_hash,
			   dl_number_masked, rc_number_masked, next_face_check_after_orders)
			values ($1,nullif($2,''),$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'PENDING_REVIEW',
			        $14,nullif($15,''),nullif($16,''),nullif($17,''),$18,$19,3)`,
			riderID, userID, phone, req.FullName, strings.ToUpper(req.StateCode), req.HubZone,
			req.Address, req.City, req.Pincode, req.EmergencyContact, req.VehicleType, req.MaxCapacity,
			req.Email, strings.ToUpper(strings.TrimSpace(req.DistrictCode)),
			cred.DlHash, cred.RcHash, cred.BankHash, cred.DlMasked, cred.RcMasked)
		if isUniqueViolation(err) {
			return Rider{}, fmt.Errorf("%w: this driving licence, RC or bank account is already registered", ErrDuplicateCredential)
		}
		if err != nil {
			return Rider{}, err
		}
	case err != nil:
		return Rider{}, err
	case existingStatus == StatusActive || existingStatus == StatusVerified ||
		existingStatus == StatusSuspended || existingStatus == StatusBlacklisted:
		return Rider{}, fmt.Errorf("%w: an active or verified rider cannot re-apply", ErrConflict)
	default:
		_, err = tx.Exec(ctx, `
			update delivery.delivery_boys
			   set user_id=coalesce(nullif($2,''),user_id),
			       full_name=$3, state_code=$4, hub_zone=$5, address=$6, city=$7, pincode=$8,
			       emergency_contact=$9, vehicle_type=$10, max_capacity=$11, email=$12,
			       status='PENDING_REVIEW', rejection_reason='',
			       district_code=$13, dl_number_hash=nullif($14,''), rc_number_hash=nullif($15,''),
			       bank_account_hash=nullif($16,''), dl_number_masked=$17, rc_number_masked=$18,
			       updated_at=now()
			 where rider_id=$1`,
			riderID, userID, req.FullName, strings.ToUpper(req.StateCode), req.HubZone,
			req.Address, req.City, req.Pincode, req.EmergencyContact, req.VehicleType, req.MaxCapacity,
			req.Email, strings.ToUpper(strings.TrimSpace(req.DistrictCode)),
			cred.DlHash, cred.RcHash, cred.BankHash, cred.DlMasked, cred.RcMasked)
		if isUniqueViolation(err) {
			return Rider{}, fmt.Errorf("%w: this driving licence, RC or bank account is already registered", ErrDuplicateCredential)
		}
		if err != nil {
			return Rider{}, err
		}
	}

	if _, err = tx.Exec(ctx, `delete from delivery.delivery_documents where rider_id = $1`, riderID); err != nil {
		return Rider{}, err
	}
	for _, d := range req.Documents {
		_, err = tx.Exec(ctx, `
			insert into delivery.delivery_documents (doc_id, rider_id, doc_type, file_key, asset_id, status)
			values ($1,$2,$3,$4,$5,'PENDING')`,
			"doc-"+shortID(), riderID, d.DocType, d.FileKey, nullString(d.AssetID))
		if err != nil {
			return Rider{}, err
		}
	}
	if _, err = tx.Exec(ctx, `delete from delivery.delivery_bank_accounts where rider_id = $1`, riderID); err != nil {
		return Rider{}, err
	}
	_, err = tx.Exec(ctx, `
		insert into delivery.delivery_bank_accounts
		  (bank_account_id, rider_id, account_name, account_number_masked, ifsc, cheque_key, cheque_asset_id, status)
		values ($1,$2,$3,$4,$5,$6,$7,'PENDING')`,
		"bank-"+shortID(), riderID, req.Bank.AccountName, cred.BankMasked, strings.ToUpper(req.Bank.IFSC),
		nullString(req.Bank.ChequeKey), nullString(req.Bank.ChequeAssetID))
	if err != nil {
		return Rider{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return Rider{}, err
	}
	detail, ok, err := r.Detail(ctx, riderID)
	if err != nil {
		return Rider{}, err
	}
	if !ok {
		return Rider{}, ErrNotFound
	}
	return detail.Rider, nil
}

// ResolveDistrict validates the applicant's state + district/hub zone against admins.district_master
// and returns the district code to persist. A hub zone that names no district, a district outside
// the state, or an unknown state ("ZZ") is rejected so a rider can never register against a
// made-up zone.
func (r *Repo) ResolveDistrict(ctx context.Context, stateCode, districtCode, hubZone string) (string, bool, error) {
	if err := r.ready(); err != nil {
		return "", false, err
	}
	state := strings.ToUpper(strings.TrimSpace(stateCode))
	district := strings.ToUpper(strings.TrimSpace(districtCode))
	zone := strings.ToUpper(strings.TrimSpace(hubZone))
	if district != "" {
		var distState string
		err := r.pool.QueryRow(ctx, `
			select state_code from admins.district_master
			 where district_code=$1 and is_active`, district).Scan(&distState)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", false, nil
		}
		if err != nil {
			return "", false, err
		}
		if !strings.EqualFold(strings.TrimSpace(distState), state) {
			return "", false, nil
		}
		return district, true, nil
	}
	// No explicit district: the hub zone is matched to an active district code or district name
	// inside the state, so "Madhapur" style free text still has to name a real district. When the
	// app already resolved a zone code that lives outside the state scope it was paired with, the
	// district code itself is authoritative (the codes are globally unique); an unknown zone
	// ("ZZ", "HUB") is still a 400.
	if zone == "" {
		return "", false, nil
	}
	var code string
	err := r.pool.QueryRow(ctx, `
		select district_code from admins.district_master
		 where state_code=$1 and is_active
		   and (upper(district_code) = $2 or upper(district_name) = $2)
		 limit 1`, state, zone).Scan(&code)
	if errors.Is(err, pgx.ErrNoRows) {
		var globalCode, globalState string
		gerr := r.pool.QueryRow(ctx, `
			select district_code, state_code from admins.district_master
			 where is_active
			   and (upper(district_code) = $1 or upper(district_name) = $1)
			 limit 1`, zone).Scan(&globalCode, &globalState)
		if errors.Is(gerr, pgx.ErrNoRows) {
			return "", false, nil
		}
		if gerr != nil {
			return "", false, gerr
		}
		if !strings.EqualFold(strings.TrimSpace(globalState), state) {
			return "", false, nil
		}
		return globalCode, true, nil
	}
	if err != nil {
		return "", false, err
	}
	return code, true, nil
}

// MediaAssetOwner returns the owner id of a private media asset, looked up by asset id or by
// object key, and whether it exists at all. The registration path checks it so one rider cannot
// attach another rider's uploaded document: a missing or foreign key is a 403, never a silent
// accept.
func (r *Repo) MediaAssetOwner(ctx context.Context, idOrKey string) (string, bool, error) {
	if err := r.ready(); err != nil {
		return "", false, err
	}
	if strings.TrimSpace(idOrKey) == "" {
		return "", false, nil
	}
	var owner string
	err := r.pool.QueryRow(ctx, `
		select coalesce(owner_id,'') from media.assets
		 where id = $1 or r2_key = $1
		 limit 1`, idOrKey).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return owner, true, nil
}

// List returns rider rows scoped by the filter.
func (r *Repo) List(ctx context.Context, f ListFilter) ([]Rider, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	where := []string{"1=1"}
	args := []any{}
	arg := func(v any) string { args = append(args, v); return fmt.Sprintf("$%d", len(args)) }
	if f.StateCode != "" {
		where = append(where, "state_code = "+arg(strings.ToUpper(f.StateCode)))
	}
	if f.Status != "" {
		where = append(where, "status = "+arg(strings.ToUpper(f.Status))+"::delivery_partner_status")
	}
	if f.Available {
		where = append(where, "is_available = true")
	}
	if f.OnlyOnline {
		// Online authority is the Valkey coordinate key (TTL 300 s), checked by the caller after
		// this query. The Postgres last_heartbeat_at column is only a best-effort mirror.
		where = append(where, "status = 'ACTIVE'", "is_available = true", "current_load < max_capacity")
	}
	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	where = append(where, "1=1")
	rows, err := r.pool.Query(ctx, `
		select rider_id, coalesce(user_id,''), phone, full_name, state_code, hub_zone, address, city,
		       pincode, emergency_contact, vehicle_type::text, max_capacity, status::text, is_available,
		       current_load, rating, completed_orders, last_heartbeat_at, rejection_reason, created_at,
		       shift_earnings_paisa, shift_reset_at,
		       upi_qr_url, upi_qr_asset_id, health_score, order_blocked_until, incentive_restricted_until,
		       daily_reject_count, coalesce(referral_code,''), coalesce(referred_by_rider_id,''),
		       coalesce(zone_head_id,''),
		       face_embedding_anchor is not null, face_check_required, face_check_reason,
		       duplicate_face_flag, coalesce(duplicate_face_match_rider_id,''),
		       coalesce(pending_vehicle_type,''), pending_vehicle_review, district_code
		  from delivery.delivery_boys
		 where `+strings.Join(where, " and ")+`
		 order by created_at desc
		 limit `+fmt.Sprintf("%d", limit), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Rider, 0, limit)
	now := time.Now().UTC()
	for rows.Next() {
		var x Rider
		var last *time.Time
		var created time.Time
		var shiftReset *time.Time
		var blockedUntil, restrictedUntil *time.Time
		if err := rows.Scan(&x.RiderID, &x.UserID, &x.Phone, &x.FullName, &x.StateCode, &x.HubZone,
			&x.Address, &x.City, &x.Pincode, &x.EmergencyContact, &x.VehicleType, &x.MaxCapacity, &x.Status,
			&x.IsAvailable, &x.CurrentLoad, &x.Rating, &x.CompletedOrders, &last, &x.RejectionReason,
			&created, &x.ShiftEarningsPaisa, &shiftReset,
			&x.UPIQRURL, &x.UPIQRAssetID, &x.HealthScore, &blockedUntil, &restrictedUntil,
			&x.DailyRejectCount, &x.ReferralCode, &x.ReferredByRiderID, &x.ZoneHeadID,
			&x.FaceRegistered, &x.FaceCheckRequired, &x.FaceCheckReason,
			&x.DuplicateFaceFlag, &x.DuplicateFaceMatchRiderID,
			&x.PendingVehicleType, &x.PendingVehicleReview, &x.DistrictCode); err != nil {
			return nil, err
		}
		x.ShiftResetAt = shiftReset
		x.LastHeartbeatAt = iso(last)
		x.CreatedAt = created.UTC().Format(time.RFC3339)
		applyRiderControls(&x, now, blockedUntil, restrictedUntil)
		out = append(out, x)
	}
	return out, rows.Err()
}

// PendingOfferRiderIDs reports which of the given riders already hold an unaccepted ASSIGNED offer.
// current_load only increments on accept, so without this filter assign could stack multiple offers
// on the same rider while leaving other eligible riders idle. exceptOrderID keeps the order being
// re-offered out of the check so a manual re-allocation to the same rider is still allowed.
func (r *Repo) PendingOfferRiderIDs(ctx context.Context, riderIDs []string, exceptOrderID string) (map[string]bool, error) {
	out := make(map[string]bool, len(riderIDs))
	if len(riderIDs) == 0 {
		return out, nil
	}
	if err := r.ready(); err != nil {
		return out, err
	}
	rows, err := r.pool.Query(ctx, `
		select distinct rider_id from delivery.delivery_orders
		 where status='ASSIGNED' and rider_id = any($1)
		   and ($2 = '' or order_id <> $2)`, riderIDs, exceptOrderID)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var riderID string
		if err := rows.Scan(&riderID); err != nil {
			return out, err
		}
		out[riderID] = true
	}
	return out, rows.Err()
}

func (r *Repo) riderByID(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, riderID string) (Rider, error) {
	var x Rider
	var last *time.Time
	var created time.Time
	var shiftReset *time.Time
	var blockedUntil, restrictedUntil *time.Time
	err := q.QueryRow(ctx, `
		select rider_id, coalesce(user_id,''), phone, coalesce(email,''), full_name, state_code, hub_zone,
		       address, city, pincode, emergency_contact, vehicle_type::text, max_capacity, status::text,
		       is_available, current_load, rating, completed_orders, last_heartbeat_at, rejection_reason,
		       created_at, shift_earnings_paisa, shift_reset_at, face_embedding_anchor is not null,
		       upi_qr_url, upi_qr_asset_id, health_score, order_blocked_until, incentive_restricted_until,
		       daily_reject_count, coalesce(referral_code,''), coalesce(referred_by_rider_id,''),
		       coalesce(zone_head_id,''),
		       face_check_required, face_check_reason, duplicate_face_flag,
		       coalesce(duplicate_face_match_rider_id,''), coalesce(pending_vehicle_type,''),
		       pending_vehicle_review, district_code
		  from delivery.delivery_boys where rider_id = $1`, riderID).
		Scan(&x.RiderID, &x.UserID, &x.Phone, &x.Email, &x.FullName, &x.StateCode, &x.HubZone,
			&x.Address, &x.City, &x.Pincode, &x.EmergencyContact, &x.VehicleType, &x.MaxCapacity,
			&x.Status, &x.IsAvailable, &x.CurrentLoad, &x.Rating, &x.CompletedOrders, &last,
			&x.RejectionReason, &created, &x.ShiftEarningsPaisa, &shiftReset, &x.FaceRegistered,
			&x.UPIQRURL, &x.UPIQRAssetID, &x.HealthScore, &blockedUntil, &restrictedUntil,
			&x.DailyRejectCount, &x.ReferralCode, &x.ReferredByRiderID, &x.ZoneHeadID,
			&x.FaceCheckRequired, &x.FaceCheckReason, &x.DuplicateFaceFlag,
			&x.DuplicateFaceMatchRiderID, &x.PendingVehicleType, &x.PendingVehicleReview,
			&x.DistrictCode)
	if errors.Is(err, pgx.ErrNoRows) {
		return Rider{}, ErrNotFound
	}
	x.ShiftResetAt = shiftReset
	x.LastHeartbeatAt = iso(last)
	x.CreatedAt = created.UTC().Format(time.RFC3339)
	applyRiderControls(&x, time.Now().UTC(), blockedUntil, restrictedUntil)
	return x, err
}

// RiderByID returns one rider row.
func (r *Repo) RiderByID(ctx context.Context, riderID string) (Rider, error) {
	if err := r.ready(); err != nil {
		return Rider{}, err
	}
	return r.riderByID(ctx, r.pool, riderID)
}

// RiderByPhone resolves the authenticated rider identity.
func (r *Repo) RiderByPhone(ctx context.Context, phone string) (Rider, error) {
	if err := r.ready(); err != nil {
		return Rider{}, err
	}
	var riderID string
	err := r.pool.QueryRow(ctx, `select rider_id from delivery.delivery_boys where phone = $1`, phone).Scan(&riderID)
	if errors.Is(err, pgx.ErrNoRows) {
		return Rider{}, ErrNotFound
	}
	if err != nil {
		return Rider{}, err
	}
	return r.riderByID(ctx, r.pool, riderID)
}

// UpdateProfile changes the rider-editable profile fields: contact email, vehicle type, capacity
// (bounded by the vehicle) and hub zone. Identity, KYC documents and bank details stay admin-owned.
//
// 0241: an ACTIVE rider moving to a HIGHER vehicle tier (e.g. TWO_WHEELER -> FOUR_WHEELER) cannot
// self-upgrade: the new tier is staged in pending_vehicle_type with pending_vehicle_review = true
// and the current vehicle and capacity stay in force until an admin approves the new documents.
func (r *Repo) UpdateProfile(ctx context.Context, riderID, email, vehicleType string, maxCapacity int, hubZone string) (Rider, error) {
	if err := r.ready(); err != nil {
		return Rider{}, err
	}
	var currentVehicle, currentStatus string
	err := r.pool.QueryRow(ctx, `
		select vehicle_type::text, status::text from delivery.delivery_boys where rider_id=$1`, riderID).
		Scan(&currentVehicle, &currentStatus)
	if errors.Is(err, pgx.ErrNoRows) {
		return Rider{}, ErrNotFound
	}
	if err != nil {
		return Rider{}, err
	}
	if currentStatus == StatusActive && vehicleTier(vehicleType) > vehicleTier(currentVehicle) {
		if _, err := r.pool.Exec(ctx, `
			update delivery.delivery_boys
			   set email=$2, hub_zone=$3, pending_vehicle_type=$4, pending_vehicle_review=true,
			       updated_at=now()
			 where rider_id=$1`, riderID, email, hubZone, vehicleType); err != nil {
			return Rider{}, err
		}
		return r.riderByID(ctx, r.pool, riderID)
	}
	tag, err := r.pool.Exec(ctx, `
		update delivery.delivery_boys
		   set email=$2, vehicle_type=$3, max_capacity=$4, hub_zone=$5, updated_at=now()
		 where rider_id=$1`, riderID, email, vehicleType, maxCapacity, hubZone)
	if err != nil {
		return Rider{}, err
	}
	if tag.RowsAffected() == 0 {
		return Rider{}, ErrNotFound
	}
	return r.riderByID(ctx, r.pool, riderID)
}

// vehicleTier ranks a vehicle type by carrying capability so a higher-tier request is staged for
// admin review while a lateral or lower-tier change stays self-service.
func vehicleTier(vehicle string) int {
	switch strings.ToUpper(strings.TrimSpace(vehicle)) {
	case VehicleFourWheeler:
		return 3
	case VehicleTwoWheeler:
		return 2
	case VehicleBicycle:
		return 1
	default:
		return 0
	}
}

// ApproveVehicleUpgrade applies a staged vehicle upgrade once an admin has reviewed the rider's
// new documents: the pending tier becomes the active vehicle and its capacity cap is enforced.
func (r *Repo) ApproveVehicleUpgrade(ctx context.Context, riderID, reviewer string) (Rider, error) {
	if err := r.ready(); err != nil {
		return Rider{}, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Rider{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var pending string
	var review bool
	err = tx.QueryRow(ctx, `
		select coalesce(pending_vehicle_type,''), pending_vehicle_review
		  from delivery.delivery_boys where rider_id=$1 for update`, riderID).Scan(&pending, &review)
	if errors.Is(err, pgx.ErrNoRows) {
		return Rider{}, ErrNotFound
	}
	if err != nil {
		return Rider{}, err
	}
	if !review || pending == "" {
		return Rider{}, fmt.Errorf("%w: no vehicle upgrade is awaiting review", ErrConflict)
	}
	cap, ok := CapacityForVehicle(pending)
	if !ok {
		return Rider{}, fmt.Errorf("%w: unknown pending vehicle type", ErrConflict)
	}
	if _, err := tx.Exec(ctx, `
		update delivery.delivery_boys
		   set vehicle_type=$2, max_capacity=$3, pending_vehicle_type=null,
		       pending_vehicle_review=false, updated_at=now()
		 where rider_id=$1`, riderID, pending, cap); err != nil {
		return Rider{}, err
	}
	if _, err := tx.Exec(ctx, `
		insert into delivery.rider_health_events (event_id, rider_id, delta, reason, ref_id, created_by)
		values ($1,$2,0,'VEHICLE_UPGRADE',$3,$4)`,
		"he-"+shortID(), riderID, pending, reviewer); err != nil {
		return Rider{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Rider{}, err
	}
	return r.riderByID(ctx, r.pool, riderID)
}

// SetBankStatus marks the rider's payout account VERIFIED / REJECTED. It is the missing half of
// the 0203 review flow: without it a PENDING account could never reach the VERIFIED state that
// 0241 approval now requires.
func (r *Repo) SetBankStatus(ctx context.Context, riderID, status, reason, reviewer string) error {
	if err := r.ready(); err != nil {
		return err
	}
	ct, err := r.pool.Exec(ctx, `
		update delivery.delivery_bank_accounts
		   set status=$2::delivery_bank_status, rejection_reason=$3, reviewed_at=now()
		 where rider_id=$1`, riderID, status, reason)
	if err != nil {
		return err
	}
	if ct.RowsAffected() == 0 {
		return ErrNotFound
	}
	_ = reviewer
	return nil
}

// UnsuspendRider returns a SUSPENDED rider to ACTIVE and clears an expired temporary order block.
// The reason is audit-only (the handler writes the audit row).
func (r *Repo) UnsuspendRider(ctx context.Context, riderID string) (Rider, error) {
	if err := r.ready(); err != nil {
		return Rider{}, err
	}
	ct, err := r.pool.Exec(ctx, `
		update delivery.delivery_boys
		   set status='ACTIVE',
		       rejection_reason='',
		       order_blocked_until=case
		         when order_blocked_until is not null and order_blocked_until <= now() then null
		         else order_blocked_until end,
		       updated_at=now()
		 where rider_id=$1 and status='SUSPENDED'`, riderID)
	if err != nil {
		return Rider{}, err
	}
	if ct.RowsAffected() == 0 {
		var exists bool
		if e := r.pool.QueryRow(ctx, `select exists(select 1 from delivery.delivery_boys where rider_id=$1)`, riderID).Scan(&exists); e != nil {
			return Rider{}, e
		}
		if !exists {
			return Rider{}, ErrNotFound
		}
		return Rider{}, fmt.Errorf("%w: only a suspended rider can be un-suspended", ErrConflict)
	}
	return r.riderByID(ctx, r.pool, riderID)
}

// UnblacklistRider returns a BLACKLISTED rider to VERIFIED so they re-enter the activation path
// (an admin then activates them) instead of jumping straight to an active shift. Only a Super
// Admin reaches this path.
func (r *Repo) UnblacklistRider(ctx context.Context, riderID string) (Rider, error) {
	if err := r.ready(); err != nil {
		return Rider{}, err
	}
	ct, err := r.pool.Exec(ctx, `
		update delivery.delivery_boys
		   set status='VERIFIED',
		       rejection_reason='',
		       order_blocked_until=null,
		       updated_at=now()
		 where rider_id=$1 and status='BLACKLISTED'`, riderID)
	if err != nil {
		return Rider{}, err
	}
	if ct.RowsAffected() == 0 {
		var exists bool
		if e := r.pool.QueryRow(ctx, `select exists(select 1 from delivery.delivery_boys where rider_id=$1)`, riderID).Scan(&exists); e != nil {
			return Rider{}, e
		}
		if !exists {
			return Rider{}, ErrNotFound
		}
		return Rider{}, fmt.Errorf("%w: only a blacklisted rider can be un-blacklisted", ErrConflict)
	}
	return r.riderByID(ctx, r.pool, riderID)
}

// Detail returns a rider with documents + bank account.
func (r *Repo) Detail(ctx context.Context, riderID string) (Detail, bool, error) {
	if err := r.ready(); err != nil {
		return Detail{}, false, err
	}
	rider, err := r.riderByID(ctx, r.pool, riderID)
	if errors.Is(err, ErrNotFound) {
		return Detail{}, false, nil
	}
	if err != nil {
		return Detail{}, false, err
	}
	docs, err := r.documents(ctx, riderID)
	if err != nil {
		return Detail{}, false, err
	}
	bank, err := r.bank(ctx, riderID)
	if err != nil {
		return Detail{}, false, err
	}
	d := Detail{Rider: rider, Documents: docs, BankAccount: bank}
	// Admin-only projections: the matched duplicate rider and the masked credential tails (the raw
	// DL / RC numbers are never stored, so they can never be projected).
	d.DuplicateFaceMatchRiderID = rider.DuplicateFaceMatchRiderID
	if err := r.pool.QueryRow(ctx, `
		select dl_number_masked, rc_number_masked from delivery.delivery_boys where rider_id=$1`,
		riderID).Scan(&d.DlNumberMasked, &d.RcNumberMasked); err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			return Detail{}, false, err
		}
	}
	return d, true, nil
}

// ArmShiftStartCheckIfStale enforces the 6-hour shift-start rule: going online with no face
// verification, or one older than FaceShiftCheckValidity, arms a SHIFT_START check and reports
// true so the handler answers 403 FACE_CHECK_REQUIRED. The rider's stored verification still
// decides the first pass and the request only writes when the gate has to be raised.
func (r *Repo) ArmShiftStartCheckIfStale(ctx context.Context, riderID string) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	var verified *time.Time
	err := r.pool.QueryRow(ctx, `
		select face_verified_at from delivery.delivery_boys where rider_id=$1`, riderID).Scan(&verified)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, ErrNotFound
	}
	if err != nil {
		return false, err
	}
	now := time.Now().UTC()
	if verified != nil && !verified.Before(now.Add(-FaceShiftCheckValidity)) {
		return false, nil
	}
	if _, err := r.pool.Exec(ctx, `
		update delivery.delivery_boys
		   set face_check_required = true,
		       face_check_reason = $2,
		       face_check_due_at = now(),
		       updated_at = now()
		 where rider_id=$1`, riderID, FaceCheckReasonShift); err != nil {
		return false, err
	}
	return true, nil
}

func (r *Repo) documents(ctx context.Context, riderID string) ([]Document, error) {
	rows, err := r.pool.Query(ctx, `
		select doc_id, rider_id, doc_type::text, file_key, coalesce(asset_id,''), status::text,
		       rejection_reason, uploaded_at
		  from delivery.delivery_documents where rider_id = $1 order by doc_type`, riderID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Document{}
	for rows.Next() {
		var d Document
		var at time.Time
		if err := rows.Scan(&d.DocID, &d.RiderID, &d.DocType, &d.FileKey, &d.AssetID, &d.Status,
			&d.RejectionReason, &at); err != nil {
			return nil, err
		}
		d.UploadedAt = at.UTC().Format(time.RFC3339)
		out = append(out, d)
	}
	return out, rows.Err()
}

func (r *Repo) bank(ctx context.Context, riderID string) (*BankAccount, error) {
	var b BankAccount
	var chequeKey, chequeAsset *string
	var reviewed *time.Time
	var created time.Time
	err := r.pool.QueryRow(ctx, `
		select bank_account_id, rider_id, account_name, account_number_masked, ifsc,
		       cheque_key, cheque_asset_id, status::text, rejection_reason, reviewed_at, created_at
		  from delivery.delivery_bank_accounts where rider_id = $1`, riderID).
		Scan(&b.BankAccountID, &b.RiderID, &b.AccountName, &b.AccountNumberMasked, &b.IFSC,
			&chequeKey, &chequeAsset, &b.Status, &b.RejectionReason, &reviewed, &created)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if chequeKey != nil {
		b.ChequeKey = *chequeKey
	}
	if chequeAsset != nil {
		b.ChequeAssetID = *chequeAsset
	}
	b.CreatedAt = created.UTC().Format(time.RFC3339)
	return &b, nil
}

// SetDocumentStatus marks one document VERIFIED / REJECTED / REUPLOAD_REQUESTED.
func (r *Repo) SetDocumentStatus(ctx context.Context, riderID, docType, status, reason, reviewer string) error {
	if err := r.ready(); err != nil {
		return err
	}
	ct, err := r.pool.Exec(ctx, `
		update delivery.delivery_documents
		   set status = $3::delivery_doc_status, rejection_reason = $4,
		       reviewed_by = $5, reviewed_at = now()
		 where rider_id = $1 and doc_type = $2::delivery_doc_type`,
		riderID, docType, status, reason, reviewer)
	if err != nil {
		return err
	}
	if ct.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// RequestChanges sends an application back to the rider for a fix-and-resubmit (0249). Every named
// document becomes REUPLOAD_REQUESTED with the admin's note, the payout account is flagged when
// bank is true, and the rider's status becomes CHANGES_REQUESTED with the same note at the top
// level. An empty docTypes list flags every document that is not VERIFIED yet (the ones the admin
// has not accepted). Nothing is deleted: the admin board keeps the existing photos and their review
// state until the rider submits a fresh set through POST /delivery/register.
//
// The rider row is locked for update so a concurrent approve or reject cannot interleave with the
// status flip, and a rider that is already ACTIVE, SUSPENDED or BLACKLISTED is a conflict — their
// documents are no longer under review.
func (r *Repo) RequestChanges(ctx context.Context, riderID string, docTypes []string, bank bool, reason, reviewer string) error {
	if err := r.ready(); err != nil {
		return err
	}
	note := strings.TrimSpace(reason)
	if len(note) < 4 {
		return fmt.Errorf("%w: a reason for the changes is required", ErrConflict)
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var status string
	if err := tx.QueryRow(ctx, `
		select status::text from delivery.delivery_boys where rider_id=$1 for update`, riderID).
		Scan(&status); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	switch status {
	case StatusApplied, StatusPendingReview, StatusChangesRequested, StatusVerified, StatusRejected:
	default:
		return fmt.Errorf("%w: only an application under review can be sent back for changes", ErrConflict)
	}

	if len(docTypes) > 0 {
		// doc_type is compared as text so no enum-array cast is needed; the named documents must
		// exist on this rider (a DL on a BICYCLE application is a client bug, not a silent no-op).
		ct, err := tx.Exec(ctx, `
			update delivery.delivery_documents
			   set status='REUPLOAD_REQUESTED'::delivery_doc_status, rejection_reason=$3,
			       reviewed_by=$4, reviewed_at=now()
			 where rider_id=$1 and doc_type::text = any($2::text[])`,
			riderID, docTypes, note, reviewer)
		if err != nil {
			return err
		}
		if ct.RowsAffected() == 0 {
			return ErrNotFound
		}
	} else {
		if _, err := tx.Exec(ctx, `
			update delivery.delivery_documents
			   set status='REUPLOAD_REQUESTED'::delivery_doc_status, rejection_reason=$2,
			       reviewed_by=$3, reviewed_at=now()
			 where rider_id=$1 and status <> 'VERIFIED'::delivery_doc_status`,
			riderID, note, reviewer); err != nil {
			return err
		}
	}
	if bank {
		if _, err := tx.Exec(ctx, `
			update delivery.delivery_bank_accounts
			   set status='REJECTED'::delivery_bank_status, rejection_reason=$2,
			       reviewed_by=$3, reviewed_at=now()
			 where rider_id=$1`, riderID, note, reviewer); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `
		update delivery.delivery_boys
		   set status='CHANGES_REQUESTED'::delivery_partner_status, rejection_reason=$2,
		       updated_at=now()
		 where rider_id=$1`, riderID, note); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// AdminUploadDocumentReplacement swaps in a new private object for one rider document. It is the
// admin-side alternative to asking the rider to re-upload: the row returns to PENDING with its
// rejection reason cleared so the normal per-document review resumes. A VERIFIED document is
// immutable (reopen it with a rejection first if a mistake is found).
func (r *Repo) AdminUploadDocumentReplacement(ctx context.Context, riderID, docType, fileKey, assetID, reviewer string) error {
	if err := r.ready(); err != nil {
		return err
	}
	if strings.TrimSpace(fileKey) == "" {
		return fmt.Errorf("%w: a replacement file key is required", ErrConflict)
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	// Lock the row so a concurrent verify cannot flip it to VERIFIED between the check and the
	// update (a verified document is immutable).
	var status string
	err = tx.QueryRow(ctx, `
		select status::text from delivery.delivery_documents
		 where rider_id=$1 and doc_type=$2::delivery_doc_type
		 for update`, riderID, docType).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if status == DocVerified {
		return fmt.Errorf("%w: a verified document cannot be replaced", ErrConflict)
	}
	ct, err := tx.Exec(ctx, `
		update delivery.delivery_documents
		   set file_key=$3, asset_id=$4, status='PENDING'::delivery_doc_status,
		       rejection_reason='', reviewed_by=$5, reviewed_at=now(), uploaded_at=now()
		 where rider_id=$1 and doc_type=$2::delivery_doc_type
		   and status <> 'VERIFIED'::delivery_doc_status`,
		riderID, docType, strings.TrimSpace(fileKey), nullString(assetID), reviewer)
	if err != nil {
		return err
	}
	if ct.RowsAffected() == 0 {
		return fmt.Errorf("%w: a verified document cannot be replaced", ErrConflict)
	}
	return tx.Commit(ctx)
}

// ApproveProfile moves a PENDING_REVIEW rider to VERIFIED once no document or the bank account is
// still unresolved.
func (r *Repo) ApproveProfile(ctx context.Context, riderID, reviewer string) error {
	if err := r.ready(); err != nil {
		return err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var current string
	if err := tx.QueryRow(ctx, `select status::text from delivery.delivery_boys where rider_id=$1`, riderID).
		Scan(&current); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	if current != StatusPendingReview {
		return fmt.Errorf("%w: only a pending application can be approved", ErrConflict)
	}
	var unresolved int
	if err := tx.QueryRow(ctx, `
		select count(*) from delivery.delivery_documents
		 where rider_id=$1 and status in ('PENDING','REJECTED','REUPLOAD_REQUESTED')`, riderID).Scan(&unresolved); err != nil {
		return err
	}
	if unresolved > 0 {
		return fmt.Errorf("%w: all documents must be verified first", ErrConflict)
	}
	var bankStatus string
	err = tx.QueryRow(ctx, `select status::text from delivery.delivery_bank_accounts where rider_id=$1`, riderID).Scan(&bankStatus)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if bankStatus == "REJECTED" {
		return fmt.Errorf("%w: bank account is rejected", ErrConflict)
	}
	// 0241: a PENDING payout account used to slip through approval and stranded the rider's
	// money. The bank account must be VERIFIED (the admin verifies it through the same
	// /delivery/register/{id}/verify call with docType BANK).
	if bankStatus != "VERIFIED" {
		return fmt.Errorf("%w: the payout account must be verified first", ErrConflict)
	}
	// 0241: no approval without an enrolled 3-pose face anchor — the gate must have something
	// to compare against, otherwise the rider is unverifiable from the first shift.
	var hasAnchor bool
	if err := tx.QueryRow(ctx, `
		select face_embedding_anchor is not null from delivery.delivery_boys where rider_id=$1`,
		riderID).Scan(&hasAnchor); err != nil {
		return err
	}
	if !hasAnchor {
		return fmt.Errorf("%w: the rider must enrol their face before approval", ErrConflict)
	}
	if _, err = tx.Exec(ctx, `
		update delivery.delivery_boys set status='VERIFIED', updated_at=now()
		 where rider_id=$1 and status in ('PENDING_REVIEW','APPLIED','REJECTED')`, riderID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// SetStatus applies an admin transition (reject / activate / suspend / blacklist).
func (r *Repo) SetStatus(ctx context.Context, riderID, status, reason string) error {
	if err := r.ready(); err != nil {
		return err
	}
	ct, err := r.pool.Exec(ctx, `
		update delivery.delivery_boys
		   set status = $2::delivery_partner_status,
		       rejection_reason = $3,
		       is_available = case when $2 in ('ACTIVE') then is_available else false end,
		       updated_at = now()
		 where rider_id = $1`, riderID, status, reason)
	if err != nil {
		return err
	}
	if ct.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// SetAvailability flips the rider online/offline (only ACTIVE riders may go online).
func (r *Repo) SetAvailability(ctx context.Context, riderID string, available bool) error {
	if err := r.ready(); err != nil {
		return err
	}
	ct, err := r.pool.Exec(ctx, `
		update delivery.delivery_boys
		   set is_available = $2, updated_at = now()
		 where rider_id = $1 and status = 'ACTIVE'`, riderID, available)
	if err != nil {
		return err
	}
	if ct.RowsAffected() == 0 {
		var exists bool
		if e := r.pool.QueryRow(ctx, `select exists(select 1 from delivery.delivery_boys where rider_id=$1)`, riderID).Scan(&exists); e != nil {
			return e
		}
		if !exists {
			return ErrNotFound
		}
		return fmt.Errorf("%w: rider is not active", ErrConflict)
	}
	return nil
}

// RolloverShift lazily closes a rider's previous IST shift day into delivery.rider_shift_days and
// resets today's earnings, returning the earnings the row holds afterwards (0 after a reset, or the
// live value when a concurrent request already rolled today). prev is the day the handler last
// observed (may be nil); prevOnlineSeconds is that day's worked time read from Valkey. Idempotent and
// safe under concurrency: it re-reads the row FOR UPDATE.
func (r *Repo) RolloverShift(ctx context.Context, riderID string, prev *time.Time, today time.Time, prevOnlineSeconds int) (int, error) {
	if err := r.ready(); err != nil {
		return 0, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var (
		reset *time.Time
		earn  int
	)
	if err := tx.QueryRow(ctx, `
		select shift_reset_at, shift_earnings_paisa
		  from delivery.delivery_boys where rider_id=$1 for update`, riderID).Scan(&reset, &earn); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return 0, ErrNotFound
		}
		return 0, err
	}
	if reset != nil && sameISTDay(*reset, today) {
		return earn, nil
	}
	if reset != nil {
		seconds := 0
		if prev != nil && sameISTDay(*reset, *prev) {
			seconds = prevOnlineSeconds
		}
		if _, err := tx.Exec(ctx, `
			insert into delivery.rider_shift_days (rider_id, shift_date, online_seconds, earnings_paisa)
			values ($1, $2::date, $3, $4)
			on conflict (rider_id, shift_date) do update
			   set online_seconds = excluded.online_seconds,
			       earnings_paisa = excluded.earnings_paisa`,
			riderID, reset.Format("2006-01-02"), seconds, earn); err != nil {
			return 0, err
		}
	}
	if _, err := tx.Exec(ctx, `
		update delivery.delivery_boys
		   set shift_earnings_paisa = 0, shift_reset_at = $2::date, updated_at = now()
		 where rider_id = $1`, riderID, today.Format("2006-01-02")); err != nil {
		return 0, err
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, err
	}
	return 0, nil
}

// Heartbeat stamps the low-frequency Postgres mirror: the rider's last-seen time and (when the
// live Valkey key has already expired) the last known coordinates for the admin fallback.
func (r *Repo) Heartbeat(ctx context.Context, riderID string, lat, lng float64) error {
	if err := r.ready(); err != nil {
		return err
	}
	if _, err := r.pool.Exec(ctx,
		`update delivery.delivery_boys set last_heartbeat_at=now(), updated_at=now()
		  where rider_id=$1 and status='ACTIVE' and is_available=true`, riderID); err != nil {
		return err
	}
	// Best-effort mirror only; the Valkey key remains the dispatch source of truth.
	_, err := r.pool.Exec(ctx, `
		insert into delivery.rider_heartbeats (rider_id, last_seen, latitude, longitude)
		values ($1, now(), $2, $3)
		on conflict (rider_id) do update
		   set last_seen=excluded.last_seen, latitude=excluded.latitude, longitude=excluded.longitude`,
		riderID, lat, lng)
	return err
}

// GhostRider is a rider swept offline because their heartbeat went stale.
type GhostRider struct {
	RiderID string
	HubZone string
}

// SweepGhostRiders marks riders offline whose last heartbeat is older than staleAfter, skipping
// riders with an in-flight delivery (they keep availability through their active leg).
func (r *Repo) SweepGhostRiders(ctx context.Context, staleAfter time.Duration) ([]GhostRider, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `
		update delivery.delivery_boys b
		   set is_available = false, updated_at = now()
		 where b.status = 'ACTIVE' and b.is_available = true
		   and b.last_heartbeat_at is not null
		   and b.last_heartbeat_at < now() - make_interval(secs => $1)
		   and not exists (
		       select 1 from delivery.delivery_orders o
		        where o.rider_id = b.rider_id
		          and o.status in ('ASSIGNED', 'ACCEPTED'))
		returning b.rider_id, b.hub_zone`, staleAfter.Seconds())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []GhostRider
	for rows.Next() {
		var g GhostRider
		if err := rows.Scan(&g.RiderID, &g.HubZone); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

// CreateOrder inserts an ASSIGNED order plus its ordered stops.
// CreateOrder inserts a job. accepted=true is the Super Admin manual-immediate path: the job lands
// on the rider already ACCEPTED with no offer window, and the rider row is locked and its load
// incremented inside this same transaction so a concurrent accept can never oversell capacity.
func (r *Repo) CreateOrder(ctx context.Context, o Order, stops []Stop, otpHash string, otpExpires *time.Time, assignExpires *time.Time, accepted bool) (Order, error) {
	if err := r.ready(); err != nil {
		return Order{}, err
	}
	// Payment collection model (0077): mirror the checkout payment method so the rider knows whether
	// the customer pays on delivery. COD orders require the rider's "Payment received" before the
	// DROP is DELIVERED. PaymentStatus mirrors checkout.payments.status (freed text) so the rider
	// app can render PENDING/PAID/FAILED; it is snapshotted to 'PAID' when the order has no ledger
	// row (confirmed/COD/coins orders).
	//
	// payment_method is NOT NULL DEFAULT '' (0077), so an order with no non-COINS payment row
	// (coins-paid, or a payment recorded after dispatch) must land '' — a nullif there raised a
	// not-null violation and lost the dispatch outright.
	method, payStatus, err := r.CheckoutPaymentMethod(ctx, o.CustomerOrderID)
	if err != nil {
		return Order{}, err
	}
	o.PaymentMethod = method
	o.PaymentStatus = payStatus
	o.PaymentRequired = strings.EqualFold(method, "COD")
	// Split linkage (migration 0221): a multi-store checkout order is N seller sub-orders, one
	// delivery job per store. Resolve this store's split (its pickup OTP rides on the split row) and
	// the customer's tip (0225) so the rider's pocket shows their own money, not a platform charge.
	var splitID string
	var tipPaisa int64
	if err := r.pool.QueryRow(ctx, `
		select coalesce((select split_id from checkout.order_splits where order_id = $1 and store_id = $2), ''),
		       coalesce((select tip_paisa from checkout.orders where order_id = $1), 0)`,
		o.CustomerOrderID, o.StoreID).Scan(&splitID, &tipPaisa); err == nil {
		o.SplitID = splitID
		if tipPaisa > 0 {
			o.TipPaisa = tipPaisa
		}
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Order{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	status, acceptedAt := "ASSIGNED", any(nil)
	if accepted {
		status, acceptedAt, assignExpires = "ACCEPTED", time.Now(), nil
		load, err := tx.Exec(ctx, `
			update delivery.delivery_boys
			   set current_load = current_load + 1, updated_at=now()
			 where rider_id=$1 and current_load < max_capacity`, o.RiderID)
		if err != nil {
			return Order{}, err
		}
		if load.RowsAffected() == 0 {
			return Order{}, fmt.Errorf("%w: rider is at capacity", ErrConflict)
		}
	}
	var expires any
	if assignExpires != nil {
		expires = *assignExpires
	}
	_, err = tx.Exec(ctx, `
		insert into delivery.delivery_orders
		  (order_id, customer_order_id, store_id, rider_id, status, route_sequence,
		   total_distance_meters, estimated_duration_seconds, payout_amount_paisa, require_otp,
		   district_code, payout_mode, calculated_fare_paisa, manual_distance_km, manual_fare_paisa,
		   fare_override_reason, assigned_at, accepted_at, expires_at,
		   payment_method, payment_status, payment_required, split_id, tip_paisa, zone_id,
		   surge_amount_paisa)
		values ($1,$2,$3,$4,$20,$5,$6,$7,$8,$9,nullif($10,''),$11::delivery_payout_mode,
		        $12,$13,$14,nullif($15,''),now(),$21,$16,coalesce(nullif($17,''),''),coalesce(nullif($18,''),'PAID'),$19,
		        nullif($22,''),$23,nullif($24,''),$25)`,
		o.OrderID, o.CustomerOrderID, o.StoreID, o.RiderID, o.RouteSequence,
		o.TotalDistanceMeters, o.EstimatedDurationSecs, o.PayoutAmountPaisa, o.RequireOTP,
		o.DistrictCode, payoutModeOrDefault(o.PayoutMode), o.CalculatedFarePaisa,
		o.ManualDistanceKm, o.ManualFarePaisa, o.FareOverrideReason, expires,
		o.PaymentMethod, o.PaymentStatus, o.PaymentRequired, status, acceptedAt, o.SplitID, o.TipPaisa,
		o.ZoneID, o.SurgeAmountPaisa)
	if err != nil {
		// 0255: two concurrent dispatches for the same customer order + store split both pass
		// the HasCustomerOrder read check, and the partial unique index rejects the loser's
		// insert. Map it to the typed sentinel so the caller can finish idempotently instead of
		// failing with a duplicate job already committed by the winner.
		if isUniqueViolation(err) {
			return Order{}, ErrAlreadyDispatched
		}
		return Order{}, err
	}
	for i := range stops {
		s := stops[i]
		hash := ""
		if s.Sequence == lastDropSequence(stops) && otpHash != "" {
			hash = otpHash
		}
		var otpExp any
		if hash != "" && otpExpires != nil {
			otpExp = *otpExpires
		}
		_, err = tx.Exec(ctx, `
			insert into delivery.delivery_stops
			  (stop_id, delivery_order_id, sequence, stop_type, status, label, address,
			   latitude, longitude, customer_name, customer_phone, customer_otp_hash, otp_expires_at)
			values ($1,$2,$3,$4::delivery_stop_type,'PENDING',$5,$6,$7,$8,$9,$10,$11,$12)`,
			s.StopID, o.OrderID, s.Sequence, s.StopType, s.Label, s.Address, s.Latitude,
			s.Longitude, s.CustomerName, s.CustomerPhone, nullString(hash), otpExp)
		if err != nil {
			return Order{}, err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return Order{}, err
	}
	return r.Route(ctx, o.RiderID, o.OrderID)
}

// AcceptOrder locks an ASSIGNED, unexpired order to the rider and increments their load.
func (r *Repo) AcceptOrder(ctx context.Context, riderID, orderID string) (Order, error) {
	if err := r.ready(); err != nil {
		return Order{}, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Order{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	// Wave 2A: serialise accepts per rider, then enforce the COD cash cap under the lock.
	var locked int
	if err := tx.QueryRow(ctx, `
		select 1 from delivery.delivery_boys where rider_id=$1 for update`, riderID).Scan(&locked); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Order{}, ErrNotFound
		}
		return Order{}, err
	}
	ct, err := tx.Exec(ctx, `
		update delivery.delivery_orders
		   set status='ACCEPTED', accepted_at=now(), updated_at=now()
		 where order_id=$1 and rider_id=$2 and status='ASSIGNED'
		   and (expires_at is null or expires_at > now())`, orderID, riderID)
	if err != nil {
		return Order{}, err
	}
	if ct.RowsAffected() == 0 {
		return Order{}, fmt.Errorf("%w: order is not assignable", ErrConflict)
	}
	isCod, codAmount, err := r.codOrderCashTx(ctx, tx, orderID)
	if err != nil {
		return Order{}, err
	}
	if isCod && codAmount > 0 {
		held, err := r.riderHeldCOD(ctx, tx, riderID)
		if err != nil {
			return Order{}, err
		}
		pending, err := r.riderPendingCOD(ctx, tx, riderID)
		if err != nil {
			return Order{}, err
		}
		limit, _, err := r.riderCodLimit(ctx, tx, riderID)
		if err != nil {
			return Order{}, err
		}
		if !codCapAllows(held, pending, codAmount, limit) {
			return Order{}, fmt.Errorf("%w: cod cash limit exceeded (held %d + pending %d + order %d > limit %d)",
				ErrConflict, held, pending, codAmount, limit)
		}
	}
	load, err := tx.Exec(ctx, `
		update delivery.delivery_boys
		   set current_load = current_load + 1, updated_at=now()
		 where rider_id=$1 and current_load < max_capacity`, riderID)
	if err != nil {
		return Order{}, err
	}
	if load.RowsAffected() == 0 {
		return Order{}, fmt.Errorf("%w: rider is at capacity", ErrConflict)
	}
	if err = tx.Commit(ctx); err != nil {
		return Order{}, err
	}
	return r.Route(ctx, riderID, orderID)
}

// RejectOrder releases an ASSIGNED order and returns the job with the declining rider appended to
// the exclusion list. The handler owns the next-candidate decision (bounded fallback chain).
func (r *Repo) RejectOrder(ctx context.Context, riderID, orderID string) (Order, error) {
	if err := r.ready(); err != nil {
		return Order{}, err
	}
	ct, err := r.pool.Exec(ctx, `
		update delivery.delivery_orders
		   set status='REJECTED',
		       excluded_rider_ids = case
		         when excluded_rider_ids ? $3 then excluded_rider_ids
		         else excluded_rider_ids || to_jsonb($3::text)
		       end,
		       updated_at=now()
		 where order_id=$1 and rider_id=$2 and status='ASSIGNED'`, orderID, riderID, riderID)
	if err != nil {
		return Order{}, err
	}
	if ct.RowsAffected() == 0 {
		return Order{}, fmt.Errorf("%w: order is not rejectable", ErrConflict)
	}
	return r.OrderByID(ctx, orderID)
}

// ReassignOrder moves a released job to the next rider, resetting the offer window while leaving
// the pickup/drop stops (and their PII) intact. Attempts are incremented atomically.
func (r *Repo) ReassignOrder(
	ctx context.Context,
	orderID, riderID string,
	expiresAt time.Time,
	totalMeters, etaSeconds int64,
) (Order, error) {
	if err := r.ready(); err != nil {
		return Order{}, err
	}
	ct, err := r.pool.Exec(ctx, `
		update delivery.delivery_orders
		   set rider_id=$2, status='ASSIGNED', assigned_at=now(), accepted_at=null,
		       completed_at=null, expires_at=$3, total_distance_meters=$4,
		       estimated_duration_seconds=$5, dispatch_attempts=dispatch_attempts + 1,
		       updated_at=now()
		 where order_id=$1 and status='REJECTED'`, orderID, riderID, expiresAt, totalMeters, etaSeconds)
	if err != nil {
		return Order{}, err
	}
	if ct.RowsAffected() == 0 {
		return Order{}, fmt.Errorf("%w: order is not reassignable", ErrConflict)
	}
	return r.OrderByID(ctx, orderID)
}

// UpdateStop applies a stop transition and completes the route when every drop is terminal.
func (r *Repo) UpdateStop(ctx context.Context, riderID, stopID, status, failureReason string) (Order, error) {
	if err := r.ready(); err != nil {
		return Order{}, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Order{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var (
		orderID        string
		stopType       string
		current        string
		pickupVerified *time.Time
	)
	if err := tx.QueryRow(ctx, `
		select s.delivery_order_id, s.stop_type::text, s.status::text, s.pickup_verified_at
		  from delivery.delivery_stops s
		  join delivery.delivery_orders o on o.order_id = s.delivery_order_id
		 where s.stop_id=$1 and o.rider_id=$2 and o.status in ('ACCEPTED','RTO')`, stopID, riderID).
		Scan(&orderID, &stopType, &current, &pickupVerified); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Order{}, ErrNotFound
		}
		return Order{}, err
	}
	if err := validStopTransition(stopType, current, status); err != nil {
		return Order{}, err
	}
	// Pickup QR gate (0088): the plain status endpoint may not complete a pickup without a scan.
	if stopType == "PICKUP" && status == StopPickedUp && pickupVerified == nil {
		return Order{}, ErrPickupUnverified
	}
	// payoutPaisa is the order's rider payout, read with the COD gate and credited to the shift total
	// when the drop is delivered (see below). Zero for non-delivery transitions.
	var payoutPaisa int64
	if stopType == "DROP" {
		var pickup string
		if err := tx.QueryRow(ctx, `
			select coalesce((
			         select p.status::text from delivery.delivery_stops p
			          where p.delivery_order_id=$1 and p.stop_type='PICKUP'
			          order by p.sequence limit 1), '')`, orderID).Scan(&pickup); err != nil {
			return Order{}, err
		}
		if pickup != StopPickedUp {
			return Order{}, fmt.Errorf("%w: pick the order up before updating a drop", ErrConflict)
		}
		// COD gate (0077): a DROP may not be DELIVERED before the rider confirms "Payment received"
		// against the delivery QR / cash. Online-paid (UPI) orders skip the gate.
		if status == StopDelivered {
			var paymentRequired, paymentReceived bool
			if err := tx.QueryRow(ctx, `
				select payment_required, payment_received, payout_amount_paisa
				  from delivery.delivery_orders
				 where order_id=$1`, orderID).Scan(&paymentRequired, &paymentReceived, &payoutPaisa); err != nil {
				return Order{}, err
			}
			if paymentRequired && !paymentReceived {
				return Order{}, ErrPaymentRequired
			}
		}
	}
	var arrived, completed any
	if status == StopAtPickup || status == StopAtCustomer {
		arrived = time.Now()
	}
	if status == StopDelivered || status == StopFailed {
		completed = time.Now()
	}
	if _, err := tx.Exec(ctx, `
		update delivery.delivery_stops
		   set status=$2::delivery_stop_status,
		       failure_reason=$3,
		       arrived_at=coalesce($4, arrived_at),
		       completed_at=coalesce($5, completed_at),
		       customer_otp_hash=case when $2::delivery_stop_status='DELIVERED' then null else customer_otp_hash end,
		       -- The handover code is re-armed the moment the rider reaches the door: a trip slower
		       -- than the original window can never strand the delivery on an expired code.
		       otp_expires_at=case
		         when $2::delivery_stop_status='DELIVERED' then null
		         when $2::delivery_stop_status='AT_CUSTOMER' and stop_type='DROP'
		           then now() + make_interval(secs => $6::int)
		         else otp_expires_at end,
		       otp_attempts=case
		         when $2::delivery_stop_status='DELIVERED' then 0
		         when $2::delivery_stop_status='AT_CUSTOMER' and stop_type='DROP' then 0
		         else otp_attempts end
		 where stop_id=$1`,
		stopID, status, nullString(failureReason), arrived, completed,
		int(handoverOTPTTL/time.Second)); err != nil {
		return Order{}, err
	}
	// Credit the shift total exactly once, when the order's drop is delivered. Money is durable in
	// Postgres; the worked-time counter lives in Valkey (handler.markShiftOnline/Offline).
	if status == StopDelivered && stopType == "DROP" && payoutPaisa > 0 {
		if _, err := tx.Exec(ctx, `
			update delivery.delivery_boys
			   set shift_earnings_paisa = shift_earnings_paisa + $2, updated_at = now()
			 where rider_id = $1`, riderID, payoutPaisa); err != nil {
			return Order{}, err
		}
	}
	// A verified pickup is the customer-visible "out for delivery" moment; write it in the same
	// transaction as the stop so checkout.orders can never disagree with the rider's route.
	if stopType == "PICKUP" && status == StopPickedUp {
		if err := syncCheckoutLifecycle(ctx, tx, orderID, "OUT_FOR_DELIVERY", "PACKED"); err != nil {
			return Order{}, err
		}
	}
	if status == StopFailed && stopType == "PICKUP" {
		// A failed pickup aborts the job: close the remaining stops, cancel the dispatch and free
		// the rider's capacity without counting a completed delivery.
		if _, err := tx.Exec(ctx, `
			update delivery.delivery_stops
			   set status='FAILED', completed_at=coalesce(completed_at, now())
			 where delivery_order_id=$1 and stop_id<>$2
			   and status not in ('DELIVERED','FAILED')`, orderID, stopID); err != nil {
			return Order{}, err
		}
		if _, err := tx.Exec(ctx, `
			update delivery.delivery_orders
			   set status='CANCELLED', completed_at=now(), updated_at=now()
			 where order_id=$1`, orderID); err != nil {
			return Order{}, err
		}
		if _, err := tx.Exec(ctx, `
			update delivery.delivery_boys
			   set current_load = greatest(0, current_load - 1), updated_at=now()
			 where rider_id=$1`, riderID); err != nil {
			return Order{}, err
		}
		// The customer order leaves its pre-delivery status with the job in the same transaction,
		// otherwise the shopper keeps tracking a delivery that no longer exists.
		if err := syncCheckoutLifecycle(ctx, tx, orderID, "Cancelled",
			"Processing", "NEW", "ACCEPTED", "PACKED", "Shipped", "OUT_FOR_DELIVERY"); err != nil {
			return Order{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return Order{}, err
		}
		return r.Route(ctx, riderID, orderID)
	}
	if status == StopDelivered || status == StopFailed {
		var open int
		if err := tx.QueryRow(ctx, `
			select count(*) from delivery.delivery_stops
			 where delivery_order_id=$1 and stop_type='DROP'
			   and status not in ('DELIVERED','FAILED')`, orderID).Scan(&open); err != nil {
			return Order{}, err
		}
		if open == 0 {
			if _, err := tx.Exec(ctx, `
				update delivery.delivery_orders
				   set status='ROUTE_COMPLETE', completed_at=now(), updated_at=now()
				 where order_id=$1`, orderID); err != nil {
				return Order{}, err
			}
			var failed, delivered int
			if err := tx.QueryRow(ctx, `
				select count(*) filter (where status='FAILED'),
				       count(*) filter (where status='DELIVERED')
				  from delivery.delivery_stops
				 where delivery_order_id=$1 and stop_type='DROP'`, orderID).Scan(&failed, &delivered); err != nil {
				return Order{}, err
			}
			// Availability stays owned by the rider's explicit toggle, so completion only releases
			// capacity. A route with a failed drop is terminal but is not a completed delivery.
			bumpCompleted := 0
			if failed == 0 {
				bumpCompleted = 1
			}
			if _, err := tx.Exec(ctx, `
				update delivery.delivery_boys
				   set current_load = greatest(0, current_load - 1),
				       completed_orders = completed_orders + $2,
				       updated_at=now()
				 where rider_id=$1`, riderID, bumpCompleted); err != nil {
				return Order{}, err
			}
			// Materialise the rider's PENDING payout in the same transaction so a completed job is
			// never missing from the earnings ledger. Only a route with no failed drop is payable.
			if failed == 0 {
				if err := completePayoutTx(ctx, tx, orderID); err != nil {
					return Order{}, err
				}
				// 0239: accrue DB-configured incentive slabs and qualify any pending referral; both
				// are idempotent and respect the rider's incentive restriction.
				if err := accrueIncentivesTx(ctx, r, tx, riderID); err != nil {
					return Order{}, err
				}
				if err := qualifyReferralTx(ctx, r, tx, riderID); err != nil {
					return Order{}, err
				}
				// 0241: count the completed delivery and arm the server-enforced between-order
				// face check when the rider's randomized interval (3-5) is reached. The gate never
				// blocks the delivery in hand: it blocks the NEXT accept.
				if err := scheduleMidShiftFaceCheckTx(ctx, tx, riderID); err != nil {
					return Order{}, err
				}
				// The customer order becomes Delivered here — the only place it can, keeping
				// checkout.orders terminal state in lockstep with the rider's last drop.
				if err := syncCheckoutLifecycle(ctx, tx, orderID, "Delivered", "OUT_FOR_DELIVERY", "PACKED", "Shipped"); err != nil {
					return Order{}, err
				}
				// Referral payout rides the same transaction: the referee's first delivered order
				// unlocks the referrer's 50 coins exactly once (0223).
				if r.onDelivered != nil {
					var customerOrderID string
					if err := tx.QueryRow(ctx, `
						select customer_order_id from delivery.delivery_orders where order_id = $1`,
						orderID).Scan(&customerOrderID); err != nil {
						return Order{}, err
					}
					if err := r.onDelivered(ctx, tx, customerOrderID); err != nil {
						return Order{}, err
					}
				}
			} else if delivered == 0 {
				// A route whose only drop failed is terminal for the rider but unresolved for the
				// shopper: close the customer order instead of leaving it "out for delivery".
				if err := syncCheckoutLifecycle(ctx, tx, orderID, "Cancelled",
					"Processing", "NEW", "ACCEPTED", "PACKED", "Shipped", "OUT_FOR_DELIVERY"); err != nil {
					return Order{}, err
				}
			}
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Order{}, err
	}
	return r.Route(ctx, riderID, orderID)
}

// normalizeRTOReason keeps the rider's free-text reason safe to store and display: trimmed, never
// empty (the console shows a real cause), and capped at the column's practical length.
func normalizeRTOReason(reason string) string {
	reason = strings.TrimSpace(reason)
	if len(reason) < 3 {
		return "customer unreachable"
	}
	if len(reason) > 200 {
		return reason[:200]
	}
	return reason
}

// syncCheckoutLifecycle mirrors a delivery-engine milestone onto checkout.orders inside the caller's
// transaction. `sources` is the set of statuses the move is allowed from, so a replayed delivery
// event cannot reopen a Delivered order.
func syncCheckoutLifecycle(ctx context.Context, tx pgx.Tx, deliveryOrderID, to string, sources ...string) error {
	_, err := tx.Exec(ctx, `
		update checkout.orders o
		   set status=$2::order_status, status_date=now()
		  from delivery.delivery_orders d
		 where d.order_id=$1
		   and o.order_id=d.customer_order_id
		   and o.status::text = any($3::text[])`, deliveryOrderID, to, sources)
	return err
}

// VerifyPickup records a valid seller-QR scan and advances the rider's PICKUP stop AT_PICKUP →
// PICKED_UP in one transaction. The caller must have already validated the signed token; this method
// only enforces rider ownership, stop type and the forward-only status. Repeating a completed
// pickup is idempotent.
func (r *Repo) VerifyPickup(ctx context.Context, riderID, stopID string) (Order, error) {
	if err := r.ready(); err != nil {
		return Order{}, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Order{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var (
		orderID  string
		stopType string
		current  string
	)
	if err := tx.QueryRow(ctx, `
		select s.delivery_order_id, s.stop_type::text, s.status::text
		  from delivery.delivery_stops s
		  join delivery.delivery_orders o on o.order_id = s.delivery_order_id
		 where s.stop_id=$1 and o.rider_id=$2 and o.status='ACCEPTED'`, stopID, riderID).
		Scan(&orderID, &stopType, &current); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Order{}, ErrNotFound
		}
		return Order{}, err
	}
	if stopType != "PICKUP" {
		return Order{}, fmt.Errorf("%w: only a pickup stop can be verified", ErrConflict)
	}
	if current == StopPickedUp {
		if err := tx.Commit(ctx); err != nil {
			return Order{}, err
		}
		return r.Route(ctx, riderID, orderID)
	}
	if current != StopAtPickup {
		return Order{}, fmt.Errorf("%w: mark arrival at the store before scanning", ErrConflict)
	}
	if _, err := tx.Exec(ctx, `
		update delivery.delivery_stops
		   set status='PICKED_UP', pickup_verified_at=now()
		 where stop_id=$1`, stopID); err != nil {
		return Order{}, err
	}
	if err := syncCheckoutLifecycle(ctx, tx, orderID, "OUT_FOR_DELIVERY", "PACKED"); err != nil {
		return Order{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Order{}, err
	}
	return r.Route(ctx, riderID, orderID)
}

// PickupStopByCustomerOrder returns the pickup stop of the customer order's active delivery job.
// It is used by the seller console to issue the handover QR before the rider picks the order up.
func (r *Repo) PickupStopByCustomerOrder(ctx context.Context, customerOrderID string) (stopID, orderID string, err error) {
	if err := r.ready(); err != nil {
		return "", "", err
	}
	err = r.pool.QueryRow(ctx, `
		select s.stop_id, o.order_id
		  from delivery.delivery_orders o
		  join delivery.delivery_stops s
		    on s.delivery_order_id = o.order_id and s.stop_type='PICKUP'
		 where o.customer_order_id=$1 and o.status in ('ASSIGNED','ACCEPTED')
		 order by o.created_at desc, s.sequence
		 limit 1`, customerOrderID).Scan(&stopID, &orderID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", ErrNotFound
	}
	return stopID, orderID, err
}

// Route returns one order with its ordered stops, scoped to the rider.
func (r *Repo) Route(ctx context.Context, riderID, orderID string) (Order, error) {
	return r.orderByID(ctx, riderID, orderID)
}

// ExpiredAssignments returns ASSIGNED jobs whose accept window elapsed, oldest first. The expiry
// worker releases each one and re-offers it through the same bounded fallback chain as a rejection.
func (r *Repo) ExpiredAssignments(ctx context.Context, limit int) ([]string, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 200 {
		limit = 25
	}
	rows, err := r.pool.Query(ctx, `
		select order_id from delivery.delivery_orders
		 where status='ASSIGNED' and expires_at is not null and expires_at <= now()
		 order by expires_at
		 limit $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := make([]string, 0, limit)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// HasCustomerOrder reports whether a customer order's store split already has a delivery job. It
// makes the checkout PACKED auto-dispatch idempotent per store: a repeated status update must not
// double-assign, while a multi-seller order still gets one job per store.
func (r *Repo) HasCustomerOrder(ctx context.Context, customerOrderID, storeID string) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	var exists bool
	err := r.pool.QueryRow(ctx,
		`select exists (select 1 from delivery.delivery_orders
		                 where customer_order_id = $1 and store_id = $2
		                   and status not in ('REJECTED','CANCELLED'))`,
		customerOrderID, storeID).Scan(&exists)
	return exists, err
}

// PackedOrdersAwaitingDispatch returns the customer order ids of PACKED checkout orders that have
// waited past `after` with a store split that still has no live delivery job and has used fewer
// than maxAttempts dispatch rounds — the work list of the self-healing retry sweeper (0255).
//
// A dispatch round is one delivery.delivery_orders row for the split: the reject→reassign chain
// reuses that row, so the row count is a durable attempt cap with no new column. Only an order
// that passes the same gates checkout's pack-time dispatch applies is returned (a PAID delivery
// order), so the sweeper never retries an unpaid UPI order that is legitimately waiting for the
// payment webhook, never retries a PICKUP order, and never retries an order whose splits all have
// a job. Oldest first, capped at limit so one tick can never run away.
func (r *Repo) PackedOrdersAwaitingDispatch(ctx context.Context, after time.Duration, maxAttempts, limit int) ([]string, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	if maxAttempts < 1 {
		maxAttempts = 1
	}
	if limit <= 0 || limit > 200 {
		limit = 25
	}
	rows, err := r.pool.Query(ctx, `
		select o.order_id
		  from checkout.orders o
		 where o.status = 'PACKED'
		   and coalesce(o.payment_status, '') = 'PAID'
		   and coalesce(o.fulfillment::text, '') in ('', 'DELIVERY')
		   and coalesce(o.status_date, o.placed_at) <= now() - make_interval(secs => $1)
		   and (o.dispatch_after_at is null or o.dispatch_after_at <= now())
		   and exists (
		     select 1
		       from unnest(o.vendor_store_ids) as sid(store_id)
		      where not exists (
		              select 1 from delivery.delivery_orders d
		               where d.customer_order_id = o.order_id
		                 and d.store_id = sid.store_id
		                 and `+openJobFilter+`)
		        and (select count(*) from delivery.delivery_orders d
		              where d.customer_order_id = o.order_id
		                and d.store_id = sid.store_id) < $2)
		 order by coalesce(o.status_date, o.placed_at)
		 limit $3`, after.Seconds(), maxAttempts, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return ids, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// OrderByID returns one order (any rider) for the internal dispatch fallback chain.
func (r *Repo) OrderByID(ctx context.Context, orderID string) (Order, error) {
	return r.orderByID(ctx, "", orderID)
}

func (r *Repo) orderByID(ctx context.Context, riderID, orderID string) (Order, error) {
	if err := r.ready(); err != nil {
		return Order{}, err
	}
	var o Order
	var accepted, expires, completed, payReceived, rtoAt *time.Time
	var assigned, created time.Time
	var excluded []byte
	err := r.pool.QueryRow(ctx, `
		select order_id, customer_order_id, store_id, rider_id, status::text, route_sequence,
		       total_distance_meters, estimated_duration_seconds, payout_amount_paisa, require_otp,
		       coalesce(district_code,''), payout_mode::text, manual_distance_km::float8,
		       manual_fare_paisa, calculated_fare_paisa, coalesce(fare_override_reason,''),
		       assigned_at, accepted_at, expires_at, completed_at, created_at,
		       dispatch_attempts, excluded_rider_ids,
		       coalesce(payment_method,''), coalesce(payment_status,''), payment_required,
		       payment_received, payment_received_at, rto_at, coalesce(rto_reason,''), tip_paisa,
		       coalesce(split_id,''), coalesce(collected_mode,''), collected_amount_paisa,
		       coalesce(drop_photo_key,''), surge_amount_paisa
		  from delivery.delivery_orders
		 where order_id=$1 and ($2 = '' or rider_id=$2)`, orderID, riderID).
		Scan(&o.OrderID, &o.CustomerOrderID, &o.StoreID, &o.RiderID, &o.Status, &o.RouteSequence,
			&o.TotalDistanceMeters, &o.EstimatedDurationSecs, &o.PayoutAmountPaisa, &o.RequireOTP,
			&o.DistrictCode, &o.PayoutMode, &o.ManualDistanceKm, &o.ManualFarePaisa,
			&o.CalculatedFarePaisa, &o.FareOverrideReason,
			&assigned, &accepted, &expires, &completed, &created,
			&o.DispatchAttempts, &excluded,
			&o.PaymentMethod, &o.PaymentStatus, &o.PaymentRequired, &o.PaymentReceived, &payReceived,
			&rtoAt, &o.RTOReason, &o.TipPaisa, &o.SplitID, &o.CollectedMode, &o.CollectedAmountPaisa,
			&o.DropPhotoKey, &o.SurgeAmountPaisa)
	if errors.Is(err, pgx.ErrNoRows) {
		return Order{}, ErrNotFound
	}
	if err != nil {
		return Order{}, err
	}
	if len(excluded) > 0 {
		_ = json.Unmarshal(excluded, &o.ExcludedRiderIDs)
	}
	o.AssignedAt = assigned.UTC().Format(time.RFC3339)
	o.AcceptedAt = iso(accepted)
	o.ExpiresAt = iso(expires)
	o.CompletedAt = iso(completed)
	o.CreatedAt = created.UTC().Format(time.RFC3339)
	o.PaymentReceivedAt = iso(payReceived)
	o.RTOAt = iso(rtoAt)
	rows, err := r.pool.Query(ctx, `
			select stop_id, delivery_order_id, sequence, stop_type::text, status::text, label, address,
			       latitude, longitude, customer_name,
			       (customer_otp_hash is not null) as requires_otp, coalesce(failure_reason,''),
			       arrived_at, completed_at, pickup_verified_at
			  from delivery.delivery_stops where delivery_order_id=$1 order by sequence`, orderID)
	if err != nil {
		return Order{}, err
	}
	defer rows.Close()
	o.Stops = []Stop{}
	for rows.Next() {
		var s Stop
		var arrived, done, pickupVerified *time.Time
		if err := rows.Scan(&s.StopID, &s.DeliveryOrderID, &s.Sequence, &s.StopType, &s.Status,
			&s.Label, &s.Address, &s.Latitude, &s.Longitude, &s.CustomerName,
			&s.RequiresOTP, &s.FailureReason, &arrived, &done, &pickupVerified); err != nil {
			return Order{}, err
		}
		s.ArrivedAt = iso(arrived)
		s.CompletedAt = iso(done)
		s.PickupVerifiedAt = iso(pickupVerified)
		o.Stops = append(o.Stops, s)
	}
	if err := rows.Err(); err != nil {
		return Order{}, err
	}
	// A rider never sees what is inside the parcel: the stop card carries names, addresses, phones,
	// payment mode and the COD amount, and no line items leave this projection.
	return o, nil
}

// ActiveOrders returns the rider's in-flight jobs (ASSIGNED offer, ACCEPTED multi-stop routes, and
// RTO routes the rider still has to hand back) newest first. The partner app renders the combined
// stop list from this projection.
func (r *Repo) ActiveOrders(ctx context.Context, riderID string) ([]Order, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `
		select o.order_id from delivery.delivery_orders o
		 where o.rider_id=$1 and o.status in ('ASSIGNED','ACCEPTED','RTO')
		 order by coalesce((select min(s.sequence) from delivery.delivery_stops s
		                     where s.delivery_order_id = o.order_id), 9999), o.created_at`, riderID)
	if err != nil {
		return nil, err
	}
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]Order, 0, len(ids))
	for _, id := range ids {
		order, err := r.Route(ctx, riderID, id)
		if err != nil {
			return nil, err
		}
		out = append(out, order)
	}
	return out, nil
}

// ActiveStopsByRider returns each rider's still-open stops across accepted jobs, grouped by rider
// and ordered by their current global sequence. Dispatch batches this for all loaded candidates so a
// single assign does not issue a query per rider.
func (r *Repo) ActiveStopsByRider(ctx context.Context, riderIDs []string) (map[string][]Stop, error) {
	out := make(map[string][]Stop, len(riderIDs))
	if len(riderIDs) == 0 {
		return out, nil
	}
	if err := r.ready(); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `
		select o.rider_id, s.stop_id, s.delivery_order_id, s.sequence, s.stop_type::text,
		       s.status::text, s.label, s.address, s.latitude, s.longitude, s.customer_name,
		       (s.customer_otp_hash is not null) as requires_otp,
		       coalesce(s.failure_reason,''), s.arrived_at, s.completed_at
		  from delivery.delivery_stops s
		  join delivery.delivery_orders o on o.order_id = s.delivery_order_id
		 where o.rider_id = any($1) and o.status='ACCEPTED'
		   and s.status not in ('DELIVERED','FAILED')
		 order by o.rider_id, s.sequence, o.created_at`, riderIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var riderID string
		var s Stop
		var arrived, done *time.Time
		if err := rows.Scan(&riderID, &s.StopID, &s.DeliveryOrderID, &s.Sequence, &s.StopType,
			&s.Status, &s.Label, &s.Address, &s.Latitude, &s.Longitude, &s.CustomerName,
			&s.RequiresOTP, &s.FailureReason, &arrived, &done); err != nil {
			return nil, err
		}
		s.ArrivedAt = iso(arrived)
		s.CompletedAt = iso(done)
		out[riderID] = append(out[riderID], s)
	}
	return out, rows.Err()
}

// ResequenceActiveStops applies the optimized global sequence to the rider's open accepted stops.
// Sequence is renumbered across jobs (it is only unique per order), so dispatch inserts a new
// pickup/drop without disturbing the relative order the rider is already executing. nextSequence is
// where terminal stops resume (after the new pair), and each affected order's route_sequence JSON is
// refreshed to its own stop ids in the new global order.
func (r *Repo) ResequenceActiveStops(ctx context.Context, riderID string, ordered []Stop, nextSequence int64) error {
	return r.resequenceRoute(ctx, riderID, "", ordered, nextSequence)
}

// ResequenceAssignedRoute is ResequenceActiveStops plus one order that is being (re)offered to the
// rider. Fallback reassignment can land a released job on a rider who is already carrying stops;
// without including that order the new pair would ignore the existing route and the rider would get
// a stale sequence.
func (r *Repo) ResequenceAssignedRoute(ctx context.Context, riderID, orderID string, ordered []Stop, nextSequence int64) error {
	if strings.TrimSpace(orderID) == "" {
		return fmt.Errorf("%w: an order id is required", ErrConflict)
	}
	return r.resequenceRoute(ctx, riderID, orderID, ordered, nextSequence)
}

func (r *Repo) resequenceRoute(ctx context.Context, riderID, assignedOrderID string, ordered []Stop, nextSequence int64) error {
	if len(ordered) == 0 {
		return nil
	}
	if err := r.ready(); err != nil {
		return err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// acceptedScope keeps the normal dispatch path scoped to ACCEPTED orders. The fallback path
	// also includes the one order being re-offered, which is still REJECTED/ASSIGNED.
	acceptedScope := "o.status='ACCEPTED'"
	scoped := func(base []any) (string, []any) {
		if assignedOrderID == "" {
			return acceptedScope, base
		}
		return fmt.Sprintf("(o.status='ACCEPTED' or o.order_id=$%d)", len(base)+1),
			append(base, assignedOrderID)
	}

	// Two-phase update avoids collisions with the unique (order_id, sequence) constraint while
	// values are being swapped. +1000 cannot collide with a real route position (<=10 stops).
	shiftScope, shiftArgs := scoped([]any{riderID})
	if _, err := tx.Exec(ctx, `
		update delivery.delivery_stops s
		   set sequence = s.sequence + 1000
		  from delivery.delivery_orders o
		 where o.order_id = s.delivery_order_id and o.rider_id=$1 and `+shiftScope,
		shiftArgs...); err != nil {
		return err
	}
	byOrder := make(map[string][]string)
	orderIDs := make([]string, 0, 2)
	for _, s := range ordered {
		stopScope, stopArgs := scoped([]any{s.StopID, s.Sequence, riderID})
		ct, err := tx.Exec(ctx, `
			update delivery.delivery_stops s
			   set sequence=$2
			  from delivery.delivery_orders o
			 where s.stop_id=$1 and o.order_id=s.delivery_order_id
			   and o.rider_id=$3 and `+stopScope,
			stopArgs...)
		if err != nil {
			return err
		}
		if ct.RowsAffected() == 0 {
			return ErrNotFound
		}
		if _, ok := byOrder[s.DeliveryOrderID]; !ok {
			orderIDs = append(orderIDs, s.DeliveryOrderID)
		}
		byOrder[s.DeliveryOrderID] = append(byOrder[s.DeliveryOrderID], s.StopID)
	}
	// Terminal stops of accepted jobs were shifted too. Move them behind the open route so every
	// sequence stays small and each order's route_sequence lists all of its stops, not only open ones.
	termScope, termArgs := scoped([]any{riderID})
	rows, err := tx.Query(ctx, `
		select s.stop_id, s.delivery_order_id
		  from delivery.delivery_stops s
		  join delivery.delivery_orders o on o.order_id = s.delivery_order_id
		 where o.rider_id=$1 and `+termScope+` and s.sequence > 1000
		 order by o.created_at, s.sequence`, termArgs...)
	if err != nil {
		return err
	}
	type terminalStop struct{ stopID, orderID string }
	terminal := []terminalStop{}
	for rows.Next() {
		var t terminalStop
		if err := rows.Scan(&t.stopID, &t.orderID); err != nil {
			rows.Close()
			return err
		}
		terminal = append(terminal, t)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	// Terminal positions start after every open stop, including the two new stops the caller is
	// about to insert (nextSequence is len(combined)+1), so no per-order unique key can collide.
	next := nextSequence
	for _, t := range terminal {
		updateScope, updateArgs := scoped([]any{t.stopID, next, riderID})
		if _, err := tx.Exec(ctx, `
			update delivery.delivery_stops s
			   set sequence=$2
			  from delivery.delivery_orders o
			 where s.stop_id=$1 and o.order_id=s.delivery_order_id
			   and o.rider_id=$3 and `+updateScope,
			updateArgs...); err != nil {
			return err
		}
		next++
		if _, ok := byOrder[t.orderID]; !ok {
			orderIDs = append(orderIDs, t.orderID)
		}
		byOrder[t.orderID] = append(byOrder[t.orderID], t.stopID)
	}
	for _, orderID := range orderIDs {
		raw, err := json.Marshal(byOrder[orderID])
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			update delivery.delivery_orders
			   set route_sequence=$2, updated_at=now()
			 where order_id=$1 and rider_id=$3`,
			orderID, raw, riderID); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// RiderCurrentStopStatuses returns each rider's next open stop status across accepted jobs. It is
// the admin per-stop projection (Available / At Pickup / At Delivery / Busy).
func (r *Repo) RiderCurrentStopStatuses(ctx context.Context, riderIDs []string) (map[string]string, error) {
	out := make(map[string]string, len(riderIDs))
	if len(riderIDs) == 0 {
		return out, nil
	}
	if err := r.ready(); err != nil {
		return out, err
	}
	rows, err := r.pool.Query(ctx, `
		select distinct on (o.rider_id) o.rider_id, s.status::text
		  from delivery.delivery_orders o
		  join delivery.delivery_stops s on s.delivery_order_id = o.order_id
		 where o.rider_id = any($1) and o.status='ACCEPTED'
		   and s.status not in ('DELIVERED','FAILED')
		 order by o.rider_id, s.sequence, o.created_at`, riderIDs)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var riderID, status string
		if err := rows.Scan(&riderID, &status); err != nil {
			return out, err
		}
		out[riderID] = status
	}
	return out, rows.Err()
}

// OTPTarget returns the stop's hashed OTP + expiry for the rider's accept-scoped order.
func (r *Repo) OTPTarget(ctx context.Context, riderID, stopID string) (orderID, hash string, expires *time.Time, err error) {
	if err := r.ready(); err != nil {
		return "", "", nil, err
	}
	err = r.pool.QueryRow(ctx, `
		select s.delivery_order_id, coalesce(s.customer_otp_hash,''), s.otp_expires_at
		  from delivery.delivery_stops s
		  join delivery.delivery_orders o on o.order_id = s.delivery_order_id
		 where s.stop_id=$1 and o.rider_id=$2 and o.status='ACCEPTED'`, stopID, riderID).
		Scan(&orderID, &hash, &expires)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", nil, ErrNotFound
	}
	return orderID, hash, expires, err
}

// DeliveriesCompletedSince counts the rider's DROP stops finished at or after `since` — the shift
// dashboard's "deliveries today" figure, which must never be confused with the lifetime counter.
func (r *Repo) DeliveriesCompletedSince(ctx context.Context, riderID string, since time.Time) (int, error) {
	if err := r.ready(); err != nil {
		return 0, err
	}
	var count int
	err := r.pool.QueryRow(ctx, `
		select count(*)
		  from delivery.delivery_stops s
		  join delivery.delivery_orders o on o.order_id = s.delivery_order_id
		 where o.rider_id=$1 and s.stop_type='DROP' and s.status='DELIVERED'
		   and s.completed_at >= $2`, riderID, since).Scan(&count)
	return count, err
}

// HandoverDelivered reports whether the rider's DROP stop has already been delivered, returning the
// terminal order so a replayed verify call can answer with idempotent success. A stop that exists but
// is not delivered returns (Order{}, false, nil); an unknown stop is ErrNotFound.
func (r *Repo) HandoverDelivered(ctx context.Context, riderID, stopID string) (Order, bool, error) {
	if err := r.ready(); err != nil {
		return Order{}, false, err
	}
	var (
		orderID string
		status  string
	)
	err := r.pool.QueryRow(ctx, `
		select s.delivery_order_id, s.status::text
		  from delivery.delivery_stops s
		  join delivery.delivery_orders o on o.order_id = s.delivery_order_id
		 where s.stop_id=$1 and o.rider_id=$2 and s.stop_type='DROP'`, stopID, riderID).
		Scan(&orderID, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return Order{}, false, ErrNotFound
	}
	if err != nil {
		return Order{}, false, err
	}
	if status != StopDelivered {
		return Order{}, false, nil
	}
	order, err := r.Route(ctx, riderID, orderID)
	if err != nil {
		return Order{}, false, err
	}
	return order, true, nil
}

// IssueHandoverOTP stores a freshly minted customer handover code on the rider's arrived DROP stop,
// re-arming the expiry window and resetting the attempt counter. Only the accepted rider may re-mint,
// and only once the stop is AT_CUSTOMER — the code exists to be read at the door.
func (r *Repo) IssueHandoverOTP(ctx context.Context, riderID, stopID, hash string, expires time.Time) (Order, error) {
	if err := r.ready(); err != nil {
		return Order{}, err
	}
	var orderID string
	err := r.pool.QueryRow(ctx, `
		update delivery.delivery_stops s
		   set customer_otp_hash=$3, otp_expires_at=$4, otp_attempts=0
		  from delivery.delivery_orders o
		 where s.stop_id=$1
		   and o.order_id=s.delivery_order_id
		   and o.rider_id=$2
		   and o.status='ACCEPTED'
		   and s.stop_type='DROP'
		   and s.status='AT_CUSTOMER'
		returning s.delivery_order_id`, stopID, riderID, hash, expires).Scan(&orderID)
	if errors.Is(err, pgx.ErrNoRows) {
		return Order{}, ErrNotFound
	}
	if err != nil {
		return Order{}, err
	}
	return r.Route(ctx, riderID, orderID)
}

// maxOTPAttempts bounds verification guesses; the code space is only 10,000.
const maxOTPAttempts = 5

// ConsumeOTPAttempt atomically increments the stop's attempt counter and reports whether this
// attempt is still within the bound. It is accept-scoped to the rider, so another rider can never
// burn a stop's attempts.
func (r *Repo) ConsumeOTPAttempt(ctx context.Context, riderID, stopID string) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	var attempts int
	err := r.pool.QueryRow(ctx, `
		update delivery.delivery_stops s
		   set otp_attempts = s.otp_attempts + 1
		  from delivery.delivery_orders o
		 where s.stop_id=$1 and o.order_id=s.delivery_order_id
		   and o.rider_id=$2 and o.status='ACCEPTED'
		returning s.otp_attempts`, stopID, riderID).Scan(&attempts)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, ErrNotFound
	}
	if err != nil {
		return false, err
	}
	return attempts <= maxOTPAttempts, nil
}

// EnsurePickupOTP stores a pickup code on the stop and returns what the seller should display. A code
// that is still inside its window wins, so reopening the seller console never rotates live digits; a
// fresh code resets the failed-attempt counter (0194).
func (r *Repo) EnsurePickupOTP(ctx context.Context, stopID, candidate string, expires time.Time) (string, time.Time, error) {
	if err := r.ready(); err != nil {
		return "", time.Time{}, err
	}
	var (
		code string
		exp  time.Time
	)
	err := r.pool.QueryRow(ctx, `
		update delivery.delivery_stops
		   set pickup_otp_code = case when pickup_otp_hash is not null and pickup_otp_expires_at > now()
		                              then pickup_otp_code else $2 end,
		       pickup_otp_hash = case when pickup_otp_hash is not null and pickup_otp_expires_at > now()
		                              then pickup_otp_hash else $3 end,
		       pickup_otp_expires_at = case when pickup_otp_hash is not null and pickup_otp_expires_at > now()
		                                    then pickup_otp_expires_at else $4 end,
		       pickup_otp_attempts = case when pickup_otp_hash is not null and pickup_otp_expires_at > now()
		                                  then pickup_otp_attempts else 0 end
		 where stop_id=$1 and stop_type='PICKUP' and status in ('PENDING','AT_PICKUP')
		returning pickup_otp_code, pickup_otp_expires_at`,
		stopID, candidate, hashOTP(candidate, stopID), expires).Scan(&code, &exp)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", time.Time{}, ErrNotFound
	}
	if err != nil {
		return "", time.Time{}, err
	}
	return code, exp, nil
}

// PickupOTPTarget returns the pickup code hash + expiry for the rider's accept-scoped stop.
func (r *Repo) PickupOTPTarget(ctx context.Context, riderID, stopID string) (hash string, expires *time.Time, err error) {
	if err := r.ready(); err != nil {
		return "", nil, err
	}
	err = r.pool.QueryRow(ctx, `
		select coalesce(s.pickup_otp_hash,''), s.pickup_otp_expires_at
		  from delivery.delivery_stops s
		  join delivery.delivery_orders o on o.order_id = s.delivery_order_id
		 where s.stop_id=$1 and o.rider_id=$2 and o.status='ACCEPTED' and s.stop_type='PICKUP'`,
		stopID, riderID).Scan(&hash, &expires)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, ErrNotFound
	}
	return hash, expires, err
}

// ConsumePickupOTPAttempt atomically increments the pickup code's failure counter and reports whether
// another guess is allowed. Shares maxOTPAttempts with the customer handover OTP.
func (r *Repo) ConsumePickupOTPAttempt(ctx context.Context, riderID, stopID string) (bool, error) {
	if err := r.ready(); err != nil {
		return false, err
	}
	var attempts int
	err := r.pool.QueryRow(ctx, `
		update delivery.delivery_stops s
		   set pickup_otp_attempts = s.pickup_otp_attempts + 1
		  from delivery.delivery_orders o
		 where s.stop_id=$1 and o.order_id=s.delivery_order_id
		   and o.rider_id=$2 and o.status='ACCEPTED'
		returning s.pickup_otp_attempts`, stopID, riderID).Scan(&attempts)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, ErrNotFound
	}
	if err != nil {
		return false, err
	}
	return attempts <= maxOTPAttempts, nil
}

// Cancellation modes reported by CancelForCustomerOrder.
const (
	// CancelModeCancelled means the job ended before the goods left the store.
	CancelModeCancelled = "CANCELLED"
	// CancelModeRTO means the goods are already with the rider and must go back to the store.
	CancelModeRTO = "RTO"
)

// CancelOutcome describes what a cancellation did to the delivery job. Found=false means there was
// no live job to touch (an order cancelled before dispatch, or a repeated cancellation).
type CancelOutcome struct {
	Found       bool
	OrderID     string
	RiderID     string
	RiderUserID string
	Store       string
	Mode        string
}

// CancelForCustomerOrder applies a customer/seller/admin cancellation to the order's live delivery
// job (0194). Before pickup the job is CANCELLED, open stops close as FAILED and the rider's capacity
// is released immediately; after pickup the job becomes RTO, open drops close as FAILED and the rider
// keeps the trip (and capacity) until they acknowledge the return at the store. Idempotent.
func (r *Repo) CancelForCustomerOrder(ctx context.Context, customerOrderID, reason string) (CancelOutcome, error) {
	if err := r.ready(); err != nil {
		return CancelOutcome{}, err
	}
	reason = strings.TrimSpace(reason)
	if reason == "" {
		reason = "order cancelled"
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return CancelOutcome{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var out CancelOutcome
	var status string
	err = tx.QueryRow(ctx, `
		select o.order_id, o.rider_id, o.status::text,
		       coalesce(b.user_id, ''),
		       coalesce((select s.label from delivery.delivery_stops s
		                  where s.delivery_order_id = o.order_id and s.stop_type='PICKUP'), '')
		  from delivery.delivery_orders o
		  left join delivery.delivery_boys b on b.rider_id = o.rider_id
		 where o.customer_order_id=$1 and o.status in ('ASSIGNED','ACCEPTED')
		 order by o.created_at desc
		 limit 1
		   for update of o`, customerOrderID).
		Scan(&out.OrderID, &out.RiderID, &status, &out.RiderUserID, &out.Store)
	if errors.Is(err, pgx.ErrNoRows) {
		return CancelOutcome{}, nil
	}
	if err != nil {
		return CancelOutcome{}, err
	}
	out.Found = true
	out.Mode = CancelModeCancelled

	if status == OrderAccepted {
		var pickup string
		err = tx.QueryRow(ctx, `
			select status::text from delivery.delivery_stops
			 where delivery_order_id=$1 and stop_type='PICKUP'`, out.OrderID).Scan(&pickup)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return CancelOutcome{}, err
		}
		if pickup == StopPickedUp {
			out.Mode = CancelModeRTO
		}
	}

	if out.Mode == CancelModeRTO {
		if _, err = tx.Exec(ctx, `
			update delivery.delivery_orders
			   set status='RTO', rto_at=now(), rto_reason=$2, updated_at=now()
			 where order_id=$1`, out.OrderID, reason); err != nil {
			return CancelOutcome{}, err
		}
		if _, err = tx.Exec(ctx, `
			update delivery.delivery_stops
			   set status='FAILED', failure_reason='order cancelled — return items to the store',
			       completed_at=coalesce(completed_at, now())
			 where delivery_order_id=$1 and stop_type='DROP' and status not in ('DELIVERED','FAILED')`,
			out.OrderID); err != nil {
			return CancelOutcome{}, err
		}
	} else {
		if _, err = tx.Exec(ctx, `
			update delivery.delivery_orders
			   set status='CANCELLED', completed_at=coalesce(completed_at, now()), updated_at=now()
			 where order_id=$1`, out.OrderID); err != nil {
			return CancelOutcome{}, err
		}
		if _, err = tx.Exec(ctx, `
			update delivery.delivery_stops
			   set status='FAILED', failure_reason=$2, completed_at=coalesce(completed_at, now())
			 where delivery_order_id=$1 and status not in ('DELIVERED','FAILED')`,
			out.OrderID, reason); err != nil {
			return CancelOutcome{}, err
		}
		if status == OrderAccepted {
			if _, err = tx.Exec(ctx, `
				update delivery.delivery_boys
				   set current_load = greatest(current_load - 1, 0), updated_at=now()
				 where rider_id=$1`, out.RiderID); err != nil {
				return CancelOutcome{}, err
			}
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return CancelOutcome{}, err
	}
	return out, nil
}

// InitiateRTO turns a live trip into a return-to-origin leg when the customer cannot be reached at
// the door. The job moves to RTO (so the rider keeps it in the active list and still holds capacity
// until the parcel is back at the store), open drops close as FAILED with the reason, and
// checkout.orders closes as CANCELLED in the same transaction so the shopper stops tracking a
// delivery that will not arrive. Idempotent: a job already in RTO is returned unchanged. No COD is
// credited — the cash was never collected.
func (r *Repo) InitiateRTO(ctx context.Context, riderID, orderID, reason string) (Order, error) {
	if err := r.ready(); err != nil {
		return Order{}, err
	}
	reason = normalizeRTOReason(reason)
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Order{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var status, pickup string
	err = tx.QueryRow(ctx, `
		select o.status::text,
		       coalesce((select s.status::text from delivery.delivery_stops s
		                  where s.delivery_order_id = o.order_id and s.stop_type='PICKUP'), '')
		  from delivery.delivery_orders o
		 where o.order_id=$1 and o.rider_id=$2
		   for update of o`, orderID, riderID).Scan(&status, &pickup)
	if errors.Is(err, pgx.ErrNoRows) {
		return Order{}, ErrNotFound
	}
	if err != nil {
		return Order{}, err
	}
	if status != OrderRTO {
		if status != OrderAccepted {
			return Order{}, fmt.Errorf("%w: only an accepted trip can be returned to the store", ErrConflict)
		}
		if pickup != StopPickedUp {
			return Order{}, fmt.Errorf("%w: the package has not been picked up yet", ErrConflict)
		}
		var delivered int
		if err := tx.QueryRow(ctx, `
			select count(*) from delivery.delivery_stops
			 where delivery_order_id=$1 and stop_type='DROP' and status='DELIVERED'`, orderID).Scan(&delivered); err != nil {
			return Order{}, err
		}
		if delivered > 0 {
			return Order{}, fmt.Errorf("%w: the drop was already delivered", ErrConflict)
		}
		if _, err = tx.Exec(ctx, `
			update delivery.delivery_orders
			   set status='RTO', rto_at=coalesce(rto_at, now()),
			       rto_reason=coalesce(nullif(rto_reason,''), $2), updated_at=now()
			 where order_id=$1`, orderID, reason); err != nil {
			return Order{}, err
		}
		if _, err = tx.Exec(ctx, `
			update delivery.delivery_stops
			   set status='FAILED', failure_reason=$2, completed_at=coalesce(completed_at, now())
			 where delivery_order_id=$1 and stop_type='DROP' and status not in ('DELIVERED','FAILED')`,
			orderID, reason); err != nil {
			return Order{}, err
		}
		if err := syncCheckoutLifecycle(ctx, tx, orderID, "Cancelled", "Processing", "NEW", "ACCEPTED",
			"PACKED", "Shipped", "OUT_FOR_DELIVERY"); err != nil {
			return Order{}, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Order{}, err
	}
	return r.Route(ctx, riderID, orderID)
}

// CompleteRTO closes an RTO job once the rider has handed the parcel back at the store: the job moves
// to CANCELLED, any still-open stop closes, and the rider's capacity is released.
func (r *Repo) CompleteRTO(ctx context.Context, riderID, orderID string) (Order, error) {
	if err := r.ready(); err != nil {
		return Order{}, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Order{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var status string
	err = tx.QueryRow(ctx, `
		select status::text from delivery.delivery_orders
		 where order_id=$1 and rider_id=$2
		   for update`, orderID, riderID).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return Order{}, ErrNotFound
	}
	if err != nil {
		return Order{}, err
	}
	if status != OrderRTO {
		return Order{}, fmt.Errorf("%w: this job is not awaiting a return to store", ErrConflict)
	}
	if _, err = tx.Exec(ctx, `
		update delivery.delivery_orders
		   set status='CANCELLED', completed_at=coalesce(completed_at, now()), updated_at=now()
		 where order_id=$1`, orderID); err != nil {
		return Order{}, err
	}
	if _, err = tx.Exec(ctx, `
		update delivery.delivery_stops
		   set status='FAILED', failure_reason=coalesce(nullif(failure_reason,''), 'returned to store'),
		       completed_at=coalesce(completed_at, now())
		 where delivery_order_id=$1 and status not in ('DELIVERED','FAILED')`, orderID); err != nil {
		return Order{}, err
	}
	if _, err = tx.Exec(ctx, `
		update delivery.delivery_boys
		   set current_load = greatest(current_load - 1, 0), updated_at=now()
		 where rider_id=$1`, riderID); err != nil {
		return Order{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Order{}, err
	}
	return r.Route(ctx, riderID, orderID)
}

// Rate inserts the post-delivery rating and refreshes the rider aggregate.
func (r *Repo) Rate(ctx context.Context, orderID, riderID, customerID string, rating int, comment string) error {
	if err := r.ready(); err != nil {
		return err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `
		insert into delivery.delivery_ratings
		  (rating_id, delivery_order_id, rider_id, customer_id, rating, comment)
		values ($1,$2,$3,$4,$5,$6)
		on conflict (delivery_order_id) do nothing`,
		"rating-"+shortID(), orderID, riderID, customerID, rating, comment); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		update delivery.delivery_boys b
		   set rating = coalesce((select round(avg(rating)::numeric, 2)::real
		                            from delivery.delivery_ratings where rider_id=b.rider_id), 0),
		       updated_at = now()
		 where b.rider_id = $1`, riderID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func lastDropSequence(stops []Stop) int {
	last := 0
	for _, s := range stops {
		if strings.EqualFold(s.StopType, "DROP") && s.Sequence > last {
			last = s.Sequence
		}
	}
	return last
}

func nullString(s string) any {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return s
}

// ZoneDispatchFilter is the live-zone gate for candidate rider selection: a rider whose
// assigned hub_zone names a known delivery.zones row is dispatchable only when that zone is
// LIVE or SOFT_LAUNCH. A rider with no hub_zone, or a free-text hub_zone that names no zone
// row, stays in the legacy pool (no zone exists to gate them).
type ZoneDispatchFilter struct {
	live  map[string]bool
	known map[string]bool
}

// Allows reports whether a rider's hub_zone may be dispatched to: false only when hubZone
// names a known zone whose status is DRAFT, PAUSED or ARCHIVED.
func (f ZoneDispatchFilter) Allows(hubZone string) bool {
	key := strings.ToLower(strings.TrimSpace(hubZone))
	if key == "" {
		return true
	}
	if f.live[key] {
		return true
	}
	if f.known[key] {
		return false
	}
	return true
}

func zoneKey(m map[string]bool, id string) {
	key := strings.ToLower(strings.TrimSpace(id))
	if key != "" {
		m[key] = true
	}
}

// DispatchZoneFilter loads every delivery.zones row in the scope (zone code, zone id, zone
// name and district code all match a rider's hub_zone, mirroring ZoneCells). DRAFT, PAUSED
// and ARCHIVED zones are known but not live, so a rider assigned to one is not offered work.
func (r *Repo) DispatchZoneFilter(ctx context.Context, stateCode string) (ZoneDispatchFilter, error) {
	f := ZoneDispatchFilter{live: map[string]bool{}, known: map[string]bool{}}
	if r.pool == nil {
		return f, fmt.Errorf("delivery: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select z.zone_code, coalesce(z.zone_id, ''), z.zone_name, z.district_code, z.status
		  from delivery.zones z
		 where ($1 = '' or upper(z.state_code::text) = upper($1))`, strings.TrimSpace(stateCode))
	if err != nil {
		return f, err
	}
	defer rows.Close()
	for rows.Next() {
		var code, zoneID, name, districtCode, status string
		if err := rows.Scan(&code, &zoneID, &name, &districtCode, &status); err != nil {
			return f, err
		}
		keys := []string{code, zoneID, name, districtCode}
		for _, key := range keys {
			zoneKey(f.known, key)
			if status == "LIVE" || status == "SOFT_LAUNCH" {
				zoneKey(f.live, key)
			}
		}
	}
	return f, rows.Err()
}

// AwaitingDispatchOrder is one (PACKED customer order, vendor store) pair that has no live
// delivery job yet. It is the retry sweeper's input: the order was already accepted and packed,
// but auto-dispatch failed or ran before a rider was available.
type AwaitingDispatchOrder struct {
	OrderID       string
	UserID        string
	StoreID       string
	StoreName     string
	StoreAddress  string
	StateCode     string
	StoreLat      float64
	StoreLng      float64
	DropLat       float64
	DropLng       float64
	CustomerName  string
	CustomerPhone string
	CustomerAddr  string
	PaymentMethod string
	Attempts      int
}

// AwaitingDispatch lists PACKED, paid, DELIVERY orders older than minAge whose store has no live
// delivery job. It is scoped per (customer_order_id, store_id) because 0221 splits a multi-seller
// order into one job per store. Attempts is the highest dispatch_attempts across that store's
// historical jobs, so an exhausted chain is skipped rather than re-dispatched.
//
// PaymentMethod reads checkout.orders.payment_mode (0221: UPI / COD_CASH / COD_UPI — checkout
// orders carry no payment_method column) and normalises it to the checkout method vocabulary
// (UPI / COD) the retry handler's handover-OTP check compares against.
func (r *Repo) AwaitingDispatch(ctx context.Context, minAge time.Duration, limit int) ([]AwaitingDispatchOrder, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("delivery: database not configured")
	}
	if minAge <= 0 {
		minAge = 60 * time.Second
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := r.pool.Query(ctx, `
		select o.order_id, coalesce(o.user_id,''), st.id, coalesce(st.name,''),
		       coalesce(st.address,''), coalesce(st.state_code::text,''),
		       st.latitude, st.longitude, o.delivery_latitude, o.delivery_longitude,
		       coalesce(a.name,''), coalesce(a.phone,''), coalesce(a.address,''),
		       case when o.payment_mode like 'COD%' then 'COD' else upper(o.payment_mode) end,
		       coalesce((select max(d.dispatch_attempts)
		                   from delivery.delivery_orders d
		                  where d.customer_order_id = o.order_id and d.store_id = st.id), 0)
		  from checkout.orders o
		  join directory.stores st on st.id = any(o.vendor_store_ids)
		  left join checkout.addresses a on a.address_id = o.address_id
		 where o.status = 'PACKED'
		   and (o.fulfillment is null or o.fulfillment = 'DELIVERY')
		   and o.payment_status = 'PAID'
		   and coalesce(o.accepted_at, o.status_date, o.placed_at) <= now() - $1::interval
		   and (o.dispatch_after_at is null or o.dispatch_after_at <= now())
		   and o.delivery_latitude is not null and o.delivery_longitude is not null
		   and st.latitude is not null and st.longitude is not null
		   and not exists (
		     select 1 from delivery.delivery_orders d
		      where d.customer_order_id = o.order_id
		        and d.store_id = st.id
		        and d.status not in ('REJECTED', 'CANCELLED', 'RTO'))
		 order by o.placed_at
		 limit $2`, minAge, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]AwaitingDispatchOrder, 0, limit)
	for rows.Next() {
		var o AwaitingDispatchOrder
		if err := rows.Scan(&o.OrderID, &o.UserID, &o.StoreID, &o.StoreName,
			&o.StoreAddress, &o.StateCode, &o.StoreLat, &o.StoreLng,
			&o.DropLat, &o.DropLng, &o.CustomerName, &o.CustomerPhone, &o.CustomerAddr,
			&o.PaymentMethod, &o.Attempts); err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// ZoneByCell returns the active delivery zone that owns cell — the exact match
// GET /delivery/geo/resolve-zone answers with — joined with its district and state names.
// The lookup is an equality on delivery.zone_h3_cells.h3_cell (the PRIMARY KEY of 0246), so
// it is one index probe and one cell belongs to exactly one zone; the zone's cell set is
// aggregated from that same table, never from the 0245 array copy or a district row. Only a
// LIVE or SOFT_LAUNCH zone of an active, non-deleted district resolves. It never calls a
// geocoding API (₹0).
func (r *Repo) ZoneByCell(ctx context.Context, cell string) (Zone, bool, error) {
	if r.pool == nil {
		return Zone{}, false, fmt.Errorf("delivery: database not configured")
	}
	var z Zone
	err := r.pool.QueryRow(ctx, `
		select z.zone_code, z.zone_name, z.district_code, dm.district_name,
		       z.state_code::text, coalesce(s.name, ''),
		       coalesce((select array_agg(hc.h3_cell order by hc.h3_cell)
		                   from delivery.zone_h3_cells hc
		                  where hc.zone_id = z.zone_id), '{}'::text[]),
		       dm.latitude, dm.longitude, z.status
		  from delivery.zone_h3_cells c
		  join delivery.zones z on z.zone_id = c.zone_id
		  join admins.district_master dm on dm.district_code = z.district_code
		  left join admins.states s on s.state_code = z.state_code
		 where z.status in ('LIVE', 'SOFT_LAUNCH')
		   and dm.is_active
		   and dm.deleted_at is null
		   and c.h3_cell = $1
		 order by z.zone_code
		 limit 1`, strings.TrimSpace(cell)).
		Scan(&z.ZoneCode, &z.ZoneName, &z.DistrictCode, &z.DistrictName, &z.StateCode, &z.StateName,
			&z.H3Cells, &z.Latitude, &z.Longitude, &z.Status)
	if errors.Is(err, pgx.ErrNoRows) {
		return Zone{}, false, nil
	}
	if err != nil {
		return Zone{}, false, err
	}
	return z, true, nil
}

// NearestZoneCandidates loads the LIVE / SOFT_LAUNCH zones of active, non-deleted districts
// closest to a fix by their parent district centroid (admins.district_master, 0133): a cheap
// SQL pre-filter before the resolver re-ranks by the real H3 cell centres in Go. A fix outside
// every polygon answers from these rows, so the rider never types a zone.
func (r *Repo) NearestZoneCandidates(ctx context.Context, lat, lng float64, limit int) ([]Zone, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("delivery: database not configured")
	}
	if limit <= 0 || limit > 200 {
		limit = zoneCandidateLimit
	}
	rows, err := r.pool.Query(ctx, `
		select z.zone_code, z.zone_name, z.district_code, dm.district_name,
		       z.state_code::text, coalesce(s.name, ''), z.h3_cells, dm.latitude, dm.longitude,
		       z.status
		  from delivery.zones z
		  join admins.district_master dm on dm.district_code = z.district_code
		  left join admins.states s on s.state_code = z.state_code
		 where z.status in ('LIVE', 'SOFT_LAUNCH')
		   and dm.is_active
		   and dm.deleted_at is null
		 order by case
		   when dm.latitude is null or dm.longitude is null then 1e9
		   else 2 * 6371.0088 * asin(least(1::float8, sqrt(
		     power(sin(radians(dm.latitude - $1) / 2), 2) +
		     cos(radians($1)) * cos(radians(dm.latitude)) *
		     power(sin(radians(dm.longitude - $2) / 2), 2))))
		 end
		 limit $3`, lat, lng, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Zone, 0, limit)
	for rows.Next() {
		var z Zone
		if err := rows.Scan(&z.ZoneCode, &z.ZoneName, &z.DistrictCode, &z.DistrictName,
			&z.StateCode, &z.StateName, &z.H3Cells, &z.Latitude, &z.Longitude, &z.Status); err != nil {
			return nil, err
		}
		out = append(out, z)
	}
	return out, rows.Err()
}

// ZoneActive reports whether zoneCode is an active delivery zone inside stateCode: a LIVE or
// SOFT_LAUNCH delivery.zones row of an active, non-deleted district. It is the strict check
// POST /delivery/register and PUT /delivery/me apply, so a rider can never persist a zone
// code the database does not know or that is DRAFT / PAUSED / ARCHIVED.
func (r *Repo) ZoneActive(ctx context.Context, stateCode, zoneCode string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("delivery: database not configured")
	}
	var exists bool
	err := r.pool.QueryRow(ctx, `
		select exists (
			select 1 from delivery.zones z
			  join admins.district_master dm on dm.district_code = z.district_code
			 where z.zone_code = $1
			   and upper(z.state_code::text) = upper($2)
			   and z.status in ('LIVE', 'SOFT_LAUNCH')
			   and dm.is_active
			   and dm.deleted_at is null)`,
		strings.TrimSpace(zoneCode), strings.TrimSpace(stateCode)).Scan(&exists)
	return exists, err
}

// ZoneName returns the display name of the active zone a rider's hub_zone names, so an admin
// alert can say which zone an application came from instead of echoing a raw code. An unknown
// zone answers an empty name (the caller falls back to the code it already has).
func (r *Repo) ZoneName(ctx context.Context, stateCode, zoneCode string) (string, error) {
	if r.pool == nil {
		return "", fmt.Errorf("delivery: database not configured")
	}
	var name string
	err := r.pool.QueryRow(ctx, `
		select zone_name from delivery.zones
		 where is_active
		   and ($1 = '' or upper(state_code::text) = upper($1))
		   and (lower(zone_code) = lower($2) or lower(coalesce(zone_id,'')) = lower($2))
		 order by zone_code
		 limit 1`, strings.TrimSpace(stateCode), strings.TrimSpace(zoneCode)).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(name), nil
}

// ZoneCells resolves the LIVE / SOFT_LAUNCH delivery zone that owns the rider's hub_zone and
// returns its status and H3 cells from delivery.zone_h3_cells — the single source of truth for
// a zone boundary, never the 0245 array copy and never admins.district_master.h3_cells (the
// legal district table, which no boundary edit updates). The zone must belong to an active,
// non-deleted district. A zone that is not live (or no matching zone) returns no row, so the
// caller can look the row up with ZoneRowStatus. Never a fabricated polygon.
func (r *Repo) ZoneCells(ctx context.Context, stateCode, hubZone string) (zoneCode, status string, cells []string, err error) {
	if r.pool == nil {
		return "", "", nil, fmt.Errorf("delivery: database not configured")
	}
	hub := strings.TrimSpace(hubZone)
	if hub == "" {
		return "", "", nil, nil
	}
	err = r.pool.QueryRow(ctx, `
		select z.zone_code, z.status,
		       coalesce((select array_agg(hc.h3_cell order by hc.h3_cell)
		                   from delivery.zone_h3_cells hc
		                  where hc.zone_id = z.zone_id), '{}'::text[])
		  from delivery.zones z
		  join admins.district_master dm on dm.district_code = z.district_code
		 where z.status in ('LIVE', 'SOFT_LAUNCH')
		   and dm.is_active
		   and dm.deleted_at is null
		   and ($1 = '' or upper(z.state_code::text) = upper($1))
		   and (lower(z.zone_code) = lower($2)
		        or lower(coalesce(z.zone_id, '')) = lower($2)
		        or lower(z.zone_name) = lower($2)
		        or lower(z.district_code) = lower($2))
		 order by z.zone_code
		 limit 1`, strings.TrimSpace(stateCode), hub).Scan(&zoneCode, &status, &cells)
	if errors.Is(err, pgx.ErrNoRows) {
		return hub, "", nil, nil
	}
	if err != nil {
		return "", "", nil, err
	}
	return zoneCode, status, cells, nil
}

// ZoneRowStatus looks up the rider's assigned zone row whatever its lifecycle status, so the
// rider map can report DRAFT / PAUSED / ARCHIVED honestly instead of resolving it as a border.
// A LIVE / SOFT_LAUNCH match wins over a non-live row with the same hub_zone text.
func (r *Repo) ZoneRowStatus(ctx context.Context, stateCode, hubZone string) (zoneCode, status string, ok bool, err error) {
	if r.pool == nil {
		return "", "", false, fmt.Errorf("delivery: database not configured")
	}
	hub := strings.TrimSpace(hubZone)
	if hub == "" {
		return "", "", false, nil
	}
	err = r.pool.QueryRow(ctx, `
		select z.zone_code, z.status
		  from delivery.zones z
		 where ($1 = '' or upper(z.state_code::text) = upper($1))
		   and (lower(z.zone_code) = lower($2)
		        or lower(coalesce(z.zone_id, '')) = lower($2)
		        or lower(z.zone_name) = lower($2)
		        or lower(z.district_code) = lower($2))
		 order by case when z.status in ('LIVE', 'SOFT_LAUNCH') then 0 else 1 end, z.zone_code
		 limit 1`, strings.TrimSpace(stateCode), hub).Scan(&zoneCode, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", false, nil
	}
	if err != nil {
		return "", "", false, err
	}
	return zoneCode, status, true, nil
}

// HeartbeatLocation returns the optional low-frequency mirror coordinates.
func (r *Repo) HeartbeatLocation(ctx context.Context, riderID string) (float64, float64, string, bool) {
	if r.pool == nil {
		return 0, 0, "", false
	}
	var lat, lng float64
	var seen time.Time
	err := r.pool.QueryRow(ctx,
		`select latitude, longitude, last_seen from delivery.rider_heartbeats where rider_id=$1`, riderID).
		Scan(&lat, &lng, &seen)
	if err != nil {
		return 0, 0, "", false
	}
	return lat, lng, seen.UTC().Format(time.RFC3339), true
}

// OrderForRating returns the assigned rider, the checkout order id and the delivery status for a
// completed job. The handler uses it to enforce customer ownership before inserting a rating.
func (r *Repo) OrderForRating(ctx context.Context, orderID string) (riderID, customerOrderID, status string, err error) {
	if r.pool == nil {
		return "", "", "", fmt.Errorf("delivery: database not configured")
	}
	err = r.pool.QueryRow(ctx,
		`select rider_id, customer_order_id, status::text
		   from delivery.delivery_orders where order_id=$1`, orderID).
		Scan(&riderID, &customerOrderID, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", "", ErrNotFound
	}
	return riderID, customerOrderID, status, err
}
