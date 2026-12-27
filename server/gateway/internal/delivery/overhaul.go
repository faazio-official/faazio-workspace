package delivery

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

var istZone = time.FixedZone("IST", 5*3600+1800)

func applyRiderControls(x *Rider, now time.Time, blockedUntil, restrictedUntil *time.Time) {
	if blockedUntil != nil && blockedUntil.After(now) {
		x.OrderBlocked = true
		x.OrderBlockedUntil = blockedUntil.UTC().Format(time.RFC3339)
	} else if blockedUntil != nil {
		x.OrderBlockedUntil = blockedUntil.UTC().Format(time.RFC3339)
	}
	if restrictedUntil != nil && restrictedUntil.After(now) {
		x.IncentiveRestricted = true
		x.IncentiveRestrictedUntil = restrictedUntil.UTC().Format(time.RFC3339)
	} else if restrictedUntil != nil {
		x.IncentiveRestrictedUntil = restrictedUntil.UTC().Format(time.RFC3339)
	}
}

func clampHealth(v int) int {
	if v < 0 {
		return 0
	}
	if v > 100 {
		return 100
	}
	return v
}

// assessBlackmark is the single penalty rule: reason -> health delta, a 24h order block for
// FACE_MISMATCH or a severe penalty (health <= SevereHealthThreshold or delta >= 25), and a 7-day
// incentive restriction on severe events.
func assessBlackmark(health int, reason string, now time.Time) (newHealth, delta int, blockUntil, restrictUntil *time.Time, severe bool) {
	delta = DefaultBlackmarkPenalty[reason]
	if delta <= 0 {
		delta = DefaultBlackmarkPenalty[BlackmarkAdmin]
	}
	newHealth = clampHealth(health - delta)
	severe = newHealth <= SevereHealthThreshold || delta >= 25
	if reason == BlackmarkFaceMismatch || severe {
		t := now.Add(FaceMismatchBlockHours * time.Hour)
		blockUntil = &t
	}
	if severe {
		t := now.Add(IncentiveRestrictionDays * 24 * time.Hour)
		restrictUntil = &t
	}
	return newHealth, delta, blockUntil, restrictUntil, severe
}

// nextRejectState advances the daily rejection counter for the Asia/Kolkata calendar day and
// blocks new offers until the next IST midnight once DailyRejectBlockLimit is reached.
func nextRejectState(today, storedDate time.Time, count int, now time.Time) (newCount int, newDate time.Time, blockUntil *time.Time) {
	day := today.In(istZone)
	day = time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, istZone)
	if storedDate.In(istZone).Format("2006-01-02") != day.Format("2006-01-02") {
		count = 0
	}
	newCount = count + 1
	newDate = day
	if newCount >= DailyRejectBlockLimit {
		next := day.AddDate(0, 0, 1)
		blockUntil = &next
	}
	return newCount, newDate, blockUntil
}

// incentiveWindow returns the period bounds for a metric in IST. DAILY_ORDERS is the IST day,
// WEEKLY_ORDERS is Monday 00:00 IST to the following Monday, REFERRALS uses the epoch week.
func incentiveWindow(metric string, now time.Time) (start, end time.Time) {
	local := now.In(istZone)
	day := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, istZone)
	switch metric {
	case "WEEKLY_ORDERS":
		offset := (int(day.Weekday()) + 6) % 7
		s := day.AddDate(0, 0, -offset)
		return s, s.AddDate(0, 0, 7)
	default:
		return day, day.AddDate(0, 0, 1)
	}
}

// ---------------------------------------------------------------- models

type Blackmark struct {
	BlackmarkID string `json:"blackmarkId"`
	RiderID     string `json:"riderId"`
	OrderID     string `json:"orderId,omitempty"`
	Reason      string `json:"reason"`
	Note        string `json:"note,omitempty"`
	HealthDelta int    `json:"healthDelta"`
	CreatedBy   string `json:"createdBy,omitempty"`
	CreatedAt   string `json:"createdAt"`
	RevokedAt   string `json:"revokedAt,omitempty"`
	RevokedBy   string `json:"revokedBy,omitempty"`
	RevokeNote  string `json:"revokeNote,omitempty"`
}

type BlackmarkInput struct {
	RiderID string
	OrderID string
	Reason  string
	Note    string
	ActorID string
}

type IncentiveRule struct {
	RuleID     string `json:"ruleId"`
	Title      string `json:"title"`
	Metric     string `json:"metric"`
	Threshold  int    `json:"threshold"`
	BonusPaisa int    `json:"bonusPaisa"`
	Active     bool   `json:"active"`
	ZoneID     string `json:"zoneId,omitempty"`
	ValidFrom  string `json:"validFrom"`
	ValidTo    string `json:"validTo,omitempty"`
	CreatedBy  string `json:"createdBy,omitempty"`
	CreatedAt  string `json:"createdAt"`
	UpdatedAt  string `json:"updatedAt"`
}

type IncentiveRuleRequest struct {
	Title      string  `json:"title"`
	Metric     string  `json:"metric"`
	Threshold  int     `json:"threshold"`
	BonusPaisa int     `json:"bonusPaisa"`
	Active     *bool   `json:"active"`
	ZoneID     string  `json:"zoneId"`
	ValidFrom  string  `json:"validFrom"`
	ValidTo    *string `json:"validTo"`
}

type IncentiveProgress struct {
	RuleID     string `json:"ruleId"`
	Title      string `json:"title"`
	Metric     string `json:"metric"`
	Threshold  int    `json:"threshold"`
	BonusPaisa int    `json:"bonusPaisa"`
	Current    int    `json:"current"`
	Achieved   bool   `json:"achieved"`
	Accrued    bool   `json:"accrued"`
	Status     string `json:"status,omitempty"`
	ValidTo    string `json:"validTo,omitempty"`
}

type IncentiveAward struct {
	IncentiveID string `json:"incentiveId"`
	RuleID      string `json:"ruleId"`
	Title       string `json:"title"`
	AmountPaisa int    `json:"amountPaisa"`
	Status      string `json:"status"`
	PeriodStart string `json:"periodStart"`
	CreatedAt   string `json:"createdAt"`
	PaidAt      string `json:"paidAt,omitempty"`
}

type faceLogMeta struct {
	Hash         string
	SelfieKey    string
	NonceHash    string
	ModelVersion string
}

type RiderIncentiveStatus struct {
	Restricted      bool                `json:"restricted"`
	RestrictedUntil string              `json:"restrictedUntil,omitempty"`
	Rules           []IncentiveProgress `json:"rules"`
	AccruedPaisa    int                 `json:"accruedPaisa"`
	History         []IncentiveAward    `json:"history"`
}

type RiderReferral struct {
	ReferralID      string `json:"referralId"`
	ReferrerRiderID string `json:"referrerRiderId"`
	ReferredRiderID string `json:"referredRiderId"`
	Code            string `json:"code"`
	Status          string `json:"status"`
	QualifiedAt     string `json:"qualifiedAt,omitempty"`
	RewardPaisa     int    `json:"rewardPaisa"`
	CreatedAt       string `json:"createdAt"`
}

// ---------------------------------------------------------------- repo

func (r *Repo) SetRiderUPIQR(ctx context.Context, riderID, url, assetID string) (Rider, error) {
	if err := r.ready(); err != nil {
		return Rider{}, err
	}
	tag, err := r.pool.Exec(ctx, `
		update delivery.delivery_boys
		   set upi_qr_url=$2, upi_qr_asset_id=$3, updated_at=now()
		 where rider_id=$1`, riderID, url, assetID)
	if err != nil {
		return Rider{}, err
	}
	if tag.RowsAffected() == 0 {
		return Rider{}, ErrNotFound
	}
	return r.riderByID(ctx, r.pool, riderID)
}

// EnsureReferralCode returns the rider's stable referral code, generating a unique one on first use.
func (r *Repo) EnsureReferralCode(ctx context.Context, riderID string) (string, error) {
	if err := r.ready(); err != nil {
		return "", err
	}
	var code string
	err := r.pool.QueryRow(ctx, `select coalesce(referral_code,'') from delivery.delivery_boys where rider_id=$1`, riderID).Scan(&code)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	if code != "" {
		return code, nil
	}
	for attempt := 0; attempt < 5; attempt++ {
		candidate := "FAZ" + strings.ToUpper(shortID()[:6])
		tag, err := r.pool.Exec(ctx, `
			update delivery.delivery_boys set referral_code=$2
			 where rider_id=$1 and referral_code is null`, riderID, candidate)
		if err != nil {
			if strings.Contains(strings.ToLower(err.Error()), "duplicate") || strings.Contains(err.Error(), "23505") {
				continue
			}
			return "", err
		}
		if tag.RowsAffected() == 1 {
			return candidate, nil
		}
		// Another concurrent request set the code; read it.
		if err := r.pool.QueryRow(ctx, `select coalesce(referral_code,'') from delivery.delivery_boys where rider_id=$1`, riderID).Scan(&code); err != nil {
			return "", err
		}
		if code != "" {
			return code, nil
		}
	}
	return "", errors.New("delivery: could not allocate referral code")
}

func (r *Repo) ApplyReferral(ctx context.Context, referredRiderID, code string) (Rider, error) {
	if err := r.ready(); err != nil {
		return Rider{}, err
	}
	code = strings.ToUpper(strings.TrimSpace(code))
	if code == "" {
		return Rider{}, fmt.Errorf("%w: referral code required", ErrConflict)
	}
	var referrerID string
	err := r.pool.QueryRow(ctx, `
		select rider_id from delivery.delivery_boys
		 where referral_code=$1 and rider_id <> $2`, code, referredRiderID).Scan(&referrerID)
	if errors.Is(err, pgx.ErrNoRows) {
		return Rider{}, fmt.Errorf("%w: invalid referral code", ErrNotFound)
	}
	if err != nil {
		return Rider{}, err
	}
	var existing string
	err = r.pool.QueryRow(ctx, `select coalesce(referred_by_rider_id,'') from delivery.delivery_boys where rider_id=$1`, referredRiderID).Scan(&existing)
	if errors.Is(err, pgx.ErrNoRows) {
		return Rider{}, ErrNotFound
	}
	if err != nil {
		return Rider{}, err
	}
	if existing != "" {
		return Rider{}, fmt.Errorf("%w: a referral code is already applied", ErrConflict)
	}
	var completed int
	if err := r.pool.QueryRow(ctx, `select completed_orders from delivery.delivery_boys where rider_id=$1`, referredRiderID).Scan(&completed); err != nil {
		return Rider{}, err
	}
	if completed > 0 {
		return Rider{}, fmt.Errorf("%w: referrals can only be applied before the first delivery", ErrConflict)
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Rider{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	tag, err := tx.Exec(ctx, `
		update delivery.delivery_boys set referred_by_rider_id=$2, updated_at=now()
		 where rider_id=$1 and referred_by_rider_id is null`, referredRiderID, referrerID)
	if err != nil {
		return Rider{}, err
	}
	if tag.RowsAffected() == 0 {
		return Rider{}, fmt.Errorf("%w: a referral code is already applied", ErrConflict)
	}
	if _, err := tx.Exec(ctx, `
		insert into delivery.rider_referrals
		  (referral_id, referrer_rider_id, referred_rider_id, code, status)
		values ($1,$2,$3,$4,'PENDING')`,
		"ref-"+shortID(), referrerID, referredRiderID, code); err != nil {
		return Rider{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Rider{}, err
	}
	return r.riderByID(ctx, r.pool, referredRiderID)
}

// IncrementDailyReject records one rejection for the current IST day and applies the rejection-cap
// block. It returns the new count and block expiry (nil when under the cap).
func (r *Repo) IncrementDailyReject(ctx context.Context, riderID string) (int, *time.Time, error) {
	if err := r.ready(); err != nil {
		return 0, nil, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return 0, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var count int
	var stored *time.Time
	err = tx.QueryRow(ctx, `
		select daily_reject_count, daily_reject_date from delivery.delivery_boys
		 where rider_id=$1 for update`, riderID).Scan(&count, &stored)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil, ErrNotFound
	}
	if err != nil {
		return 0, nil, err
	}
	now := time.Now()
	var storedTime time.Time
	if stored != nil {
		storedTime = *stored
	}
	newCount, newDate, blockUntil := nextRejectState(now, storedTime, count, now)
	if _, err := tx.Exec(ctx, `
		update delivery.delivery_boys
		   set daily_reject_count=$2, daily_reject_date=$3,
		       order_blocked_until = case
		         when $4::timestamptz is not null and (order_blocked_until is null or order_blocked_until < $4)
		           then $4
		         else order_blocked_until end,
		       updated_at=now()
		 where rider_id=$1`, riderID, newCount, newDate.Format("2006-01-02"), blockUntil); err != nil {
		return 0, nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, nil, err
	}
	return newCount, blockUntil, nil
}

func validBlackmarkReason(reason string) bool {
	switch reason {
	case BlackmarkDelay, BlackmarkFaceMismatch, BlackmarkOverrideAbuse, BlackmarkAdmin:
		return true
	}
	return false
}

// ApplyBlackmarkTx inserts a blackmark and updates health/block/restriction atomically. All penalty
// rules live in assessBlackmark, so admin and automatic (face) blackmarks share one rule set.
func (r *Repo) ApplyBlackmark(ctx context.Context, in BlackmarkInput) (Blackmark, Rider, error) {
	if err := r.ready(); err != nil {
		return Blackmark{}, Rider{}, err
	}
	in.Reason = strings.ToUpper(strings.TrimSpace(in.Reason))
	if !validBlackmarkReason(in.Reason) {
		return Blackmark{}, Rider{}, fmt.Errorf("%w: unknown blackmark reason", ErrConflict)
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Blackmark{}, Rider{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var health int
	var blockedUntil, restrictedUntil *time.Time
	err = tx.QueryRow(ctx, `
		select health_score, order_blocked_until, incentive_restricted_until
		  from delivery.delivery_boys where rider_id=$1 for update`, in.RiderID).
		Scan(&health, &blockedUntil, &restrictedUntil)
	if errors.Is(err, pgx.ErrNoRows) {
		return Blackmark{}, Rider{}, ErrNotFound
	}
	if err != nil {
		return Blackmark{}, Rider{}, err
	}
	now := time.Now().UTC()
	newHealth, delta, newBlock, newRestrict, _ := assessBlackmark(health, in.Reason, now)
	if newBlock != nil && (blockedUntil == nil || newBlock.After(*blockedUntil)) {
		blockedUntil = newBlock
	}
	if newRestrict != nil && (restrictedUntil == nil || newRestrict.After(*restrictedUntil)) {
		restrictedUntil = newRestrict
	}
	bm := Blackmark{
		BlackmarkID: "bm-" + shortID(),
		RiderID:     in.RiderID,
		OrderID:     in.OrderID,
		Reason:      in.Reason,
		Note:        in.Note,
		HealthDelta: delta,
		CreatedBy:   in.ActorID,
		CreatedAt:   now.Format(time.RFC3339),
	}
	if _, err := tx.Exec(ctx, `
		insert into delivery.rider_blackmarks
		  (blackmark_id, rider_id, order_id, reason, note, health_delta, created_by)
		values ($1,$2,nullif($3,''),$4,$5,$6,$7)`,
		bm.BlackmarkID, bm.RiderID, bm.OrderID, bm.Reason, bm.Note, bm.HealthDelta, in.ActorID); err != nil {
		return Blackmark{}, Rider{}, err
	}
	if _, err := tx.Exec(ctx, `
		update delivery.delivery_boys
		   set health_score=$2, order_blocked_until=$3, incentive_restricted_until=$4, updated_at=now()
		 where rider_id=$1`, in.RiderID, newHealth, blockedUntil, restrictedUntil); err != nil {
		return Blackmark{}, Rider{}, err
	}
	if _, err := tx.Exec(ctx, `
		insert into delivery.rider_health_events (event_id, rider_id, delta, reason, ref_id, created_by)
		values ($1,$2,$3,$4,$5,$6)`,
		"he-"+shortID(), in.RiderID, -delta, in.Reason, bm.BlackmarkID, in.ActorID); err != nil {
		return Blackmark{}, Rider{}, err
	}
	if in.Reason == BlackmarkOverrideAbuse {
		settings, err := readPayoutSettings(ctx, tx)
		if err != nil {
			return Blackmark{}, Rider{}, err
		}
		settings = settings.withSlotDefaults()
		if _, err := tx.Exec(ctx, `
			insert into delivery.rider_penalties
			  (penalty_id, rider_id, blackmark_id, order_id, reason, paisa, created_by)
			values ($1,$2,$3,$4,$5,$6,$7)`,
			"pen-"+shortID(), in.RiderID, bm.BlackmarkID, bm.OrderID, in.Reason,
			settings.OverridePenaltyPaisa, in.ActorID); err != nil {
			return Blackmark{}, Rider{}, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Blackmark{}, Rider{}, err
	}
	rider, err := r.riderByID(ctx, r.pool, in.RiderID)
	return bm, rider, err
}

func (r *Repo) RevokeBlackmark(ctx context.Context, blackmarkID, actorID, note string) (Blackmark, Rider, error) {
	if err := r.ready(); err != nil {
		return Blackmark{}, Rider{}, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Blackmark{}, Rider{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var bm Blackmark
	var created time.Time
	var orderID, createdBy *string
	var revokedAt *time.Time
	err = tx.QueryRow(ctx, `
		select blackmark_id, rider_id, order_id, reason, note, health_delta, created_by, created_at, revoked_at
		  from delivery.rider_blackmarks where blackmark_id=$1 for update`, blackmarkID).
		Scan(&bm.BlackmarkID, &bm.RiderID, &orderID, &bm.Reason, &bm.Note, &bm.HealthDelta,
			&createdBy, &created, &revokedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Blackmark{}, Rider{}, ErrNotFound
	}
	if err != nil {
		return Blackmark{}, Rider{}, err
	}
	if revokedAt != nil {
		return Blackmark{}, Rider{}, fmt.Errorf("%w: blackmark already revoked", ErrConflict)
	}
	now := time.Now().UTC()
	if _, err := tx.Exec(ctx, `
		update delivery.rider_blackmarks
		   set revoked_at=$2, revoked_by=$3, revoke_note=$4
		 where blackmark_id=$1`, blackmarkID, now, actorID, note); err != nil {
		return Blackmark{}, Rider{}, err
	}
	var health int
	if err := tx.QueryRow(ctx, `select health_score from delivery.delivery_boys where rider_id=$1 for update`, bm.RiderID).Scan(&health); err != nil {
		return Blackmark{}, Rider{}, err
	}
	restored := clampHealth(health + bm.HealthDelta)
	if _, err := tx.Exec(ctx, `
		update delivery.delivery_boys
		   set health_score=$2,
		       incentive_restricted_until = case when $2 > $3 then null else incentive_restricted_until end,
		       updated_at=now()
		 where rider_id=$1`, bm.RiderID, restored, SevereHealthThreshold); err != nil {
		return Blackmark{}, Rider{}, err
	}
	if _, err := tx.Exec(ctx, `
		insert into delivery.rider_health_events (event_id, rider_id, delta, reason, ref_id, created_by)
		values ($1,$2,$3,'BLACKMARK_REVOKED',$4,$5)`,
		"he-"+shortID(), bm.RiderID, bm.HealthDelta, bm.BlackmarkID, actorID); err != nil {
		return Blackmark{}, Rider{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Blackmark{}, Rider{}, err
	}
	bm.RevokedAt = now.Format(time.RFC3339)
	bm.RevokedBy = actorID
	bm.RevokeNote = note
	rider, err := r.riderByID(ctx, r.pool, bm.RiderID)
	return bm, rider, err
}

func (r *Repo) ListBlackmarks(ctx context.Context, riderID string, limit int) ([]Blackmark, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	args := []any{}
	where := "1=1"
	if riderID != "" {
		args = append(args, riderID)
		where = "rider_id=$1"
	}
	rows, err := r.pool.Query(ctx, `
		select blackmark_id, rider_id, coalesce(order_id,''), reason, note, health_delta,
		       created_by, created_at, revoked_at, revoked_by, revoke_note
		  from delivery.rider_blackmarks
		 where `+where+`
		 order by created_at desc limit `+strconv.Itoa(limit), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Blackmark, 0)
	for rows.Next() {
		var bm Blackmark
		var created time.Time
		var revoked *time.Time
		if err := rows.Scan(&bm.BlackmarkID, &bm.RiderID, &bm.OrderID, &bm.Reason, &bm.Note,
			&bm.HealthDelta, &bm.CreatedBy, &created, &revoked, &bm.RevokedBy, &bm.RevokeNote); err != nil {
			return nil, err
		}
		bm.CreatedAt = created.UTC().Format(time.RFC3339)
		if revoked != nil {
			bm.RevokedAt = revoked.UTC().Format(time.RFC3339)
		}
		out = append(out, bm)
	}
	return out, rows.Err()
}

// SetRiderControls lets an admin set/clear the block, incentive restriction and zone head. Nil
// pointer fields mean "leave unchanged"; an empty string clears zone head.
func (r *Repo) SetRiderControls(ctx context.Context, riderID string, orderBlockedUntil, incentiveRestrictedUntil *time.Time, zoneHeadID *string) (Rider, error) {
	if err := r.ready(); err != nil {
		return Rider{}, err
	}
	var existing string
	err := r.pool.QueryRow(ctx, `select rider_id from delivery.delivery_boys where rider_id=$1`, riderID).Scan(&existing)
	if errors.Is(err, pgx.ErrNoRows) {
		return Rider{}, ErrNotFound
	}
	if err != nil {
		return Rider{}, err
	}
	if zoneHeadID != nil && *zoneHeadID != "" {
		if *zoneHeadID == riderID {
			return Rider{}, fmt.Errorf("%w: a rider cannot be their own zone head", ErrConflict)
		}
		var zh string
		err := r.pool.QueryRow(ctx, `select rider_id from delivery.delivery_boys where rider_id=$1`, *zoneHeadID).Scan(&zh)
		if errors.Is(err, pgx.ErrNoRows) {
			return Rider{}, fmt.Errorf("%w: zone head rider not found", ErrNotFound)
		}
		if err != nil {
			return Rider{}, err
		}
	}
	if _, err := r.pool.Exec(ctx, `
		update delivery.delivery_boys
		   set order_blocked_until = coalesce($2, order_blocked_until),
		       incentive_restricted_until = coalesce($3, incentive_restricted_until),
		       zone_head_id = case when $4::text is null then zone_head_id
		                           when $4 = '' then null else $4 end,
		       updated_at=now()
		 where rider_id=$1`, riderID, orderBlockedUntil, incentiveRestrictedUntil, zoneHeadID); err != nil {
		return Rider{}, err
	}
	return r.riderByID(ctx, r.pool, riderID)
}

// ---------------------------------------------------------------- incentives

func (r *Repo) ListIncentiveRules(ctx context.Context, onlyActive bool) ([]IncentiveRule, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	q := `select rule_id, title, metric, threshold, bonus_paisa, active, coalesce(zone_id,''), valid_from, valid_to,
	             created_by, created_at, updated_at
	        from delivery.incentive_rules
	       where archived_at is null`
	if onlyActive {
		q += ` and active and valid_from <= now() and (valid_to is null or valid_to > now())`
	}
	q += ` order by created_at desc limit 200`
	rows, err := r.pool.Query(ctx, q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]IncentiveRule, 0)
	for rows.Next() {
		var ru IncentiveRule
		var active bool
		var validFrom, created, updated time.Time
		var validTo *time.Time
		if err := rows.Scan(&ru.RuleID, &ru.Title, &ru.Metric, &ru.Threshold, &ru.BonusPaisa,
			&active, &ru.ZoneID, &validFrom, &validTo, &ru.CreatedBy, &created, &updated); err != nil {
			return nil, err
		}
		ru.Active = active
		ru.ValidFrom = validFrom.UTC().Format(time.RFC3339)
		if validTo != nil {
			ru.ValidTo = validTo.UTC().Format(time.RFC3339)
		}
		ru.CreatedAt = created.UTC().Format(time.RFC3339)
		ru.UpdatedAt = updated.UTC().Format(time.RFC3339)
		out = append(out, ru)
	}
	return out, rows.Err()
}

func validIncentiveMetric(metric string) bool {
	return metric == "DAILY_ORDERS" || metric == "WEEKLY_ORDERS" || metric == "REFERRALS"
}

func (r *Repo) CreateIncentiveRule(ctx context.Context, req IncentiveRuleRequest, actorID string) (IncentiveRule, error) {
	if err := r.ready(); err != nil {
		return IncentiveRule{}, err
	}
	req.Title = strings.TrimSpace(req.Title)
	req.Metric = strings.ToUpper(strings.TrimSpace(req.Metric))
	if req.Title == "" || !validIncentiveMetric(req.Metric) || req.Threshold <= 0 || req.BonusPaisa <= 0 {
		return IncentiveRule{}, fmt.Errorf("%w: invalid incentive rule", ErrConflict)
	}
	active := true
	if req.Active != nil {
		active = *req.Active
	}
	var validFrom time.Time
	if strings.TrimSpace(req.ValidFrom) != "" {
		t, err := time.Parse(time.RFC3339, req.ValidFrom)
		if err != nil {
			return IncentiveRule{}, fmt.Errorf("%w: validFrom must be RFC3339", ErrConflict)
		}
		validFrom = t
	} else {
		validFrom = time.Now().UTC()
	}
	var validTo *time.Time
	if req.ValidTo != nil && strings.TrimSpace(*req.ValidTo) != "" {
		t, err := time.Parse(time.RFC3339, *req.ValidTo)
		if err != nil {
			return IncentiveRule{}, fmt.Errorf("%w: validTo must be RFC3339", ErrConflict)
		}
		validTo = &t
	}
	id := "rule-" + shortID()
	var zoneParam any
	if z := strings.TrimSpace(req.ZoneID); z != "" {
		var exists bool
		if err := r.pool.QueryRow(ctx, `select exists(select 1 from delivery.zones where zone_id=$1)`, z).Scan(&exists); err != nil {
			return IncentiveRule{}, err
		}
		if !exists {
			return IncentiveRule{}, fmt.Errorf("%w: unknown zone %q", ErrConflict, z)
		}
		zoneParam = z
	}
	if _, err := r.pool.Exec(ctx, `
		insert into delivery.incentive_rules
		  (rule_id, title, metric, threshold, bonus_paisa, active, zone_id, valid_from, valid_to, created_by)
		values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
		id, req.Title, req.Metric, req.Threshold, req.BonusPaisa, active, zoneParam, validFrom, validTo, actorID); err != nil {
		return IncentiveRule{}, err
	}
	rules, err := r.ListIncentiveRules(ctx, false)
	if err != nil {
		return IncentiveRule{}, err
	}
	for _, ru := range rules {
		if ru.RuleID == id {
			return ru, nil
		}
	}
	return IncentiveRule{}, ErrNotFound
}

// GetIncentiveRule returns one live (non-archived) rule, or ErrNotFound.
func (r *Repo) GetIncentiveRule(ctx context.Context, ruleID string) (IncentiveRule, error) {
	if err := r.ready(); err != nil {
		return IncentiveRule{}, err
	}
	var ru IncentiveRule
	var active bool
	var validFrom, created, updated time.Time
	var validTo *time.Time
	err := r.pool.QueryRow(ctx, `select rule_id, title, metric, threshold, bonus_paisa, active, coalesce(zone_id,''),
	       valid_from, valid_to, created_by, created_at, updated_at
	  from delivery.incentive_rules where rule_id=$1 and archived_at is null`, ruleID).
		Scan(&ru.RuleID, &ru.Title, &ru.Metric, &ru.Threshold, &ru.BonusPaisa, &active, &ru.ZoneID,
			&validFrom, &validTo, &ru.CreatedBy, &created, &updated)
	if errors.Is(err, pgx.ErrNoRows) {
		return IncentiveRule{}, ErrNotFound
	}
	if err != nil {
		return IncentiveRule{}, err
	}
	ru.Active = active
	ru.ValidFrom = validFrom.UTC().Format(time.RFC3339)
	if validTo != nil {
		ru.ValidTo = validTo.UTC().Format(time.RFC3339)
	}
	ru.CreatedAt = created.UTC().Format(time.RFC3339)
	ru.UpdatedAt = updated.UTC().Format(time.RFC3339)
	return ru, nil
}

// ArchiveIncentiveRule soft-deletes a rule: it stops accruing and disappears from admin/rider
// reads, while delivery.rider_incentives rows that reference it stay intact.
func (r *Repo) ArchiveIncentiveRule(ctx context.Context, ruleID, actorID string) error {
	if err := r.ready(); err != nil {
		return err
	}
	tag, err := r.pool.Exec(ctx, `
		update delivery.incentive_rules
		   set active = false, status = 'ARCHIVED', archived_at = now(), archived_by = $2, updated_at = now()
		 where rule_id = $1 and archived_at is null`, ruleID, actorID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (r *Repo) UpdateIncentiveRule(ctx context.Context, ruleID string, req IncentiveRuleRequest) (IncentiveRule, error) {
	if err := r.ready(); err != nil {
		return IncentiveRule{}, err
	}
	req.Title = strings.TrimSpace(req.Title)
	req.Metric = strings.ToUpper(strings.TrimSpace(req.Metric))
	if req.Title == "" || !validIncentiveMetric(req.Metric) || req.Threshold <= 0 || req.BonusPaisa <= 0 {
		return IncentiveRule{}, fmt.Errorf("%w: invalid incentive rule", ErrConflict)
	}
	active := true
	if req.Active != nil {
		active = *req.Active
	}
	var validFromParam *time.Time
	if strings.TrimSpace(req.ValidFrom) != "" {
		t, err := time.Parse(time.RFC3339, strings.TrimSpace(req.ValidFrom))
		if err != nil {
			return IncentiveRule{}, fmt.Errorf("%w: validFrom must be RFC3339", ErrConflict)
		}
		validFromParam = &t
	}
	var validTo *time.Time
	if req.ValidTo != nil && strings.TrimSpace(*req.ValidTo) != "" {
		t, err := time.Parse(time.RFC3339, *req.ValidTo)
		if err != nil {
			return IncentiveRule{}, fmt.Errorf("%w: validTo must be RFC3339", ErrConflict)
		}
		validTo = &t
	}
	var zoneParam any
	if z := strings.TrimSpace(req.ZoneID); z != "" {
		var exists bool
		if err := r.pool.QueryRow(ctx, `select exists(select 1 from delivery.zones where zone_id=$1)`, z).Scan(&exists); err != nil {
			return IncentiveRule{}, err
		}
		if !exists {
			return IncentiveRule{}, fmt.Errorf("%w: unknown zone %q", ErrConflict, z)
		}
		zoneParam = z
	}
	tag, err := r.pool.Exec(ctx, `
		update delivery.incentive_rules
		   set title=$2, metric=$3, threshold=$4, bonus_paisa=$5, active=$6, zone_id=$7,
		       valid_from=coalesce($9, valid_from), valid_to=$8, updated_at=now()
		 where rule_id=$1 and archived_at is null`,
		ruleID, req.Title, req.Metric, req.Threshold, req.BonusPaisa, active, zoneParam, validTo, validFromParam)
	if err != nil {
		return IncentiveRule{}, err
	}
	if tag.RowsAffected() == 0 {
		return IncentiveRule{}, ErrNotFound
	}
	rules, err := r.ListIncentiveRules(ctx, false)
	if err != nil {
		return IncentiveRule{}, err
	}
	for _, ru := range rules {
		if ru.RuleID == ruleID {
			return ru, nil
		}
	}
	return IncentiveRule{}, ErrNotFound
}

func (r *Repo) countPeriodEvents(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, riderID, metric string, start, end time.Time) (int, error) {
	var n int
	switch metric {
	case "DAILY_ORDERS", "WEEKLY_ORDERS":
		err := q.QueryRow(ctx, `
			select count(*) from delivery.delivery_stops s
			  join delivery.delivery_orders o on o.order_id = s.delivery_order_id
			 where o.rider_id=$1 and s.stop_type='DROP' and s.status='DELIVERED'
			   and s.completed_at >= $2 and s.completed_at < $3
			   and not exists (
			     select 1 from checkout.payment_adjustments a
			      where a.order_id = o.customer_order_id and a.kind='COD_REVERSAL'
			   )`, riderID, start, end).Scan(&n)
		return n, err
	case "REFERRALS":
		err := q.QueryRow(ctx, `
			select count(*) from delivery.rider_referrals
			 where referrer_rider_id=$1 and status in ('QUALIFIED','REWARDED')
			   and created_at >= $2 and created_at < $3`, riderID, start, end).Scan(&n)
		return n, err
	}
	return 0, nil
}

// accrueIncentivesTx creates ledger rows for every qualifying active rule the rider has not yet been
// credited for in this period. It is called inside the delivery completion transaction and is
// idempotent via the unique (rider_id, rule_id, period_start) constraint. Restricted riders accrue
// nothing.
func accrueIncentivesTx(ctx context.Context, r *Repo, tx pgx.Tx, riderID string) error {
	var restricted *time.Time
	if err := tx.QueryRow(ctx, `select incentive_restricted_until from delivery.delivery_boys where rider_id=$1`, riderID).Scan(&restricted); err != nil {
		return err
	}
	now := time.Now().UTC()
	if restricted != nil && restricted.After(now) {
		return nil
	}
	rows, err := tx.Query(ctx, `
		select rule_id, metric, threshold, bonus_paisa from delivery.incentive_rules
		 where active and valid_from <= now() and (valid_to is null or valid_to > now())
		   and (zone_id is null or zone_id = '' or zone_id = (
		       select coalesce(zone_id,'') from delivery.delivery_boys where rider_id=$1))`, riderID)
	if err != nil {
		return err
	}
	type rule struct {
		id        string
		metric    string
		threshold int
		bonus     int
	}
	var rules []rule
	for rows.Next() {
		var ru rule
		if err := rows.Scan(&ru.id, &ru.metric, &ru.threshold, &ru.bonus); err != nil {
			rows.Close()
			return err
		}
		rules = append(rules, ru)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	for _, ru := range rules {
		start, end := incentiveWindow(ru.metric, now)
		n, err := r.countPeriodEvents(ctx, tx, riderID, ru.metric, start, end)
		if err != nil {
			return err
		}
		if n < ru.threshold {
			continue
		}
		if _, err := tx.Exec(ctx, `
			insert into delivery.rider_incentives
			  (incentive_id, rider_id, rule_id, period_start, period_end, amount_paisa, status)
			values ($1,$2,$3,$4,$5,$6,'ACCRUED')
			on conflict (rider_id, rule_id, period_start) do nothing`,
			"inc-"+shortID(), riderID, ru.id, start, end, ru.bonus); err != nil {
			return err
		}
	}
	return nil
}

// qualifyReferralTx marks a PENDING referral QUALIFIED on the referred rider's first completed
// delivery and credits the active REFERRALS incentive rule to the referrer. Idempotent.
func qualifyReferralTx(ctx context.Context, r *Repo, tx pgx.Tx, riderID string) error {
	var referralID, referrerID string
	err := tx.QueryRow(ctx, `
		select referral_id, referrer_rider_id from delivery.rider_referrals
		 where referred_rider_id=$1 and status='PENDING' for update`, riderID).Scan(&referralID, &referrerID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var ruleID string
	var reward int
	err = tx.QueryRow(ctx, `
		select rule_id, bonus_paisa from delivery.incentive_rules
		 where active and metric='REFERRALS' and valid_from <= now() and (valid_to is null or valid_to > now())
		 order by threshold asc limit 1`).Scan(&ruleID, &reward)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if _, err := tx.Exec(ctx, `
		update delivery.rider_referrals
		   set status = case when $2 > 0 then 'REWARDED' else 'QUALIFIED' end,
		       qualified_at = now(), reward_paisa = $2
		 where referral_id=$1`, referralID, reward); err != nil {
		return err
	}
	if reward > 0 && ruleID != "" {
		start, end := incentiveWindow("WEEKLY_ORDERS", time.Now().UTC())
		if _, err := tx.Exec(ctx, `
			insert into delivery.rider_incentives
			  (incentive_id, rider_id, rule_id, period_start, period_end, amount_paisa, status)
			values ($1,$2,$3,$4,$5,$6,'ACCRUED')
			on conflict (rider_id, rule_id, period_start) do nothing`,
			"inc-"+shortID(), referrerID, ruleID, start, end, reward); err != nil {
			return err
		}
	}
	return nil
}

func (r *Repo) RiderIncentiveStatus(ctx context.Context, riderID string) (RiderIncentiveStatus, error) {
	if err := r.ready(); err != nil {
		return RiderIncentiveStatus{}, err
	}
	rider, err := r.riderByID(ctx, r.pool, riderID)
	if err != nil {
		return RiderIncentiveStatus{}, err
	}
	out := RiderIncentiveStatus{Rules: []IncentiveProgress{}, History: []IncentiveAward{}}
	if rows, err := r.pool.Query(ctx, `
		select i.incentive_id, i.rule_id, coalesce(ru.title, i.rule_id), i.amount_paisa, i.status,
		       i.period_start, i.created_at, i.paid_at
		  from delivery.rider_incentives i
		  left join delivery.incentive_rules ru on ru.rule_id = i.rule_id
		 where i.rider_id = $1
		 order by i.created_at desc limit 50`, riderID); err != nil {
		return RiderIncentiveStatus{}, err
	} else {
		for rows.Next() {
			var a IncentiveAward
			var periodStart, created time.Time
			var paidAt *time.Time
			if err := rows.Scan(&a.IncentiveID, &a.RuleID, &a.Title, &a.AmountPaisa, &a.Status,
				&periodStart, &created, &paidAt); err != nil {
				rows.Close()
				return RiderIncentiveStatus{}, err
			}
			a.PeriodStart = periodStart.UTC().Format(time.RFC3339)
			a.CreatedAt = created.UTC().Format(time.RFC3339)
			if paidAt != nil {
				a.PaidAt = paidAt.UTC().Format(time.RFC3339)
			}
			out.History = append(out.History, a)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return RiderIncentiveStatus{}, err
		}
	}
	if rider.IncentiveRestricted {
		out.Restricted = true
		out.RestrictedUntil = rider.IncentiveRestrictedUntil
		return out, nil
	}
	rules, err := r.ListIncentiveRules(ctx, true)
	if err != nil {
		return RiderIncentiveStatus{}, err
	}
	now := time.Now().UTC()
	riderZone := ""
	if err := r.pool.QueryRow(ctx, `select coalesce(zone_id,'') from delivery.delivery_boys where rider_id=$1`, riderID).Scan(&riderZone); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return RiderIncentiveStatus{}, err
	}
	for _, ru := range rules {
		// Zone-scoped rules only apply to riders assigned to that zone; blank zone_id = global.
		if ru.ZoneID != "" && ru.ZoneID != riderZone {
			continue
		}
		start, end := incentiveWindow(ru.Metric, now)
		current, err := r.countPeriodEvents(ctx, r.pool, riderID, ru.Metric, start, end)
		if err != nil {
			return RiderIncentiveStatus{}, err
		}
		var status string
		err = r.pool.QueryRow(ctx, `
			select status from delivery.rider_incentives
			 where rider_id=$1 and rule_id=$2 and period_start=$3`, riderID, ru.RuleID, start).Scan(&status)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return RiderIncentiveStatus{}, err
		}
		out.Rules = append(out.Rules, IncentiveProgress{
			RuleID: ru.RuleID, Title: ru.Title, Metric: ru.Metric, Threshold: ru.Threshold,
			BonusPaisa: ru.BonusPaisa, Current: current, Achieved: current >= ru.Threshold,
			Accrued: status != "", Status: status, ValidTo: ru.ValidTo,
		})
	}
	if err := r.pool.QueryRow(ctx, `
		select coalesce(sum(amount_paisa),0) from delivery.rider_incentives
		 where rider_id=$1 and status <> 'CANCELLED'`, riderID).Scan(&out.AccruedPaisa); err != nil {
		return RiderIncentiveStatus{}, err
	}
	return out, nil
}

func (r *Repo) ListReferrals(ctx context.Context, referrerID string, limit int) ([]RiderReferral, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	args := []any{}
	where := "1=1"
	if referrerID != "" {
		args = append(args, referrerID)
		where = "referrer_rider_id=$1"
	}
	rows, err := r.pool.Query(ctx, `
		select referral_id, referrer_rider_id, referred_rider_id, code, status, qualified_at,
		       reward_paisa, created_at
		  from delivery.rider_referrals
		 where `+where+`
		 order by created_at desc limit `+strconv.Itoa(limit), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]RiderReferral, 0)
	for rows.Next() {
		var x RiderReferral
		var created time.Time
		var qualified *time.Time
		if err := rows.Scan(&x.ReferralID, &x.ReferrerRiderID, &x.ReferredRiderID, &x.Code,
			&x.Status, &qualified, &x.RewardPaisa, &created); err != nil {
			return nil, err
		}
		x.CreatedAt = created.UTC().Format(time.RFC3339)
		if qualified != nil {
			x.QualifiedAt = qualified.UTC().Format(time.RFC3339)
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// ---------------------------------------------------------------- handlers

func (h *Handler) updateUPIQR(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	var req struct {
		URL     string `json:"url"`
		AssetID string `json:"assetId"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid QR payload")
		return
	}
	req.URL = strings.TrimSpace(req.URL)
	req.AssetID = strings.TrimSpace(req.AssetID)
	if req.URL == "" || (!strings.HasPrefix(req.URL, "https://") && !strings.HasPrefix(req.URL, "http://")) {
		httpx.Fail(w, http.StatusBadRequest, "invalid_url", "a valid QR image URL is required")
		return
	}
	if len(req.URL) > 2048 || len(req.AssetID) > 128 {
		httpx.Fail(w, http.StatusBadRequest, "invalid_url", "QR payload is too long")
		return
	}
	updated, err := h.repo.SetRiderUPIQR(r.Context(), rider.RiderID, req.URL, req.AssetID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_RIDER_UPI_QR_UPDATE", rider.RiderID, nil, map[string]any{"assetId": req.AssetID})
	httpx.JSON(w, http.StatusOK, updated)
}

func (h *Handler) riderIncentives(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	status, err := h.repo.RiderIncentiveStatus(r.Context(), rider.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, status)
}

// riderIncentiveRulesFiltered is kept minimal: admin listing can scope by zone via query param.
func incentiveRulesForZone(rules []IncentiveRule, zoneID string) []IncentiveRule {
	out := make([]IncentiveRule, 0, len(rules))
	for _, r := range rules {
		if r.ZoneID == "" || r.ZoneID == zoneID {
			out = append(out, r)
		}
	}
	return out
}

func (h *Handler) riderReferral(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	code, err := h.repo.EnsureReferralCode(r.Context(), rider.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	referrals, err := h.repo.ListReferrals(r.Context(), rider.RiderID, 50)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"referralCode": code,
		"referred":     rider.ReferredByRiderID != "",
		"referrals":    referrals,
	})
}

func (h *Handler) applyReferral(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	var req struct {
		Code string `json:"code"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid referral payload")
		return
	}
	updated, err := h.repo.ApplyReferral(r.Context(), rider.RiderID, req.Code)
	if errors.Is(err, ErrNotFound) {
		httpx.Fail(w, http.StatusNotFound, "invalid_referral_code", "referral code not found")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_RIDER_REFERRAL_APPLY", rider.RiderID, nil, map[string]any{"code": strings.ToUpper(strings.TrimSpace(req.Code))})
	httpx.JSON(w, http.StatusOK, updated)
}

func (h *Handler) riderBlackmarks(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	marks, err := h.repo.ListBlackmarks(r.Context(), rider.RiderID, 100)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"blackmarks": marks, "healthScore": rider.HealthScore})
}

func (h *Handler) adminListBlackmarks(w http.ResponseWriter, r *http.Request) {
	riderID := strings.TrimSpace(r.URL.Query().Get("riderId"))
	if riderID != "" {
		rd, err := h.repo.RiderByID(r.Context(), riderID)
		if err != nil {
			h.writeErr(w, err)
			return
		}
		if !canActForState(r.Context(), rd.StateCode) {
			httpx.Fail(w, http.StatusForbidden, "forbidden", "rider is outside your state")
			return
		}
	}
	marks, err := h.repo.ListBlackmarks(r.Context(), riderID, httpx.LimitParam(r, 100, 200))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"blackmarks": marks})
}

func (h *Handler) adminCreateBlackmark(w http.ResponseWriter, r *http.Request) {
	var req struct {
		RiderID string `json:"riderId"`
		OrderID string `json:"orderId"`
		Reason  string `json:"reason"`
		Note    string `json:"note"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid blackmark payload")
		return
	}
	req.RiderID = strings.TrimSpace(req.RiderID)
	req.Reason = strings.ToUpper(strings.TrimSpace(req.Reason))
	if req.RiderID == "" || !validBlackmarkReason(req.Reason) {
		httpx.Fail(w, http.StatusBadRequest, "invalid_blackmark", "riderId and a valid reason are required")
		return
	}
	if len(req.Note) > 500 {
		httpx.Fail(w, http.StatusBadRequest, "invalid_blackmark", "note is too long")
		return
	}
	rd, err := h.repo.RiderByID(r.Context(), req.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !canActForState(r.Context(), rd.StateCode) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "rider is outside your state")
		return
	}
	bm, updated, err := h.repo.ApplyBlackmark(r.Context(), BlackmarkInput{
		RiderID: req.RiderID, OrderID: req.OrderID, Reason: req.Reason, Note: req.Note,
		ActorID: auth.UserID(r.Context()),
	})
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_RIDER_BLACKMARK", req.RiderID, rd, updated)
	httpx.JSON(w, http.StatusCreated, map[string]any{"blackmark": bm, "rider": updated})
}

func (h *Handler) adminRevokeBlackmark(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "blackmarkId")
	var req struct {
		Note string `json:"note"`
	}
	if err := httpx.Decode(r, &req); err != nil && !errors.Is(err, io.EOF) {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid revoke payload")
		return
	}
	bm, updated, err := h.repo.RevokeBlackmark(r.Context(), id, auth.UserID(r.Context()), strings.TrimSpace(req.Note))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_RIDER_BLACKMARK_REVOKE", bm.RiderID, nil, bm)
	httpx.JSON(w, http.StatusOK, map[string]any{"blackmark": bm, "rider": updated})
}

func (h *Handler) adminRiderControls(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	rd, err := h.repo.RiderByID(r.Context(), id)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !canActForState(r.Context(), rd.StateCode) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "rider is outside your state")
		return
	}
	var req struct {
		OrderBlockedUntil        *string `json:"orderBlockedUntil"`
		IncentiveRestrictedUntil *string `json:"incentiveRestrictedUntil"`
		ZoneHeadID               *string `json:"zoneHeadId"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid controls payload")
		return
	}
	parseTime := func(v *string) (*time.Time, error) {
		if v == nil {
			return nil, nil
		}
		if strings.TrimSpace(*v) == "" {
			return nil, nil
		}
		t, err := time.Parse(time.RFC3339, *v)
		if err != nil {
			return nil, err
		}
		return &t, nil
	}
	blocked, err := parseTime(req.OrderBlockedUntil)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_time", "orderBlockedUntil must be RFC3339")
		return
	}
	restricted, err := parseTime(req.IncentiveRestrictedUntil)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_time", "incentiveRestrictedUntil must be RFC3339")
		return
	}
	updated, err := h.repo.SetRiderControls(r.Context(), id, blocked, restricted, req.ZoneHeadID)
	if errors.Is(err, ErrNotFound) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "zone head rider not found")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_RIDER_CONTROLS", id, rd, updated)
	httpx.JSON(w, http.StatusOK, updated)
}

func (h *Handler) adminIncentiveRules(w http.ResponseWriter, r *http.Request) {
	rules, err := h.repo.ListIncentiveRules(r.Context(), false)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if zoneID := strings.TrimSpace(r.URL.Query().Get("zoneId")); zoneID != "" {
		rules = incentiveRulesForZone(rules, zoneID)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"rules": rules})
}

func (h *Handler) adminCreateIncentiveRule(w http.ResponseWriter, r *http.Request) {
	var req IncentiveRuleRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid incentive rule payload")
		return
	}
	ru, err := h.repo.CreateIncentiveRule(r.Context(), req, auth.UserID(r.Context()))
	if errors.Is(err, ErrConflict) {
		httpx.Fail(w, http.StatusBadRequest, "invalid_rule", strings.TrimPrefix(err.Error(), ErrConflict.Error()+": "))
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_INCENTIVE_RULE_CREATE", ru.RuleID, nil, ru)
	httpx.JSON(w, http.StatusCreated, ru)
}

func (h *Handler) adminUpdateIncentiveRule(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "ruleId")
	var req IncentiveRuleRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid incentive rule payload")
		return
	}
	ru, err := h.repo.UpdateIncentiveRule(r.Context(), id, req)
	if errors.Is(err, ErrConflict) {
		httpx.Fail(w, http.StatusBadRequest, "invalid_rule", strings.TrimPrefix(err.Error(), ErrConflict.Error()+": "))
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_INCENTIVE_RULE_UPDATE", ru.RuleID, nil, ru)
	httpx.JSON(w, http.StatusOK, ru)
}

func (h *Handler) adminIncentiveRule(w http.ResponseWriter, r *http.Request) {
	ru, err := h.repo.GetIncentiveRule(r.Context(), chi.URLParam(r, "ruleId"))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, ru)
}

func (h *Handler) adminArchiveIncentiveRule(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "ruleId")
	before, err := h.repo.GetIncentiveRule(r.Context(), id)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if err := h.repo.ArchiveIncentiveRule(r.Context(), id, auth.UserID(r.Context())); err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_INCENTIVE_RULE_ARCHIVE", id, before, nil)
	httpx.JSON(w, http.StatusOK, map[string]any{"ruleId": id, "archived": true})
}

func (h *Handler) adminReferrals(w http.ResponseWriter, r *http.Request) {
	referrals, err := h.repo.ListReferrals(r.Context(), "", httpx.LimitParam(r, 100, 200))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"referrals": referrals})
}
