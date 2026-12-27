package categories

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/jackc/pgx/v5/pgxpool"
)

// TestContainerStripsLeafFields pins the strict two-level invariant at the repo boundary: a payload
// addressed to a top-level category can never persist a GST slab, pack vocabulary or vendor search
// query, even when a caller bypasses the HTTP validator.
func TestContainerStripsLeafFields(t *testing.T) {
	pool := testenv.Pool(t)
	repo := NewRepo(pool)
	ctx := context.Background()

	yes := true
	root, err := repo.Create(ctx, Input{
		App: "MART", Name: "ZZ Cont Root", SortOrder: 9400, ShowOnHomeRail: &yes,
		GSTRateCategoryID: "gst-mart-packaged", SearchQuery: "zzcont",
		AllowedUnits: &[]string{"g", "kg"}, PackSizeSpecs: &[]string{"500g"},
	}, "test")
	if err != nil {
		t.Fatalf("create root: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from tax.category_gst_rates where category_id = $1`, root.ID)
		_, _ = pool.Exec(ctx, `delete from taxonomy.category_pack_specs where category_id = $1`, root.ID)
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = $1`, root.ID)
	})

	assertContainer := func(stage string, c Category) {
		var gst int
		var units, sizes []string
		_ = pool.QueryRow(ctx, `select count(*) from tax.category_gst_rates where category_id = $1`, c.ID).Scan(&gst)
		if gst != 0 {
			t.Fatalf("%s: a top-level category stored a GST slab row (%d)", stage, gst)
		}
		if err := pool.QueryRow(ctx, `
			select coalesce(allowed_units, '{}'), coalesce(pack_size_specs, '{}')
			  from taxonomy.category_pack_specs where category_id = $1`, c.ID).Scan(&units, &sizes); err == nil {
			if len(units) > 0 || len(sizes) > 0 {
				t.Fatalf("%s: a top-level category stored pack vocabulary %v/%v", stage, units, sizes)
			}
		}
		if c.GSTRateCategoryID != "" || c.GSTRateCategoryName != "" || c.SearchQuery != "" ||
			len(c.AllowedUnits) > 0 || len(c.PackSizeSpecs) > 0 {
			t.Fatalf("%s: top-level row came back with leaf fields: %+v", stage, c)
		}
	}
	assertContainer("create", root)

	updated, err := repo.Update(ctx, root.ID, Input{
		App: "MART", Name: "ZZ Cont Root 2", SortOrder: 9400,
		GSTRateCategoryID: "gst-mart-packaged", SearchQuery: "zzcont",
		AllowedUnits: &[]string{"ml"}, PackSizeSpecs: &[]string{"1 L"},
	}, "test")
	if err != nil {
		t.Fatalf("update root: %v", err)
	}
	assertContainer("update", updated)
}

// TestMain removes the fixture rows this package's tests create even when a test fails mid-run
// (t.Fatalf skips the remaining t.Cleanup calls). The suite may be pointed at the production
// database via DATABASE_URL, so no fixture may outlive the run.
func TestMain(m *testing.M) {
	code := m.Run()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	if pool, err := pgxpool.New(ctx, testenv.DBURL()); err == nil && pool.Ping(ctx) == nil {
		tx, err := pool.Begin(ctx)
		if err == nil {
			_, _ = tx.Exec(ctx, `delete from catalog.products where id like 'zzdel-%' or id like 'zzcnt-%'`)
			_, _ = tx.Exec(ctx, `delete from tax.category_gst_rates g using taxonomy.categories c
				where g.category_id = c.id and c.name like 'ZZ %'`)
			_, _ = tx.Exec(ctx, `delete from taxonomy.categories where name like 'ZZ %'`)
			_ = tx.Commit(ctx)
		}
		pool.Close()
	}
	cancel()
	os.Exit(code)
}

func TestCategoryLifecycle(t *testing.T) {
	pool := testenv.Pool(t)
	repo := NewRepo(pool)
	ctx := context.Background()

	parent, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Test Parent", SortOrder: 9000, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create parent: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where parent_id = $1`, parent.ID)
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = $1`, parent.ID)
	})

	child, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Test Child", ParentID: &parent.ID, SortOrder: 9001, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create child: %v", err)
	}
	if child.ParentID == nil || *child.ParentID != parent.ID {
		t.Fatalf("child parent = %v, want %s", child.ParentID, parent.ID)
	}

	children, err := repo.List(ctx, ListOptions{App: "MART", ParentID: &parent.ID, ActiveOnly: true})
	if err != nil {
		t.Fatalf("list children: %v", err)
	}
	if len(children) != 1 || children[0].ID != child.ID {
		t.Fatalf("children = %+v, want the single child", children)
	}

	if updated, err := repo.Update(ctx, child.ID, Input{App: "MART", Name: "ZZ Test Child 2", ParentID: &parent.ID, SortOrder: 9001, GSTRateCategoryID: "gst-mart-packaged"}, "test"); err != nil || updated.Name != "ZZ Test Child 2" {
		t.Fatalf("update: name=%q err=%v", updated.Name, err)
	}

	// A nil ParentID means "unchanged": a plain name/GST edit must never detach an existing child.
	if kept, err := repo.Update(ctx, child.ID, Input{App: "MART", Name: "ZZ Test Child 3", SortOrder: 9001, GSTRateCategoryID: "gst-mart-packaged"}, "test"); err != nil {
		t.Fatalf("update without parent: %v", err)
	} else if kept.ParentID == nil || *kept.ParentID != parent.ID {
		t.Fatalf("update without parent detached the child: parent = %v, want %s", kept.ParentID, parent.ID)
	}

	if ok, err := repo.Deactivate(ctx, child.ID, "test"); err != nil || !ok {
		t.Fatalf("deactivate child: ok=%v err=%v", ok, err)
	}
	got, err := repo.Get(ctx, child.ID)
	if err != nil {
		t.Fatalf("get child: %v", err)
	}
	if got.IsActive {
		t.Fatal("deactivated category must be is_active=false (soft delete)")
	}
	if ok, _ := repo.Deactivate(ctx, "cat-does-not-exist", "test"); ok {
		t.Fatal("deactivate on a missing id must report ok=false")
	}
	if _, err := repo.Get(ctx, "cat-does-not-exist"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("get missing err = %v, want ErrNotFound", err)
	}
}

// TestHomeRailList pins the rail read contract: curated rows at any tree level are returned, and a
// FOOD row flagged on-rail (possible for a row written before the rule existed) is never served.
func TestHomeRailList(t *testing.T) {
	pool := testenv.Pool(t)
	repo := NewRepo(pool)
	ctx := context.Background()
	yes := true

	root, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Rail Root", SortOrder: 9100, ShowOnHomeRail: &yes, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create root: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = $1`, root.ID)
	})

	child, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Rail Child", ParentID: &root.ID, SortOrder: 9101, ShowOnHomeRail: &yes, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create child: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = $1`, child.ID)
	})

	// A curated-but-off root only reaches the rail through the MAIN_APP_HEADER label (0115).
	header, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Rail Header", SortOrder: 9103, HeaderLabels: &[]string{"MAIN_APP_HEADER"}}, "test")
	if err != nil {
		t.Fatalf("create header root: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = $1`, header.ID)
	})
	food, err := repo.Create(ctx, Input{App: "FOOD", Name: "ZZ Rail Food", SortOrder: 9102, ShowOnHomeRail: &yes}, "test")
	if err != nil {
		t.Fatalf("create food: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = $1`, food.ID)
	})

	rail, err := repo.List(ctx, ListOptions{ActiveOnly: true, HomeRailOnly: true})
	if err != nil {
		t.Fatalf("list rail: %v", err)
	}
	seen := map[string]bool{}
	for _, c := range rail {
		seen[c.ID] = true
		if c.App == "FOOD" {
			t.Fatalf("rail returned a FOOD row: %+v", c)
		}
	}
	if !seen[root.ID] || !seen[child.ID] || !seen[header.ID] {
		t.Fatalf("rail must include the curated root, its curated child and the header-labelled root; got %+v", rail)
	}
	if seen[food.ID] {
		t.Fatal("rail must never serve a FOOD row")
	}
}

// TestHeaderLabels pins the 0115 contract: every row carries its primary app label, a Mart/Pharma row
// can additionally be shared into MAIN_APP_HEADER, `Header` filters the curated lists, and the shared
// label mirrors show_on_home_rail.
func TestHeaderLabels(t *testing.T) {
	pool := testenv.Pool(t)
	repo := NewRepo(pool)
	ctx := context.Background()

	shared := []string{"MART", "MAIN_APP_HEADER"}
	mart, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Header Mart", SortOrder: 9200, HeaderLabels: &shared, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create mart: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = $1`, mart.ID)
	})
	if !mart.ShowOnHomeRail || !hasLabel(mart.HeaderLabels, "MAIN_APP_HEADER") || !hasLabel(mart.HeaderLabels, "MART") {
		t.Fatalf("created row = rail %v labels %v, want shared MART row", mart.ShowOnHomeRail, mart.HeaderLabels)
	}

	plain, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Header Plain", SortOrder: 9201, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create plain: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = $1`, plain.ID)
	})
	if plain.ShowOnHomeRail || hasLabel(plain.HeaderLabels, "MAIN_APP_HEADER") || !hasLabel(plain.HeaderLabels, "MART") {
		t.Fatalf("plain row = rail %v labels %v, want app label only", plain.ShowOnHomeRail, plain.HeaderLabels)
	}

	mainList, err := repo.List(ctx, ListOptions{ActiveOnly: true, Header: HeaderMainApp})
	if err != nil {
		t.Fatalf("list main header: %v", err)
	}
	if !containsID(mainList, mart.ID) || containsID(mainList, plain.ID) {
		t.Fatalf("MAIN_APP_HEADER list must hold only the shared row")
	}
	if containsID(mainList, "cat_north_indian") {
		t.Fatal("MAIN_APP_HEADER list must never serve a FOOD row")
	}

	rail, err := repo.List(ctx, ListOptions{ActiveOnly: true, HomeRailOnly: true})
	if err != nil {
		t.Fatalf("list rail: %v", err)
	}
	if !containsID(rail, mart.ID) {
		t.Fatal("rail must serve the MAIN_APP_HEADER-labelled row")
	}
	if containsID(rail, plain.ID) {
		t.Fatal("rail must never force an uncurated MART root onto the home rail")
	}

	martOnly := []string{"MART"}
	updated, err := repo.Update(ctx, mart.ID, Input{
		App: "MART", Name: "ZZ Header Mart", SortOrder: 9200, HeaderLabels: &martOnly,
		GSTRateCategoryID: "gst-mart-packaged",
	}, "test")
	if err != nil {
		t.Fatalf("update labels: %v", err)
	}
	if updated.ShowOnHomeRail || hasLabel(updated.HeaderLabels, "MAIN_APP_HEADER") {
		t.Fatalf("removing the shared label must clear rail: rail %v labels %v", updated.ShowOnHomeRail, updated.HeaderLabels)
	}

	// A header-agnostic update (nil HeaderLabels, nil ShowOnHomeRail) keeps the stored labels.
	kept, err := repo.Update(ctx, mart.ID, Input{App: "MART", Name: "ZZ Header Mart 2", SortOrder: 9200}, "test")
	if err != nil {
		t.Fatalf("update untouched labels: %v", err)
	}
	if !hasLabel(kept.HeaderLabels, "MART") {
		t.Fatalf("labels = %v, want MART preserved", kept.HeaderLabels)
	}

	// FOOD can never carry the shared label, even via the legacy rail flag.
	yes := true
	food, err := repo.Create(ctx, Input{App: "FOOD", Name: "ZZ Header Food", SortOrder: 9202, ShowOnHomeRail: &yes}, "test")
	if err != nil {
		t.Fatalf("create food: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = $1`, food.ID)
	})
	if food.ShowOnHomeRail || hasLabel(food.HeaderLabels, "MAIN_APP_HEADER") || !hasLabel(food.HeaderLabels, "FOOD") {
		t.Fatalf("food = rail %v labels %v, want FOOD label only", food.ShowOnHomeRail, food.HeaderLabels)
	}
}

// TestDeleteWithMove pins the category-delete contract: the subtree is hidden, listings are never
// orphaned, a move target is mandatory once listings exist, and the target must be a live
// sibling-level category in the same app.
func TestDeleteWithMove(t *testing.T) {
	pool := testenv.Pool(t)
	repo := NewRepo(pool)
	ctx := context.Background()

	var storeID string
	if err := pool.QueryRow(ctx, `
		select id from directory.stores where app = 'MART'::app_brand and is_live order by id limit 1`).
		Scan(&storeID); err != nil {
		t.Fatalf("seed data missing: no live MART store to hang test listings on: %v", err)
	}

	mkProduct := func(id, category, taxonomyID string) {
		if _, err := pool.Exec(ctx, `
			insert into catalog.products (id, app, category, name, price_paisa, store_id, status, taxonomy_category_id)
			values ($1, 'MART'::app_brand, $2, $1, 1000, $3, 'ACTIVE'::product_status, $4)`,
			id, category, storeID, taxonomyID); err != nil {
			t.Fatalf("seed product %s: %v", id, err)
		}
	}

	parent, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Del Parent", SortOrder: 9300, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create parent: %v", err)
	}
	keep, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Del Keep", SortOrder: 9301, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create keep: %v", err)
	}
	keepLeaf, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Del Keep Leaf", ParentID: &keep.ID, SortOrder: 9302, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create keep leaf: %v", err)
	}
	child, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Del Child", ParentID: &parent.ID, SortOrder: 9303, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create child: %v", err)
	}
	grand, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Del Grand", ParentID: &child.ID, SortOrder: 9304, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create grandchild: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from catalog.products where id like 'zzdel-%'`)
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = any($1)`,
			[]string{grand.ID, child.ID, parent.ID, keepLeaf.ID, keep.ID})
	})

	mkProduct("zzdel-a", grand.Name, grand.ID)
	mkProduct("zzdel-b", grand.Name, grand.ID)
	mkProduct("zzdel-c", child.Name, child.ID)

	// 1. Listings in the subtree and no move target → refused, nothing hidden.
	if _, err := repo.Delete(ctx, parent.ID, "", "", "test"); !errors.Is(err, ErrCategoryHasProducts) {
		t.Fatalf("delete without moveTo err = %v, want ErrCategoryHasProducts", err)
	}
	if got, err := repo.Get(ctx, parent.ID); err != nil || !got.IsActive {
		t.Fatalf("a refused delete must leave the category live: active=%v err=%v", got.IsActive, err)
	}

	// 2. A same-level but different-level target (leaf child) is rejected: parent→child mixes levels.
	if _, err := repo.Delete(ctx, parent.ID, child.ID, "", "test"); !errors.Is(err, ErrInvalidMoveTarget) {
		t.Fatalf("cross-level target err = %v, want ErrInvalidMoveTarget", err)
	}
	// A target inside the subtree is rejected too.
	if _, err := repo.Delete(ctx, parent.ID, parent.ID, "", "test"); !errors.Is(err, ErrInvalidMoveTarget) {
		t.Fatalf("self target err = %v, want ErrInvalidMoveTarget", err)
	}

	// 3. A valid top-level target moves every listing onto its active leaf and hides the subtree.
	res, err := repo.Delete(ctx, parent.ID, keep.ID, "", "test")
	if err != nil {
		t.Fatalf("delete with moveTo: %v", err)
	}
	if res.MovedProducts != 3 {
		t.Fatalf("movedProducts = %d, want 3", res.MovedProducts)
	}
	if res.Trashed != 3 {
		t.Fatalf("deactivated = %d, want 3 (parent+child+grandchild)", res.Trashed)
	}
	if res.TargetID != keepLeaf.ID || res.TargetName != keepLeaf.Name {
		t.Fatalf("target = %s/%s, want the destination's active leaf %s/%s",
			res.TargetID, res.TargetName, keepLeaf.ID, keepLeaf.Name)
	}
	for _, id := range []string{"zzdel-a", "zzdel-b", "zzdel-c"} {
		var cat, tax string
		if err := pool.QueryRow(ctx, `select category, taxonomy_category_id from catalog.products where id = $1`, id).
			Scan(&cat, &tax); err != nil {
			t.Fatalf("read moved product %s: %v", id, err)
		}
		if tax != keepLeaf.ID || cat != keepLeaf.Name {
			t.Fatalf("product %s = %q/%q, want %q/%q", id, cat, tax, keepLeaf.Name, keepLeaf.ID)
		}
	}
	for _, id := range []string{parent.ID, child.ID, grand.ID} {
		got, err := repo.Get(ctx, id)
		if err != nil {
			t.Fatalf("get %s: %v", id, err)
		}
		if got.IsActive || got.DeletedAt == "" || got.PurgeAt == "" {
			t.Fatalf("category %s must be trashed (inactive + deletedAt/purgeAt): %+v", id, got)
		}
	}
	if got, err := repo.Get(ctx, keep.ID); err != nil || !got.IsActive {
		t.Fatalf("the move target must stay live: active=%v err=%v", got.IsActive, err)
	}

	// 4. A category with no listings needs no move target and still hides its subtree.
	empty, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Del Empty", SortOrder: 9305, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create empty parent: %v", err)
	}
	emptyChild, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Del Empty Child", ParentID: &empty.ID, SortOrder: 9306, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create empty child: %v", err)
	}
	if res, err := repo.Delete(ctx, empty.ID, "", "", "test"); err != nil {
		t.Fatalf("delete without listings: %v", err)
	} else if res.Trashed != 2 || res.MovedProducts != 0 {
		t.Fatalf("empty delete = hidden %d moved %d, want 2/0", res.Trashed, res.MovedProducts)
	}
	if got, err := repo.Get(ctx, emptyChild.ID); err != nil || got.IsActive || got.DeletedAt == "" {
		t.Fatalf("deleting a parent must cascade to its children: %+v err=%v", got, err)
	}
	// 5. A missing id reports ErrCategoryNotFound.
	if _, err := repo.Delete(ctx, "cat-does-not-exist", "", "", "test"); !errors.Is(err, ErrCategoryNotFound) {
		t.Fatalf("missing id err = %v, want ErrCategoryNotFound", err)
	}
}

// TestCategoryProductCount pins the count the portal uses to decide whether a delete needs a move
// target: it counts live listings linked directly to the node.
func TestCategoryProductCount(t *testing.T) {
	pool := testenv.Pool(t)
	repo := NewRepo(pool)
	ctx := context.Background()

	var storeID string
	if err := pool.QueryRow(ctx, `
		select id from directory.stores where app = 'MART'::app_brand and is_live order by id limit 1`).
		Scan(&storeID); err != nil {
		t.Fatalf("seed data missing: no live MART store to hang test listings on: %v", err)
	}

	cat, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Count Cat", SortOrder: 9400, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from catalog.products where id like 'zzcnt-%'`)
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = $1`, cat.ID)
	})
	for _, id := range []string{"zzcnt-1", "zzcnt-2"} {
		if _, err := pool.Exec(ctx, `
			insert into catalog.products (id, app, category, name, price_paisa, store_id, status, taxonomy_category_id)
			values ($1, 'MART'::app_brand, $2, $1, 1000, $3, 'ACTIVE'::product_status, $4)`,
			id, cat.Name, storeID, cat.ID); err != nil {
			t.Fatalf("seed product: %v", err)
		}
	}

	got, err := repo.Get(ctx, cat.ID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if got.ProductCount != 2 {
		t.Fatalf("productCount = %d, want 2", got.ProductCount)
	}
}

// TestCategoryTrashLifecycle pins the soft-delete contract: a delete moves the node and its subtree
// to the trash (excluded from live reads, listed under Trash), restore brings the subtree back
// deactivated, and a permanent delete removes only an unreferenced trashed subtree.
func TestCategoryTrashLifecycle(t *testing.T) {
	pool := testenv.Pool(t)
	repo := NewRepo(pool)
	ctx := context.Background()

	parent, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Trash Parent", SortOrder: 9500, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create parent: %v", err)
	}
	child, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Trash Child", ParentID: &parent.ID, SortOrder: 9501, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create child: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = any($1)`,
			[]string{child.ID, parent.ID})
	})

	if _, err := repo.Delete(ctx, parent.ID, "", "duplicate row", "test"); err != nil {
		t.Fatalf("delete: %v", err)
	}

	// A trashed row is excluded from the live list, and listed only under Trash.
	live, err := repo.List(ctx, ListOptions{App: "MART"})
	if err != nil {
		t.Fatalf("list live: %v", err)
	}
	for _, c := range live {
		if c.ID == parent.ID || c.ID == child.ID {
			t.Fatalf("a trashed row leaked into the live list: %s", c.ID)
		}
	}
	trash, err := repo.List(ctx, ListOptions{App: "MART", Trash: true})
	if err != nil {
		t.Fatalf("list trash: %v", err)
	}
	seen := map[string]Category{}
	for _, c := range trash {
		seen[c.ID] = c
	}
	// Only the root of the trashed subtree is listed (the child's parent is trashed).
	if _, ok := seen[child.ID]; ok {
		t.Fatalf("a trashed descendant leaked into the trash list; only the subtree root should list")
	}
	c, ok := seen[parent.ID]
	if !ok {
		t.Fatalf("trashed root %s missing from the trash list", parent.ID)
	}
	if c.DeletedAt == "" || c.PurgeAt == "" || c.IsActive {
		t.Fatalf("trashed row %s = %+v, want deletedAt/purgeAt set and inactive", parent.ID, c)
	}
	if c.DeleteReason != "duplicate row" {
		t.Fatalf("delete reason = %q, want %q", c.DeleteReason, "duplicate row")
	}

	// Restore brings the whole subtree back, deactivated.
	restored, err := repo.Restore(ctx, parent.ID, "test")
	if err != nil {
		t.Fatalf("restore: %v", err)
	}
	if restored.DeletedAt != "" || restored.IsActive {
		t.Fatalf("restored row = %+v, want live but deactivated", restored)
	}
	if got, err := repo.Get(ctx, child.ID); err != nil || got.DeletedAt != "" {
		t.Fatalf("restore must clear the child's trash flag too: %+v err=%v", got, err)
	}

	// Purge one subtree: trash it again, then delete forever.
	if _, err := repo.Delete(ctx, parent.ID, "", "", "test"); err != nil {
		t.Fatalf("delete again: %v", err)
	}
	res, err := repo.PurgeOne(ctx, parent.ID)
	if err != nil {
		t.Fatalf("purge: %v", err)
	}
	if res.Purged != 2 {
		t.Fatalf("purged = %d, want 2 (parent+child)", res.Purged)
	}
	for _, id := range []string{parent.ID, child.ID} {
		if _, err := repo.Get(ctx, id); !errors.Is(err, ErrNotFound) {
			t.Fatalf("row %s still exists after purge: err=%v", id, err)
		}
	}
}

// TestCategoryPurgeRefusesReferences pins that a trashed category still referenced by a listing is never
// hard-deleted, so "delete forever" cannot orphan a reference. The fixture is a standalone leaf under a
// fresh root (nothing binds to it through the 0192 store guard) that is trashed with the purge semantics
// — deleted_at + is_active = false — rather than through Delete.
func TestCategoryPurgeRefusesReferences(t *testing.T) {
	pool := testenv.Pool(t)
	repo := NewRepo(pool)
	ctx := context.Background()

	root, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Purge Root", SortOrder: 9700}, "test")
	if err != nil {
		t.Fatalf("create root: %v", err)
	}
	leaf, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Purge Ref", ParentID: &root.ID,
		SortOrder: 9701, GSTRateCategoryID: "gst-mart-packaged"}, "test")
	if err != nil {
		t.Fatalf("create leaf: %v", err)
	}
	t.Cleanup(func() {
		// Only this test ever points a product at the fixture leaf, so removing its listings first is
		// enough to let the fixtures go.
		_, _ = pool.Exec(ctx, `delete from catalog.products where id like 'zzpurge-%'`)
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = any($1)`,
			[]string{leaf.ID, root.ID})
	})

	pid := "zzpurge-" + strings.ToLower(shortID())
	if _, err := pool.Exec(ctx, `insert into catalog.products
		 (id, app, category, name, price_paisa, taxonomy_category_id, status)
		 values ($1, 'MART', 'Test', 'Purge Ref', 100, $2, 'DRAFT')`, pid, leaf.ID); err != nil {
		t.Fatalf("seed listing: %v", err)
	}
	if _, err := pool.Exec(ctx, `update taxonomy.categories
		 set is_active = false, deleted_at = now(), delete_reason = 'purge reference test'
		 where id = any($1)`, []string{leaf.ID, root.ID}); err != nil {
		t.Fatalf("trash fixture: %v", err)
	}

	if _, err := repo.PurgeOne(ctx, leaf.ID); !errors.Is(err, ErrStillReferenced) {
		t.Fatalf("purge with a listing reference err = %v, want ErrStillReferenced", err)
	}
	if _, err := repo.Get(ctx, leaf.ID); err != nil {
		t.Fatalf("a refused purge must leave the trashed row in place: %v", err)
	}
}

func hasLabel(labels []string, want string) bool {
	for _, h := range labels {
		if h == want {
			return true
		}
	}
	return false
}

func containsID(rows []Category, id string) bool {
	for _, c := range rows {
		if c.ID == id {
			return true
		}
	}
	return false
}

// TestParentDeactivationHidesSubtree pins the visibility cascade: an inactive parent removes its
// whole branch from every active-only read (list, seller dropdowns, home rail) while each child keeps
// its own is_active flag, so re-enabling the parent brings back exactly the children that were live.
func TestParentDeactivationHidesSubtree(t *testing.T) {
	pool := testenv.Pool(t)
	repo := NewRepo(pool)
	ctx := context.Background()
	yes := true

	parent, err := repo.Create(ctx, Input{
		App: "MART", Name: "ZZ Cascade Parent", SortOrder: 9101,
		GSTRateCategoryID: "gst-mart-packaged", ShowOnHomeRail: &yes,
	}, "test")
	if err != nil {
		t.Fatalf("create parent: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where parent_id = $1`, parent.ID)
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = $1`, parent.ID)
	})

	child, err := repo.Create(ctx, Input{
		App: "MART", Name: "ZZ Cascade Child", ParentID: &parent.ID, SortOrder: 9102,
		GSTRateCategoryID: "gst-mart-packaged", ShowOnHomeRail: &yes,
	}, "test")
	if err != nil {
		t.Fatalf("create child: %v", err)
	}

	if ok, err := repo.SetActive(ctx, parent.ID, false, "test"); err != nil || ok.IsActive {
		t.Fatalf("deactivate parent: isActive=%v err=%v", ok.IsActive, err)
	}

	// The child row itself is untouched: it is hidden by its parent, not deactivated.
	got, err := repo.Get(ctx, child.ID)
	if err != nil {
		t.Fatalf("get child: %v", err)
	}
	if !got.IsActive {
		t.Fatal("deactivating the parent must not change the child's own is_active flag")
	}

	children, err := repo.List(ctx, ListOptions{App: "MART", ParentID: &parent.ID, ActiveOnly: true})
	if err != nil {
		t.Fatalf("list children: %v", err)
	}
	if containsID(children, child.ID) {
		t.Fatal("an active-only list returned a child of an inactive parent")
	}

	all, err := repo.List(ctx, ListOptions{App: "MART", ActiveOnly: true})
	if err != nil {
		t.Fatalf("list mart: %v", err)
	}
	if containsID(all, child.ID) || containsID(all, parent.ID) {
		t.Fatal("an active-only app list returned a row from the inactive branch")
	}

	rail, err := repo.List(ctx, ListOptions{ActiveOnly: true, HomeRailOnly: true})
	if err != nil {
		t.Fatalf("list rail: %v", err)
	}
	if containsID(rail, child.ID) || containsID(rail, parent.ID) {
		t.Fatal("the home rail returned a row from the inactive branch")
	}

	// Re-enabling restores the branch with the child's own flag intact.
	if _, err := repo.SetActive(ctx, parent.ID, true, "test"); err != nil {
		t.Fatalf("reactivate parent: %v", err)
	}
	children, err = repo.List(ctx, ListOptions{App: "MART", ParentID: &parent.ID, ActiveOnly: true})
	if err != nil {
		t.Fatalf("list children after reactivate: %v", err)
	}
	if !containsID(children, child.ID) {
		t.Fatal("re-enabling the parent must bring back a child whose own flag is still active")
	}
	if got, err := repo.Get(ctx, child.ID); err != nil || !got.IsActive {
		t.Fatalf("child flag after reactivate = %+v err=%v, want active", got, err)
	}

	// And a child deactivated on its own stays hidden even when the parent is live.
	if _, err := repo.SetActive(ctx, child.ID, false, "test"); err != nil {
		t.Fatalf("deactivate child: %v", err)
	}
	children, err = repo.List(ctx, ListOptions{App: "MART", ParentID: &parent.ID, ActiveOnly: true})
	if err != nil {
		t.Fatalf("list children: %v", err)
	}
	if containsID(children, child.ID) {
		t.Fatal("an individually inactive child leaked into an active-only list")
	}
}

// TestParentUpdatePreservesChildActiveFlag pins the parent-save path: an inline child payload that
// omits isActive leaves the stored flag alone, so re-saving a parent never re-activates a child the
// admin switched off. An explicit pick still wins in both directions.
func TestParentUpdatePreservesChildActiveFlag(t *testing.T) {
	pool := testenv.Pool(t)
	repo := NewRepo(pool)
	ctx := context.Background()
	no := false
	yes := true

	parent, err := repo.Create(ctx, Input{
		App: "MART", Name: "ZZ Parent Save Parent", SortOrder: 9201,
		GSTRateCategoryID: "gst-mart-packaged",
	}, "test")
	if err != nil {
		t.Fatalf("create parent: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where parent_id = $1`, parent.ID)
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = $1`, parent.ID)
	})

	off, err := repo.Create(ctx, Input{
		App: "MART", Name: "ZZ Parent Save Off", ParentID: &parent.ID, SortOrder: 9202,
		GSTRateCategoryID: "gst-mart-packaged",
	}, "test")
	if err != nil {
		t.Fatalf("create off child: %v", err)
	}
	on, err := repo.Create(ctx, Input{
		App: "MART", Name: "ZZ Parent Save On", ParentID: &parent.ID, SortOrder: 9203,
		GSTRateCategoryID: "gst-mart-packaged",
	}, "test")
	if err != nil {
		t.Fatalf("create on child: %v", err)
	}
	if _, err := repo.SetActive(ctx, off.ID, false, "test"); err != nil {
		t.Fatalf("deactivate child: %v", err)
	}

	subs := []SubCategoryInput{
		// A payload from a client that does not track the flag: nil must mean "unchanged".
		{ID: off.ID, App: "MART", Name: "ZZ Parent Save Off", SortOrder: 9202, GSTRateCategoryID: "gst-mart-packaged"},
		{ID: on.ID, App: "MART", Name: "ZZ Parent Save On", SortOrder: 9203, GSTRateCategoryID: "gst-mart-packaged"},
	}
	if _, err := repo.Update(ctx, parent.ID, Input{
		App: "MART", Name: "ZZ Parent Save Parent 2", SortOrder: 9201,
		GSTRateCategoryID: "gst-mart-packaged", SubCategories: &subs,
	}, "test"); err != nil {
		t.Fatalf("update parent: %v", err)
	}

	got, err := repo.Get(ctx, off.ID)
	if err != nil {
		t.Fatalf("get off child: %v", err)
	}
	if got.IsActive {
		t.Fatal("re-saving the parent re-activated a disabled child")
	}
	got, err = repo.Get(ctx, on.ID)
	if err != nil {
		t.Fatalf("get on child: %v", err)
	}
	if !got.IsActive {
		t.Fatal("re-saving the parent deactivated an active child")
	}

	// An explicit pick is authoritative: one child off, the other back on.
	subs = []SubCategoryInput{
		{ID: off.ID, App: "MART", Name: "ZZ Parent Save Off", SortOrder: 9202, GSTRateCategoryID: "gst-mart-packaged", IsActive: &yes},
		{ID: on.ID, App: "MART", Name: "ZZ Parent Save On", SortOrder: 9203, GSTRateCategoryID: "gst-mart-packaged", IsActive: &no},
	}
	if _, err := repo.Update(ctx, parent.ID, Input{
		App: "MART", Name: "ZZ Parent Save Parent 3", SortOrder: 9201,
		GSTRateCategoryID: "gst-mart-packaged", SubCategories: &subs,
	}, "test"); err != nil {
		t.Fatalf("update parent with explicit flags: %v", err)
	}
	if got, err := repo.Get(ctx, off.ID); err != nil || !got.IsActive {
		t.Fatalf("explicit isActive=true was ignored: %+v err=%v", got, err)
	}
	if got, err := repo.Get(ctx, on.ID); err != nil || got.IsActive {
		t.Fatalf("explicit isActive=false was ignored: %+v err=%v", got, err)
	}
}

// TestCategoryWriteRules pins the write invariants the Super Admin sheet depends on: two live
// siblings may not share a name, a payload can never adopt another parent's child, a leaf's pack
// vocabulary is stored on create, and the gateway refuses a third tree level or an inactive parent.
func TestCategoryWriteRules(t *testing.T) {
	pool := testenv.Pool(t)
	repo := NewRepo(pool)
	h := NewHandler(repo)
	ctx := context.Background()
	slab := "gst-mart-packaged"

	root, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Rules Root", SortOrder: 9200, GSTRateCategoryID: slab}, "test")
	if err != nil {
		t.Fatalf("create root: %v", err)
	}
	other, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Rules Other", SortOrder: 9201, GSTRateCategoryID: slab}, "test")
	if err != nil {
		t.Fatalf("create other root: %v", err)
	}
	t.Cleanup(func() {
		for _, id := range []string{root.ID, other.ID} {
			_, _ = pool.Exec(ctx, `delete from taxonomy.categories where parent_id = $1`, id)
			_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = $1`, id)
		}
	})

	child, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Rules Child", ParentID: &root.ID, SortOrder: 9202, GSTRateCategoryID: slab}, "test")
	if err != nil {
		t.Fatalf("create child: %v", err)
	}
	if _, err := repo.Create(ctx, Input{App: "MART", Name: "  zz rules child ", ParentID: &root.ID, SortOrder: 9203, GSTRateCategoryID: slab}, "test"); !errors.Is(err, ErrSiblingNameTaken) {
		t.Fatalf("duplicate sibling = %v, want ErrSiblingNameTaken", err)
	}
	if _, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Rules Child", ParentID: &other.ID, SortOrder: 9204, GSTRateCategoryID: slab}, "test"); err != nil {
		t.Fatalf("the same name under another parent must be allowed: %v", err)
	}

	units := []string{"g", "kg"}
	sizes := []string{"500 g", "1 kg"}
	// Pack vocabulary is leaf-only: it lives on a sub-category, never on a top-level container.
	leaf, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Rules Leaf", ParentID: &root.ID, SortOrder: 9205, GSTRateCategoryID: slab, AllowedUnits: &units, PackSizeSpecs: &sizes}, "test")
	if err != nil {
		t.Fatalf("create leaf: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from taxonomy.categories where id = $1`, leaf.ID)
	})
	stored, err := repo.Get(ctx, leaf.ID)
	if err != nil {
		t.Fatalf("get leaf: %v", err)
	}
	if len(stored.AllowedUnits) != 2 || stored.AllowedUnits[0] != "g" || len(stored.PackSizeSpecs) != 2 || stored.PackSizeSpecs[1] != "1 kg" {
		t.Fatalf("pack vocabulary not stored on create: units=%v sizes=%v", stored.AllowedUnits, stored.PackSizeSpecs)
	}
	// A save that sends only one of the two arrays leaves the other exactly as stored.
	newUnits := []string{"piece"}
	if _, err := repo.Update(ctx, leaf.ID, Input{App: "MART", Name: "ZZ Rules Leaf", GSTRateCategoryID: slab, AllowedUnits: &newUnits}, "test"); err != nil {
		t.Fatalf("update units only: %v", err)
	}
	if got, err := repo.Get(ctx, leaf.ID); err != nil || len(got.AllowedUnits) != 1 || got.AllowedUnits[0] != "piece" || len(got.PackSizeSpecs) != 2 {
		t.Fatalf("one-array update: units=%v sizes=%v err=%v", got.AllowedUnits, got.PackSizeSpecs, err)
	}

	stranger, err := repo.Create(ctx, Input{App: "MART", Name: "ZZ Rules Stranger", ParentID: &other.ID, SortOrder: 9206, GSTRateCategoryID: slab}, "test")
	if err != nil {
		t.Fatalf("create stranger: %v", err)
	}
	hijack := []SubCategoryInput{{ID: stranger.ID, Name: "ZZ Rules Hijack", App: "MART", GSTRateCategoryID: slab}}
	if _, err := repo.Update(ctx, root.ID, Input{App: "MART", Name: "ZZ Rules Root", GSTRateCategoryID: slab, SubCategories: &hijack}, "test"); !errors.Is(err, ErrChildInUse) {
		t.Fatalf("foreign child id = %v, want ErrChildInUse", err)
	}
	if got, err := repo.Get(ctx, child.ID); err != nil || got.Name != "ZZ Rules Child" {
		t.Fatalf("a refused save must leave the children untouched: name=%q err=%v", got.Name, err)
	}

	post := func(body string) *httptest.ResponseRecorder {
		rr := httptest.NewRecorder()
		h.create(rr, httptest.NewRequest(http.MethodPost, "/categories", strings.NewReader(body)))
		return rr
	}
	deep := fmt.Sprintf(`{"app":"MART","name":"ZZ Rules Deep","nameTa":"ஆழ்ந்த","parentId":%q,"gstRateCategoryId":%q}`, child.ID, slab)
	if rr := post(deep); rr.Code != http.StatusBadRequest || !strings.Contains(rr.Body.String(), "sub-category cannot be the parent") {
		t.Fatalf("third level = %d %s, want 400", rr.Code, rr.Body.String())
	}
	if _, err := repo.Deactivate(ctx, root.ID, "test"); err != nil {
		t.Fatalf("deactivate root: %v", err)
	}
	inactive := fmt.Sprintf(`{"app":"MART","name":"ZZ Rules Under Inactive","nameTa":"செயலில் இல்லை","parentId":%q,"gstRateCategoryId":%q}`, root.ID, slab)
	if rr := post(inactive); rr.Code != http.StatusBadRequest || !strings.Contains(rr.Body.String(), "parent category is inactive") {
		t.Fatalf("inactive parent = %d %s, want 400", rr.Code, rr.Body.String())
	}
}
