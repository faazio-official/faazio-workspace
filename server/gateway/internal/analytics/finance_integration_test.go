package analytics

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// TestFinancialsRevenueBreakdown drives the real money read against the real Postgres on the
// migrated + seeded stack (testenv.Pool skips loudly when no DB is configured). It locks the four
// things the UI now promises: an unpaid online order is not a sale, the platform GST is separated
// from the pass-through product GST, the ads revenue is the realized click ledger for the window
// (never the retired prepaid wallet), and the delivery cut is what the customer paid minus what the
// rider was paid. Money is paisa end to end.
func TestFinancialsRevenueBreakdown(t *testing.T) {
	pool := testenv.Pool(t)
	ctx := context.Background()
	repo := NewRepo(pool)

	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	sellerID := "sel-an-" + suffix
	storeID := "store-an-" + suffix
	otherSeller := "sel-an-other-" + suffix

	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			fmt.Printf("--- FAIL: diag exec error=%v query=%s\n", err, q)
			t.Fatalf("exec failed: %v\n%s", err, q)
		}
	}

	exec(`insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
		values ($1,'Analytics','TN','TTC')`, sellerID)
	exec(`insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
		values ($1,'Analytics Other','TN','TTC')`, otherSeller)
	exec(`insert into directory.stores
		(id, app, name, seller_id, state_code, district_code, is_live, approval_status,
		 latitude, longitude, open_time, close_time)
		values ($1,'MART','Analytics Store',$2,'TN','TTC',true,'ACTIVE',17.44,78.38,'00:00','23:59')`,
		storeID, sellerID)
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from ads.sales_deductions where seller_id in ($1,$2)`, sellerID, otherSeller)
		_, _ = pool.Exec(ctx, `delete from checkout.orders where vendor_store_ids && array[$1]::text[]`, storeID)
		_, _ = pool.Exec(ctx, `delete from directory.stores where id=$1`, storeID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id in ($1,$2)`, sellerID, otherSeller)
	})

	var userID string
	if err := pool.QueryRow(ctx, `select user_id from checkout.users order by user_id limit 1`).Scan(&userID); err != nil {
		t.Skipf("no checkout.users row to hang the test orders off: %v", err)
	}

	type order struct {
		id          string
		status      string
		mode        string
		payment     string
		taxable     int64
		productTax  int64
		platformFee int64
		platformGst int64
		delivery    int64
		surge       int64
		charged     int64
		tip         int64
		daysAgo     int
	}
	insertOrder := func(o order) {
		t.Helper()
		exec(`insert into checkout.orders
			(order_id, order_number, user_id, placed_at, status, fulfillment, total_paisa,
			 vendor_store_ids, taxable_value_paisa, product_tax_paisa, platform_fee_paisa,
			 platform_gst_paisa, delivery_fee_paisa, delivery_surge_paisa, total_charged_paisa,
			 tip_paisa, payment_mode, payment_status)
			values ($1,$2,$3, now() - make_interval(days => $4::int), $5::order_status, 'DELIVERY', $6,
			 array[$7], $8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
			o.id, o.id, userID, o.daysAgo, o.status, o.taxable+o.productTax, storeID,
			o.taxable, o.productTax, o.platformFee, o.platformGst,
			o.delivery, o.surge, o.charged, o.tip, o.mode, o.payment)
	}

	// A — a paid delivered UPI order: the only sale that counts in the window.
	insertOrder(order{id: "an-a-" + suffix, status: "Delivered", mode: "UPI", payment: "PAID",
		taxable: 10000, productTax: 500, platformFee: 1000, platformGst: 180,
		delivery: 2500, surge: 500, charged: 13000, tip: 2000})
	// B — cancelled: out of GMV and revenue.
	insertOrder(order{id: "an-b-" + suffix, status: "Cancelled", mode: "UPI", payment: "PAID",
		taxable: 8000, productTax: 400, platformFee: 900, charged: 9000})
	// C — placed but never paid (UPI PENDING_PAYMENT): not a sale yet.
	insertOrder(order{id: "an-c-" + suffix, status: "NEW", mode: "UPI", payment: "PENDING_PAYMENT",
		taxable: 6000, productTax: 300, platformFee: 700, charged: 7000})
	// D — COD cash: collected at the door, so it counts.
	insertOrder(order{id: "an-d-" + suffix, status: "NEW", mode: "COD_CASH", payment: "PAID",
		taxable: 5000, productTax: 250, platformFee: 400, platformGst: 72, charged: 5400})
	// E — COD via UPI that failed: the gate is COD_CASH or PAID, so this one is out.
	insertOrder(order{id: "an-e-" + suffix, status: "NEW", mode: "COD_UPI", payment: "FAILED",
		taxable: 5500, productTax: 275, platformFee: 500, charged: 6000})
	// F — 45 days back: outside the 30-day window, inside all-time and the previous period.
	insertOrder(order{id: "an-f-" + suffix, status: "Delivered", mode: "UPI", payment: "PAID",
		taxable: 95000, productTax: 5000, platformFee: 9000, platformGst: 1620, charged: 100000})

	// Ads: two billed clicks inside the window (300 + 200), one 45 days back (999), and one for a
	// different seller inside the window (777) that the seller slice must not pick up.
	insertAds := func(id, seller string, amount int64, daysAgo int) {
		t.Helper()
		exec(`insert into ads.sales_deductions
			(deduction_id, seller_id, order_id, click_id, amount_paisa, cycle, created_at)
			values ($1,$2,'ad-order-an',$3,$4,to_char(now() at time zone 'Asia/Kolkata','YYYY-MM'),
			 now() - make_interval(days => $5::int))`,
			id, seller, "click-"+id, amount, daysAgo)
	}
	insertAds("dd-a-"+suffix, sellerID, 300, 0)
	insertAds("dd-b-"+suffix, sellerID, 200, 0)
	insertAds("dd-c-"+suffix, sellerID, 999, 45)
	insertAds("dd-d-"+suffix, otherSeller, 777, 0)

	got, err := repo.Financials(ctx, GeoFilter{SellerID: sellerID}, 30)
	if err != nil {
		fmt.Printf("--- FAIL: diag financials error=%v\n", err)
		t.Fatalf("Financials(30) error: %v", err)
	}
	fmt.Printf("--- FAIL: diag got=%+v previous=%+v\n", got, got.Previous)
	want := map[string][2]int64{
		// name: {got, want}
		"totalSalesPaisa":          {got.TotalSalesPaisa, 18400},
		"orders":                   {got.Orders, 2},
		"commissionPaisa":          {got.CommissionPaisa, 1400},
		"platformGstPaisa":         {got.PlatformGstPaisa, 252},
		"productGstPaisa":          {got.ProductGstPaisa, 750},
		"gstPaisa":                 {got.GSTPaisa, 1002},
		"platformRevenuePaisa":     {got.PlatformRevenuePaisa, 1652},
		"customerDeliveryFeePaisa": {got.CustomerDeliveryFeePaisa, 3000},
		"deliveryPayoutPaisa":      {got.DeliveryPayoutPaisa, 2500},
		"tipPaisa":                 {got.TipPaisa, 2000},
		"riderPayoutPaisa":         {got.RiderPayoutPaisa, 0},
		"deliveryCutPaisa":         {got.DeliveryCutPaisa, 3000},
		"adsRevenuePaisa":          {got.AdsRevenuePaisa, 500},
		"netPlatformRevenuePaisa":  {got.NetPlatformRevenuePaisa, 4900},
		"discountPaisa":            {got.DiscountPaisa, 0},
		"onlineOrders":             {got.OnlineOrders, 1},
		"codCashOrders":            {got.CODCashOrders, 1},
		"codUpiOrders":             {got.CODUPIOrders, 0},
	}
	for name, v := range want {
		if v[0] != v[1] {
			t.Errorf("%s = %d, want %d", name, v[0], v[1])
		}
	}
	if got.WindowDays != 30 {
		t.Errorf("windowDays = %d, want 30", got.WindowDays)
	}
	if got.Previous == nil {
		t.Fatal("previous is nil for a 30-day window, want the comparison snapshot")
	}
	// The previous window holds exactly the 45-day-old order (commission 9000) and its ads click.
	if got.Previous.TotalSalesPaisa != 100000 {
		t.Errorf("previous.totalSalesPaisa = %d, want 100000", got.Previous.TotalSalesPaisa)
	}
	if got.Previous.AdsRevenuePaisa != 999 {
		t.Errorf("previous.adsRevenuePaisa = %d, want 999", got.Previous.AdsRevenuePaisa)
	}
	if got.Previous.CommissionPaisa != 9000 {
		t.Errorf("previous.commissionPaisa = %d, want 9000", got.Previous.CommissionPaisa)
	}
	if got.Previous.DeliveryCutPaisa != 0 {
		t.Errorf("previous.deliveryCutPaisa = %d, want 0", got.Previous.DeliveryCutPaisa)
	}
	if got.Previous.NetPlatformRevenuePaisa != 9999 {
		t.Errorf("previous.netPlatformRevenuePaisa = %d, want 9999", got.Previous.NetPlatformRevenuePaisa)
	}

	// All time (no `days`) is what /admin/super Home has always read: every order and every click.
	all, err := repo.Financials(ctx, GeoFilter{SellerID: sellerID}, 0)
	if err != nil {
		fmt.Printf("--- FAIL: diag all error=%v\n", err)
		t.Fatalf("Financials(all time) error: %v", err)
	}
	fmt.Printf("--- FAIL: diag all=%+v\n", all)
	if all.WindowDays != 0 || all.Previous != nil {
		t.Errorf("all-time windowDays = %d previous = %+v, want 0 and nil", all.WindowDays, all.Previous)
	}
	if all.TotalSalesPaisa != 118400 {
		t.Errorf("all-time totalSalesPaisa = %d, want 118400", all.TotalSalesPaisa)
	}
	if all.AdsRevenuePaisa != 1499 {
		t.Errorf("all-time adsRevenuePaisa = %d, want 1499", all.AdsRevenuePaisa)
	}

	// Zero rows: a seller with no orders answers a full, honest zero — never an error or a mock.
	empty, err := repo.Financials(ctx, GeoFilter{SellerID: sellerID + "-none"}, 30)
	if err != nil {
		fmt.Printf("--- FAIL: diag empty error=%v\n", err)
		t.Fatalf("Financials(empty slice) error: %v", err)
	}
	fmt.Printf("--- FAIL: diag empty=%+v previous=%+v\n", empty, empty.Previous)
	if empty.TotalSalesPaisa != 0 || empty.NetPlatformRevenuePaisa != 0 || empty.Orders != 0 ||
		empty.DeliveryCutPaisa != 0 || empty.AdsRevenuePaisa != 0 || empty.CommissionPaisa != 0 {
		t.Errorf("empty slice = %+v, want every metric at zero", empty)
	}
	if empty.WindowDays != 30 || empty.Previous == nil {
		t.Errorf("empty slice windowDays = %d previous = %v, want 30 and a zero snapshot",
			empty.WindowDays, empty.Previous)
	}
}
