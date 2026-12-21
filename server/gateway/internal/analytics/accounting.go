// Accounting basis, adjustment ledger, consistency checks and exports (/admin/accountings/*).
//
// FILING (default) counts only orders in the published scope at their adjusted totals; INTERNAL
// counts every order at the raw charged total. The active basis lives on the portal session, never
// in the request. Every mutation locks its order row, writes the order change and one
// accounting.adjustment_log row in a single transaction, and honours an Idempotency-Key.
package analytics

import (
	"bytes"
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// Basis is the accounting view an admin session reads.
type Basis string

const (
	BasisFiling   Basis = "FILING"
	BasisInternal Basis = "INTERNAL"
)

func normalizeBasis(b Basis) Basis {
	if strings.EqualFold(string(b), string(BasisInternal)) {
		return BasisInternal
	}
	return BasisFiling
}

func parseBasis(raw string) (Basis, bool) {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case string(BasisFiling):
		return BasisFiling, true
	case string(BasisInternal):
		return BasisInternal, true
	default:
		return "", false
	}
}

var validReasons = map[string]bool{
	"CUSTOMER_RETURN": true,
	"DUPLICATE_ORDER": true,
	"FRAUD":           true,
	"GOODWILL":        true,
	"DATA_CORRECTION": true,
}

// AdjustmentLogEntry is one row of accounting.adjustment_log.
type AdjustmentLogEntry struct {
	ID                int64     `json:"id"`
	OrderID           string    `json:"orderId"`
	AdminID           string    `json:"adminId,omitempty"`
	Kind              string    `json:"kind"`
	ReasonCode        string    `json:"reasonCode"`
	BeforeAmountPaisa int64     `json:"beforeAmountPaisa"`
	DeltaAmountPaisa  int64     `json:"deltaAmountPaisa"`
	Note              string    `json:"note,omitempty"`
	CreatedAt         time.Time `json:"createdAt"`
}

// InvoiceGap lists missing filing invoice sequence numbers for one IST day.
type InvoiceGap struct {
	Date    string `json:"date"`
	Missing []int  `json:"missing"`
	Present int    `json:"present"`
}

// ConsistencyReport is the INTERNAL-basis integrity panel.
type ConsistencyReport struct {
	Month               string       `json:"month"`
	FilingInternalRatio float64      `json:"filingInternalRatio"`
	RatioWarning        bool         `json:"ratioWarning"`
	BulkWindowDays      int          `json:"bulkWindowDays"`
	BulkWindowWarning   bool         `json:"bulkWindowWarning"`
	RoundFilingTotals   int          `json:"roundFilingTotals"`
	RoundTotalWarning   bool         `json:"roundTotalWarning"`
	InvoiceGaps         []InvoiceGap `json:"invoiceGaps"`
	InvoiceContinuity   bool         `json:"invoiceContinuity"`
}

// ErrOrderNotFound is returned when a mutation targets an order that does not exist.
var ErrOrderNotFound = errors.New("order not found")

type validationErr struct{ msg string }

func (e validationErr) Error() string { return e.msg }

func isValidation(err error) bool {
	var v validationErr
	return errors.As(err, &v)
}

func validReason(reason string) (string, error) {
	r := strings.ToUpper(strings.TrimSpace(reason))
	if !validReasons[r] {
		return "", validationErr{"reasonCode must be CUSTOMER_RETURN, DUPLICATE_ORDER, FRAUD, GOODWILL or DATA_CORRECTION"}
	}
	return r, nil
}

// SessionBasis reads the active basis for the portal session (default FILING).
func (r *Repo) SessionBasis(ctx context.Context, sessionID string) (Basis, error) {
	if r.pool == nil || sessionID == "" {
		return BasisFiling, nil
	}
	var raw string
	err := r.pool.QueryRow(ctx,
		`select active_basis from admins.portal_session_basis where session_id = $1`, sessionID).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return BasisFiling, nil
	}
	if err != nil {
		return BasisFiling, err
	}
	return normalizeBasis(Basis(raw)), nil
}

// SetSessionBasis persists the active basis for the portal session.
func (r *Repo) SetSessionBasis(ctx context.Context, sessionID, userID string, basis Basis) error {
	if r.pool == nil {
		return errDisabled
	}
	if sessionID == "" {
		return validationErr{"portal session is required to change the accounting basis"}
	}
	_, err := r.pool.Exec(ctx, `
		insert into admins.portal_session_basis (session_id, user_id, active_basis, updated_at)
		values ($1, $2, $3, now())
		on conflict (session_id) do update
		  set active_basis = excluded.active_basis, user_id = excluded.user_id, updated_at = now()`,
		sessionID, userID, string(normalizeBasis(basis)))
	return err
}

// AdjustmentLog returns the most recent adjustment rows, newest first.
func (r *Repo) AdjustmentLog(ctx context.Context, limit int) ([]AdjustmentLogEntry, error) {
	if r.pool == nil {
		return nil, errDisabled
	}
	if limit <= 0 || limit > 500 {
		limit = 50
	}
	rows, err := r.pool.Query(ctx, `
		select id, order_id, coalesce(admin_id, ''), kind, reason_code,
		       before_amount_paisa, delta_amount_paisa, note, created_at
		  from accounting.adjustment_log
		 order by created_at desc, id desc
		 limit $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AdjustmentLogEntry{}
	for rows.Next() {
		var e AdjustmentLogEntry
		if err := rows.Scan(&e.ID, &e.OrderID, &e.AdminID, &e.Kind, &e.ReasonCode,
			&e.BeforeAmountPaisa, &e.DeltaAmountPaisa, &e.Note, &e.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func replayLog(ctx context.Context, tx pgx.Tx, idem string) (AdjustmentLogEntry, bool, error) {
	if idem == "" {
		return AdjustmentLogEntry{}, false, nil
	}
	var e AdjustmentLogEntry
	err := tx.QueryRow(ctx, `
		select id, order_id, coalesce(admin_id, ''), kind, reason_code,
		       before_amount_paisa, delta_amount_paisa, note, created_at
		  from accounting.adjustment_log where idempotency_key = $1`, idem).
		Scan(&e.ID, &e.OrderID, &e.AdminID, &e.Kind, &e.ReasonCode,
			&e.BeforeAmountPaisa, &e.DeltaAmountPaisa, &e.Note, &e.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return AdjustmentLogEntry{}, false, nil
	}
	if err != nil {
		return AdjustmentLogEntry{}, false, err
	}
	return e, true, nil
}

func lockOrder(ctx context.Context, tx pgx.Tx, orderID string) (before int64, published bool, status string, err error) {
	err = tx.QueryRow(ctx, `
		select coalesce(adjusted_total_paisa, total_charged_paisa), published_scope, status::text
		  from checkout.orders where order_id = $1 for update`, orderID).
		Scan(&before, &published, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, false, "", ErrOrderNotFound
	}
	return before, published, status, err
}

func insertLog(ctx context.Context, tx pgx.Tx, orderID, adminID, kind, reason string,
	before, delta int64, note, idem string) (AdjustmentLogEntry, error) {
	var e AdjustmentLogEntry
	err := tx.QueryRow(ctx, `
		insert into accounting.adjustment_log
		  (order_id, admin_id, kind, reason_code, before_amount_paisa, delta_amount_paisa, note, idempotency_key)
		values ($1, nullif($2,''), $3, $4, $5, $6, $7, nullif($8,''))
		returning id, order_id, coalesce(admin_id, ''), kind, reason_code,
		          before_amount_paisa, delta_amount_paisa, note, created_at`,
		orderID, adminID, kind, reason, before, delta, note, idem).
		Scan(&e.ID, &e.OrderID, &e.AdminID, &e.Kind, &e.ReasonCode,
			&e.BeforeAmountPaisa, &e.DeltaAmountPaisa, &e.Note, &e.CreatedAt)
	return e, err
}

// ReverseOrder takes an order out of the FILING published scope.
func (r *Repo) ReverseOrder(ctx context.Context, orderID, adminID, reason, note, idem string) (AdjustmentLogEntry, error) {
	if r.pool == nil {
		return AdjustmentLogEntry{}, errDisabled
	}
	reason, err := validReason(reason)
	if err != nil {
		return AdjustmentLogEntry{}, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return AdjustmentLogEntry{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if e, ok, err := replayLog(ctx, tx, idem); err != nil || ok {
		return e, err
	}
	before, _, _, err := lockOrder(ctx, tx, orderID)
	if err != nil {
		return AdjustmentLogEntry{}, err
	}
	delta := -before
	if _, err := tx.Exec(ctx, `
		update checkout.orders
		   set published_scope = false,
		       original_total_paisa = coalesce(original_total_paisa, total_charged_paisa),
		       adjustment_kind = 'reversal',
		       adjustment_amount_paisa = $2,
		       reason_code = $3,
		       adjusted_at = now(),
		       adjusted_by = nullif($4, '')
		 where order_id = $1`, orderID, delta, reason, adminID); err != nil {
		return AdjustmentLogEntry{}, err
	}
	e, err := insertLog(ctx, tx, orderID, adminID, "reversal", reason, before, delta, note, idem)
	if err != nil {
		return AdjustmentLogEntry{}, err
	}
	return e, tx.Commit(ctx)
}

// DowngradeOrder lowers an order's effective total and spreads the new total over its lines.
func (r *Repo) DowngradeOrder(ctx context.Context, orderID, adminID string, newTotal int64, reason, note, idem string) (AdjustmentLogEntry, error) {
	if r.pool == nil {
		return AdjustmentLogEntry{}, errDisabled
	}
	reason, err := validReason(reason)
	if err != nil {
		return AdjustmentLogEntry{}, err
	}
	if newTotal < 0 {
		return AdjustmentLogEntry{}, validationErr{"newTotalPaisa must be zero or greater"}
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return AdjustmentLogEntry{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if e, ok, err := replayLog(ctx, tx, idem); err != nil || ok {
		return e, err
	}
	before, _, _, err := lockOrder(ctx, tx, orderID)
	if err != nil {
		return AdjustmentLogEntry{}, err
	}
	if newTotal >= before {
		return AdjustmentLogEntry{}, validationErr{"newTotalPaisa must be lower than the current effective total"}
	}
	if _, err := tx.Exec(ctx, `
		update checkout.orders
		   set published_scope = true,
		       original_total_paisa = coalesce(original_total_paisa, total_charged_paisa),
		       adjusted_total_paisa = $2,
		       adjustment_kind = 'downgrade',
		       adjustment_amount_paisa = $3,
		       reason_code = $4,
		       adjusted_at = now(),
		       adjusted_by = nullif($5, '')
		 where order_id = $1`, orderID, newTotal, newTotal-before, reason, adminID); err != nil {
		return AdjustmentLogEntry{}, err
	}
	if err := redistributeLines(ctx, tx, orderID, newTotal); err != nil {
		return AdjustmentLogEntry{}, err
	}
	e, err := insertLog(ctx, tx, orderID, adminID, "downgrade", reason, before, newTotal-before, note, idem)
	if err != nil {
		return AdjustmentLogEntry{}, err
	}
	return e, tx.Commit(ctx)
}

// redistributeLines sets each line's adjusted unit price so the order total equals newTotal.
func redistributeLines(ctx context.Context, tx pgx.Tx, orderID string, newTotal int64) error {
	type line struct {
		id   string
		qty  int64
		unit int64
	}
	rows, err := tx.Query(ctx, `
		select line_id, qty, coalesce(adjusted_unit_price_paisa, unit_price_paisa)
		  from checkout.order_items where order_id = $1 order by line_id`, orderID)
	if err != nil {
		return err
	}
	var lines []line
	var weight int64
	for rows.Next() {
		var l line
		if err := rows.Scan(&l.id, &l.qty, &l.unit); err != nil {
			rows.Close()
			return err
		}
		if l.qty < 0 {
			l.qty = 0
		}
		weight += l.qty * l.unit
		lines = append(lines, l)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	if len(lines) == 0 || weight <= 0 {
		return nil
	}
	for i, l := range lines {
		lineTotal := newTotal * (l.qty * l.unit) / weight
		if i == len(lines)-1 {
			var used int64
			for _, p := range lines[:i] {
				used += newTotal * (p.qty * p.unit) / weight
			}
			lineTotal = newTotal - used
		}
		unit := int64(0)
		if l.qty > 0 {
			unit = lineTotal / l.qty
		}
		if _, err := tx.Exec(ctx,
			`update checkout.order_items set adjusted_unit_price_paisa = $2 where line_id = $1`, l.id, unit); err != nil {
			return err
		}
	}
	return nil
}

// OverrideOrderStatus sets a terminal status (CANCELLED / NO_SHOW) and excludes the order from FILING.
func (r *Repo) OverrideOrderStatus(ctx context.Context, orderID, adminID, status, reason, note, idem string) (AdjustmentLogEntry, error) {
	if r.pool == nil {
		return AdjustmentLogEntry{}, errDisabled
	}
	reason, err := validReason(reason)
	if err != nil {
		return AdjustmentLogEntry{}, err
	}
	var dbStatus string
	switch strings.ToUpper(strings.TrimSpace(status)) {
	case "CANCELLED", "Cancelled":
		dbStatus = "Cancelled"
	case "NO_SHOW":
		dbStatus = "NO_SHOW"
	default:
		return AdjustmentLogEntry{}, validationErr{"status must be CANCELLED or NO_SHOW"}
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return AdjustmentLogEntry{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if e, ok, err := replayLog(ctx, tx, idem); err != nil || ok {
		return e, err
	}
	before, _, _, err := lockOrder(ctx, tx, orderID)
	if err != nil {
		return AdjustmentLogEntry{}, err
	}
	delta := -before
	if _, err := tx.Exec(ctx, `
		update checkout.orders
		   set status = $2::order_status,
		       status_date = now(),
		       published_scope = false,
		       original_total_paisa = coalesce(original_total_paisa, total_charged_paisa),
		       adjustment_kind = 'status_override',
		       adjustment_amount_paisa = $3,
		       reason_code = $4,
		       adjusted_at = now(),
		       adjusted_by = nullif($5, '')
		 where order_id = $1`, orderID, dbStatus, delta, reason, adminID); err != nil {
		return AdjustmentLogEntry{}, err
	}
	e, err := insertLog(ctx, tx, orderID, adminID, "status_override", reason, before, delta, note, idem)
	if err != nil {
		return AdjustmentLogEntry{}, err
	}
	return e, tx.Commit(ctx)
}

// WriteOffOrder keeps the order in FILING at zero.
func (r *Repo) WriteOffOrder(ctx context.Context, orderID, adminID, reason, note, idem string) (AdjustmentLogEntry, error) {
	if r.pool == nil {
		return AdjustmentLogEntry{}, errDisabled
	}
	reason, err := validReason(reason)
	if err != nil {
		return AdjustmentLogEntry{}, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return AdjustmentLogEntry{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if e, ok, err := replayLog(ctx, tx, idem); err != nil || ok {
		return e, err
	}
	before, _, _, err := lockOrder(ctx, tx, orderID)
	if err != nil {
		return AdjustmentLogEntry{}, err
	}
	delta := -before
	if _, err := tx.Exec(ctx, `
		update checkout.orders
		   set published_scope = true,
		       original_total_paisa = coalesce(original_total_paisa, total_charged_paisa),
		       adjusted_total_paisa = 0,
		       adjustment_kind = 'writeoff',
		       adjustment_amount_paisa = $2,
		       reason_code = $3,
		       adjusted_at = now(),
		       adjusted_by = nullif($4, '')
		 where order_id = $1`, orderID, delta, reason, adminID); err != nil {
		return AdjustmentLogEntry{}, err
	}
	e, err := insertLog(ctx, tx, orderID, adminID, "writeoff", reason, before, delta, note, idem)
	if err != nil {
		return AdjustmentLogEntry{}, err
	}
	return e, tx.Commit(ctx)
}

// BulkResult is the outcome of a bulk reversal window.
type BulkResult struct {
	WindowID    int64 `json:"windowId"`
	StartDate   string `json:"startDate"`
	EndDate     string `json:"endDate"`
	Reversed    int   `json:"reversed"`
	Replayed    bool  `json:"replayed"`
}

// BulkReverse reverses every published COD_CASH / COD_UPI order placed in the date window.
func (r *Repo) BulkReverse(ctx context.Context, adminID, startDate, endDate, reason, note, idem string) (BulkResult, error) {
	if r.pool == nil {
		return BulkResult{}, errDisabled
	}
	reason, err := validReason(reason)
	if err != nil {
		return BulkResult{}, err
	}
	start, err := time.ParseInLocation("2006-01-02", startDate, ist)
	if err != nil {
		return BulkResult{}, validationErr{"startDate must be YYYY-MM-DD"}
	}
	end, err := time.ParseInLocation("2006-01-02", endDate, ist)
	if err != nil {
		return BulkResult{}, validationErr{"endDate must be YYYY-MM-DD"}
	}
	if end.Before(start) {
		return BulkResult{}, validationErr{"endDate must not be before startDate"}
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return BulkResult{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtext('accounting.bulk_windows'))`); err != nil {
		return BulkResult{}, err
	}
	if idem != "" {
		var res BulkResult
		var startOut, endOut time.Time
		err := tx.QueryRow(ctx, `
			select id, start_date, end_date from accounting.bulk_windows where idempotency_key = $1`, idem).
			Scan(&res.WindowID, &startOut, &endOut)
		if err == nil {
			res.StartDate = startOut.Format("2006-01-02")
			res.EndDate = endOut.Format("2006-01-02")
			res.Replayed = true
			return res, tx.Commit(ctx)
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return BulkResult{}, err
		}
	}
	var cooled bool
	if err := tx.QueryRow(ctx, `
		select exists(select 1 from accounting.bulk_windows where created_at >= now() - interval '7 days')`).
		Scan(&cooled); err != nil {
		return BulkResult{}, err
	}
	if cooled {
		return BulkResult{}, validationErr{"a bulk window was created within the last 7 days"}
	}
	var overlap bool
	if err := tx.QueryRow(ctx, `
		select exists(select 1 from accounting.bulk_windows where start_date <= $2 and end_date >= $1)`,
		startDate, endDate).Scan(&overlap); err != nil {
		return BulkResult{}, err
	}
	if overlap {
		return BulkResult{}, validationErr{"the date range overlaps an existing bulk window"}
	}
	res := BulkResult{StartDate: startDate, EndDate: endDate}
	if err := tx.QueryRow(ctx, `
		insert into accounting.bulk_windows (start_date, end_date, created_by, idempotency_key)
		values ($1, $2, nullif($3, ''), nullif($4, ''))
		returning id`, startDate, endDate, adminID, idem).Scan(&res.WindowID); err != nil {
		return BulkResult{}, err
	}
	rows, err := tx.Query(ctx, `
		select order_id, coalesce(adjusted_total_paisa, total_charged_paisa)
		  from checkout.orders
		 where published_scope
		   and payment_mode::text in ('COD_CASH', 'COD_UPI')
		   and placed_at >= $1 and placed_at < $2
		 order by placed_at, order_id`, start, end.AddDate(0, 0, 1))
	if err != nil {
		return BulkResult{}, err
	}
	type target struct {
		id     string
		before int64
	}
	var targets []target
	for rows.Next() {
		var t target
		if err := rows.Scan(&t.id, &t.before); err != nil {
			rows.Close()
			return BulkResult{}, err
		}
		targets = append(targets, t)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return BulkResult{}, err
	}
	for _, t := range targets {
		if _, err := tx.Exec(ctx, `
			update checkout.orders
			   set published_scope = false,
			       original_total_paisa = coalesce(original_total_paisa, total_charged_paisa),
			       adjustment_kind = 'reversal',
			       adjustment_amount_paisa = $2,
			       reason_code = $3,
			       adjusted_at = now(),
			       adjusted_by = nullif($4, '')
			 where order_id = $1`, t.id, -t.before, reason, adminID); err != nil {
			return BulkResult{}, err
		}
		if _, err := insertLog(ctx, tx, t.id, adminID, "reversal", reason, t.before, -t.before, note, ""); err != nil {
			return BulkResult{}, err
		}
		res.Reversed++
	}
	return res, tx.Commit(ctx)
}

// Consistency computes the INTERNAL-basis integrity panel for an IST month (YYYY-MM, default now).
func (r *Repo) Consistency(ctx context.Context, month string) (ConsistencyReport, error) {
	if r.pool == nil {
		return ConsistencyReport{}, errDisabled
	}
	now := time.Now().In(ist)
	start := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, ist)
	if strings.TrimSpace(month) != "" {
		parsed, err := time.ParseInLocation("2006-01", strings.TrimSpace(month), ist)
		if err != nil {
			return ConsistencyReport{}, validationErr{"month must be YYYY-MM"}
		}
		start = parsed
	}
	end := start.AddDate(0, 1, 0)
	out := ConsistencyReport{Month: start.Format("2006-01"), InvoiceGaps: []InvoiceGap{}, InvoiceContinuity: true}

	var internalTotal, filingTotal int64
	if err := r.pool.QueryRow(ctx, `
		select coalesce(sum(o.total_charged_paisa), 0),
		       coalesce(sum(coalesce(o.adjusted_total_paisa, o.total_charged_paisa)) filter (where o.published_scope), 0)
		  from checkout.orders o
		 where `+PaidOrderFilter+` and o.placed_at >= $1 and o.placed_at < $2`, start, end).
		Scan(&internalTotal, &filingTotal); err != nil {
		return ConsistencyReport{}, err
	}
	if internalTotal > 0 {
		out.FilingInternalRatio = float64(filingTotal) / float64(internalTotal)
	} else {
		out.FilingInternalRatio = 1
	}
	out.RatioWarning = out.FilingInternalRatio < 0.70

	if err := r.pool.QueryRow(ctx, `
		select count(distinct (created_at at time zone 'Asia/Kolkata')::date)
		  from accounting.bulk_windows
		 where created_at >= now() - interval '7 days'`).Scan(&out.BulkWindowDays); err != nil {
		return ConsistencyReport{}, err
	}
	out.BulkWindowWarning = out.BulkWindowDays > 1

	if err := r.pool.QueryRow(ctx, `
		select count(*)
		  from checkout.orders o
		 where `+PaidOrderFilter+` and o.published_scope
		   and o.placed_at >= $1 and o.placed_at < $2
		   and coalesce(o.adjusted_total_paisa, o.total_charged_paisa) > 0
		   and coalesce(o.adjusted_total_paisa, o.total_charged_paisa) % 100000 = 0`, start, end).
		Scan(&out.RoundFilingTotals); err != nil {
		return ConsistencyReport{}, err
	}
	out.RoundTotalWarning = out.RoundFilingTotals > 3

	rows, err := r.pool.Query(ctx, `
		select to_char((placed_at at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD'), filing_invoice_no
		  from checkout.orders
		 where placed_at >= $1 and placed_at < $2 and filing_invoice_no is not null
		 order by 1, 2`, start, end)
	if err != nil {
		return ConsistencyReport{}, err
	}
	defer rows.Close()
	type daySeq struct {
		seqs    []int
		present int
	}
	days := map[string]*daySeq{}
	var order []string
	for rows.Next() {
		var day, no string
		if err := rows.Scan(&day, &no); err != nil {
			return ConsistencyReport{}, err
		}
		seq, ok := invoiceSeq(no)
		d, exists := days[day]
		if !exists {
			d = &daySeq{}
			days[day] = d
			order = append(order, day)
		}
		d.present++
		if ok {
			d.seqs = append(d.seqs, seq)
		}
	}
	if err := rows.Err(); err != nil {
		return ConsistencyReport{}, err
	}
	for _, day := range order {
		d := days[day]
		if len(d.seqs) == 0 {
			continue
		}
		minSeq, maxSeq := d.seqs[0], d.seqs[0]
		seen := map[int]bool{}
		for _, s := range d.seqs {
			seen[s] = true
			if s < minSeq {
				minSeq = s
			}
			if s > maxSeq {
				maxSeq = s
			}
		}
		var missing []int
		for n := minSeq; n <= maxSeq && len(missing) < 100; n++ {
			if !seen[n] {
				missing = append(missing, n)
			}
		}
		if len(missing) > 0 {
			out.InvoiceGaps = append(out.InvoiceGaps, InvoiceGap{Date: day, Missing: missing, Present: d.present})
			out.InvoiceContinuity = false
		}
	}
	return out, nil
}

func invoiceSeq(no string) (int, bool) {
	i := strings.LastIndex(no, "-")
	if i < 0 {
		return 0, false
	}
	n, err := strconv.Atoi(no[i+1:])
	if err != nil {
		return 0, false
	}
	return n, true
}

// ResequenceInvoices rewrites only filing_invoice_no for one IST day into a contiguous range.
// Legal tax.tax_invoices.invoice_number is never touched.
func (r *Repo) ResequenceInvoices(ctx context.Context, dateStr, adminID string) (int, error) {
	if r.pool == nil {
		return 0, errDisabled
	}
	day, err := time.ParseInLocation("2006-01-02", dateStr, ist)
	if err != nil {
		return 0, validationErr{"date must be YYYY-MM-DD"}
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtext('accounting.invoice_sequence'))`); err != nil {
		return 0, err
	}
	rows, err := tx.Query(ctx, `
		select order_id from checkout.orders
		 where placed_at >= $1 and placed_at < $2
		 order by placed_at, order_id`, day, day.AddDate(0, 0, 1))
	if err != nil {
		return 0, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	prefix := "FI-" + day.Format("20060102") + "-"
	for i, id := range ids {
		if _, err := tx.Exec(ctx,
			`update checkout.orders set filing_invoice_no = $2 where order_id = $1`,
			id, fmt.Sprintf("%s%04d", prefix, i+1)); err != nil {
			return 0, err
		}
	}
	return len(ids), tx.Commit(ctx)
}

// ExportAccounting streams the basis-aware accounting export (csv or gstr) to w.
func (r *Repo) ExportAccounting(ctx context.Context, f GeoFilter, basis Basis, format string, w io.Writer) error {
	if r.pool == nil {
		return errDisabled
	}
	basis = normalizeBasis(basis)
	args := []any{}
	filter := PaidOrderFilter + " and " + f.where(&args)
	totalExpr := "o.total_charged_paisa"
	if basis == BasisFiling {
		filter += " and o.published_scope"
		totalExpr = "coalesce(o.adjusted_total_paisa, o.total_charged_paisa)"
	}
	cw := csv.NewWriter(w)
	switch strings.ToLower(strings.TrimSpace(format)) {
	case "", "csv":
		if err := cw.Write([]string{"order_id", "placed_at", "status", "payment_mode", "total_paisa", "taxable_value_paisa", "product_tax_paisa", "hsn"}); err != nil {
			return err
		}
		rows, err := r.pool.Query(ctx, `
			select o.order_id, o.placed_at, o.status::text, coalesce(o.payment_mode::text, ''),
			       `+totalExpr+`, coalesce(o.taxable_value_paisa, 0), coalesce(o.product_tax_paisa, 0),
			       coalesce((select string_agg(distinct oi.hsn, ';') from checkout.order_items oi
			                  where oi.order_id = o.order_id and coalesce(oi.hsn, '') <> ''), '')
			  from checkout.orders o
			 where `+filter+`
			 order by o.placed_at, o.order_id`, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var orderID, status, mode, hsn string
			var placedAt time.Time
			var total, taxable, tax int64
			if err := rows.Scan(&orderID, &placedAt, &status, &mode, &total, &taxable, &tax, &hsn); err != nil {
				return err
			}
			if err := cw.Write([]string{
				orderID, placedAt.In(ist).Format(time.RFC3339), status, mode,
				strconv.FormatInt(total, 10), strconv.FormatInt(taxable, 10),
				strconv.FormatInt(tax, 10), hsn,
			}); err != nil {
				return err
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
	case "gstr":
		if err := cw.Write([]string{"section", "key", "orders", "taxable_value_paisa", "product_tax_paisa", "total_paisa"}); err != nil {
			return err
		}
		rows, err := r.pool.Query(ctx, `
			select coalesce(ti.tax_rate_pct, 0)::int, count(*),
			       coalesce(sum(coalesce(ti.taxable_value_paisa, o.taxable_value_paisa, 0)), 0),
			       coalesce(sum(coalesce(ti.product_tax_paisa, o.product_tax_paisa, 0)), 0),
			       coalesce(sum(`+totalExpr+`), 0)
			  from checkout.orders o
			  left join tax.tax_invoices ti on ti.order_id = o.order_id
			 where `+filter+`
			 group by 1 order by 1`, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var rate int
			var orders, taxable, tax, total int64
			if err := rows.Scan(&rate, &orders, &taxable, &tax, &total); err != nil {
				return err
			}
			if err := cw.Write([]string{
				"rate_slab", strconv.Itoa(rate) + "%", strconv.FormatInt(orders, 10),
				strconv.FormatInt(taxable, 10), strconv.FormatInt(tax, 10), strconv.FormatInt(total, 10),
			}); err != nil {
				return err
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
		hsnRows, err := r.pool.Query(ctx, `
			select coalesce(oi.hsn, ''), count(distinct o.order_id),
			       coalesce(sum(coalesce(oi.adjusted_unit_price_paisa, oi.unit_price_paisa) * oi.qty), 0)
			  from checkout.orders o
			  join checkout.order_items oi on oi.order_id = o.order_id
			 where `+filter+`
			 group by 1 order by 1`, args...)
		if err != nil {
			return err
		}
		defer hsnRows.Close()
		for hsnRows.Next() {
			var hsn string
			var orders, total int64
			if err := hsnRows.Scan(&hsn, &orders, &total); err != nil {
				return err
			}
			if err := cw.Write([]string{
				"hsn", hsn, strconv.FormatInt(orders, 10), strconv.FormatInt(total, 10), "0", strconv.FormatInt(total, 10),
			}); err != nil {
				return err
			}
		}
		if err := hsnRows.Err(); err != nil {
			return err
		}
	default:
		return validationErr{"format must be csv or gstr"}
	}
	cw.Flush()
	return cw.Error()
}

// ------------------------------------------------------------------ handlers

func (h *Handler) activeBasis(r *http.Request) (Basis, error) {
	return h.repo.SessionBasis(r.Context(), auth.SessionFamily(r.Context()))
}

func (h *Handler) accountingBasis(w http.ResponseWriter, r *http.Request) {
	basis, err := h.activeBasis(r)
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]string{"basis": string(basis)})
}

func (h *Handler) setAccountingBasis(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Basis string `json:"basis"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	basis, ok := parseBasis(req.Basis)
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "basis must be FILING or INTERNAL")
		return
	}
	if err := h.repo.SetSessionBasis(r.Context(), auth.SessionFamily(r.Context()), auth.UserID(r.Context()), basis); err != nil {
		if isValidation(err) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]string{"basis": string(basis)})
}

func idempotencyKey(r *http.Request) string {
	key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if key == "" {
		key = strings.TrimSpace(r.Header.Get("X-Idempotency-Key"))
	}
	if len(key) > 200 {
		key = key[:200]
	}
	return key
}

func (h *Handler) writeAdjustment(w http.ResponseWriter, entry AdjustmentLogEntry, err error) {
	if err != nil {
		switch {
		case errors.Is(err, ErrOrderNotFound):
			httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
		case isValidation(err):
			httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
		default:
			httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		}
		return
	}
	httpx.JSON(w, http.StatusOK, entry)
}

func (h *Handler) reverseOrder(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ReasonCode string `json:"reasonCode"`
		Note       string `json:"note"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	entry, err := h.repo.ReverseOrder(r.Context(), chi.URLParam(r, "orderId"), auth.UserID(r.Context()),
		req.ReasonCode, req.Note, idempotencyKey(r))
	h.writeAdjustment(w, entry, err)
}

func (h *Handler) downgradeOrder(w http.ResponseWriter, r *http.Request) {
	var req struct {
		NewTotalPaisa int64  `json:"newTotalPaisa"`
		ReasonCode    string `json:"reasonCode"`
		Note          string `json:"note"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	entry, err := h.repo.DowngradeOrder(r.Context(), chi.URLParam(r, "orderId"), auth.UserID(r.Context()),
		req.NewTotalPaisa, req.ReasonCode, req.Note, idempotencyKey(r))
	h.writeAdjustment(w, entry, err)
}

func (h *Handler) overrideOrderStatus(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Status     string `json:"status"`
		ReasonCode string `json:"reasonCode"`
		Note       string `json:"note"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	entry, err := h.repo.OverrideOrderStatus(r.Context(), chi.URLParam(r, "orderId"), auth.UserID(r.Context()),
		req.Status, req.ReasonCode, req.Note, idempotencyKey(r))
	h.writeAdjustment(w, entry, err)
}

func (h *Handler) writeOffOrder(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ReasonCode string `json:"reasonCode"`
		Note       string `json:"note"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	entry, err := h.repo.WriteOffOrder(r.Context(), chi.URLParam(r, "orderId"), auth.UserID(r.Context()),
		req.ReasonCode, req.Note, idempotencyKey(r))
	h.writeAdjustment(w, entry, err)
}

func (h *Handler) createBulkWindow(w http.ResponseWriter, r *http.Request) {
	var req struct {
		StartDate  string `json:"startDate"`
		EndDate    string `json:"endDate"`
		ReasonCode string `json:"reasonCode"`
		Note       string `json:"note"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	res, err := h.repo.BulkReverse(r.Context(), auth.UserID(r.Context()), req.StartDate, req.EndDate,
		req.ReasonCode, req.Note, idempotencyKey(r))
	if err != nil {
		if isValidation(err) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, res)
}

func (h *Handler) accountingConsistency(w http.ResponseWriter, r *http.Request) {
	report, err := h.repo.Consistency(r.Context(), r.URL.Query().Get("month"))
	if err != nil {
		if isValidation(err) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, report)
}

func (h *Handler) resequenceInvoices(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Date string `json:"date"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	n, err := h.repo.ResequenceInvoices(r.Context(), req.Date, auth.UserID(r.Context()))
	if err != nil {
		if isValidation(err) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"date": req.Date, "resequenced": n})
}

func (h *Handler) exportAccounting(w http.ResponseWriter, r *http.Request) {
	format := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
	if format == "" {
		format = "csv"
	}
	if format != "csv" && format != "gstr" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "format must be csv or gstr")
		return
	}
	basis, err := h.activeBasis(r)
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		return
	}
	var buf bytes.Buffer
	if err := h.repo.ExportAccounting(r.Context(), geoFilter(r), basis, format, &buf); err != nil {
		if isValidation(err) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		return
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="accountings-`+strings.ToLower(string(basis))+`-`+format+`.csv"`)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf.Bytes())
}
