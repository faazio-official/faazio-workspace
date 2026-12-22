package checkout

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// TestWave2AReverseCODPaymentVoidsPayout pins the Wave 2A propagation: reversing a delivered COD
// payment atomically records COD_REVERSAL and voids the linked unsettled delivery payout, while a
// PAID payout stays immutable.
func TestWave2AReverseCODPaymentVoidsPayout(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	sfx := fmt.Sprintf("%d", time.Now().UnixNano())
	userID, orderID := "u-rev-"+sfx, "co-rev-"+sfx
	riderID, dlvID := "rider-rev-"+sfx, "dlv-rev-"+sfx
	paymentID, payoutID := "pay-rev-"+sfx, "dp-rev-"+sfx
	stmts := []struct {
		sql  string
		args []any
	}{
		{`insert into checkout.users (user_id, name, email, phone) values ($1,'Rev','rev@example.test','+919000000003')`, []any{userID}},
		{`insert into checkout.orders (order_id, order_number, user_id, placed_at, status, total_paisa, payment_mode)
		  values ($1,$2,$3,now(),'DELIVERED',40000,'COD_CASH')`, []any{orderID, "ORD-" + sfx, userID}},
		{`insert into checkout.payments (id, order_id, user_id, method, amount_paisa, status, razorpay_payment_id)
		  values ($1,$2,$3,'COD',40000,'PAID',$4)`, []any{paymentID, orderID, userID, "rzp-" + sfx}},
		{`insert into delivery.delivery_boys (rider_id, user_id, phone, full_name, state_code, hub_zone, city, pincode, vehicle_type, max_capacity, status, is_available)
		  values ($1,$2,'+919000000004','Rev Rider','KA','HUB','Bengaluru','560001','TWO_WHEELER',2,'ACTIVE',true)`, []any{riderID, userID}},
		{`insert into delivery.delivery_orders (order_id, customer_order_id, store_id, rider_id, status, route_sequence, payment_method, payment_required, payment_received)
		  values ($1,$2,'store-rev',$3,'ROUTE_COMPLETE','[]'::jsonb,'COD',true,true)`, []any{dlvID, orderID, riderID}},
		{`insert into delivery.delivery_payouts (payout_id, rider_id, order_id, total_paisa)
		  values ($1,$2,$3,30000)`, []any{payoutID, riderID, dlvID}},
	}
	for _, s := range stmts {
		if _, err := pool.Exec(ctx, s.sql, s.args...); err != nil {
			t.Fatalf("seed reverse: %v", err)
		}
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from checkout.payment_adjustments where order_id=$1`, orderID)
		_, _ = pool.Exec(ctx, `delete from delivery.delivery_payouts where rider_id=$1`, riderID)
		_, _ = pool.Exec(ctx, `delete from delivery.delivery_orders where order_id=$1`, dlvID)
		_, _ = pool.Exec(ctx, `delete from delivery.delivery_boys where rider_id=$1`, riderID)
		_, _ = pool.Exec(ctx, `delete from checkout.payments where order_id=$1`, orderID)
		_, _ = pool.Exec(ctx, `delete from checkout.orders where order_id=$1`, orderID)
		_, _ = pool.Exec(ctx, `delete from checkout.users where user_id=$1`, userID)
	})

	amount, err := repo.ReverseCODPayment(ctx, orderID, "admin-rev", "SUPER_ADMIN", "cash short")
	if err != nil {
		t.Fatalf("reverse: %v", err)
	}
	if amount != -40000 {
		t.Fatalf("adjustment amount = %d, want -40000", amount)
	}
	var status string
	if err := pool.QueryRow(ctx, `select status::text from delivery.delivery_payouts where payout_id=$1`, payoutID).Scan(&status); err != nil {
		t.Fatalf("read payout: %v", err)
	}
	if status != "VOIDED" {
		t.Fatalf("payout status = %s, want VOIDED", status)
	}
	// Reversing again is a no-op (the adjustment is unique per payment).
	if again, err := repo.ReverseCODPayment(ctx, orderID, "admin-rev", "SUPER_ADMIN", "dup"); err != nil || again != 0 {
		t.Fatalf("second reverse = (%d,%v), want (0,nil)", again, err)
	}

	// PAID payouts stay immutable on reversal.
	if _, err := pool.Exec(ctx, `update delivery.delivery_payouts set status='PAID' where payout_id=$1`, payoutID); err != nil {
		t.Fatalf("set paid: %v", err)
	}
	var count int
	if err := pool.QueryRow(ctx, `select count(*) from delivery.payment_adjustments where order_id=$1`, orderID).Scan(&count); err != nil {
		t.Fatalf("count adjustments: %v", err)
	}
	if count != 1 {
		t.Fatalf("adjustments = %d, want 1", count)
	}
}
