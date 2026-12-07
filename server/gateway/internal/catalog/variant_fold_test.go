package catalog

import (
	"context"
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// seedVariantGroup creates one product with two packs in a fresh MART store, approves the whole
// group the way an admin approval does, and returns the store, group id, and the group's primary
// pack id (lowest variant_order) plus its sibling id.
func seedVariantGroup(t *testing.T, repo *Repo) (store, group, primary, sibling string) {
	t.Helper()
	pool := testenv.Pool(t)
	ctx := context.Background()
	seller := "sel-fold-" + manageID("")
	store = "store-fold-" + manageID("")
	seedStore(t, store, seller)

	created, ok, err := repo.CreateProduct(ctx, seller, "", ProductCreateInput{
		StoreID: store, Name: "Fold Ghee", Category: "Oil & Ghee", Desc: "Cow ghee",
		Price: 245, Unit: "250 g",
		Options: []ProductOption{gheeOption("250 g", 245), gheeOption("500 g", 480)},
	})
	if err != nil || !ok {
		t.Fatalf("create variant group: ok=%v err=%v", ok, err)
	}
	group = created.VariantGroupID
	if group == "" {
		t.Fatal("created product has no variant_group_id")
	}
	if _, err := pool.Exec(ctx, `
		update catalog.products set status = 'ACTIVE', approved_at = now()
		 where store_id = $1 and variant_group_id = $2 and deleted_at is null`, store, group); err != nil {
		t.Fatalf("approve variant group: %v", err)
	}
	if err := pool.QueryRow(ctx, `
		select (array_agg(id order by coalesce(variant_order, 0), id))[1],
		       (array_agg(id order by coalesce(variant_order, 0), id))[2]
		  from catalog.products
		 where store_id = $1 and variant_group_id = $2 and deleted_at is null`,
		store, group).Scan(&primary, &sibling); err != nil {
		t.Fatalf("read group members: %v", err)
	}
	if primary == "" || sibling == "" {
		t.Fatalf("group members = %q,%q, want two packs", primary, sibling)
	}
	return store, group, primary, sibling
}

// cardsOf keeps the rows of one variant group so a shared test database's other rows cannot blur
// the assertion.
func cardsOf(products []contracts.Product, group string) []contracts.Product {
	out := make([]contracts.Product, 0, 2)
	for _, p := range products {
		if p.VariantGroupID == group {
			out = append(out, p)
		}
	}
	return out
}

// TestNearbyFoldsVariantSiblings: GET /products/nearby answers one card for a multi-pack listing —
// its primary pack, with HasVariants so the Mart rail's Add reads "Add ⌃" instead of a bare Add.
func TestNearbyFoldsVariantSiblings(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	store, group, primary, _ := seedVariantGroup(t, repo)

	rows, err := repo.Nearby(ctx, "MART", "", 17.44, 78.38, 25, 100)
	if err != nil {
		t.Fatalf("Nearby: %v", err)
	}
	cards := cardsOf(rows, group)
	if len(cards) != 1 {
		t.Fatalf("nearby cards for %s = %d, want 1 folded card (store %s)", group, len(cards), store)
	}
	if cards[0].ID != primary {
		t.Fatalf("nearby kept %s, want the primary pack %s", cards[0].ID, primary)
	}
	if !cards[0].HasVariants {
		t.Fatalf("nearby card HasVariants = false, want true")
	}
}

// TestByIDsFoldsVariantSiblings: the batch read behind favourites, SDUI pins and reco answers one
// card per group even when both packs are asked for, in either requested order.
func TestByIDsFoldsVariantSiblings(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()
	store, group, primary, sibling := seedVariantGroup(t, repo)

	for _, ids := range [][]string{{sibling, primary}, {primary, sibling}} {
		rows, err := repo.ByIDs(ctx, ids)
		if err != nil {
			t.Fatalf("ByIDs(%v): %v", ids, err)
		}
		cards := cardsOf(rows, group)
		if len(cards) != 1 {
			t.Fatalf("ByIDs(%v) cards = %d, want 1 (store %s)", ids, len(cards), store)
		}
		if cards[0].ID != primary || !cards[0].HasVariants {
			t.Fatalf("ByIDs(%v) kept %s hasVariants=%v, want %s/true",
				ids, cards[0].ID, cards[0].HasVariants, primary)
		}
	}

	scoped, err := repo.ByIDsScoped(ctx, []string{primary, sibling}, "")
	if err != nil {
		t.Fatalf("ByIDsScoped: %v", err)
	}
	if cards := cardsOf(scoped, group); len(cards) != 1 || cards[0].ID != primary || !cards[0].HasVariants {
		t.Fatalf("ByIDsScoped cards = %+v, want the single primary pack %s with HasVariants", cards, primary)
	}
}
