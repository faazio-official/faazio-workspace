package checkout

import (
	"context"
	"fmt"
	"time"
)

// SetOrderDispatchHold persists the per-order prep time chosen by the seller and the JIT
// dispatch hold (migration 0258). It never moves an order's status; a PACKED order keeps its
// hold until dispatch_after_at, and an early Ready/Packed tap still dispatches immediately.
func (r *Repo) SetOrderDispatchHold(ctx context.Context, orderID string, prepMinutes int, dispatchAfter time.Time) error {
	if r == nil || r.pool == nil {
		return fmt.Errorf("checkout: database not configured")
	}
	if prepMinutes < 0 || prepMinutes > MaxPrepTimeMinutes {
		return fmt.Errorf("checkout: prep time must be between 0 and %d minutes", MaxPrepTimeMinutes)
	}
	_, err := r.pool.Exec(ctx, `
		update checkout.orders
		   set prep_time_minutes = $2,
		       estimated_prep_mins = $2,
		       dispatch_after_at = $3,
		       status_date = status_date
		 where order_id = $1`, orderID, prepMinutes, dispatchAfter)
	return err
}

// BumpOrderPrepTime adds delta minutes to an order's prep time and pushes dispatch_after_at by
// the same amount, but only while no live rider job exists for it (no rider has been assigned).
// Returns false when a rider is already assigned, so the +5 min button never moves a job that is
// already on the road. Prep is capped at MaxPrepTimeMinutes.
func (r *Repo) BumpOrderPrepTime(ctx context.Context, orderID string, deltaMinutes int) (bool, error) {
	if r == nil || r.pool == nil {
		return false, fmt.Errorf("checkout: database not configured")
	}
	if deltaMinutes < 1 || deltaMinutes > 60 {
		return false, fmt.Errorf("checkout: delta must be between 1 and 60 minutes")
	}
	tag, err := r.pool.Exec(ctx, `
		update checkout.orders o
		   set prep_time_minutes = least($3, coalesce(o.prep_time_minutes, o.estimated_prep_mins, 0) + $2),
		       estimated_prep_mins = least($3, coalesce(o.estimated_prep_mins, 0) + $2),
		       dispatch_after_at = greatest(now(), coalesce(o.dispatch_after_at, now())
		                                            + make_interval(mins => $2))
		 where o.order_id = $1
		   and not exists (
		     select 1 from delivery.delivery_orders d
		      where d.customer_order_id = o.order_id
		        and d.status not in ('REJECTED', 'CANCELLED', 'RTO'))`,
		orderID, deltaMinutes, MaxPrepTimeMinutes)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}
