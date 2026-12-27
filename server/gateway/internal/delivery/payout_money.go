package delivery

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// ErrDuplicateUTR is returned when a deposit or payout batch reuses a UTR already recorded.
var ErrDuplicateUTR = errors.New("utr already recorded")

const (
	// CodCapWarnPercent is the share of the cash limit that triggers the first warning push.
	CodCapWarnPercent = 80
	defaultCodCap     = int64(300000)
)

type rowQuerier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// CodSummary is the rider's live COD cash position against the effective cap.
type CodSummary struct {
	RiderID               string `json:"riderId"`
	HeldPaisa             int64  `json:"heldPaisa"`
	CodCashCollectedPaisa int64  `json:"codCashCollectedPaisa"`
	CodUpiCollectedPaisa  int64  `json:"codUpiCollectedPaisa"`
	PendingPaisa          int64  `json:"pendingPaisa"`
	LimitPaisa            int64  `json:"limitPaisa"`
	ZoneOverridePaisa     *int64 `json:"zoneOverridePaisa,omitempty"`
	PendingDepositsPaisa  int64  `json:"pendingDepositsPaisa"`
	ApprovedDepositsPaisa int64  `json:"approvedDepositsPaisa"`
	ZoneID                string `json:"zoneId,omitempty"`
	ZoneCode              string `json:"zoneCode,omitempty"`
	CashHeadID            string `json:"cashHeadId,omitempty"`
	CashHeadName          string `json:"cashHeadName,omitempty"`
	CashHeadPhone         string `json:"cashHeadPhone,omitempty"`
	CashHeadUPI           string `json:"cashHeadUpi,omitempty"`
	DistrictCode          string `json:"districtCode,omitempty"`
}

// codCapAllows reports whether adding addPaisa of COD cash keeps the rider within limitPaisa.
// Prepaid orders (addPaisa <= 0) are never blocked by the cash cap.
func codCapAllows(held, pending, add, limit int64) bool {
	if add <= 0 {
		return true
	}
	return held+pending+add <= limit
}

// computePayoutBatch nets held COD cash against earnings + bonuses without letting either go
// negative; any shortfall after earnings are exhausted carries forward as rider debt.
func computePayoutBatch(gross, bonus, held int64) (deducted, net, carry int64) {
	if gross < 0 {
		gross = 0
	}
	if bonus < 0 {
		bonus = 0
	}
	if held < 0 {
		held = 0
	}
	available := gross + bonus
	deducted = held
	if deducted > available {
		deducted = available
	}
	net = available - deducted
	carry = held - deducted
	return deducted, net, carry
}

// riderHeldCODBreakdown returns the rider's outstanding floating obligation split into physical
// cash and own-UPI-QR collections (net of COD reversals, approved deposits by mode, and COD already
// netted by a PAID payout batch). The total is always exactly cash+upi with no double counting:
// reversals, deposits and netted deductions consume one bucket first and overflow to the other.
func (r *Repo) riderHeldCODBreakdown(ctx context.Context, q rowQuerier, riderID string) (cash, upi, total int64, err error) {
	err = q.QueryRow(ctx, `
		with rows as (
			select d.customer_order_id,
			       case when not d.payment_received then 0
			            when coalesce(d.cod_cash_collected_paisa + d.cod_upi_collected_paisa, 0) > 0
			              then d.cod_cash_collected_paisa
			            when d.collected_mode = 'CASH' then greatest(0, d.collected_amount_paisa)
			            else 0 end::bigint as cash,
			       case when not d.payment_received then 0
			            when coalesce(d.cod_cash_collected_paisa + d.cod_upi_collected_paisa, 0) > 0
			              then d.cod_upi_collected_paisa
			            when d.collected_mode = 'UPI_QR' then greatest(0, d.collected_amount_paisa)
			            else 0 end::bigint as upi
			  from delivery.delivery_orders d
			 where d.rider_id=$1
		), ord as (
			select customer_order_id, sum(cash)::bigint as cash, sum(upi)::bigint as upi
			  from rows group by customer_order_id
		), rev as (
			select d.customer_order_id, sum(abs(a.amount_paisa))::bigint as reversed
			  from delivery.delivery_orders d
			  join checkout.payment_adjustments a
			    on a.order_id = d.customer_order_id and a.kind = 'COD_REVERSAL'
			 where d.rider_id=$1
			 group by d.customer_order_id
		), gross as (
			select coalesce(sum(greatest(0, o.cash - coalesce(r.reversed, 0))), 0)::bigint as cash,
			       coalesce(sum(greatest(0, o.upi - greatest(0, coalesce(r.reversed, 0) - o.cash))), 0)::bigint as upi
			  from ord o left join rev r on r.customer_order_id = o.customer_order_id
		), deposits as (
			select coalesce(sum(amount_paisa) filter (where method = 'CASH_HEAD'), 0)::bigint as cash_head,
			       coalesce(sum(amount_paisa) filter (where method = 'UPI'), 0)::bigint as upi
			  from delivery.cod_deposits where rider_id=$1 and status='APPROVED'
		), after_deposits as (
			select greatest(0, g.cash - d.cash_head - greatest(0, d.upi - g.upi))::bigint as cash,
			       greatest(0, g.upi - d.upi - greatest(0, d.cash_head - g.cash))::bigint as upi
			  from gross g, deposits d
		), netted as (
			select coalesce(sum(held_cod_deducted_paisa), 0)::bigint as v
			  from delivery.payout_batches where rider_id=$1 and status='PAID'
		)
		select greatest(0, a.upi - n.v)::bigint as upi,
		       greatest(0, a.cash - greatest(0, n.v - a.upi))::bigint as cash,
		       greatest(0, a.cash + a.upi - n.v)::bigint as total
		  from after_deposits a, netted n`, riderID).Scan(&upi, &cash, &total)
	return cash, upi, total, err
}

func (r *Repo) riderHeldCOD(ctx context.Context, q rowQuerier, riderID string) (int64, error) {
	_, _, total, err := r.riderHeldCODBreakdown(ctx, q, riderID)
	return total, err
}

func (r *Repo) riderPendingCOD(ctx context.Context, q rowQuerier, riderID string) (int64, error) {
	var pending int64
	err := q.QueryRow(ctx, `
		select coalesce(sum(coalesce(c.total_charged_paisa, c.total_paisa, 0)), 0)::bigint
		  from delivery.delivery_orders d
		  join checkout.orders c on c.order_id = d.customer_order_id
		 where d.rider_id=$1 and d.status='ACCEPTED' and not d.payment_received
		   and coalesce(c.payment_mode::text, '') in ('COD_CASH', 'COD_UPI')`, riderID).Scan(&pending)
	return pending, err
}

func (r *Repo) riderCodLimit(ctx context.Context, q rowQuerier, riderID string) (limit int64, zoneOverride *int64, err error) {
	var global int64
	err = q.QueryRow(ctx, `
		select coalesce(
		         (select max_cod_cash_paisa from delivery.payout_settings where id=1),
		         $1::bigint)`, defaultCodCap).Scan(&global)
	if err != nil {
		return 0, nil, err
	}
	err = q.QueryRow(ctx, `
		select z.max_cod_cash_paisa
		  from delivery.delivery_boys b
		  join delivery.zones z on z.zone_id = b.zone_id
		 where b.rider_id = $1`, riderID).Scan(&zoneOverride)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) && !errors.Is(err, sql.ErrNoRows) {
		return 0, nil, err
	}
	limit = global
	if zoneOverride != nil {
		limit = *zoneOverride
	}
	return limit, zoneOverride, nil
}

// RiderCodExposure returns held cash, accepted in-flight cash, and the effective cap for a rider.
func (r *Repo) RiderCodExposure(ctx context.Context, riderID string) (held, pending, limit int64, err error) {
	if err := r.ready(); err != nil {
		return 0, 0, 0, err
	}
	held, err = r.riderHeldCOD(ctx, r.pool, riderID)
	if err != nil {
		return 0, 0, 0, err
	}
	pending, err = r.riderPendingCOD(ctx, r.pool, riderID)
	if err != nil {
		return 0, 0, 0, err
	}
	limit, _, err = r.riderCodLimit(ctx, r.pool, riderID)
	return held, pending, limit, err
}

// CodSummary returns the rider's full COD cash position plus the zone cash-head handover target.
func (r *Repo) CodSummary(ctx context.Context, riderID string) (CodSummary, error) {
	if err := r.ready(); err != nil {
		return CodSummary{}, err
	}
	out := CodSummary{RiderID: riderID}
	var err error
	if out.CodCashCollectedPaisa, out.CodUpiCollectedPaisa, out.HeldPaisa, err = r.riderHeldCODBreakdown(ctx, r.pool, riderID); err != nil {
		return CodSummary{}, err
	}
	if out.PendingPaisa, err = r.riderPendingCOD(ctx, r.pool, riderID); err != nil {
		return CodSummary{}, err
	}
	if out.LimitPaisa, out.ZoneOverridePaisa, err = r.riderCodLimit(ctx, r.pool, riderID); err != nil {
		return CodSummary{}, err
	}
	if err = r.pool.QueryRow(ctx, `
		select coalesce(sum(case when status='PENDING' then amount_paisa else 0 end), 0),
		       coalesce(sum(case when status='APPROVED' then amount_paisa else 0 end), 0)
		  from delivery.cod_deposits where rider_id=$1`, riderID).
		Scan(&out.PendingDepositsPaisa, &out.ApprovedDepositsPaisa); err != nil {
		return CodSummary{}, err
	}
	err = r.pool.QueryRow(ctx, `
		select coalesce(z.zone_id, ''), coalesce(z.zone_code, ''), coalesce(z.district_code, ''),
		       coalesce(z.zone_cash_head_id, ''), coalesce(z.zone_cash_head_name, ''),
		       coalesce(z.zone_cash_head_phone, ''), coalesce(z.zone_cash_head_upi, '')
		  from delivery.delivery_boys b
		  left join delivery.zones z on z.zone_id = b.zone_id
		 where b.rider_id = $1`, riderID).
		Scan(&out.ZoneID, &out.ZoneCode, &out.DistrictCode, &out.CashHeadID,
			&out.CashHeadName, &out.CashHeadPhone, &out.CashHeadUPI)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return CodSummary{}, err
	}
	return out, nil
}

// CheckoutOrderCOD reports whether a customer order collects COD on delivery (physical cash or the
// rider's own UPI QR — both are rider floating liability) and its total.
func (r *Repo) CheckoutOrderCOD(ctx context.Context, customerOrderID string) (isCodCash bool, amountPaisa int64, err error) {
	if err := r.ready(); err != nil {
		return false, 0, err
	}
	if customerOrderID == "" {
		return false, 0, nil
	}
	var mode string
	err = r.pool.QueryRow(ctx, `
		select coalesce(payment_mode::text, ''), coalesce(total_charged_paisa, total_paisa, 0)
		  from checkout.orders where order_id = $1`, customerOrderID).Scan(&mode, &amountPaisa)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, 0, nil
	}
	if err != nil {
		return false, 0, err
	}
	return mode == "COD_CASH" || mode == "COD_UPI", amountPaisa, nil
}

func (r *Repo) codOrderCashTx(ctx context.Context, tx pgx.Tx, deliveryOrderID string) (bool, int64, error) {
	var mode string
	var amount int64
	err := tx.QueryRow(ctx, `
		select coalesce(c.payment_mode::text, ''), coalesce(c.total_charged_paisa, c.total_paisa, 0)
		  from delivery.delivery_orders d
		  join checkout.orders c on c.order_id = d.customer_order_id
		 where d.order_id = $1`, deliveryOrderID).Scan(&mode, &amount)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, 0, nil
	}
	if err != nil {
		return false, 0, err
	}
	return mode == "COD_CASH" || mode == "COD_UPI", amount, nil
}

// ResolveCodCapNotification advances the rider's warning level after held cash rises and returns
// the new level (80 or 100) when a push should be sent, otherwise 0.
func (r *Repo) ResolveCodCapNotification(ctx context.Context, riderID string) (int, int64, int64, error) {
	if err := r.ready(); err != nil {
		return 0, 0, 0, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return 0, 0, 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var current int
	if err := tx.QueryRow(ctx, `
		select cod_cap_notified_level from delivery.delivery_boys where rider_id=$1 for update`, riderID).
		Scan(&current); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return 0, 0, 0, nil
		}
		return 0, 0, 0, err
	}
	held, err := r.riderHeldCOD(ctx, tx, riderID)
	if err != nil {
		return 0, 0, 0, err
	}
	limit, _, err := r.riderCodLimit(ctx, tx, riderID)
	if err != nil {
		return 0, 0, 0, err
	}
	level := 0
	if limit > 0 {
		if held*100 >= limit*100 {
			level = 100
		} else if held*100 >= limit*CodCapWarnPercent {
			level = CodCapWarnPercent
		}
	} else if held > 0 {
		level = 100
	}
	if level <= current {
		return 0, held, limit, tx.Commit(ctx)
	}
	if _, err := tx.Exec(ctx, `
		update delivery.delivery_boys set cod_cap_notified_level=$2 where rider_id=$1`,
		riderID, level); err != nil {
		return 0, 0, 0, err
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, 0, 0, err
	}
	return level, held, limit, nil
}

// ResetCodCapNotification clears the warning level once a deposit approval drops held cash.
func (r *Repo) ResetCodCapNotification(ctx context.Context, q interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}, riderID string) error {
	_, err := q.Exec(ctx, `update delivery.delivery_boys set cod_cap_notified_level=0 where rider_id=$1`, riderID)
	return err
}

// ---------------------------------------------------------------- deposits

type CodDeposit struct {
	DepositID     string `json:"depositId"`
	RiderID       string `json:"riderId"`
	RiderName     string `json:"riderName,omitempty"`
	RiderPhone    string `json:"riderPhone,omitempty"`
	DistrictCode  string `json:"districtCode,omitempty"`
	ZoneID        string `json:"zoneId,omitempty"`
	AmountPaisa   int64  `json:"amountPaisa"`
	Method        string `json:"method"`
	UTRRef        string `json:"utrRef,omitempty"`
	ProofMediaKey string `json:"proofMediaKey,omitempty"`
	ProofURL      string `json:"proofUrl,omitempty"`
	Status        string `json:"status"`
	SubmittedAt   string `json:"submittedAt"`
	ReviewedBy    string `json:"reviewedBy,omitempty"`
	ReviewedAt    string `json:"reviewedAt,omitempty"`
	ReviewNote    string `json:"reviewNote,omitempty"`
	CashHeadID    string `json:"cashHeadId,omitempty"`
}

type SubmitCodDepositInput struct {
	RiderID  string
	Amount   int64
	Method   string
	UTRRef   string
	ProofKey string
	CashHead string
}

// SubmitCodDeposit records a rider's COD cash handover claim (UPI to the hub or cash to the zone
// cash head). UTRs are normalised and globally unique.
func (r *Repo) SubmitCodDeposit(ctx context.Context, in SubmitCodDepositInput) (CodDeposit, error) {
	if err := r.ready(); err != nil {
		return CodDeposit{}, err
	}
	method := strings.ToUpper(strings.TrimSpace(in.Method))
	if method != "UPI" && method != "CASH_HEAD" {
		return CodDeposit{}, fmt.Errorf("%w: method must be UPI or CASH_HEAD", ErrConflict)
	}
	if in.Amount <= 0 {
		return CodDeposit{}, fmt.Errorf("%w: amount must be positive", ErrConflict)
	}
	utr := strings.ToUpper(strings.TrimSpace(in.UTRRef))
	if method == "UPI" && utr == "" {
		return CodDeposit{}, fmt.Errorf("%w: UTR reference is required for UPI deposits", ErrConflict)
	}
	proof := strings.TrimSpace(in.ProofKey)
	if proof != "" && (!strings.HasPrefix(proof, "cod-proof/") || strings.Contains(proof, "..")) {
		return CodDeposit{}, fmt.Errorf("%w: invalid proof object key", ErrConflict)
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return CodDeposit{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var district, zoneID, cashHeadID string
	err = tx.QueryRow(ctx, `
		select coalesce(z.district_code, ''), coalesce(z.zone_id, ''),
		       coalesce(nullif($2, ''), z.zone_cash_head_id, '')
		  from delivery.delivery_boys b
		  left join delivery.zones z on z.zone_id = b.zone_id
		 where b.rider_id = $1`, in.RiderID, strings.TrimSpace(in.CashHead)).
		Scan(&district, &zoneID, &cashHeadID)
	if errors.Is(err, pgx.ErrNoRows) {
		return CodDeposit{}, ErrNotFound
	}
	if err != nil {
		return CodDeposit{}, err
	}
	if method == "CASH_HEAD" && cashHeadID == "" {
		return CodDeposit{}, fmt.Errorf("%w: zone cash head is not configured", ErrConflict)
	}
	var utrArg *string
	if utr != "" {
		utrArg = &utr
	}
	var proofArg *string
	if proof != "" {
		proofArg = &proof
	}
	var cashArg *string
	if cashHeadID != "" {
		cashArg = &cashHeadID
	}
	id := "cod-" + shortID()
	if _, err := tx.Exec(ctx, `
		insert into delivery.cod_deposits
		  (deposit_id, rider_id, district_code, zone_id, amount_paisa, method, utr_ref,
		   proof_media_key, status, cash_head_id)
		values ($1,$2,$3,nullif($4,''),$5,$6,$7,$8,'PENDING',$9)`,
		id, in.RiderID, district, zoneID, in.Amount, method, utrArg, proofArg, cashArg); err != nil {
		if isUniqueViolation(err) {
			return CodDeposit{}, ErrDuplicateUTR
		}
		return CodDeposit{}, err
	}
	if _, err := tx.Exec(ctx, `
		insert into delivery.cod_deposit_events (deposit_id, event, actor_id, note)
		values ($1, 'SUBMITTED', $2, '')`, id, in.RiderID); err != nil {
		return CodDeposit{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return CodDeposit{}, err
	}
	return r.CodDepositByID(ctx, id)
}

const codDepositColumns = `d.deposit_id, d.rider_id, coalesce(b.full_name, ''), coalesce(b.phone, ''),
	coalesce(d.district_code, ''), coalesce(d.zone_id, ''), d.amount_paisa, d.method,
	coalesce(d.utr_ref, ''), coalesce(d.proof_media_key, ''), d.status, d.submitted_at,
	coalesce(d.reviewed_by, ''), d.reviewed_at, coalesce(d.review_note, ''), coalesce(d.cash_head_id, '')`

func scanCodDeposit(scan func(...any) error) (CodDeposit, error) {
	var d CodDeposit
	var reviewedAt *time.Time
	var submitted time.Time
	if err := scan(&d.DepositID, &d.RiderID, &d.RiderName, &d.RiderPhone, &d.DistrictCode, &d.ZoneID,
		&d.AmountPaisa, &d.Method, &d.UTRRef, &d.ProofMediaKey, &d.Status, &submitted,
		&d.ReviewedBy, &reviewedAt, &d.ReviewNote, &d.CashHeadID); err != nil {
		return CodDeposit{}, err
	}
	if !submitted.IsZero() {
		d.SubmittedAt = submitted.UTC().Format(time.RFC3339)
	}
	if reviewedAt != nil {
		d.ReviewedAt = reviewedAt.UTC().Format(time.RFC3339)
	}
	return d, nil
}

func (r *Repo) CodDepositByID(ctx context.Context, depositID string) (CodDeposit, error) {
	if err := r.ready(); err != nil {
		return CodDeposit{}, err
	}
	row := r.pool.QueryRow(ctx, `
		select `+codDepositColumns+`
		  from delivery.cod_deposits d
		  left join delivery.delivery_boys b on b.rider_id = d.rider_id
		 where d.deposit_id = $1`, depositID)
	d, err := scanCodDeposit(row.Scan)
	if errors.Is(err, pgx.ErrNoRows) {
		return CodDeposit{}, ErrNotFound
	}
	return d, err
}

func (r *Repo) ListCodDeposits(ctx context.Context, riderID string, limit int) ([]CodDeposit, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	rows, err := r.pool.Query(ctx, `
		select `+codDepositColumns+`
		  from delivery.cod_deposits d
		  left join delivery.delivery_boys b on b.rider_id = d.rider_id
		 where d.rider_id = $1
		 order by d.submitted_at desc
		 limit $2`, riderID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []CodDeposit{}
	for rows.Next() {
		d, err := scanCodDeposit(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// AdminCodDeposits lists deposits for review; allowedDistrict="" means all districts (super admin).
func (r *Repo) AdminCodDeposits(ctx context.Context, allowedDistrict, status string, limit int) ([]CodDeposit, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	status = strings.ToUpper(strings.TrimSpace(status))
	rows, err := r.pool.Query(ctx, `
		select `+codDepositColumns+`
		  from delivery.cod_deposits d
		  left join delivery.delivery_boys b on b.rider_id = d.rider_id
		 where ($1 = '' or d.district_code = $1)
		   and ($2 = '' or d.status = $2)
		 order by d.submitted_at desc
		 limit $3`, allowedDistrict, status, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []CodDeposit{}
	for rows.Next() {
		d, err := scanCodDeposit(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// ReviewCodDeposit is the maker-checker approval/rejection of a pending deposit. Only PENDING rows
// can be reviewed (double approval is a conflict), scoped to allowedDistrict when non-empty.
func (r *Repo) ReviewCodDeposit(ctx context.Context, depositID string, approve bool, note, actorID, allowedDistrict string) (CodDeposit, error) {
	if err := r.ready(); err != nil {
		return CodDeposit{}, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return CodDeposit{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var riderID, district, status string
	err = tx.QueryRow(ctx, `
		select rider_id, coalesce(district_code, ''), status
		  from delivery.cod_deposits
		 where deposit_id = $1 and ($2 = '' or district_code = $2)
		 for update`, depositID, allowedDistrict).Scan(&riderID, &district, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return CodDeposit{}, ErrNotFound
	}
	if err != nil {
		return CodDeposit{}, err
	}
	if status != "PENDING" {
		return CodDeposit{}, fmt.Errorf("%w: deposit is already %s", ErrConflict, status)
	}
	next := "REJECTED"
	if approve {
		next = "APPROVED"
	}
	if _, err := tx.Exec(ctx, `
		update delivery.cod_deposits
		   set status = $2, reviewed_by = $3, reviewed_at = now(), review_note = $4
		 where deposit_id = $1`, depositID, next, actorID, strings.TrimSpace(note)); err != nil {
		return CodDeposit{}, err
	}
	if _, err := tx.Exec(ctx, `
		insert into delivery.cod_deposit_events (deposit_id, event, actor_id, note)
		values ($1, $2, $3, $4)`, depositID, next, actorID, strings.TrimSpace(note)); err != nil {
		return CodDeposit{}, err
	}
	if approve {
		if err := r.ResetCodCapNotification(ctx, tx, riderID); err != nil {
			return CodDeposit{}, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return CodDeposit{}, err
	}
	return r.CodDepositByID(ctx, depositID)
}

// ---------------------------------------------------------------- payout batches

type PayoutBatch struct {
	BatchID               string `json:"batchId"`
	RiderID               string `json:"riderId"`
	RiderName             string `json:"riderName,omitempty"`
	RiderPhone            string `json:"riderPhone,omitempty"`
	DistrictCode          string `json:"districtCode,omitempty"`
	PeriodStart           string `json:"periodStart"`
	PeriodEnd             string `json:"periodEnd"`
	Status                string `json:"status"`
	GrossEarningsPaisa    int64  `json:"grossEarningsPaisa"`
	BonusPaisa            int64  `json:"bonusPaisa"`
	HeldCodDeductedPaisa  int64  `json:"heldCodDeductedPaisa"`
	NetPayablePaisa       int64  `json:"netPayablePaisa"`
	CarryForwardDebtPaisa int64  `json:"carryForwardDebtPaisa"`
	UTRRef                string `json:"utrRef,omitempty"`
	PaidBy                string `json:"paidBy,omitempty"`
	PaidAt                string `json:"paidAt,omitempty"`
	Note                  string `json:"note,omitempty"`
	CreatedBy             string `json:"createdBy,omitempty"`
	CreatedAt             string `json:"createdAt,omitempty"`
	UpdatedAt             string `json:"updatedAt,omitempty"`
}

const payoutBatchColumns = `pb.batch_id, pb.rider_id, coalesce(b.full_name, ''), coalesce(b.phone, ''),
	coalesce(pb.district_code, ''), pb.period_start::text, pb.period_end::text, pb.status,
	pb.gross_earnings_paisa, pb.bonus_paisa, pb.held_cod_deducted_paisa, pb.net_payable_paisa,
	pb.carry_forward_debt_paisa, coalesce(pb.utr_ref, ''), coalesce(pb.paid_by, ''), pb.paid_at,
	coalesce(pb.note, ''), coalesce(pb.created_by, ''), pb.created_at, pb.updated_at`

func scanPayoutBatch(scan func(...any) error) (PayoutBatch, error) {
	var b PayoutBatch
	var paidAt *time.Time
	var createdAt, updatedAt time.Time
	if err := scan(&b.BatchID, &b.RiderID, &b.RiderName, &b.RiderPhone, &b.DistrictCode,
		&b.PeriodStart, &b.PeriodEnd, &b.Status, &b.GrossEarningsPaisa, &b.BonusPaisa,
		&b.HeldCodDeductedPaisa, &b.NetPayablePaisa, &b.CarryForwardDebtPaisa, &b.UTRRef,
		&b.PaidBy, &paidAt, &b.Note, &b.CreatedBy, &createdAt, &updatedAt); err != nil {
		return PayoutBatch{}, err
	}
	if paidAt != nil {
		b.PaidAt = paidAt.UTC().Format(time.RFC3339)
	}
	if !createdAt.IsZero() {
		b.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	}
	if !updatedAt.IsZero() {
		b.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	}
	return b, nil
}

func (r *Repo) PayoutBatchByID(ctx context.Context, batchID string) (PayoutBatch, error) {
	if err := r.ready(); err != nil {
		return PayoutBatch{}, err
	}
	row := r.pool.QueryRow(ctx, `
		select `+payoutBatchColumns+`
		  from delivery.payout_batches pb
		  left join delivery.delivery_boys b on b.rider_id = pb.rider_id
		 where pb.batch_id = $1`, batchID)
	b, err := scanPayoutBatch(row.Scan)
	if errors.Is(err, pgx.ErrNoRows) {
		return PayoutBatch{}, ErrNotFound
	}
	return b, err
}

func periodBoundsIST(startDate string) (time.Time, time.Time, bool) {
	start, err := time.ParseInLocation("2006-01-02", strings.TrimSpace(startDate), istZone)
	if err != nil {
		return time.Time{}, time.Time{}, false
	}
	return start, start.AddDate(0, 0, 7), true
}

// CreatePayoutBatch computes a DRAFT batch for one rider and IST week, netting held COD cash.
// Re-running for an existing DRAFT recomputes its numbers; a non-DRAFT batch is a conflict.
func (r *Repo) CreatePayoutBatch(ctx context.Context, riderID, periodStart, periodEnd, actorID, allowedDistrict string) (PayoutBatch, error) {
	if err := r.ready(); err != nil {
		return PayoutBatch{}, err
	}
	start, err := time.ParseInLocation("2006-01-02", strings.TrimSpace(periodStart), istZone)
	if err != nil {
		return PayoutBatch{}, fmt.Errorf("%w: periodStart must be YYYY-MM-DD", ErrConflict)
	}
	end, err := time.ParseInLocation("2006-01-02", strings.TrimSpace(periodEnd), istZone)
	if err != nil || end.Before(start) {
		return PayoutBatch{}, fmt.Errorf("%w: periodEnd must be a date on or after periodStart", ErrConflict)
	}
	endExclusive := end.AddDate(0, 0, 1)
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return PayoutBatch{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var district string
	err = tx.QueryRow(ctx, `
		select coalesce(z.district_code, '')
		  from delivery.delivery_boys b
		  left join delivery.zones z on z.zone_id = b.zone_id
		 where b.rider_id = $1
		 for update of b`, riderID).Scan(&district)
	if errors.Is(err, pgx.ErrNoRows) {
		return PayoutBatch{}, ErrNotFound
	}
	if err != nil {
		return PayoutBatch{}, err
	}
	if allowedDistrict != "" && district != allowedDistrict {
		return PayoutBatch{}, ErrNotFound
	}
	var existingID, existingStatus string
	err = tx.QueryRow(ctx, `
		select batch_id, status from delivery.payout_batches
		 where rider_id = $1 and period_start = $2::date for update`,
		riderID, start.Format("2006-01-02")).Scan(&existingID, &existingStatus)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return PayoutBatch{}, err
	}
	if err == nil && existingStatus != "DRAFT" {
		return PayoutBatch{}, fmt.Errorf("%w: payout batch is already %s", ErrConflict, existingStatus)
	}
	gross, err := unpaidPayoutsTx(ctx, tx, riderID, start, endExclusive)
	if err != nil {
		return PayoutBatch{}, err
	}
	bonus, err := accruedBonusTx(ctx, tx, riderID, start, endExclusive)
	if err != nil {
		return PayoutBatch{}, err
	}
	held, err := r.riderHeldCOD(ctx, tx, riderID)
	if err != nil {
		return PayoutBatch{}, err
	}
	deducted, net, carry := computePayoutBatch(gross, bonus, held)
	periodStartDate := start.Format("2006-01-02")
	periodEndDate := end.Format("2006-01-02")
	if existingID != "" {
		if _, err := tx.Exec(ctx, `
			update delivery.payout_batches
			   set district_code=$2, period_end=$3::date, gross_earnings_paisa=$4,
			       bonus_paisa=$5, held_cod_deducted_paisa=$6, net_payable_paisa=$7,
			       carry_forward_debt_paisa=$8, updated_at=now()
			 where batch_id=$1`,
			existingID, district, periodEndDate, gross, bonus, deducted, net, carry); err != nil {
			return PayoutBatch{}, err
		}
	} else {
		existingID = "pb-" + shortID()
		if _, err := tx.Exec(ctx, `
			insert into delivery.payout_batches
			  (batch_id, rider_id, district_code, period_start, period_end, status,
			   gross_earnings_paisa, bonus_paisa, held_cod_deducted_paisa, net_payable_paisa,
			   carry_forward_debt_paisa, created_by)
			values ($1,$2,$3,$4::date,$5::date,'DRAFT',$6,$7,$8,$9,$10,$11)`,
			existingID, riderID, district, periodStartDate, periodEndDate,
			gross, bonus, deducted, net, carry, actorID); err != nil {
			return PayoutBatch{}, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return PayoutBatch{}, err
	}
	return r.PayoutBatchByID(ctx, existingID)
}

func unpaidPayoutsTx(ctx context.Context, tx pgx.Tx, riderID string, start, end time.Time) (int64, error) {
	var gross int64
	err := tx.QueryRow(ctx, `
		select coalesce(sum(greatest(0, p.total_paisa - p.paid_amount_paisa)), 0)::bigint
		  from delivery.delivery_payouts p
		  left join delivery.delivery_orders o on o.order_id = p.order_id
		 where p.rider_id = $1
		   and p.status <> 'VOIDED' and p.voided_at is null
		   and p.status <> 'PAID'
		   and p.payout_batch_id is null
		   and (o.completed_at is null or (o.completed_at >= $2 and o.completed_at < $3))`,
		riderID, start, end).Scan(&gross)
	return gross, err
}

func accruedBonusTx(ctx context.Context, tx pgx.Tx, riderID string, start, end time.Time) (int64, error) {
	var bonus int64
	err := tx.QueryRow(ctx, `
		select coalesce(sum(amount_paisa), 0)::bigint
		  from delivery.rider_incentives
		 where rider_id = $1 and status = 'ACCRUED'
		   and period_start >= $2 and period_start < $3`, riderID, start, end).Scan(&bonus)
	return bonus, err
}

// MarkPayoutBatchPaid settles every unpaid payout and accrued incentive in the batch's window,
// requires a UTR, and freezes the batch. Re-running a PAID batch is a conflict.
func (r *Repo) MarkPayoutBatchPaid(ctx context.Context, batchID, utrRef, actorID, allowedDistrict string) (PayoutBatch, error) {
	if err := r.ready(); err != nil {
		return PayoutBatch{}, err
	}
	utr := strings.ToUpper(strings.TrimSpace(utrRef))
	if utr == "" {
		return PayoutBatch{}, fmt.Errorf("%w: UTR reference is required to mark a batch paid", ErrConflict)
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return PayoutBatch{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var riderID, status string
	var startDate, endDate time.Time
	err = tx.QueryRow(ctx, `
		select rider_id, status, period_start, period_end
		  from delivery.payout_batches
		 where batch_id = $1 and ($2 = '' or district_code = $2)
		 for update`, batchID, allowedDistrict).Scan(&riderID, &status, &startDate, &endDate)
	if errors.Is(err, pgx.ErrNoRows) {
		return PayoutBatch{}, ErrNotFound
	}
	if err != nil {
		return PayoutBatch{}, err
	}
	if status == "PAID" {
		return PayoutBatch{}, fmt.Errorf("%w: payout batch is already PAID", ErrConflict)
	}
	var locked int
	if err := tx.QueryRow(ctx, `
		select 1 from delivery.delivery_boys where rider_id=$1 for update`, riderID).Scan(&locked); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return PayoutBatch{}, ErrNotFound
		}
		return PayoutBatch{}, err
	}
	start := time.Date(startDate.Year(), startDate.Month(), startDate.Day(), 0, 0, 0, 0, istZone)
	endExclusive := time.Date(endDate.Year(), endDate.Month(), endDate.Day(), 0, 0, 0, 0, istZone).AddDate(0, 0, 1)

	rows, err := tx.Query(ctx, `
		select p.payout_id, greatest(0, p.total_paisa - p.paid_amount_paisa)
		  from delivery.delivery_payouts p
		  left join delivery.delivery_orders o on o.order_id = p.order_id
		 where p.rider_id = $1
		   and p.status <> 'VOIDED' and p.voided_at is null
		   and p.status <> 'PAID'
		   and p.payout_batch_id is null
		   and (o.completed_at is null or (o.completed_at >= $2 and o.completed_at < $3))
		 for update of p`, riderID, start, endExclusive)
	if err != nil {
		return PayoutBatch{}, err
	}
	var payoutIDs []string
	var gross int64
	for rows.Next() {
		var id string
		var amt int64
		if err := rows.Scan(&id, &amt); err != nil {
			rows.Close()
			return PayoutBatch{}, err
		}
		payoutIDs = append(payoutIDs, id)
		gross += amt
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return PayoutBatch{}, err
	}

	incRows, err := tx.Query(ctx, `
		select incentive_id, amount_paisa
		  from delivery.rider_incentives
		 where rider_id = $1 and status = 'ACCRUED'
		   and period_start >= $2 and period_start < $3
		 for update`, riderID, start, endExclusive)
	if err != nil {
		return PayoutBatch{}, err
	}
	var incentiveIDs []string
	var bonus int64
	for incRows.Next() {
		var id string
		var amt int64
		if err := incRows.Scan(&id, &amt); err != nil {
			incRows.Close()
			return PayoutBatch{}, err
		}
		incentiveIDs = append(incentiveIDs, id)
		bonus += amt
	}
	incRows.Close()
	if err := incRows.Err(); err != nil {
		return PayoutBatch{}, err
	}

	held, err := r.riderHeldCOD(ctx, tx, riderID)
	if err != nil {
		return PayoutBatch{}, err
	}
	deducted, net, carry := computePayoutBatch(gross, bonus, held)

	if len(payoutIDs) > 0 {
		if _, err := tx.Exec(ctx, `
			update delivery.delivery_payouts
			   set status='PAID', paid_at=now(), paid_amount_paisa=total_paisa,
			       paid_by=$3, payout_batch_id=$2, updated_at=now()
			 where payout_id = any($1::text[])`, payoutIDs, batchID, actorID); err != nil {
			return PayoutBatch{}, err
		}
	}
	if len(incentiveIDs) > 0 {
		if _, err := tx.Exec(ctx, `
			update delivery.rider_incentives
			   set status='PAID', paid_at=now(), payout_batch_id=$2
			 where incentive_id = any($1::text[])`, incentiveIDs, batchID); err != nil {
			return PayoutBatch{}, err
		}
	}
	if _, err := tx.Exec(ctx, `
		update delivery.payout_batches
		   set status='PAID', gross_earnings_paisa=$2, bonus_paisa=$3,
		       held_cod_deducted_paisa=$4, net_payable_paisa=$5, carry_forward_debt_paisa=$6,
		       utr_ref=$7, paid_by=$8, paid_at=now(), updated_at=now()
		 where batch_id=$1`, batchID, gross, bonus, deducted, net, carry, utr, actorID); err != nil {
		if isUniqueViolation(err) {
			return PayoutBatch{}, ErrDuplicateUTR
		}
		return PayoutBatch{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		if isUniqueViolation(err) {
			return PayoutBatch{}, ErrDuplicateUTR
		}
		return PayoutBatch{}, err
	}
	return r.PayoutBatchByID(ctx, batchID)
}

// SetPayoutBatchStatus moves a non-PAID batch to ON_HOLD or FAILED with an operator note.
func (r *Repo) SetPayoutBatchStatus(ctx context.Context, batchID, status, note, actorID, allowedDistrict string) (PayoutBatch, error) {
	if err := r.ready(); err != nil {
		return PayoutBatch{}, err
	}
	status = strings.ToUpper(strings.TrimSpace(status))
	if status != "ON_HOLD" && status != "FAILED" {
		return PayoutBatch{}, fmt.Errorf("%w: status must be ON_HOLD or FAILED", ErrConflict)
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return PayoutBatch{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var current string
	err = tx.QueryRow(ctx, `
		select status from delivery.payout_batches
		 where batch_id=$1 and ($2 = '' or district_code = $2) for update`, batchID, allowedDistrict).Scan(&current)
	if errors.Is(err, pgx.ErrNoRows) {
		return PayoutBatch{}, ErrNotFound
	}
	if err != nil {
		return PayoutBatch{}, err
	}
	if current == "PAID" {
		return PayoutBatch{}, fmt.Errorf("%w: a PAID batch is immutable", ErrConflict)
	}
	if _, err := tx.Exec(ctx, `
		update delivery.payout_batches set status=$2, note=$3, updated_at=now() where batch_id=$1`,
		batchID, status, strings.TrimSpace(note)); err != nil {
		return PayoutBatch{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return PayoutBatch{}, err
	}
	return r.PayoutBatchByID(ctx, batchID)
}

// ListPayoutBatches lists batches for a district ("" = all) and optionally one rider.
func (r *Repo) ListPayoutBatches(ctx context.Context, allowedDistrict, riderID string, limit int) ([]PayoutBatch, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	rows, err := r.pool.Query(ctx, `
		select `+payoutBatchColumns+`
		  from delivery.payout_batches pb
		  left join delivery.delivery_boys b on b.rider_id = pb.rider_id
		 where ($1 = '' or pb.district_code = $1)
		   and ($2 = '' or pb.rider_id = $2)
		 order by pb.period_start desc, pb.created_at desc
		 limit $3`, allowedDistrict, riderID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PayoutBatch{}
	for rows.Next() {
		b, err := scanPayoutBatch(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

// RiderIncentivesSummary returns accrued and paid bonus totals for the rider's payout screen.
func (r *Repo) RiderIncentivesSummary(ctx context.Context, riderID string) (accrued, paid int64, err error) {
	if err := r.ready(); err != nil {
		return 0, 0, err
	}
	err = r.pool.QueryRow(ctx, `
		select coalesce(sum(case when status='ACCRUED' then amount_paisa else 0 end), 0),
		       coalesce(sum(case when status='PAID' then amount_paisa else 0 end), 0)
		  from delivery.rider_incentives where rider_id=$1`, riderID).Scan(&accrued, &paid)
	return accrued, paid, err
}

func (r *Repo) riderUserID(ctx context.Context, riderID string) (string, error) {
	var userID string
	err := r.pool.QueryRow(ctx, `
		select coalesce(user_id, '') from delivery.delivery_boys where rider_id=$1`, riderID).Scan(&userID)
	return userID, err
}
