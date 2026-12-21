package checkout

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/faazio/server/gateway/internal/platform/razorpaypay"
)

// OrderAlertRefundFailed is the admins.order_alerts kind opened when a Razorpay refund could not
// be completed after its retry budget was spent.
const OrderAlertRefundFailed = "REFUND_FAILED"

const (
	RefundStatusPending  = "REFUND_PENDING"
	RefundStatusRefunded = "REFUNDED"
	RefundStatusFailed   = "REFUND_FAILED"

	refundMaxAttempts = 5
)

// RefundOutboxRow is one durable refund attempt in checkout.payment_refunds.
type RefundOutboxRow struct {
	RefundID          string
	PaymentID         string
	OrderID           string
	UserID            string
	AmountPaisa       int64
	Reason            string
	IdempotencyKey    string
	RazorpayPaymentID string
	RazorpayRefundID  string
	Attempts          int
	LastError         string
}

// refundSlug reduces a free-text reason to a stable token for the idempotency key so a retried
// cancel/reject with the same reason maps to the same Razorpay refund.
func refundSlug(reason string) string {
	var b strings.Builder
	for _, c := range strings.ToLower(strings.TrimSpace(reason)) {
		switch {
		case c >= 'a' && c <= 'z', c >= '0' && c <= '9', c == '_', c == '-':
			b.WriteRune(c)
		case c == ' ':
			b.WriteByte('_')
		}
		if b.Len() >= 32 {
			break
		}
	}
	if b.Len() == 0 {
		return "cancelled"
	}
	return b.String()
}

// RefundIdempotencyKey is the per-(payment, reason) key sent to Razorpay and stored in the outbox.
func RefundIdempotencyKey(paymentID, reason string) string {
	return "refund:" + paymentID + ":" + refundSlug(reason)
}

// enqueueOrderRefundsTx writes one refund outbox row per captured UPI payment and moves the
// payment ledger row to REFUND_PENDING inside the caller's order-state transaction. COD and
// unpaid orders never touch Razorpay. Re-running with the same reason is a no-op (unique key),
// and the partial unique index stops a second live/completed refund for the same payment.
func enqueueOrderRefundsTx(ctx context.Context, tx pgx.Tx, orderID, reason string) (int64, error) {
	if strings.TrimSpace(reason) == "" {
		reason = "cancelled"
	}
	_, err := tx.Exec(ctx, `
		with refundable as (
		  select p.id, p.order_id, p.user_id, p.amount_paisa, coalesce(p.razorpay_payment_id,'') as rzp
		    from checkout.payments p
		   where p.order_id = $1 and p.status = 'PAID' and p.method = 'UPI'
		     and coalesce(p.razorpay_payment_id,'') <> ''
		   for update of p
		),
		ins as (
		  insert into checkout.payment_refunds
		    (refund_id, payment_id, order_id, user_id, amount_paisa, reason, idempotency_key, razorpay_payment_id)
		  select 'rfd_' || replace(gen_random_uuid()::text, '-', ''), r.id, r.order_id, r.user_id, r.amount_paisa,
		         $2, 'refund:' || r.id || ':' || $3, r.rzp
		    from refundable r
		  on conflict do nothing
		  returning payment_id
		)
		update checkout.payments p
		   set status = 'REFUND_PENDING'
		  from ins
		 where p.id = ins.payment_id`, orderID, reason, refundSlug(reason))
	if err != nil {
		return 0, err
	}
	var total int64
	if err := tx.QueryRow(ctx, `
		select coalesce(sum(amount_paisa), 0)
		  from checkout.payment_refunds
		 where order_id = $1 and status in ('REFUND_PENDING', 'REFUNDED')`, orderID).Scan(&total); err != nil {
		return 0, err
	}
	return total, nil
}

// ClaimDueRefunds leases up to limit due REFUND_PENDING rows by bumping their attempt counter.
// FOR UPDATE SKIP LOCKED keeps two workers from refunding the same payment twice; the row's
// idempotency key makes a crash between the Razorpay call and the status write safe to retry.
func (r *Repo) ClaimDueRefunds(ctx context.Context, limit int) ([]RefundOutboxRow, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	if limit <= 0 {
		limit = 10
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	rows, err := tx.Query(ctx, `
		with due as (
		  select refund_id from checkout.payment_refunds
		   where status = 'REFUND_PENDING' and next_attempt_at <= now()
		   order by next_attempt_at
		   limit $1
		   for update skip locked
		)
		update checkout.payment_refunds r
		   set attempts = r.attempts + 1, updated_at = now()
		  from due
		 where r.refund_id = due.refund_id
		returning r.refund_id, r.payment_id, r.order_id, r.user_id, r.amount_paisa, r.reason,
		          r.idempotency_key, r.razorpay_payment_id, r.razorpay_refund_id, r.attempts, r.last_error`, limit)
	if err != nil {
		return nil, err
	}
	var out []RefundOutboxRow
	for rows.Next() {
		var row RefundOutboxRow
		if err := rows.Scan(&row.RefundID, &row.PaymentID, &row.OrderID, &row.UserID, &row.AmountPaisa,
			&row.Reason, &row.IdempotencyKey, &row.RazorpayPaymentID, &row.RazorpayRefundID,
			&row.Attempts, &row.LastError); err != nil {
			rows.Close()
			return nil, err
		}
		out = append(out, row)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return out, nil
}

// MarkRefundRefunded finalizes a refund (Razorpay confirmed it) and flips its payment row to
// REFUNDED. Idempotent: a second confirm (worker + webhook) is a no-op. Resolves the failure alert.
func (r *Repo) MarkRefundRefunded(ctx context.Context, refundID, rzpRefundID string) error {
	if r.pool == nil {
		return fmt.Errorf("checkout: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var orderID, paymentID string
	err = tx.QueryRow(ctx, `
		update checkout.payment_refunds
		   set status = 'REFUNDED',
		       razorpay_refund_id = case when $2 <> '' then $2 else razorpay_refund_id end,
		       last_error = '',
		       updated_at = now()
		 where refund_id = $1 and status = 'REFUND_PENDING'
		returning order_id, payment_id`, refundID, rzpRefundID).Scan(&orderID, &paymentID)
	if errors.Is(err, pgx.ErrNoRows) {
		if err := tx.QueryRow(ctx, `select order_id from checkout.payment_refunds where refund_id = $1`, refundID).Scan(&orderID); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			return err
		}
		if err := tx.Commit(ctx); err != nil {
			return err
		}
		r.resolveRefundAlert(ctx, orderID)
		return nil
	}
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		update checkout.payments set status = 'REFUNDED' where id = $1 and status = 'REFUND_PENDING'`, paymentID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	r.resolveRefundAlert(ctx, orderID)
	return nil
}

func (r *Repo) resolveRefundAlert(ctx context.Context, orderID string) {
	if err := r.ResolveOrderAlert(ctx, orderID, OrderAlertRefundFailed); err != nil {
		slog.Warn("checkout: refund alert resolve failed", "customer_order_id", orderID, "err", err)
	}
}

// MarkRefundSubmitted records a Razorpay refund id accepted but not yet confirmed (status other
// than processed) and backs the row off until the refund.processed webhook reconciles it. A retry
// after that reuses the same idempotency key, so Razorpay returns the same refund.
func (r *Repo) MarkRefundSubmitted(ctx context.Context, refundID, rzpRefundID string) error {
	if r.pool == nil {
		return fmt.Errorf("checkout: database not configured")
	}
	_, err := r.pool.Exec(ctx, `
		update checkout.payment_refunds
		   set razorpay_refund_id = $2,
		       last_error = 'awaiting razorpay refund.processed webhook',
		       next_attempt_at = now() + interval '2 minutes',
		       updated_at = now()
		 where refund_id = $1 and status = 'REFUND_PENDING'`, refundID, rzpRefundID)
	return err
}

// MarkRefundRetry schedules another attempt after a transient Razorpay failure.
func (r *Repo) MarkRefundRetry(ctx context.Context, refundID, lastErr string, next time.Time) error {
	if r.pool == nil {
		return fmt.Errorf("checkout: database not configured")
	}
	_, err := r.pool.Exec(ctx, `
		update checkout.payment_refunds
		   set last_error = $2, next_attempt_at = $3, updated_at = now()
		 where refund_id = $1 and status = 'REFUND_PENDING'`, refundID, truncateErr(lastErr), next)
	return err
}

// MarkRefundFailed records a permanent refund failure: the outbox row is REFUND_FAILED, the
// payment row returns to PAID (money is still captured) and a Super Admin alert is opened.
func (r *Repo) MarkRefundFailed(ctx context.Context, refundID, lastErr string) error {
	if r.pool == nil {
		return fmt.Errorf("checkout: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var orderID, paymentID string
	var amount int64
	var reason string
	err = tx.QueryRow(ctx, `
		update checkout.payment_refunds
		   set status = 'REFUND_FAILED', last_error = $2, updated_at = now()
		 where refund_id = $1 and status = 'REFUND_PENDING'
		returning order_id, payment_id, amount_paisa, reason`, refundID, truncateErr(lastErr)).Scan(&orderID, &paymentID, &amount, &reason)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		update checkout.payments set status = 'PAID' where id = $1 and status = 'REFUND_PENDING'`, paymentID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	detail := fmt.Sprintf("Razorpay refund %s for order %s (paisa %d, %s) failed: %s",
		refundID, orderID, amount, reason, truncateErr(lastErr))
	if err := r.UpsertOrderAlert(ctx, orderID, OrderAlertRefundFailed, detail); err != nil {
		slog.Warn("checkout: refund failure alert write failed", "customer_order_id", orderID, "err", err)
	}
	return nil
}

func truncateErr(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 400 {
		return s[:400]
	}
	return s
}

// ReconcileRefundWebhook applies a verified Razorpay refund.* event to the outbox. It matches by
// refund id when we already stored it, else by the original payment id for a pending row.
func (r *Repo) ReconcileRefundWebhook(ctx context.Context, rzpRefundID, rzpPaymentID, event string) (userID string, matched bool, err error) {
	if r.pool == nil {
		return "", false, fmt.Errorf("checkout: database not configured")
	}
	if rzpRefundID == "" {
		return "", false, nil
	}
	var refundID string
	err = r.pool.QueryRow(ctx, `
		select refund_id, user_id from checkout.payment_refunds
		 where razorpay_refund_id = $1
		    or (razorpay_payment_id = $2 and $2 <> '' and status = 'REFUND_PENDING')
		 order by (razorpay_refund_id = $1) desc, created_at desc
		 limit 1`, rzpRefundID, rzpPaymentID).Scan(&refundID, &userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	switch event {
	case "refund.processed":
		return userID, true, r.MarkRefundRefunded(ctx, refundID, rzpRefundID)
	case "refund.failed":
		return userID, true, r.MarkRefundFailed(ctx, refundID, "razorpay reported "+event)
	}
	return "", false, nil
}

// RefundWorker drains the durable refund outbox on an interval. A nil refunder leaves rows
// pending (never marks money refunded without the real Razorpay call).
type RefundWorker struct {
	repo     *Repo
	refunder razorpaypay.Refunder
	interval time.Duration
	log      *slog.Logger
}

func NewRefundWorker(repo *Repo, refunder razorpaypay.Refunder, interval time.Duration, log *slog.Logger) *RefundWorker {
	if interval <= 0 {
		interval = 15 * time.Second
	}
	if log == nil {
		log = slog.Default()
	}
	return &RefundWorker{repo: repo, refunder: refunder, interval: interval, log: log}
}

func (w *RefundWorker) Enabled() bool {
	return w != nil && w.repo != nil && w.repo.pool != nil && w.refunder != nil
}

func (w *RefundWorker) Run(ctx context.Context) {
	if !w.Enabled() {
		return
	}
	ticker := time.NewTicker(w.interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if _, err := w.ProcessDue(ctx); err != nil {
				w.log.Warn("refund outbox sweep failed", "err", err)
			}
		}
	}
}

// ProcessDue runs one pass over due outbox rows. It is safe to call concurrently or on demand
// after a cancel/reject so the refund starts immediately instead of waiting for the next tick.
func (w *RefundWorker) ProcessDue(ctx context.Context) (int, error) {
	if !w.Enabled() {
		return 0, nil
	}
	rows, err := w.repo.ClaimDueRefunds(ctx, 10)
	if err != nil {
		return 0, err
	}
	processed := 0
	for _, row := range rows {
		if err := w.processOne(ctx, row); err != nil {
			return processed, err
		}
		processed++
	}
	return processed, nil
}

func (w *RefundWorker) processOne(ctx context.Context, row RefundOutboxRow) error {
	if row.RazorpayPaymentID == "" {
		return w.repo.MarkRefundFailed(ctx, row.RefundID, "missing razorpay payment id")
	}
	res, err := w.refunder.RefundPayment(ctx, razorpaypay.RefundInput{
		PaymentID:      row.RazorpayPaymentID,
		AmountPaisa:    row.AmountPaisa,
		Reason:         row.Reason,
		IdempotencyKey: row.IdempotencyKey,
	})
	if err != nil {
		w.log.Warn("razorpay refund failed",
			"refund_id", row.RefundID, "order_id", row.OrderID, "attempt", row.Attempts, "err", err)
		if row.Attempts >= refundMaxAttempts {
			return w.repo.MarkRefundFailed(ctx, row.RefundID, err.Error())
		}
		backoff := time.Duration(1<<(row.Attempts-1)) * 30 * time.Second
		if backoff > 10*time.Minute {
			backoff = 10 * time.Minute
		}
		return w.repo.MarkRefundRetry(ctx, row.RefundID, err.Error(), time.Now().Add(backoff))
	}
	switch strings.ToLower(res.Status) {
	case "failed":
		return w.repo.MarkRefundFailed(ctx, row.RefundID, "razorpay returned refund status failed")
	case "processed":
		w.log.Info("razorpay refund processed", "refund_id", row.RefundID, "order_id", row.OrderID, "rzp_refund_id", res.ID)
		return w.repo.MarkRefundRefunded(ctx, row.RefundID, res.ID)
	default:
		w.log.Info("razorpay refund submitted, awaiting webhook",
			"refund_id", row.RefundID, "order_id", row.OrderID, "rzp_refund_id", res.ID, "status", res.Status)
		return w.repo.MarkRefundSubmitted(ctx, row.RefundID, res.ID)
	}
}
