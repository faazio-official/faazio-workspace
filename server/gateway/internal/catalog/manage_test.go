package catalog

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

func manageID(prefix string) string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return prefix + hex.EncodeToString(b)
}

func TestCreateProduct(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	sellerA := "sel-cat-" + manageID("")
	sellerB := "sel-cat-" + manageID("")
	for _, id := range []string{sellerA, sellerB} {
		if _, err := pool.Exec(ctx, `
			insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
			values ($1,'O','TN','TCH')`, id); err != nil {
			t.Fatalf("seed seller: %v", err)
		}
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id = any($1)`, []string{sellerA, sellerB})
	})

	storeA := "store-cat-" + manageID("")
	storeB := "store-cat-" + manageID("")
	for id, seller := range map[string]string{storeA: sellerA, storeB: sellerB} {
		if _, err := pool.Exec(ctx, `
			insert into directory.stores (id, app, name, seller_id, state_code, is_live, approval_status, latitude, longitude)
			values ($1,'MART','Create Store',$2,'TN',true,'ACTIVE',17.44,78.38)`, id, seller); err != nil {
			t.Fatalf("seed store: %v", err)
		}
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from inventory.stock where product_id in (
			select id from catalog.products where store_id = any($1))`, []string{storeA, storeB})
		_, _ = pool.Exec(ctx, `delete from catalog.products where store_id = any($1)`, []string{storeA, storeB})
		_, _ = pool.Exec(ctx, `delete from directory.stores where id = any($1)`, []string{storeA, storeB})
	})

	input := ProductCreateInput{
		StoreID: storeA, Name: "New Listing", Category: "Test", Desc: "A test listing",
		Price: 199, Unit: "1 pc",
	}
	p, ok, err := repo.CreateProduct(ctx, sellerA, "", input)
	if err != nil || !ok {
		t.Fatalf("create: ok=%v err=%v", ok, err)
	}
	if p.Status != "PENDING_REVIEW" || p.StoreID != storeA || p.SellerID != sellerA || p.Price != 199 {
		t.Fatalf("unexpected projection: %+v", p)
	}
	var (
		available bool
		price     int64
	)
	if err := pool.QueryRow(ctx, `
		select available, price_paisa from inventory.stock where product_id = $1`, p.ID).
		Scan(&available, &price); err != nil {
		t.Fatalf("stock row missing: %v", err)
	}
	if !available || price != 19900 {
		t.Fatalf("stock = available %v price %d, want true / 19900", available, price)
	}

	// Another seller cannot create under a store they do not own.
	if _, ok, err := repo.CreateProduct(ctx, sellerB, "", input); err != nil || ok {
		t.Fatalf("cross-seller create must be denied: ok=%v err=%v", ok, err)
	}
	// District admins are confined to their district.
	if _, ok, err := repo.CreateProduct(ctx, "", "TCO", input); err != nil || ok {
		t.Fatalf("cross-district create must be denied: ok=%v err=%v", ok, err)
	}
	if _, ok, err := repo.CreateProduct(ctx, "", "TCH", input); err != nil || !ok {
		t.Fatalf("district create: ok=%v err=%v", ok, err)
	}
}

func TestSellerProductManagement(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	sellerID := "sel-cat-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
		values ($1,'O','TN','TCH')`, sellerID); err != nil {
		t.Fatalf("seed seller: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id=$1`, sellerID) })

	storeID := "store-cat-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, state_code, approval_status)
		values ($1,'MART','Catalog Store',$2,'TN','ACTIVE')`, storeID, sellerID); err != nil {
		t.Fatalf("seed store: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from directory.stores where id=$1`, storeID) })

	pid := "prod-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into catalog.products (id, app, category, name, price_paisa, store_id, status)
		values ($1,'MART','Test','Unit', 12345, $2, 'DRAFT')`, pid, storeID); err != nil {
		t.Fatalf("seed product: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from catalog.products where id=$1`, pid) })

	// Rupees on the wire, paisa in the DB.
	items, err := repo.SellerProducts(ctx, sellerID, "", "")
	if err != nil || len(items) != 1 {
		t.Fatalf("SellerProducts: err=%v n=%d", err, len(items))
	}
	if items[0].Price != 123 {
		t.Fatalf("price = %d, want 123 (rupees)", items[0].Price)
	}
	if items, err := repo.SellerProducts(ctx, "", "TCH", ""); err != nil || len(items) != 1 {
		t.Fatalf("district list: err=%v n=%d", err, len(items))
	}
	if items, err := repo.SellerProducts(ctx, "", "TCO", ""); err != nil || len(items) != 0 {
		t.Fatalf("cross-district list must be empty: err=%v n=%d", err, len(items))
	}
	if _, moved, err := repo.SetProductStatus(ctx, pid, "", "TCO", "PENDING_REVIEW", ""); err != nil || moved != 0 {
		t.Fatalf("cross-district write must be denied: moved=%d err=%v", moved, err)
	}

	// A seller cannot touch another seller's product.
	if _, moved, err := repo.SetProductStatus(ctx, pid, "sel-other", "", "PENDING_REVIEW", ""); err != nil || moved != 0 {
		t.Fatalf("cross-seller write must be denied: moved=%d err=%v", moved, err)
	}
	// The owner can submit for review; admin can activate. A single-option listing is a group of one.
	if p, moved, err := repo.SetProductStatus(ctx, pid, sellerID, "", "PENDING_REVIEW", ""); err != nil || moved != 1 || p.Status != "PENDING_REVIEW" {
		t.Fatalf("owner submit: moved=%d err=%v status=%q", moved, err, p.Status)
	}
	if p, moved, err := repo.SetProductStatus(ctx, pid, "", "", "ACTIVE", ""); err != nil || moved != 1 || p.Status != "ACTIVE" {
		t.Fatalf("admin activate: moved=%d err=%v status=%q", moved, err, p.Status)
	}

	// A rejection persists the admin's message and surfaces it on read.
	const reason = "Blurred product photo"
	if p, moved, err := repo.SetProductStatus(ctx, pid, "", "", "REJECTED", reason); err != nil || moved != 1 || p.Status != "REJECTED" || p.ReviewReason != reason {
		t.Fatalf("admin reject: moved=%d err=%v status=%q reason=%q", moved, err, p.Status, p.ReviewReason)
	}
	if items, err := repo.SellerProducts(ctx, sellerID, "", ""); err != nil || len(items) != 1 || items[0].ReviewReason != reason {
		if err != nil || len(items) != 1 {
			t.Fatalf("read rejected reason: err=%v n=%d", err, len(items))
		}
		t.Fatalf("read rejected reason = %q, want %q", items[0].ReviewReason, reason)
	}
	// Approving clears the stale reason so it never lingers on a live listing.
	if p, moved, err := repo.SetProductStatus(ctx, pid, "", "", "ACTIVE", ""); err != nil || moved != 1 || p.ReviewReason != "" {
		t.Fatalf("re-approve clears reason: moved=%d err=%v reason=%q", moved, err, p.ReviewReason)
	}
}

func TestSellerInventoryAndPricing(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	sellerID := "sel-inv-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
		values ($1,'O','TN','TCH')`, sellerID); err != nil {
		t.Fatalf("seed seller: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id=$1`, sellerID) })

	storeID := "store-inv-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, state_code, is_live, approval_status, latitude, longitude)
		values ($1,'MART','Inventory Store',$2,'TN',true,'ACTIVE',17.44,78.38)`, storeID, sellerID); err != nil {
		t.Fatalf("seed store: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from inventory.stock where product_id in (
			select id from catalog.products where store_id=$1)`, storeID)
		_, _ = pool.Exec(ctx, `delete from catalog.products where store_id=$1`, storeID)
		_, _ = pool.Exec(ctx, `delete from directory.stores where id=$1`, storeID)
	})

	p, ok, err := repo.CreateProduct(ctx, sellerID, "", ProductCreateInput{
		StoreID: storeID, Name: "Tracked", Category: "Test", Price: 100, Unit: "1 pc",
	})
	if err != nil || !ok {
		t.Fatalf("create: ok=%v err=%v", ok, err)
	}

	inStock := false
	eta := "25"
	got, ok, err := repo.UpdateProduct(ctx, p.ID, sellerID, "", ProductEdit{InStock: &inStock, Eta: &eta})
	if err != nil || !ok {
		t.Fatalf("inventory update: ok=%v err=%v", ok, err)
	}
	if got.InStock || got.Eta != "25" || !got.Available {
		t.Fatalf("inventory projection = inStock %v eta %q available %v", got.InStock, got.Eta, got.Available)
	}

	price := int64(90)
	got, ok, err = repo.UpdateProduct(ctx, p.ID, sellerID, "", ProductEdit{Price: &price})
	if err != nil || !ok {
		t.Fatalf("pricing update: ok=%v err=%v", ok, err)
	}
	if got.Price != 90 {
		t.Fatalf("pricing projection = price %d", got.Price)
	}

	items, err := repo.SellerProducts(ctx, sellerID, "", "")
	if err != nil {
		t.Fatalf("SellerProducts: %v", err)
	}
	var found *SellerProduct
	for i := range items {
		if items[i].ID == p.ID {
			found = &items[i]
		}
	}
	if found == nil {
		t.Fatalf("product %s missing from SellerProducts", p.ID)
	}
	// The enriched read must agree with the update: InStock is the seller's `p.in_stock` toggle
	// (0187), which the Pricing/Inventory write above just turned off, plus the ETA it carries.
	if found.InStock || found.Eta != "25" || found.Price != 90 || found.Unit != "1 pc" {
		t.Fatalf("enriched projection mismatch: %+v", *found)
	}
}

func TestProductEditAndTrash(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	sellerID := "sel-trash-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
		values ($1,'O','TN','TCH')`, sellerID); err != nil {
		t.Fatalf("seed seller: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id=$1`, sellerID) })

	storeID := "store-trash-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, state_code, is_live, approval_status, latitude, longitude)
		values ($1,'MART','Trash Store',$2,'TN',true,'ACTIVE',17.44,78.38)`, storeID, sellerID); err != nil {
		t.Fatalf("seed store: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from inventory.stock where product_id in (
			select id from catalog.products where store_id=$1)`, storeID)
		_, _ = pool.Exec(ctx, `delete from catalog.products where store_id=$1`, storeID)
		_, _ = pool.Exec(ctx, `delete from directory.stores where id=$1`, storeID)
	})

	p, ok, err := repo.CreateProduct(ctx, sellerID, "", ProductCreateInput{
		StoreID: storeID, Name: "Editable", Category: "Old Category", Desc: "before", Price: 50,
	})
	if err != nil || !ok {
		t.Fatalf("create: ok=%v err=%v", ok, err)
	}

	// Descriptive fields persist (the previously local-only gap).
	name, desc, category, veg := "Renamed Listing", "after", "New Category", true
	got, ok, err := repo.UpdateProduct(ctx, p.ID, sellerID, "", ProductEdit{
		Name: &name, Description: &desc, Category: &category, IsVeg: &veg,
	})
	if err != nil || !ok {
		t.Fatalf("edit: ok=%v err=%v", ok, err)
	}
	if got.Name != name || got.Description != desc || got.Category != category || got.IsVeg == nil || !*got.IsVeg {
		t.Fatalf("edit projection mismatch: %+v", got)
	}

	// Soft delete hides the row from the active list but keeps it in the trash.
	trashed, ok, err := repo.SoftDeleteProduct(ctx, p.ID, sellerID, "", "test removal")
	if err != nil || !ok {
		t.Fatalf("soft delete: ok=%v err=%v", ok, err)
	}
	if trashed.DeletedAt == "" || trashed.PurgeAt == "" || trashed.DeleteReason != "test removal" {
		t.Fatalf("trash projection missing delete metadata: %+v", trashed)
	}
	if items, err := repo.SellerProducts(ctx, sellerID, "", ""); err != nil || len(items) != 0 {
		t.Fatalf("active list after delete: err=%v n=%d", err, len(items))
	}
	if trash, err := repo.DeletedProducts(ctx, sellerID, ""); err != nil || len(trash) != 1 || trash[0].ID != p.ID {
		t.Fatalf("trash list: err=%v n=%d", err, len(trash))
	}
	// A different seller cannot restore or purge another seller's trash row.
	if _, ok, err := repo.RestoreProduct(ctx, p.ID, "sel-other", ""); err != nil || ok {
		t.Fatalf("cross-seller restore must be denied: ok=%v err=%v", ok, err)
	}

	// Restore brings back the listing unchanged.
	restored, ok, err := repo.RestoreProduct(ctx, p.ID, sellerID, "")
	if err != nil || !ok {
		t.Fatalf("restore: ok=%v err=%v", ok, err)
	}
	if restored.DeletedAt != "" {
		t.Fatalf("restore left deletedAt=%q", restored.DeletedAt)
	}
	if items, err := repo.SellerProducts(ctx, sellerID, "", ""); err != nil || len(items) != 1 {
		t.Fatalf("active list after restore: err=%v n=%d", err, len(items))
	}

	// Delete again, age the row past the window, and purge: product + stock disappear.
	if _, ok, err := repo.SoftDeleteProduct(ctx, p.ID, sellerID, "", "expired"); err != nil || !ok {
		t.Fatalf("second soft delete: ok=%v err=%v", ok, err)
	}
	if _, err := pool.Exec(ctx, `update catalog.products set deleted_at = now() - interval '8 days' where id = $1`, p.ID); err != nil {
		t.Fatalf("age row: %v", err)
	}
	if n, err := repo.PurgeDeletedProducts(ctx, 7*24*time.Hour); err != nil || n < 1 {
		t.Fatalf("purge: n=%d err=%v", n, err)
	}
	var count int
	if err := pool.QueryRow(ctx, `select count(*) from catalog.products where id = $1`, p.ID).Scan(&count); err != nil {
		t.Fatalf("count product: %v", err)
	}
	if count != 0 {
		t.Fatalf("product survived purge")
	}
	if err := pool.QueryRow(ctx, `select count(*) from inventory.stock where product_id = $1`, p.ID).Scan(&count); err != nil {
		t.Fatalf("count stock: %v", err)
	}
	if count != 0 {
		t.Fatalf("stock survived purge")
	}
}

// TestStockExpiryHidesProduct locks the 0123 expiry rule: a stock row past its expiry_date reads as
// unavailable on both the public product read and the seller console projection, without anyone
// flipping `available`. Clearing the expiry (an empty string on the edit) restores it.
func TestStockExpiryHidesProduct(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	sellerID := "sel-exp-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
		values ($1,'O','TN','TCH')`, sellerID); err != nil {
		t.Fatalf("seed seller: %v", err)
	}
	storeID := "store-exp-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, state_code, approval_status)
		values ($1,'PHARMA','Expiry Pharmacy',$2,'TN','ACTIVE')`, storeID, sellerID); err != nil {
		t.Fatalf("seed store: %v", err)
	}
	productID := "pd-exp-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into catalog.products (id, app, category, name, price_paisa, store_id, status)
		values ($1,'PHARMA','Tablets','Expiry SKU',10000,$2,'ACTIVE')`, productID, storeID); err != nil {
		t.Fatalf("seed product: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		insert into inventory.stock (product_id, available, price_paisa, eta, batch_no, expiry_date)
		values ($1, true, 10000, '30', 'B-1', current_date - 1)`, productID); err != nil {
		t.Fatalf("seed stock: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from inventory.stock where product_id=$1`, productID)
		_, _ = pool.Exec(ctx, `delete from catalog.products where id=$1`, productID)
		_, _ = pool.Exec(ctx, `delete from directory.stores where id=$1`, storeID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id=$1`, sellerID)
	})

	// Public read: the row exists but reports unavailable while expired.
	p, found, err := repo.ByID(ctx, productID)
	if err != nil || !found {
		t.Fatalf("ByID: found=%v err=%v", found, err)
	}
	if p.Stock == nil || p.Stock.Available {
		t.Fatalf("expired stock must read unavailable, got %+v", p.Stock)
	}
	if p.Stock.ExpiryDate == "" || p.Stock.BatchNo != "B-1" {
		t.Fatalf("lot metadata missing from public read: %+v", p.Stock)
	}

	// Seller console: same effective availability, and the lot is visible for editing.
	row, found, err := repo.UpdateProduct(ctx, productID, sellerID, "", ProductEdit{})
	if err != nil || !found {
		t.Fatalf("UpdateProduct(noop): found=%v err=%v", found, err)
	}
	if row.Available {
		t.Fatalf("expired stock must read unavailable on the seller projection: %+v", row)
	}
	if row.BatchNo != "B-1" || row.ExpiryDate == "" {
		t.Fatalf("seller projection dropped the lot: batch=%q expiry=%q", row.BatchNo, row.ExpiryDate)
	}

	// Clearing the expiry restores sellability without touching `available`.
	empty := ""
	cleared, found, err := repo.UpdateProduct(ctx, productID, sellerID, "", ProductEdit{ExpiryDate: &empty})
	if err != nil || !found {
		t.Fatalf("UpdateProduct(clear expiry): found=%v err=%v", found, err)
	}
	if !cleared.Available || cleared.ExpiryDate != "" {
		t.Fatalf("cleared expiry must restore availability: %+v", cleared)
	}
}

// TestUpdateExistingPackOption pins the inline multi-pack edit path: an Options row that carries the
// existing product id updates that row in place. The update statement must reference every bound
// parameter — a leftover unused $1 made Postgres reject the whole PUT with 42P18 "could not determine
// data type of parameter $1".
func TestUpdateExistingPackOption(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	sellerID := "sel-opt-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
		values ($1,'O','TN','TCH')`, sellerID); err != nil {
		t.Fatalf("seed seller: %v", err)
	}
	storeID := "store-opt-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, state_code, approval_status)
		values ($1,'MART','Option Store',$2,'TN','ACTIVE')`, storeID, sellerID); err != nil {
		t.Fatalf("seed store: %v", err)
	}
	productID := "ma-opt-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into catalog.products (id, app, category, name, price_paisa, store_id, status)
		values ($1,'MART','Dairy','Option SKU',10000,$2,'DRAFT')`, productID, storeID); err != nil {
		t.Fatalf("seed product: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		insert into inventory.stock (product_id, available, price_paisa)
		values ($1, true, 10000)`, productID); err != nil {
		t.Fatalf("seed stock: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from inventory.stock where product_id=$1`, productID)
		_, _ = pool.Exec(ctx, `delete from catalog.products where id=$1`, productID)
		_, _ = pool.Exec(ctx, `delete from directory.stores where id=$1`, storeID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id=$1`, sellerID)
	})

	options := []ProductOption{{ID: productID, Price: 250}}
	got, ok, err := repo.UpdateProduct(ctx, productID, sellerID, "", ProductEdit{Options: &options})
	if err != nil || !ok {
		t.Fatalf("update existing pack option: ok=%v err=%v", ok, err)
	}
	if got.Price != 250 {
		t.Fatalf("option price = %d, want 250", got.Price)
	}
}
