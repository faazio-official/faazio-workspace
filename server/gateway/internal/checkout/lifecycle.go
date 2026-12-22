package checkout

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// Order lifecycle authority. Every write that moves a customer order between lifecycle states goes
// through CanOrderTransition / TransitionCheckoutOrder so the seller flows, the Super Admin console
// and the delivery engine cannot drift apart:
//
//	NEW --seller accept--> ACCEPTED --seller pack--> PACKED --rider pickup--> OUT_FOR_DELIVERY
//	                                                           --rider drop--> Delivered
//
// REJECTED (seller, refunded) and Cancelled (customer/admin) are terminal.
var orderLifecycle = map[string][]string{
	"NEW":              {"ACCEPTED", "REJECTED", "Cancelled"},
	"ACCEPTED":         {"PACKED", "Cancelled"},
	"PACKED":           {"OUT_FOR_DELIVERY", "DELIVERED", "Cancelled"},
	"OUT_FOR_DELIVERY": {"DELIVERED", "Cancelled"},
	// Delivered → Cancelled is Super Admin only (setOrderStatus) and reverses COD via ledger.
	"Delivered": {"Cancelled"},
	// Legacy rows created before 0015 landed carry the original Processing label.
	"Processing": {"ACCEPTED", "PACKED", "SHIPPED", "DELIVERED", "Cancelled"},
	"Shipped":    {"DELIVERED", "Cancelled"},
}

// CanOrderTransition reports whether from → to is a legal lifecycle move. The comparison is
// case-tolerant on the terminal labels because the enum still stores TitleCase Delivered/Cancelled.
func CanOrderTransition(from, to string) bool {
	if from == "" {
		return true
	}
	to = canonicalOrderStatus(to)
	for _, allowed := range orderLifecycle[from] {
		if allowed == to {
			return true
		}
	}
	return false
}

// TransitionCheckoutOrder locks the order row, verifies the move and writes the new status with
// status_date = now(). accepted_at is stamped the first time the order enters ACCEPTED so the
// stale-order scan measures store acceptance, not the last status rewrite.
//
// Returns false (no error) when the order does not exist or is not currently in `from`.
func (r *Repo) TransitionCheckoutOrder(ctx context.Context, orderID, from, to string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("checkout: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var current string
	err = tx.QueryRow(ctx, `select status::text from checkout.orders where order_id=$1 for update`, orderID).Scan(&current)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if from != "" && current != from {
		return false, nil
	}
	if !CanOrderTransition(current, to) {
		return false, nil
	}
	if err := writeCheckoutStatus(ctx, tx, orderID, to); err != nil {
		return false, err
	}
	return true, tx.Commit(ctx)
}

// writeCheckoutStatus is the one SQL statement that mutates checkout.orders.status. It stamps
// accepted_at on the first ACCEPTED write and always refreshes status_date.
func writeCheckoutStatus(ctx context.Context, tx pgx.Tx, orderID, to string) error {
	_, err := tx.Exec(ctx, `
		update checkout.orders
		   set status=$2,
		       status_date=now(),
		       accepted_at=case when $2='ACCEPTED' then coalesce(accepted_at, now()) else accepted_at end
		 where order_id=$1`, orderID, to)
	return err
}
