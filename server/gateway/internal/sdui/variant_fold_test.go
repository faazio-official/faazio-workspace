package sdui

import (
	"context"
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/cache"
)

// TestPinnedSectionFoldsVariantSiblings: a section whose rows are admin pins (no auto-fill rule)
// renders one card per variant group. The group keeps its first pinned position and shows its
// primary pack (lowest variant_order) carrying HasVariants, so the card reads "Add ⌃".
func TestPinnedSectionFoldsVariantSiblings(t *testing.T) {
	ctx := context.Background()
	c, err := cache.Connect(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	svc := NewService(
		&fakeLayouts{sections: []contracts.SduiSection{
			{ID: "deals", Title: "Deals", ProductIDs: []string{"g-500", "md-1", "g-250"}},
		}},
		&fakeLayouts{},
		fakeProducts{byID: map[string]contracts.Product{
			// The bigger pack is pinned first; the fold still shows the group's primary pack.
			"g-500": {ID: "g-500", Name: "Ghee 500 g", Price: 480, VariantGroupID: "g", VariantOrder: 1},
			"g-250": {ID: "g-250", Name: "Ghee 250 g", Price: 245, VariantGroupID: "g", VariantOrder: 0},
			"md-1":  {ID: "md-1", Name: "Milk", Price: 60},
		}},
		fakeStores{},
		c,
	)

	sections, _, err := svc.Home(ctx, "en", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(sections) != 1 {
		t.Fatalf("sections = %d, want 1", len(sections))
	}
	products := sections[0].Products
	if len(products) != 2 {
		t.Fatalf("products = %+v, want 2 rows (one per variant group)", products)
	}
	if products[0].ID != "g-250" || products[1].ID != "md-1" {
		t.Fatalf("ids = %s,%s; want g-250,md-1 (group keeps its first pinned position)",
			products[0].ID, products[1].ID)
	}
	if !products[0].HasVariants {
		t.Fatalf("folded card HasVariants = false, want true")
	}
	if products[1].HasVariants {
		t.Fatalf("MD-1 HasVariants = true, want false")
	}
}

// TestChipsFoldSiblingPacksBeforeTheLimit: a Discover chip folds each variant group before it
// slices to the chip limit, so one multi-pack listing cannot eat two of the chip's slots.
func TestChipsFoldSiblingPacksBeforeTheLimit(t *testing.T) {
	f := fillSource{chips: map[string][]contracts.Product{
		"discover|dairy": {
			{ID: "g-500", Name: "Ghee 500 g", Price: 480, VariantGroupID: "g", VariantOrder: 1},
			{ID: "g-250", Name: "Ghee 250 g", Price: 245, VariantGroupID: "g", VariantOrder: 0},
			{ID: "md-1", Name: "Milk", Price: 60},
		},
	}}
	got := f.chipsFor("discover", []string{"dairy"}, 2)["dairy"]
	if len(got) != 2 {
		t.Fatalf("chip rows = %d, want 2", len(got))
	}
	if got[0].ID != "g-250" || !got[0].HasVariants {
		t.Fatalf("chip[0] = %+v, want the group's primary pack with HasVariants", got[0])
	}
	if got[1].ID != "md-1" {
		t.Fatalf("chip[1] = %s, want md-1 (sibling did not consume a slot)", got[1].ID)
	}
}
