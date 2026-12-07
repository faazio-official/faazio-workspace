package catalog

import (
	"context"
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// seedStore inserts a seller + live MART store and removes both (and their products) afterwards.
func seedStore(t *testing.T, store, seller string) {
	t.Helper()
	pool := testenv.Pool(t)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `
		insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
		values ($1,'O','TN','TCH')`, seller); err != nil {
		t.Fatalf("seed seller: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, state_code, is_live, latitude, longitude)
		values ($1,'MART','Options Store',$2,'TN',true,17.44,78.38)`, store, seller); err != nil {
		t.Fatalf("seed store: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from inventory.stock where product_id in (
			select id from catalog.products where store_id = $1)`, store)
		_, _ = pool.Exec(ctx, `delete from catalog.products where store_id = $1`, store)
		_, _ = pool.Exec(ctx, `delete from directory.stores where id = $1`, store)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id = $1`, seller)
	})
}

// gheeOption builds one pack of a shared group the way the portal sends it.
func gheeOption(label string, price int64) ProductOption {
	qty := map[string]float64{"250 g": 250, "500 g": 500}[label]
	return ProductOption{
		PackType:     "PACKET",
		NetQty:       &qty,
		NetUnit:      "g",
		VariantLabel: label,
		Price:        price,
	}
}

// TestMultiOptionApprovalCascadesAndCollapses is the end-to-end contract for one product with several
// options: creation writes sibling rows under one variant_group_id, an admin approval moves every
// sibling at once, and the storefront then renders a single card that carries both packs.
//
// Order of operations mirrors production: seller creates (all PENDING_REVIEW) -> super admin approves
// one row in the queue -> the whole group becomes ACTIVE -> the store page collapses the group to one
// card whose variants[] feeds the "Choose an option" sheet.
func TestMultiOptionApprovalCascadesAndCollapses(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	seller := "sel-vg-" + manageID("")
	store := "store-vg-" + manageID("")
	seedStore(t, store, seller)

	created, ok, err := repo.CreateProduct(ctx, seller, "", ProductCreateInput{
		StoreID: store, Name: "Ghee", Category: "Oil & Ghee", Desc: "Cow ghee",
		Price: 245, Unit: "250 g",
		Options: []ProductOption{gheeOption("250 g", 245), gheeOption("500 g", 480)},
	})
	if err != nil || !ok {
		t.Fatalf("create: ok=%v err=%v", ok, err)
	}
	if created.VariantGroupID == "" {
		t.Fatalf("created product has no variant_group_id")
	}

	// Both options are live rows sharing the group, each own price, both awaiting review.
	rows, err := pool.Query(ctx, `
		select id, status::text, price_paisa, coalesce(variant_label,'')
		  from catalog.products
		 where store_id = $1 and variant_group_id = $2 and deleted_at is null
		 order by variant_order, id`, store, created.VariantGroupID)
	if err != nil {
		t.Fatalf("read options: %v", err)
	}
	type optionRow struct {
		id, status, label string
		price             int64
	}
	var options []optionRow
	for rows.Next() {
		var o optionRow
		if err := rows.Scan(&o.id, &o.status, &o.price, &o.label); err != nil {
			t.Fatalf("scan option: %v", err)
		}
		options = append(options, o)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("read options: %v", err)
	}
	rows.Close()
	if len(options) != 2 {
		t.Fatalf("options = %d, want 2", len(options))
	}
	for _, o := range options {
		if o.status != "PENDING_REVIEW" {
			t.Fatalf("option %s status = %s, want PENDING_REVIEW", o.label, o.status)
		}
	}

	// Approving the first option approves the product: every sibling moves with it.
	if _, moved, err := repo.SetProductStatus(ctx, options[0].id, "", "", "ACTIVE", ""); err != nil || moved != 2 {
		t.Fatalf("approve group: moved=%d err=%v (want 2)", moved, err)
	}
	var active int
	if err := pool.QueryRow(ctx, `
		select count(*) from catalog.products
		 where variant_group_id = $1 and deleted_at is null and status = 'ACTIVE'`,
		created.VariantGroupID).Scan(&active); err != nil {
		t.Fatalf("count active: %v", err)
	}
	if active != 2 {
		t.Fatalf("active options = %d, want 2", active)
	}

	// The storefront read: the product detail carries both packs for the option sheet.
	detail, found, err := repo.ByID(ctx, options[0].id)
	if err != nil || !found {
		t.Fatalf("ByID: found=%v err=%v", found, err)
	}
	if !detail.HasVariants {
		t.Fatalf("hasVariants = false, want true for an approved 2-pack group")
	}
	if len(detail.Variants) != 2 {
		t.Fatalf("variants = %d, want 2", len(detail.Variants))
	}
	labels := map[string]bool{}
	for _, v := range detail.Variants {
		labels[v.Label] = true
	}
	if !labels["250 g"] || !labels["500 g"] {
		t.Fatalf("variant labels = %v, want 250 g and 500 g", labels)
	}

	// The store page returns one card for the group, not one per pack.
	page, err := repo.ByStorePage(ctx, store, 20, 0, "", false)
	if err != nil {
		t.Fatalf("ByStorePage: %v", err)
	}
	if len(page) != 1 {
		t.Fatalf("store page = %d cards, want 1 (collapsed)", len(page))
	}
	if page[0].VariantGroupID != created.VariantGroupID {
		t.Fatalf("card group = %q, want %q", page[0].VariantGroupID, created.VariantGroupID)
	}
	if collapsed := contracts.CollapseVariants(page); len(collapsed) != 1 {
		t.Fatalf("CollapseVariants = %d, want 1", len(collapsed))
	}
	if !page[0].HasVariants {
		t.Fatalf("store card hasVariants = false, want true")
	}
}

// TestGroupStockTogglesEveryOption checks the master switch against the per-option switch: the group
// toggle moves both facts that gate a card for every pack, while a single-option edit leaves the
// other pack exactly as it was.
func TestGroupStockTogglesEveryOption(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	seller := "sel-gs-" + manageID("")
	store := "store-gs-" + manageID("")
	seedStore(t, store, seller)

	created, ok, err := repo.CreateProduct(ctx, seller, "", ProductCreateInput{
		StoreID: store, Name: "Ghee", Category: "Oil & Ghee", Desc: "Cow ghee",
		Price: 245, Unit: "250 g",
		Options: []ProductOption{gheeOption("250 g", 245), gheeOption("500 g", 480)},
	})
	if err != nil || !ok {
		t.Fatalf("create: ok=%v err=%v", ok, err)
	}

	// Master switch off: both packs out of stock, both stock rows unavailable.
	if moved, storeID, err := repo.SetGroupStock(ctx, created.VariantGroupID, seller, "", false); err != nil || moved != 2 || storeID != store {
		t.Fatalf("group off: moved=%d store=%q err=%v (want 2, %q)", moved, storeID, err, store)
	}
	var inStock, available int
	if err := pool.QueryRow(ctx, `
		select count(*) from catalog.products p
		 join inventory.stock s on s.product_id = p.id
		 where p.variant_group_id = $1 and p.deleted_at is null and p.in_stock and s.available`,
		created.VariantGroupID).Scan(&inStock); err != nil {
		t.Fatalf("read stock: %v", err)
	}
	if err := pool.QueryRow(ctx, `
		select count(*) from inventory.stock s join catalog.products p on p.id = s.product_id
		 where p.variant_group_id = $1 and s.available`, created.VariantGroupID).Scan(&available); err != nil {
		t.Fatalf("read stock rows: %v", err)
	}
	if inStock != 0 || available != 0 {
		t.Fatalf("after group off: orderable=%d available_stock=%d, want 0/0", inStock, available)
	}

	// Master switch back on.
	if moved, _, err := repo.SetGroupStock(ctx, created.VariantGroupID, seller, "", true); err != nil || moved != 2 {
		t.Fatalf("group on: moved=%d err=%v", moved, err)
	}

	// Per-option switch: only the named pack flips, the sibling keeps its own state.
	var first, second string
	if err := pool.QueryRow(ctx, `
		select (array_agg(id order by variant_order, id))[1], (array_agg(id order by variant_order, id))[2]
		  from catalog.products where variant_group_id = $1 and deleted_at is null`,
		created.VariantGroupID).Scan(&first, &second); err != nil {
		t.Fatalf("read option ids: %v", err)
	}
	off := false
	if p, _, err := repo.UpdateProduct(ctx, first, seller, "", ProductEdit{InStock: &off}); err != nil || p.ID != first {
		t.Fatalf("single option off: id=%q err=%v", p.ID, err)
	}
	var onCount int
	if err := pool.QueryRow(ctx, `
		select count(*) from catalog.products
		 where variant_group_id = $1 and deleted_at is null and in_stock`,
		created.VariantGroupID).Scan(&onCount); err != nil {
		t.Fatalf("count in stock: %v", err)
	}
	if onCount != 1 {
		t.Fatalf("in-stock options after single toggle = %d, want 1", onCount)
	}
	var siblingStock bool
	if err := pool.QueryRow(ctx,
		`select in_stock from catalog.products where id = $1`, second).Scan(&siblingStock); err != nil {
		t.Fatalf("read sibling: %v", err)
	}
	if !siblingStock {
		t.Fatalf("sibling pack lost its stock state when the other option was switched off")
	}
}

// TestSingleOptionCreateAssignsGroup pins the invariant behind the 0196 backfill: a listing with one
// pack is still a group of one, so adding a second pack later is an update, never a special case.
func TestSingleOptionCreateAssignsGroup(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	seller := "sel-vg1-" + manageID("")
	store := "store-vg1-" + manageID("")
	seedStore(t, store, seller)

	p, ok, err := repo.CreateProduct(ctx, seller, "", ProductCreateInput{
		StoreID: store, Name: "Ghee", Category: "Oil & Ghee", Desc: "Cow ghee",
		Price: 245, Unit: "250 g",
	})
	if err != nil || !ok {
		t.Fatalf("create: ok=%v err=%v", ok, err)
	}
	if p.VariantGroupID == "" {
		t.Fatalf("single-option product created with an empty variant_group_id")
	}
	var stored string
	if err := pool.QueryRow(ctx,
		`select coalesce(variant_group_id,'') from catalog.products where id = $1`, p.ID).Scan(&stored); err != nil {
		t.Fatalf("read group: %v", err)
	}
	if stored != p.VariantGroupID {
		t.Fatalf("stored group = %q, want %q", stored, p.VariantGroupID)
	}

	// Adding a second pack on edit joins the same group instead of forking a new product.
	second := gheeOption("500 g", 480)
	if _, _, err := repo.UpdateProduct(ctx, p.ID, seller, "", ProductEdit{
		Options: &[]ProductOption{
			{ID: p.ID, PackType: "PACKET", NetQty: ptrFloat(250), NetUnit: "g", VariantLabel: "250 g", Price: 245},
			second,
		},
	}); err != nil {
		t.Fatalf("add second pack: %v", err)
	}
	var sameGroup int
	if err := pool.QueryRow(ctx, `
		select count(*) from catalog.products
		 where store_id = $1 and variant_group_id = $2 and deleted_at is null`,
		store, p.VariantGroupID).Scan(&sameGroup); err != nil {
		t.Fatalf("count group: %v", err)
	}
	if sameGroup != 2 {
		t.Fatalf("group members = %d, want 2", sameGroup)
	}
}

// TestGroupResubmitAndDeleteCascade covers the two group-wide lifecycle writes behind the seller
// Products list: a resubmission flips every live sibling back into the review queue (clearing the old
// reviewer note), and a product delete moves the whole variant_group_id to the trash at once.
func TestGroupResubmitAndDeleteCascade(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	seller := "sel-rg-" + manageID("")
	store := "store-rg-" + manageID("")
	otherSeller := "sel-rg-other-" + manageID("")
	otherStore := "store-rg-other-" + manageID("")
	seedStore(t, store, seller)
	seedStore(t, otherStore, otherSeller)

	created, ok, err := repo.CreateProduct(ctx, seller, "", ProductCreateInput{
		StoreID: store, Name: "Ghee", Category: "Oil & Ghee", Desc: "Cow ghee",
		Price: 245, Unit: "250 g",
		Options: []ProductOption{gheeOption("250 g", 245), gheeOption("500 g", 480)},
	})
	if err != nil || !ok {
		t.Fatalf("create: ok=%v err=%v", ok, err)
	}
	var first, second string
	if err := pool.QueryRow(ctx, `
		select (array_agg(id order by variant_order, id))[1], (array_agg(id order by variant_order, id))[2]
		  from catalog.products where variant_group_id = $1 and deleted_at is null`,
		created.VariantGroupID).Scan(&first, &second); err != nil {
		t.Fatalf("read option ids: %v", err)
	}

	// Reviewer asks for changes on the group (status + note land on both packs).
	if _, moved, err := repo.SetProductStatus(ctx, first, "", "", "CHANGES_REQUESTED", "Add FSSAI number"); err != nil || moved != 2 {
		t.Fatalf("request changes: moved=%d err=%v (want 2)", moved, err)
	}

	// The seller fixes one pack and resubmits: both packs return to the queue and the old note clears.
	if _, found, err := repo.UpdateProduct(ctx, first, seller, "", ProductEdit{Resubmit: true}); err != nil || !found {
		t.Fatalf("resubmit: found=%v err=%v", found, err)
	}
	var pending, staleNote int
	if err := pool.QueryRow(ctx, `
		select count(*) filter (where status = 'PENDING_REVIEW' and submitted_at is not null),
		       count(*) filter (where review_reason is not null)
		  from catalog.products
		 where variant_group_id = $1 and deleted_at is null`, created.VariantGroupID).Scan(&pending, &staleNote); err != nil {
		t.Fatalf("read resubmitted group: %v", err)
	}
	if pending != 2 || staleNote != 0 {
		t.Fatalf("after resubmit: pending=%d stale_notes=%d, want 2/0", pending, staleNote)
	}

	// Another seller cannot delete the group by id; the owner's delete moves every option to trash.
	if moved, _, err := repo.DeleteProductGroup(ctx, created.VariantGroupID, otherSeller, "", "nope"); err != nil || moved != 0 {
		t.Fatalf("foreign group delete: moved=%d err=%v (want 0)", moved, err)
	}
	moved, storeID, err := repo.DeleteProductGroup(ctx, created.VariantGroupID, seller, "", "Discontinued")
	if err != nil || moved != 2 || storeID != store {
		t.Fatalf("group delete: moved=%d store=%q err=%v (want 2, %q)", moved, storeID, err, store)
	}
	var deleted int
	if err := pool.QueryRow(ctx, `
		select count(*) from catalog.products
		 where variant_group_id = $1 and deleted_at is not null and delete_reason = 'Discontinued'`,
		created.VariantGroupID).Scan(&deleted); err != nil {
		t.Fatalf("count deleted: %v", err)
	}
	if deleted != 2 {
		t.Fatalf("deleted options = %d, want 2", deleted)
	}
	if again, _, err := repo.DeleteProductGroup(ctx, created.VariantGroupID, seller, "", ""); err != nil || again != 0 {
		t.Fatalf("second delete: moved=%d err=%v (want 0)", again, err)
	}
}

func ptrFloat(v float64) *float64 { return &v }
