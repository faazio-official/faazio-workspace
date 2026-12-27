package catalog

import (
	"context"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

func TestSellerStockCountsRoundtripAndClear(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	sellerID, storeID := seedSellerAndStore(t, pool, "TCH")

	created, ok, err := repo.CreateProduct(ctx, sellerID, "", ProductCreateInput{
		StoreID: storeID, Name: "Counted", Category: "Test", Price: 100, Unit: "1 pc",
	})
	if err != nil || !ok {
		t.Fatalf("create: ok=%v err=%v", ok, err)
	}
	inStock := true
	if _, _, err := repo.UpdateProduct(ctx, created.ID, sellerID, "", ProductEdit{InStock: &inStock}); err != nil {
		t.Fatalf("ensure stock row: %v", err)
	}

	ptr := func(v int64) *int64 { return &v }
	if err := repo.SetSellerStockCounts(ctx, created.ID, sellerID, SellerStockCounts{
		StockQty:          OptionalCount{Set: true, Value: ptr(5)},
		LowStockThreshold: OptionalCount{Set: true, Value: ptr(2)},
		MinQty:            OptionalCount{Set: true, Value: ptr(1)},
		MaxQty:            OptionalCount{Set: true, Value: ptr(10)},
	}); err != nil {
		t.Fatalf("set counts: %v", err)
	}

	got := findSellerProduct(t, repo, sellerID, created.ID)
	if got.StockQty == nil || *got.StockQty != 5 || got.LowStockThreshold == nil || *got.LowStockThreshold != 2 ||
		got.MinQty == nil || *got.MinQty != 1 || got.MaxQty == nil || *got.MaxQty != 10 {
		t.Fatalf("counts projection = qty=%v low=%v min=%v max=%v", got.StockQty, got.LowStockThreshold, got.MinQty, got.MaxQty)
	}

	// Explicit null clears the limits; low-stock threshold falls back to its schema default (10).
	if err := repo.SetSellerStockCounts(ctx, created.ID, sellerID, SellerStockCounts{
		StockQty:          OptionalCount{Set: true},
		LowStockThreshold: OptionalCount{Set: true},
		MinQty:            OptionalCount{Set: true},
		MaxQty:            OptionalCount{Set: true},
	}); err != nil {
		t.Fatalf("clear counts: %v", err)
	}
	got = findSellerProduct(t, repo, sellerID, created.ID)
	if got.StockQty != nil || got.MinQty != nil || got.MaxQty != nil ||
		got.LowStockThreshold == nil || *got.LowStockThreshold != 10 {
		t.Fatalf("cleared counts = qty=%v low=%v min=%v max=%v", got.StockQty, got.LowStockThreshold, got.MinQty, got.MaxQty)
	}

	// Zero stock qty marks the listing out of stock.
	if err := repo.SetSellerStockCounts(ctx, created.ID, sellerID, SellerStockCounts{
		StockQty: OptionalCount{Set: true, Value: ptr(0)},
	}); err != nil {
		t.Fatalf("zero counts: %v", err)
	}
	if got = findSellerProduct(t, repo, sellerID, created.ID); got.InStock {
		t.Fatal("zero stock qty must flip the listing out of stock")
	}
}

func findSellerProduct(t *testing.T, repo *Repo, sellerID, productID string) SellerProduct {
	t.Helper()
	rows, err := repo.SellerProducts(context.Background(), sellerID, "", "")
	if err != nil {
		t.Fatalf("SellerProducts: %v", err)
	}
	for _, row := range rows {
		if row.ID == productID {
			return row
		}
	}
	t.Fatalf("product %s missing from SellerProducts", productID)
	return SellerProduct{}
}
