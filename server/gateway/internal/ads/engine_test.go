package ads

import (
	"context"
	"errors"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/jackc/pgx/v5/pgxpool"
)

// TestAdsEngineEndToEnd simulates the billing loop: a free deduped view, a guest click that debits
// the wallet, a same-day sign-in claim that blocks a double charge, and the budget cap that takes
// the rail out of service.
func TestAdsEngineEndToEnd(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	sellerID := "sel-adse2e-" + shortID()
	storeID := "store-adse2e-" + shortID()
	productID := "prod-adse2e-" + shortID()
	mustExec(t, pool, ctx, `insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
		values ($1,'Advertiser','TN','TTC')`, sellerID)
	mustExec(t, pool, ctx, `insert into directory.stores (id, app, name, seller_id, state_code, is_live, approval_status, latitude, longitude)
		values ($1,'MART','Ad Store',$2,'TN',true,'ACTIVE',17.44,78.38)`, storeID, sellerID)
	mustExec(t, pool, ctx, `insert into catalog.products (id, app, category, name, price_paisa, store_id, status, variant_group_id)
		values ($1,'MART','Snacks & Beverages','E2E Chips',5000,$2,'ACTIVE',$1)`, productID, storeID)
	mustExec(t, pool, ctx, `insert into inventory.stock (product_id, available, price_paisa, eta)
		values ($1,true,5000,'30 min')`, productID)

	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from ads.ad_orders where seller_id=$1`, sellerID)
		_, _ = pool.Exec(ctx, `delete from ads.wallet_ledger where seller_id=$1`, sellerID)
		_, _ = pool.Exec(ctx, `delete from ads.wallets where seller_id=$1`, sellerID)
		_, _ = pool.Exec(ctx, `delete from inventory.stock where product_id=$1`, productID)
		_, _ = pool.Exec(ctx, `delete from catalog.products where id=$1`, productID)
		_, _ = pool.Exec(ctx, `delete from directory.stores where id=$1`, storeID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id=$1`, sellerID)
	})

	if _, err := repo.Topup(ctx, sellerID, 20000, "e2e"); err != nil {
		t.Fatalf("topup: %v", err)
	}
	order, err := repo.CreateOrder(ctx, sellerID, 400, nil, []NewItem{{ProductID: productID, Placement: "SECTOR_RAIL"}})
	if err != nil {
		t.Fatalf("create order: %v", err)
	}
	if len(order.Items) != 1 || order.Items[0].CPCPaisa != 200 {
		t.Fatalf("unexpected order item cpc: %+v", order.Items)
	}
	slot := order.Items[0].SlotID

	// The seller's district is TTC: an untargeted campaign serves everywhere, including TTC.
	live, err := repo.Live(ctx, "SECTOR_RAIL", "TTC")
	if err != nil {
		t.Fatalf("live: %v", err)
	}
	if !containsSlot(live, slot) {
		t.Fatalf("new campaign not served: %+v", live)
	}

	// Free, deduplicated view.
	r1, err := repo.RecordEvent(ctx, "d:device-one", slot, "impression")
	if err != nil || !r1.Recorded || r1.Billed {
		t.Fatalf("first impression: %+v err=%v", r1, err)
	}
	r2, err := repo.RecordEvent(ctx, "d:device-one", slot, "impression")
	if err != nil || r2.Recorded {
		t.Fatalf("duplicate impression must dedupe: %+v err=%v", r2, err)
	}

	// Guest click bills once; the same device cannot bill twice the same day.
	c1, err := repo.RecordEvent(ctx, "d:device-one", slot, "click")
	if err != nil || !c1.Recorded || !c1.Billed || c1.CostPaisa != 200 {
		t.Fatalf("first click: %+v err=%v", c1, err)
	}
	c2, err := repo.RecordEvent(ctx, "d:device-one", slot, "click")
	if err != nil || c2.Billed {
		t.Fatalf("second click same device must dedupe: %+v err=%v", c2, err)
	}

	// Same-day sign-in claim: the user cannot re-bill the click already paid for on this device.
	if err := repo.Claim(ctx, "user-e2e", "device-one"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	c3, err := repo.RecordEvent(ctx, "u:user-e2e", slot, "click")
	if err != nil || c3.Billed {
		t.Fatalf("claimed click must not bill again: %+v err=%v", c3, err)
	}

	// A second device bills; the ₹4 budget is now exhausted.
	c4, err := repo.RecordEvent(ctx, "d:device-two", slot, "click")
	if err != nil || !c4.Billed {
		t.Fatalf("second device click: %+v err=%v", c4, err)
	}
	after, err := repo.OrderByID(ctx, order.OrderID)
	if err != nil || after.Status != "EXHAUSTED" || after.SpentPaisa != 400 {
		t.Fatalf("order should be exhausted: %+v err=%v", after, err)
	}
	live, _ = repo.Live(ctx, "SECTOR_RAIL", "")
	if containsSlot(live, slot) {
		t.Fatal("exhausted campaign must stop serving")
	}

	// Store-closed / out-of-stock guard: a fresh funded campaign stops serving the moment the store
	// is closed or the product sells out.
	if _, err := repo.Topup(ctx, sellerID, 20000, "e2e-2"); err != nil {
		t.Fatalf("topup 2: %v", err)
	}
	order2, err := repo.CreateOrder(ctx, sellerID, 1000, nil, []NewItem{{ProductID: productID, Placement: "SECTOR_RAIL"}})
	if err != nil {
		t.Fatalf("create order 2: %v", err)
	}
	slot2 := order2.Items[0].SlotID
	if live, _ = repo.Live(ctx, "SECTOR_RAIL", ""); !containsSlot(live, slot2) {
		t.Fatal("funded in-stock campaign should serve")
	}
	mustExec(t, pool, ctx, `update directory.stores set is_live=false where id=$1`, storeID)
	if live, _ = repo.Live(ctx, "SECTOR_RAIL", ""); containsSlot(live, slot2) {
		t.Fatal("closed store must not serve")
	}
	mustExec(t, pool, ctx, `update directory.stores set is_live=true where id=$1`, storeID)
	mustExec(t, pool, ctx, `update catalog.products set in_stock=false where id=$1`, productID)
	if live, _ = repo.Live(ctx, "SECTOR_RAIL", ""); containsSlot(live, slot2) {
		t.Fatal("out-of-stock product must not serve")
	}
}

// TestAdsDistrictTargeting covers migration 0165: a district-targeted campaign serves only in the
// seller's own district, an unknown location never sees targeted ads, and a seller cannot target a
// district they do not operate in.
func TestAdsDistrictTargeting(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	sellerID := "sel-addst-" + shortID()
	storeID := "store-addst-" + shortID()
	productID := "prod-addst-" + shortID()
	mustExec(t, pool, ctx, `insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
		values ($1,'District Advertiser','TN','TTC')`, sellerID)
	mustExec(t, pool, ctx, `insert into directory.stores (id, app, name, seller_id, state_code, is_live, approval_status, latitude, longitude)
		values ($1,'MART','District Ad Store',$2,'TN',true,'ACTIVE',17.44,78.38)`, storeID, sellerID)
	mustExec(t, pool, ctx, `insert into catalog.products (id, app, category, name, price_paisa, store_id, status, variant_group_id)
		values ($1,'MART','Snacks & Beverages','District Chips',5000,$2,'ACTIVE',$1)`, productID, storeID)
	mustExec(t, pool, ctx, `insert into inventory.stock (product_id, available, price_paisa, eta)
		values ($1,true,5000,'30 min')`, productID)
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from ads.ad_orders where seller_id=$1`, sellerID)
		_, _ = pool.Exec(ctx, `delete from ads.wallet_ledger where seller_id=$1`, sellerID)
		_, _ = pool.Exec(ctx, `delete from ads.wallets where seller_id=$1`, sellerID)
		_, _ = pool.Exec(ctx, `delete from inventory.stock where product_id=$1`, productID)
		_, _ = pool.Exec(ctx, `delete from catalog.products where id=$1`, productID)
		_, _ = pool.Exec(ctx, `delete from directory.stores where id=$1`, storeID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id=$1`, sellerID)
	})

	if _, err := repo.Topup(ctx, sellerID, 20000, "district-e2e"); err != nil {
		t.Fatalf("topup: %v", err)
	}

	// Targeting a district the seller does not operate in is rejected.
	if _, err := repo.CreateOrder(ctx, sellerID, 500, []string{"ABC"}, []NewItem{{ProductID: productID, Placement: "HOME_TOP"}}); !errors.Is(err, ErrDistrictNotAllowed) {
		t.Fatalf("foreign district must be rejected, got %v", err)
	}

	order, err := repo.CreateOrder(ctx, sellerID, 500, []string{"ttc", "TTC "}, []NewItem{{ProductID: productID, Placement: "HOME_TOP"}})
	if err != nil {
		t.Fatalf("create targeted order: %v", err)
	}
	if len(order.DistrictCodes) != 1 || order.DistrictCodes[0] != "TTC" {
		t.Fatalf("district codes must normalize to [TTC]: %v", order.DistrictCodes)
	}
	slot := order.Items[0].SlotID

	// Serves in the targeted district…
	if live, _ := repo.Live(ctx, "HOME_TOP", "TTC"); !containsSlot(live, slot) {
		t.Fatal("targeted campaign must serve in its district")
	}
	// …not in another district…
	if live, _ := repo.Live(ctx, "HOME_TOP", "HYD"); containsSlot(live, slot) {
		t.Fatal("targeted campaign must not serve in another district")
	}
	// …and not for a shopper with no known district.
	if live, _ := repo.Live(ctx, "HOME_TOP", ""); containsSlot(live, slot) {
		t.Fatal("targeted campaign must not serve without a district")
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
