package ads

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/jackc/pgx/v5/pgxpool"
)

// seedAdSeller seeds one MART seller + live store + ACTIVE product in district TTC and returns their
// ids. Every ads test starts from this shape: the serve gate needs all three.
func seedAdSeller(t *testing.T, pool *pgxpool.Pool, ctx context.Context) (sellerID, storeID, productID string) {
	t.Helper()
	sellerID = "sel-ads-" + shortID()
	storeID = "store-ads-" + shortID()
	productID = "prod-ads-" + shortID()
	mustExec(t, pool, ctx, `insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
		values ($1,'Advertiser','TN','TTC')`, sellerID)
	// Open all day: the serve read really does drop a closed store, so the fixture must not inherit
	// the 09:00–21:00 IST default (every test here would then fail after 21:00 IST).
	mustExec(t, pool, ctx, `insert into directory.stores (id, app, name, seller_id, state_code, district_code, is_live, approval_status, latitude, longitude, open_time, close_time)
		values ($1,'MART','Ad Store',$2,'TN','TTC',true,'ACTIVE',17.44,78.38,'00:00','23:59')`,
		storeID, sellerID)
	mustExec(t, pool, ctx, `insert into catalog.products (id, app, category, name, price_paisa, store_id, status, variant_group_id)
		values ($1,'MART','Snacks & Beverages','Ad Chips',5000,$2,'ACTIVE',$1)`, productID, storeID)
	mustExec(t, pool, ctx, `insert into inventory.stock (product_id, available, price_paisa, eta)
		values ($1,true,5000,'30 min')`, productID)
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from ads.sales_deductions where seller_id=$1`, sellerID)
		_, _ = pool.Exec(ctx, `delete from ads.ad_clicks where order_id in
			(select order_id from ads.ad_orders where seller_id=$1)`, sellerID)
		_, _ = pool.Exec(ctx, `delete from ads.ad_views where slot_id in
			(select slot_id from ads.ad_order_items where seller_id=$1)`, sellerID)
		_, _ = pool.Exec(ctx, `delete from ads.ad_orders where seller_id=$1`, sellerID)
		_, _ = pool.Exec(ctx, `delete from inventory.stock where product_id=$1`, productID)
		_, _ = pool.Exec(ctx, `delete from catalog.products where id=$1`, productID)
		_, _ = pool.Exec(ctx, `delete from directory.stores where id=$1`, storeID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id=$1`, sellerID)
	})
	return sellerID, storeID, productID
}

// TestAdsInlineSalesDeductedLoop is the billing loop of 0208: an impression is free and deduped, the
// first click bills the campaign (a sales deduction, no wallet), the same device cannot bill twice, and
// the spent budget takes the campaign out of service.
func TestAdsInlineSalesDeductedLoop(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	sellerID, _, productID := seedAdSeller(t, pool, ctx)

	order, err := repo.CreateOrder(ctx, sellerID, OrderInput{
		Title:       "Monsoon chips",
		BudgetPaisa: 400,
		ItemIDs:     []string{productID},
	})
	if err != nil {
		t.Fatalf("create campaign: %v", err)
	}
	if order.Status != "ACTIVE" || len(order.Items) != 1 || order.Items[0].CPCPaisa != 200 {
		t.Fatalf("unexpected campaign: %+v", order)
	}
	if order.Items[0].ItemType != "PRODUCT" || len(order.DistrictCodes) != 1 || order.DistrictCodes[0] != "TTC" {
		t.Fatalf("item type / district not derived: %+v", order)
	}
	slot := order.Items[0].SlotID

	// Serves in the store's own district and vertical only.
	if live, _ := repo.LiveInline(ctx, "", "TTC"); !containsSlot(live, slot) {
		t.Fatal("campaign must serve in its own district")
	}
	if live, _ := repo.LiveInline(ctx, "", "HYD"); containsSlot(live, slot) {
		t.Fatal("campaign must not serve in another district")
	}
	if live, _ := repo.LiveInline(ctx, "FOOD", "TTC"); containsSlot(live, slot) {
		t.Fatal("a MART item must not serve on the Food rail")
	}

	// Free, deduplicated impression.
	r1, err := repo.RecordEvent(ctx, "d:device-one", slot, "impression")
	if err != nil || !r1.Recorded || r1.Billed {
		t.Fatalf("first impression: %+v err=%v", r1, err)
	}
	if r2, err := repo.RecordEvent(ctx, "d:device-one", slot, "impression"); err != nil || r2.Recorded {
		t.Fatalf("a duplicate impression must dedupe: %+v err=%v", r2, err)
	}

	// The first click bills the campaign and writes exactly one sales deduction.
	c1, err := repo.RecordEvent(ctx, "d:device-one", slot, "click")
	if err != nil || !c1.Recorded || !c1.Billed || c1.CostPaisa != 200 {
		t.Fatalf("first click: %+v err=%v", c1, err)
	}
	var deductions int64
	if err := pool.QueryRow(ctx,
		`select count(*) from ads.sales_deductions where order_id = $1`,
		order.OrderID).Scan(&deductions); err != nil {
		t.Fatalf("count deductions: %v", err)
	}
	if deductions != 1 {
		t.Fatalf("a billed click must write one sales deduction, got %d", deductions)
	}
	if paid, err := repo.RecordEvent(ctx, "d:device-one", slot, "click"); err != nil || paid.Billed {
		t.Fatalf("a second click from the same device must dedupe: %+v err=%v", paid, err)
	}

	// A second device bills the second click: the ₹4 budget is exhausted and serving stops.
	if c2, err := repo.RecordEvent(ctx, "d:device-two", slot, "click"); err != nil || !c2.Billed {
		t.Fatalf("second device click: %+v err=%v", c2, err)
	}
	after, err := repo.OrderByID(ctx, order.OrderID)
	if err != nil || after.Status != "EXHAUSTED" || after.SpentPaisa != 400 {
		t.Fatalf("campaign should be exhausted: %+v err=%v", after, err)
	}
	if live, _ := repo.LiveInline(ctx, "", "TTC"); containsSlot(live, slot) {
		t.Fatal("an exhausted campaign must stop serving")
	}
}

// TestAdsStoreAndStockGates covers the serve gate: a closed store or a sold-out item stops serving at
// once, so a shopper is never shown (nor billed for) a card that cannot be bought.
func TestAdsStoreAndStockGates(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	sellerID, storeID, productID := seedAdSeller(t, pool, ctx)

	order, err := repo.CreateOrder(ctx, sellerID, OrderInput{
		BudgetPaisa: 1000, ItemIDs: []string{productID},
	})
	if err != nil {
		t.Fatalf("create campaign: %v", err)
	}
	slot := order.Items[0].SlotID
	if live, _ := repo.LiveInline(ctx, "MART", "TTC"); !containsSlot(live, slot) {
		t.Fatal("a live, in-stock campaign should serve")
	}
	mustExec(t, pool, ctx, `update directory.stores set is_live=false where id=$1`, storeID)
	if live, _ := repo.LiveInline(ctx, "MART", "TTC"); containsSlot(live, slot) {
		t.Fatal("a closed store must not serve")
	}
	mustExec(t, pool, ctx, `update directory.stores set is_live=true where id=$1`, storeID)
	mustExec(t, pool, ctx, `update catalog.products set in_stock=false where id=$1`, productID)
	if live, _ := repo.LiveInline(ctx, "MART", "TTC"); containsSlot(live, slot) {
		t.Fatal("an out-of-stock item must not serve")
	}
}

// TestAdsScheduling covers 0208's schedule: a campaign that starts later is SCHEDULED and serves
// nothing, an edited start makes it ACTIVE, and a passed end completes it on the serve path.
func TestAdsScheduling(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	sellerID, _, productID := seedAdSeller(t, pool, ctx)

	start := time.Now().Add(2 * time.Hour)
	scheduled, err := repo.CreateOrder(ctx, sellerID, OrderInput{
		BudgetPaisa: 500, StartsAt: &start, ItemIDs: []string{productID},
	})
	if err != nil {
		t.Fatalf("create scheduled campaign: %v", err)
	}
	if scheduled.Status != "SCHEDULED" {
		t.Fatalf("a future start must be SCHEDULED, got %q", scheduled.Status)
	}
	if live, _ := repo.LiveInline(ctx, "MART", "TTC"); containsSlot(live, scheduled.Items[0].SlotID) {
		t.Fatal("a scheduled campaign must not serve before its start")
	}

	// Moving the window into the past makes it ACTIVE on the next read (tick), then ENDED once the
	// end passes — the seller never has to flip the status by hand.
	pastStart := time.Now().Add(-time.Hour)
	pastEnd := time.Now().Add(-time.Minute)
	if _, err := repo.UpdateOrder(ctx, scheduled.OrderID, OrderInput{
		StartsAt: &pastStart, EndsAt: &pastEnd,
	}); err != nil {
		t.Fatalf("edit schedule: %v", err)
	}
	orders, err := repo.ListOrders(ctx, sellerID)
	if err != nil {
		t.Fatalf("list campaigns: %v", err)
	}
	for _, o := range orders {
		if o.OrderID != scheduled.OrderID {
			continue
		}
		if o.Status != "ENDED" {
			t.Fatalf("a passed end must complete the campaign, got %q", o.Status)
		}
	}
}

// TestAdsRejectsForeignDistrictAndItem covers the create-time guards: a district the seller does not
// operate in and an item that is not the seller's own are both rejected.
func TestAdsRejectsForeignDistrictAndItem(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	sellerID, _, productID := seedAdSeller(t, pool, ctx)

	if _, err := repo.CreateOrder(ctx, sellerID, OrderInput{
		BudgetPaisa: 500, DistrictCodes: []string{"HYD"}, ItemIDs: []string{productID},
	}); err == nil || !errors.Is(err, ErrDistrictNotAllowed) {
		t.Fatalf("a foreign district must be rejected, got %v", err)
	}
	if _, err := repo.CreateOrder(ctx, sellerID, OrderInput{
		BudgetPaisa: 500, ItemIDs: []string{"prod-not-mine-" + shortID()},
	}); err == nil || !errors.Is(err, ErrItemNotOwned) {
		t.Fatalf("an unowned item must be rejected, got %v", err)
	}
}

func mustExec(t *testing.T, pool *pgxpool.Pool, ctx context.Context, sql string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(ctx, sql, args...); err != nil {
		t.Fatalf("exec: %v", err)
	}
}

func containsSlot(list []LiveAd, slot string) bool {
	for _, a := range list {
		if a.SlotID == slot {
			return true
		}
	}
	return false
}
