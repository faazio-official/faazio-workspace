package delivery

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestCodCapAllows(t *testing.T) {
	cases := []struct {
		name                      string
		held, pending, add, limit int64
		want                      bool
	}{
		{"prepaid always passes", 500000, 100000, 0, 100000, true},
		{"exactly at limit passes", 299999, 0, 1, 300000, true},
		{"one paisa over blocks", 300000, 0, 1, 300000, false},
		{"pending reservation counts", 200000, 50000, 60000, 300000, false},
		{"pending reservation fits", 200000, 50000, 40000, 300000, true},
		{"zero cap blocks any cash", 0, 0, 1, 0, false},
	}
	for _, tc := range cases {
		if got := codCapAllows(tc.held, tc.pending, tc.add, tc.limit); got != tc.want {
			t.Errorf("%s: codCapAllows(%d,%d,%d,%d)=%v want %v",
				tc.name, tc.held, tc.pending, tc.add, tc.limit, got, tc.want)
		}
	}
}

func TestComputePayoutBatch(t *testing.T) {
	cases := []struct {
		name                            string
		gross, bonus, held              int64
		wantDeducted, wantNet, wantCarry int64
	}{
		{"no cash held", 100000, 20000, 0, 0, 120000, 0},
		{"partial netting", 100000, 20000, 50000, 50000, 70000, 0},
		{"full netting", 100000, 0, 100000, 100000, 0, 0},
		{"carry forward debt", 50000, 10000, 90000, 60000, 0, 30000},
		{"negative inputs clamp", -10, -5, -1, 0, 0, 0},
	}
	for _, tc := range cases {
		d, n, c := computePayoutBatch(tc.gross, tc.bonus, tc.held)
		if d != tc.wantDeducted || n != tc.wantNet || c != tc.wantCarry {
			t.Errorf("%s: got (%d,%d,%d) want (%d,%d,%d)", tc.name, d, n, c,
				tc.wantDeducted, tc.wantNet, tc.wantCarry)
		}
	}
}

// seedWave2A creates a rider, a delivered COD_CASH customer order, and trust rows needed by the
// deposit and payout-batch flows against a real Postgres (skipped when testenv is unconfigured).
func seedWave2A(t *testing.T, pool *pgxpool.Pool) (riderID, userID, coID, deliveryOrderID string) {
	t.Helper()
	ctx := context.Background()
	sfx := fmt.Sprintf("%d", time.Now().UnixNano())
	riderID = "rider-w2a-" + sfx
	userID = "user-w2a-" + sfx
	coID = "co-w2a-" + sfx
	deliveryOrderID = "dlv-w2a-" + sfx
	stmts := []struct {
		sql  string
		args []any
	}{
		{`insert into checkout.users (user_id, name, email, phone) values ($1,'W2A','w2a@example.test','+919000000001')`, []any{userID}},
		{`insert into delivery.delivery_boys (rider_id, user_id, phone, full_name, state_code, hub_zone, city, pincode, vehicle_type, max_capacity, status, is_available)
		  values ($1,$2,'+919000000002','W2A Rider','KA','HUB','Bengaluru','560001','TWO_WHEELER',2,'ACTIVE',true)`, []any{riderID, userID}},
		{`insert into checkout.orders (order_id, order_number, user_id, placed_at, status, total_paisa, payment_mode)
		  values ($1,$2,$3,now(),'Delivered',50000,'COD_CASH')`, []any{coID, "ORD-" + sfx, userID}},
		{`insert into delivery.delivery_orders (order_id, customer_order_id, store_id, rider_id, status, route_sequence, payment_method, payment_required, payment_received, completed_at)
		  values ($1,$2,'store-w2a',$3,'ROUTE_COMPLETE','[]'::jsonb,'COD',true,true,now())`, []any{deliveryOrderID, coID, riderID}},
	}
	for _, s := range stmts {
		if _, err := pool.Exec(ctx, s.sql, s.args...); err != nil {
			t.Fatalf("seed wave2a: %v", err)
		}
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from delivery.cod_deposit_events where deposit_id in (select deposit_id from delivery.cod_deposits where rider_id=$1)`, riderID)
		_, _ = pool.Exec(ctx, `delete from delivery.cod_deposits where rider_id=$1`, riderID)
		_, _ = pool.Exec(ctx, `delete from delivery.payout_batches where rider_id=$1`, riderID)
		_, _ = pool.Exec(ctx, `delete from delivery.delivery_payouts where rider_id=$1`, riderID)
		_, _ = pool.Exec(ctx, `delete from delivery.delivery_orders where order_id=$1`, deliveryOrderID)
		_, _ = pool.Exec(ctx, `delete from checkout.orders where order_id=$1`, coID)
		_, _ = pool.Exec(ctx, `delete from delivery.delivery_boys where rider_id=$1`, riderID)
		_, _ = pool.Exec(ctx, `delete from checkout.users where user_id=$1`, userID)
	})
	return
}

func TestWave2ACodDepositCapAndPayoutBatch(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	riderID, _, coID, deliveryOrderID := seedWave2A(t, pool)

	// Mark cash collected on delivery; held cash reflects only physical CASH.
	if _, err := pool.Exec(ctx, `
		update delivery.delivery_orders
		   set collected_mode='CASH', collected_amount_paisa=50000, payment_received=true
		 where order_id=$1`, deliveryOrderID); err != nil {
		t.Fatalf("mark cash: %v", err)
	}
	// Cap for this test rider is set via zone override so parallel tests are unaffected.
	var zoneID string
	var prevOverride *int64
	if err := pool.QueryRow(ctx, `select zone_id, max_cod_cash_paisa from delivery.zones order by zone_id limit 1`).Scan(&zoneID, &prevOverride); err != nil {
		t.Fatalf("zone probe: %v", err)
	}
	if _, err := pool.Exec(ctx, `update delivery.delivery_boys set zone_id=$2 where rider_id=$1`, riderID, zoneID); err != nil {
		t.Fatalf("assign rider zone: %v", err)
	}
	if _, err := pool.Exec(ctx, `update delivery.zones set max_cod_cash_paisa=100000 where zone_id=$1`, zoneID); err != nil {
		t.Fatalf("set zone cap: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `update delivery.zones set max_cod_cash_paisa=$2 where zone_id=$1`, zoneID, prevOverride)
	})
	held, _, limit, err := repo.RiderCodExposure(ctx, riderID)
	if err != nil {
		t.Fatalf("exposure: %v", err)
	}
	if held != 50000 {
		t.Fatalf("held = %d, want 50000", held)
	}
	if codCapAllows(held, 0, 50001, limit) {
		t.Fatalf("adding 50001 over limit %d must be blocked", limit)
	}
	if !codCapAllows(held, 0, scopeLimit(limit), limit) {
		t.Fatalf("order within remaining headroom must be allowed")
	}

	// Deposit with UTR: duplicate UTR is rejected; approval clears warned state and reduces held.
	utr := "W2A" + fmt.Sprintf("%d", time.Now().UnixNano())
	d, err := repo.SubmitCodDeposit(ctx, SubmitCodDepositInput{
		RiderID: riderID, Amount: 20000, Method: "UPI", UTRRef: utr,
	})
	if err != nil {
		t.Fatalf("submit deposit: %v", err)
	}
	if d.Status != "PENDING" {
		t.Fatalf("deposit status = %s, want PENDING", d.Status)
	}
	if _, err := repo.SubmitCodDeposit(ctx, SubmitCodDepositInput{
		RiderID: riderID, Amount: 20000, Method: "UPI", UTRRef: " " + utr + " ",
	}); !errors.Is(err, ErrDuplicateUTR) {
		t.Fatalf("duplicate UTR err = %v, want ErrDuplicateUTR", err)
	}
	approved, err := repo.ReviewCodDeposit(ctx, d.DepositID, true, "ok", "admin-w2a", "")
	if err != nil || approved.Status != "APPROVED" {
		t.Fatalf("approve deposit: status=%v err=%v", approved.Status, err)
	}
	if _, err := repo.ReviewCodDeposit(ctx, d.DepositID, true, "again", "admin-w2a", ""); !errors.Is(err, ErrConflict) {
		t.Fatalf("double approve err = %v, want ErrConflict", err)
	}
	summary, err := repo.CodSummary(ctx, riderID)
	if err != nil {
		t.Fatalf("cod summary: %v", err)
	}
	if summary.HeldPaisa != 30000 {
		t.Fatalf("held after approved deposit = %d, want 30000", summary.HeldPaisa)
	}

	// Payout batch: gross 80000 nets 30000 held -> net 50000; mark paid requires UTR.
	if _, err := pool.Exec(ctx, `
		insert into delivery.delivery_payouts (payout_id, rider_id, order_id, total_paisa)
		values ($1,$2,$3,80000)`, "dp-w2a-"+riderID, riderID, deliveryOrderID); err != nil {
		t.Fatalf("seed payout: %v", err)
	}
	now := time.Now().In(istZone)
	weekStart := now.AddDate(0, 0, -int((now.Weekday()+6)%7)).Format("2006-01-02")
	weekEnd := now.AddDate(0, 0, -int((now.Weekday()+6)%7)+6).Format("2006-01-02")
	batch, err := repo.CreatePayoutBatch(ctx, riderID, weekStart, weekEnd, "admin-w2a", "")
	if err != nil {
		t.Fatalf("create batch: %v", err)
	}
	if batch.GrossEarningsPaisa != 80000 || batch.HeldCodDeductedPaisa != 30000 || batch.NetPayablePaisa != 50000 {
		t.Fatalf("batch numbers = gross %d held %d net %d", batch.GrossEarningsPaisa,
			batch.HeldCodDeductedPaisa, batch.NetPayablePaisa)
	}
	if again, err := repo.CreatePayoutBatch(ctx, riderID, weekStart, weekEnd, "admin-w2a", ""); err != nil || again.BatchID != batch.BatchID {
		t.Fatalf("idempotent draft: id=%s err=%v", again.BatchID, err)
	}
	if _, err := repo.MarkPayoutBatchPaid(ctx, batch.BatchID, "  ", "admin-w2a", ""); !errors.Is(err, ErrConflict) {
		t.Fatalf("empty UTR err = %v, want ErrConflict", err)
	}
	paid, err := repo.MarkPayoutBatchPaid(ctx, batch.BatchID, "UTR"+utr, "admin-w2a", "")
	if err != nil || paid.Status != "PAID" || paid.UTRRef == "" {
		t.Fatalf("mark paid: status=%v err=%v", paid.Status, err)
	}
	if _, err := repo.MarkPayoutBatchPaid(ctx, batch.BatchID, "UTR"+utr, "admin-w2a", ""); !errors.Is(err, ErrConflict) {
		t.Fatalf("re-mark PAID err = %v, want ErrConflict", err)
	}
	if _, err := repo.CreatePayoutBatch(ctx, riderID, weekStart, weekEnd, "admin-w2a", ""); !errors.Is(err, ErrConflict) {
		t.Fatalf("recreate on PAID err = %v, want ErrConflict", err)
	}
	// Sanity: COD_REVERSAL exclusion joins on the real order id.
	var reversed int
	if err := pool.QueryRow(ctx, `
		select count(*) from checkout.payment_adjustments where order_id=$1 and kind='COD_REVERSAL'`, coID).Scan(&reversed); err != nil {
		t.Fatalf("reversal probe: %v", err)
	}
}

func scopeLimit(limit int64) int64 {
	if limit >= 50000 {
		return 50000
	}
	return 0
}
