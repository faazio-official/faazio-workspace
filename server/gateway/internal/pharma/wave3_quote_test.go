package pharma

import (
	"context"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

func TestQuoteLineProductLinkRoundtrip(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	sellerID := "sel-rxp-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
		values ($1,'O','TN','TCH')`, sellerID); err != nil {
		t.Fatalf("seed seller: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id=$1`, sellerID) })

	storeID := "store-rxp-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, state_code, approval_status)
		values ($1,'PHARMA','Link Store',$2,'TN','ACTIVE')`, storeID, sellerID); err != nil {
		t.Fatalf("seed store: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from directory.stores where id=$1`, storeID) })

	productID := "prod-rxp-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into catalog.products (id, app, category, name, price_paisa, store_id)
		values ($1,'PHARMA','Test','Linked SKU',2500,$2)`, productID, storeID); err != nil {
		t.Fatalf("seed product: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from catalog.products where id=$1`, productID) })

	rx, err := repo.Create(ctx, Prescription{UserID: "user-1", VendorID: storeID, Fulfillment: "PICKUP", Pages: 1})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from pharma.prescriptions where id=$1`, rx.ID) })

	q, ok, err := repo.UpsertQuote(ctx, rx.ID, sellerID, "", sellerID, "SELLER", []QuoteItem{
		{ProductID: productID, Name: "Linked SKU", Qty: 1, MRP: 25, Price: 25},
	})
	if err != nil || !ok || len(q.Quote) != 1 || q.Quote[0].ProductID != productID {
		t.Fatalf("UpsertQuote roundtrip: ok=%v err=%v quote=%+v", ok, err, q.Quote)
	}
	one, ok, err := repo.VendorPrescriptionByID(ctx, rx.ID, sellerID, "")
	if err != nil || !ok || len(one.Quote) != 1 || one.Quote[0].ProductID != productID {
		t.Fatalf("VendorPrescriptionByID roundtrip: ok=%v err=%v quote=%+v", ok, err, one.Quote)
	}
}
