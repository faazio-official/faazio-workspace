package checkout

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/faazio/server/gateway/internal/platform/razorpaypay"
)

// CancelCustomerOrder cancels an owner-scoped order the seller has not packed yet (NEW or
// ACCEPTED) in one transaction: order status + cancellation reason, and the refund outbox for a
// captured UPI payment. COD/unpaid orders get no refund row. Returns "" when the cancellation was
// performed now, "CANCELLED" when it was already cancelled (idempotent no-op), the current portal
// status when the order exists but is not cancellable, and ok=false when missing or not owned.
func (r *Repo) CancelCustomerOrder(ctx context.Context, orderID, userID, reason string) (conflict string, found bool, err error) {
	if r.pool == nil {
		return "", false, fmt.Errorf("checkout: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return "", false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var owner, status string
	err = tx.QueryRow(ctx, `
		select user_id, status::text from checkout.orders where order_id = $1 for update`, orderID).Scan(&owner, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	if owner != userID {
		return "", false, nil
	}
	cur := portalStatus(status)
	if cur != "NEW" && cur != "ACCEPTED" && cur != "CANCELLED" {
		return cur, true, nil
	}
	if cur != "CANCELLED" {
		if _, err := tx.Exec(ctx, `
			update checkout.orders
			   set status = 'Cancelled', status_date = now(),
			       cancellation_reason = $2, cancelled_at = now()
			 where order_id = $1 and status::text in ('NEW', 'ACCEPTED')`, orderID, reason); err != nil {
			return "", false, err
		}
		if _, err := enqueueOrderRefundsTx(ctx, tx, orderID, "customer_cancelled"); err != nil {
			return "", false, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return "", false, err
	}
	if cur == "CANCELLED" {
		return "CANCELLED", true, nil
	}
	return "", true, nil
}

func sellerHandledData(orderID string, splits []OrderSplit) map[string]any {
	data := map[string]any{"orderId": orderID, "kind": "SELLER_ORDER_HANDLED"}
	ids := make([]string, 0, len(splits))
	for _, sp := range splits {
		if sp.SplitID != "" {
			ids = append(ids, sp.SplitID)
		}
	}
	if len(ids) > 0 {
		data["splitId"] = ids[0]
		data["splitIds"] = ids
	}
	return data
}

func (h *Handler) notifySellerHandled(ctx context.Context, storeIDs []string, orderID string, splits []OrderSplit, body string) {
	if h.notifier == nil || len(storeIDs) == 0 {
		return
	}
	if err := h.notifier.EnqueueSeller(ctx, storeIDs, "SELLER_ORDER_HANDLED",
		"Order handled", body, sellerHandledData(orderID, splits)); err != nil {
		slog.Warn("checkout: seller handled notification failed", "order_id", orderID, "err", err)
	}
}

// AutoCancelledOrder describes one seller-ignored NEW order the watchdog cancelled.
type AutoCancelledOrder struct {
	OrderID       string
	UserID        string
	StoreIDs      []string
	RefundedPaisa int64
}

// AutoCancelStaleNewOrders cancels every NEW order older than olderThan in a single transaction:
// status Cancelled with reason seller_ignored, plus the refund outbox for captured UPI payments.
// FOR UPDATE SKIP LOCKED keeps overlapping ticks from cancelling the same order twice.
func (r *Repo) AutoCancelStaleNewOrders(ctx context.Context, olderThan time.Duration) ([]AutoCancelledOrder, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	secs := int64(olderThan / time.Second)
	if secs <= 0 {
		return nil, nil
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	rows, err := tx.Query(ctx, `
		select order_id, user_id, coalesce(vendor_store_ids, '{}')
		  from checkout.orders
		 where status = 'NEW'
		   and coalesce(status_date, placed_at) <= now() - make_interval(secs => $1)
		 order by placed_at
		 for update skip locked`, secs)
	if err != nil {
		return nil, err
	}
	var due []AutoCancelledOrder
	for rows.Next() {
		var o AutoCancelledOrder
		if err := rows.Scan(&o.OrderID, &o.UserID, &o.StoreIDs); err != nil {
			rows.Close()
			return nil, err
		}
		due = append(due, o)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	var out []AutoCancelledOrder
	for _, o := range due {
		tag, err := tx.Exec(ctx, `
			update checkout.orders
			   set status = 'Cancelled', status_date = now(),
			       cancellation_reason = 'seller_ignored', cancelled_at = now()
			 where order_id = $1 and status = 'NEW'`, o.OrderID)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			continue
		}
		refunded, err := enqueueOrderRefundsTx(ctx, tx, o.OrderID, "seller_ignored")
		if err != nil {
			return nil, err
		}
		o.RefundedPaisa = refunded
		out = append(out, o)
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return out, nil
}

// ReverseCODPayment records an immutable COD_REVERSAL adjustment for a delivered COD order.
// The original payments row is never erased or flipped; the adjustment is the ledger entry.
// Wave 2A: in the same transaction it voids linked unsettled delivery payouts and cancels
// accrued order-count bonuses the reversed order was propping up.
func (r *Repo) ReverseCODPayment(ctx context.Context, orderID, actorID, actorRole, reason string) (int64, error) {
	if r.pool == nil {
		return 0, fmt.Errorf("checkout: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var amount int64
	err = tx.QueryRow(ctx, `
		insert into checkout.payment_adjustments
		  (adjustment_id, payment_id, order_id, user_id, kind, amount_paisa, reason, actor_id, actor_role)
		select 'adj_' || replace(gen_random_uuid()::text, '-', ''),
		       p.id, p.order_id, p.user_id, 'COD_REVERSAL', -p.amount_paisa, $2, $3, $4
		  from checkout.payments p
		 where p.order_id = $1 and p.method = 'COD' and p.status = 'PAID'
		   and not exists (
		     select 1 from checkout.payment_adjustments a
		      where a.payment_id = p.id and a.kind = 'COD_REVERSAL'
		   )
		 order by p.created_at desc
		 limit 1
		returning amount_paisa`, orderID, reason, actorID, actorRole).Scan(&amount)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	// Void unsettled earnings linked to this customer order; PAID rows stay immutable so the
	// already-settled money is auditable, and the adjustment above still removes the cash from
	// the rider's held COD balance.
	if _, err := tx.Exec(ctx, `
		update delivery.delivery_payouts p
		   set status='VOIDED', voided_at=now(), void_reason=$2, reversal_order_id=$3,
		       updated_at=now()
		 where p.status not in ('PAID', 'VOIDED')
		   and p.order_id in (
		     select order_id from delivery.delivery_orders where customer_order_id=$1
		   )`, orderID, reason, orderID); err != nil {
		return 0, err
	}
	// Re-evaluate accrued DAILY_ORDERS/WEEKLY_ORDERS bonuses for the rider who delivered this
	// order: if the reversal drops the period count below the rule threshold, cancel the unclaimed
	// bonus (PAID incentives are never touched).
	if _, err := tx.Exec(ctx, `
		with affected as (
			select distinct o.rider_id
			  from delivery.delivery_orders o
			 where o.customer_order_id = $1 and o.rider_id is not null
		)
		update delivery.rider_incentives ri
		   set status='CANCELLED'
		  from delivery.incentive_rules r, affected a
		 where ri.rider_id = a.rider_id
		   and ri.rule_id = r.rule_id
		   and ri.status = 'ACCRUED'
		   and r.metric in ('DAILY_ORDERS', 'WEEKLY_ORDERS')
		   and (
		     select count(*) from delivery.delivery_stops s
		       join delivery.delivery_orders o2 on o2.order_id = s.delivery_order_id
		      where o2.rider_id = ri.rider_id and s.stop_type='DROP' and s.status='DELIVERED'
		        and s.completed_at >= ri.period_start and s.completed_at < ri.period_end
		        and not exists (
		          select 1 from checkout.payment_adjustments pa
		           where pa.order_id = o2.customer_order_id and pa.kind='COD_REVERSAL'
		        )
		   ) < r.threshold`, orderID); err != nil {
		return 0, err
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, err
	}
	return amount, nil
}

// WithRefunder wires the Razorpay refund API so reject/cancel start the real refund at once.
func (h *Handler) WithRefunder(rf razorpaypay.Refunder) *Handler {
	h.refunder = rf
	return h
}

// WithAutoCancelAfter enables the seller-ignore auto-cancel watchdog after d (0 disables it).
func (h *Handler) WithAutoCancelAfter(d time.Duration) *Handler {
	h.autoCancelAfter = d
	return h
}

// triggerRefunds runs one immediate outbox pass in the background after a cancel/reject. The
// periodic RefundWorker is the durable retry loop; failures here are logged, never swallowed.
func (h *Handler) triggerRefunds(ctx context.Context) {
	if h.refunder == nil || h.repo == nil {
		return
	}
	runCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	go func() {
		defer cancel()
		if _, err := NewRefundWorker(h.repo, h.refunder, 15*time.Second, slog.Default()).ProcessDue(runCtx); err != nil {
			slog.Warn("checkout: immediate refund pass failed", "err", err)
		}
	}()
}

func (h *Handler) cancelOrder(w http.ResponseWriter, r *http.Request) {
	orderID := chi.URLParam(r, "orderID")
	reason := "customer_cancelled"
	if r.Body != nil {
		var body struct {
			Reason string `json:"reason"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
			return
		}
		if trimmed := strings.TrimSpace(body.Reason); trimmed != "" {
			if len(trimmed) > 200 {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "reason is too long")
				return
			}
			reason = trimmed
		}
	}
	conflict, found, err := h.repo.CancelCustomerOrder(r.Context(), orderID, auth.UserID(r.Context()), reason)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
		return
	}
	if conflict != "" && conflict != "CANCELLED" {
		httpx.Fail(w, http.StatusConflict, "order_not_cancellable",
			"the seller has already packed this order — it can no longer be cancelled")
		return
	}
	order, ok, err := h.repo.OrderByID(r.Context(), orderID)
	if err != nil || !ok {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	if err := h.closeDelivery(r.Context(), orderID, "customer_cancelled"); err != nil {
		h.log(r, "ORDER_CANCEL_DELIVERY_FAILED", orderID)
		httpx.Fail(w, http.StatusInternalServerError, "delivery_cancel_failed",
			"the order was cancelled but the rider's job could not be closed; retry this action")
		return
	}
	if conflict != "CANCELLED" {
		h.purgeOrderBoards(r.Context(), order.UserID)
		if h.stockReserver != nil {
			if err := h.stockReserver.ReleaseStockForOrder(r.Context(), orderID); err != nil {
				slog.Warn("checkout: stock reservation release failed", "order_id", orderID, "err", err)
			}
		}
		h.log(r, "ORDER_CANCELLED", orderID)
		if h.notifier != nil {
			if err := h.notifier.Enqueue(r.Context(), order.UserID, "ORDER_CANCELLED",
				"Order cancelled", "Your order was cancelled. Any UPI payment is refunded to the original payment method.",
				map[string]any{"orderId": orderID}); err != nil {
				slog.Warn("checkout: cancel notification failed", "order_id", orderID, "err", err)
			}
			h.notifySellerHandled(r.Context(), order.VendorStoreIDs, orderID, order.Splits,
				"The customer cancelled this order before it was packed.")
		}
		h.triggerRefunds(r.Context())
	}
	order.Status = portalStatus(order.Status)
	httpx.JSON(w, http.StatusOK, order)
}

// AutoCancelStaleSellerOrders is the watchdog pass run on the delivery retry ticker: it cancels
// seller-ignored NEW orders older than the configured threshold, closes delivery, notifies the
// customer and store, queues the refund and resolves the STALE_SELLER_ACCEPT admin alert.
func (h *Handler) AutoCancelStaleSellerOrders(ctx context.Context) error {
	if h.autoCancelAfter <= 0 {
		return nil
	}
	cancelled, err := h.repo.AutoCancelStaleNewOrders(ctx, h.autoCancelAfter)
	if err != nil {
		return err
	}
	for _, o := range cancelled {
		if err := h.closeDelivery(ctx, o.OrderID, "seller_ignored"); err != nil {
			slog.Warn("checkout: auto-cancel delivery close failed", "order_id", o.OrderID, "err", err)
		}
		if h.stockReserver != nil {
			if err := h.stockReserver.ReleaseStockForOrder(ctx, o.OrderID); err != nil {
				slog.Warn("checkout: auto-cancel stock reservation release failed", "order_id", o.OrderID, "err", err)
			}
		}
		if h.dispatchAlerts != nil {
			if err := h.dispatchAlerts.Resolve(ctx, o.OrderID, "STALE_SELLER_ACCEPT"); err != nil {
				slog.Warn("checkout: stale accept alert resolve failed", "order_id", o.OrderID, "err", err)
			}
		}
		if h.audit != nil {
			raw, _ := json.Marshal(map[string]string{"action": "ORDER_AUTO_CANCELLED", "reason": "seller_ignored"})
			if err := h.audit.Audit(ctx, contracts.AuditEntry{
				ActorID: "system", ActorRole: "SYSTEM", Action: "ORDER_AUTO_CANCELLED",
				Entity: "checkout.orders", EntityID: o.OrderID, After: raw,
			}); err != nil {
				slog.Warn("checkout: auto-cancel audit failed", "order_id", o.OrderID, "err", err)
			}
		}
		if h.notifier != nil {
			body := "The store did not accept your order in time, so it was cancelled."
			if o.RefundedPaisa > 0 {
				body += " Your UPI payment is being refunded to the original payment method."
			}
			if err := h.notifier.Enqueue(ctx, o.UserID, "ORDER_CANCELLED", "Order cancelled", body,
				map[string]any{"orderId": o.OrderID, "status": "CANCELLED", "refundedPaisa": o.RefundedPaisa}); err != nil {
				slog.Warn("checkout: auto-cancel customer notification failed", "order_id", o.OrderID, "err", err)
			}
			h.notifySellerHandled(ctx, o.StoreIDs, o.OrderID, nil,
				"An order you did not accept in time was cancelled automatically.")
		}
		if h.cache != nil {
			h.cache.Del(ctx, cache.Orders(o.UserID))
		}
	}
	if len(cancelled) > 0 {
		h.triggerRefunds(ctx)
		slog.Info("checkout: seller-ignored orders auto-cancelled", "count", len(cancelled))
	}
	return nil
}
