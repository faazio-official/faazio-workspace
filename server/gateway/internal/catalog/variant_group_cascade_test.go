package catalog

import (
	"context"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// seedGheeGroup creates the two-pack product every group test works on and returns it.
func seedGheeGroup(t *testing.T, repo *Repo, seller, store string) SellerProduct {
	t.Helper()
	created, ok, err := repo.CreateProduct(context.Background(), seller, "", ProductCreateInput{
		StoreID: store, Name: "Ghee", Category: "Oil & Ghee", Desc: "Cow ghee",
		Price: 245, Unit: "250 g",
		Options: []ProductOption{gheeOption("250 g", 245), gheeOption("500 g", 480)},
	})
	if err != nil || !ok {
		t.Fatalf("create group: ok=%v err=%v", ok, err)
	}
	if created.VariantGroupID == "" {
		t.Fatalf("created product has no variant_group_id")
	}
	return created
}

// TestResubmitCascadesAcrossGroupOptions pins the seller resubmit contract for a multi-option
// product: one resubmitted pack puts the whole group back into the review queue with the previous
// review note cleared, so a card can never show PENDING_REVIEW beside CHANGES_REQUESTED.
func TestResubmitCascadesAcrossGroupOptions(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	seller := "sel-rs-" + manageID("")
	store := "store-rs-" + manageID("")
	seedStore(t, store, seller)
	created := seedGheeGroup(t, repo, seller, store)

	// An admin rejects the product: the decision cascades to every live option.
	if _, moved, err := repo.SetProductStatus(ctx, created.ID, "", "", "REJECTED", "Blurred pack label"); err != nil || moved != 2 {
		t.Fatalf("reject group: moved=%d err=%v (want 2)", moved, err)
	}
	var rejected, noted int
	if err := pool.QueryRow(ctx, `
		select count(*) filter (where status = 'REJECTED'),
		       count(*) filter (where review_reason is not null)
		  from catalog.products
		 where variant_group_id = $1 and deleted_at is null`,
		created.VariantGroupID).Scan(&rejected, &noted); err != nil {
		t.Fatalf("read rejected group: %v", err)
	}
	if rejected != 2 || noted != 2 {
		t.Fatalf("after reject: rejected=%d noted=%d, want 2/2", rejected, noted)
	}

	// The seller fixes one pack and resubmits: the whole group re-enters the queue, note cleared.
	if p, ok, err := repo.UpdateProduct(ctx, created.ID, seller, "", ProductEdit{Resubmit: true}); err != nil || !ok {
		t.Fatalf("resubmit: ok=%v err=%v", ok, err)
	} else if p.Status != "PENDING_REVIEW" {
		t.Fatalf("resubmitted status = %s, want PENDING_REVIEW", p.Status)
	}
	var pending, stillNoted int
	if err := pool.QueryRow(ctx, `
		select count(*) filter (where status = 'PENDING_REVIEW'),
		       count(*) filter (where review_reason is not null)
		  from catalog.products
		 where variant_group_id = $1 and deleted_at is null`,
		created.VariantGroupID).Scan(&pending, &stillNoted); err != nil {
		t.Fatalf("read resubmitted group: %v", err)
	}
	if pending != 2 {
		t.Fatalf("pending options = %d, want 2 (resubmit must cascade)", pending)
	}
	if stillNoted != 0 {
		t.Fatalf("review notes left on %d option(s), want 0", stillNoted)
	}
}

// TestDeleteProductGroupTrashesEveryOption pins the whole-product delete: one request moves every
// live option of the group to the trash with the reason, leaves other products alone, and moves
// nothing when the group is outside the caller's scope.
func TestDeleteProductGroupTrashesEveryOption(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	seller := "sel-dg-" + manageID("")
	store := "store-dg-" + manageID("")
	seedStore(t, store, seller)
	created := seedGheeGroup(t, repo, seller, store)

	// A second product in the same store, its own group, must stay live.
	milk, ok, err := repo.CreateProduct(ctx, seller, "", ProductCreateInput{
		StoreID: store, Name: "Milk", Category: "Dairy", Desc: "Toned milk",
		Price: 60, Unit: "500 ml",
	})
	if err != nil || !ok {
		t.Fatalf("create milk: ok=%v err=%v", ok, err)
	}

	deleted, err := repo.DeleteProductGroup(ctx, seller, "", created.VariantGroupID, "Discontinued")
	if err != nil {
		t.Fatalf("delete group: %v", err)
	}
	if len(deleted) != 2 {
		t.Fatalf("deleted options = %d, want 2", len(deleted))
	}
	for _, p := range deleted {
		if p.DeletedAt == "" {
			t.Fatalf("option %s returned with an empty deletedAt", p.ID)
		}
		if p.DeleteReason != "Discontinued" {
			t.Fatalf("option %s delete reason = %q, want Discontinued", p.ID, p.DeleteReason)
		}
	}

	var trashed int
	if err := pool.QueryRow(ctx, `
		select count(*) from catalog.products
		 where variant_group_id = $1 and deleted_at is not null and delete_reason = 'Discontinued'`,
		created.VariantGroupID).Scan(&trashed); err != nil {
		t.Fatalf("count trashed: %v", err)
	}
	if trashed != 2 {
		t.Fatalf("trashed rows = %d, want 2", trashed)
	}

	// The sibling product survives untouched.
	var milkLive bool
	if err := pool.QueryRow(ctx,
		`select deleted_at is null from catalog.products where id = $1`, milk.ID).Scan(&milkLive); err != nil {
		t.Fatalf("read milk: %v", err)
	}
	if !milkLive {
		t.Fatalf("deleting a group also trashed an unrelated product")
	}

	// The live seller list no longer carries the group.
	live, err := repo.SellerProducts(ctx, seller, "", "")
	if err != nil {
		t.Fatalf("seller products: %v", err)
	}
	for _, p := range live {
		if p.VariantGroupID == created.VariantGroupID {
			t.Fatalf("trashed group still listed as live: %s", p.ID)
		}
	}

	// Scope: another seller cannot delete this store's group.
	otherSeller := "sel-dg2-" + manageID("")
	otherStore := "store-dg2-" + manageID("")
	seedStore(t, otherStore, otherSeller)
	intruder, err := repo.DeleteProductGroup(ctx, otherSeller, "", created.VariantGroupID, "")
	if err != nil {
		t.Fatalf("cross-seller delete: %v", err)
	}
	if len(intruder) != 0 {
		t.Fatalf("cross-seller delete moved %d option(s), want 0", len(intruder))
	}
}
