package sellers

import (
	"context"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// deletionFixture is a seller with one shop, one customer and (optionally) one live order, which is
// everything the two-phase delete makes a decision from.
type deletionFixture struct {
	sellerID string
	storeID  string
	userID   string
	orderID  string
	repo     *Repo
}

const (
	fixtureActiveStatus = "Processing"
	fixtureDoneStatus   = "Delivered"
)

func newDeletionFixture(t *testing.T, slug string) deletionFixture {
	t.Helper()
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	userID := "user-del-" + slug
	s, err := repo.Create(ctx, userID, Seller{
		OwnerName: "D. Test", GSTIN: "29ABCDE1234F1ZW", PAN: "ABCDE1234F", BusinessAddress: "2 Drain St",
		ContactPhone: "+91 9000000111", ContactEmail: "drain-" + slug + "@example.com", StateCode: "KA",
	})
	if err != nil {
		t.Fatalf("create seller: %v", err)
	}
	storeID := "store-del-" + slug
	orderID := "order-del-" + slug

	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from checkout.order_items where order_id = $1`, orderID)
		_, _ = pool.Exec(ctx, `delete from checkout.orders where order_id = $1`, orderID)
		_, _ = pool.Exec(ctx, `delete from payments.settlement_ledger where entry_id = $1`, "led-"+orderID)
		_, _ = pool.Exec(ctx, `delete from directory.stores where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.purge_queue where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id = $1`, s.SellerID)
		_, _ = pool.Exec(ctx, `delete from checkout.users where user_id = $1`, userID)
	})

	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, is_live, approval_status)
		values ($1, 'MART', 'Drain Test Store', $2, true, 'ACTIVE')`, storeID, s.SellerID); err != nil {
		t.Fatalf("insert store: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		insert into checkout.users (user_id, name, email, phone)
		values ($1, 'Test Buyer', 'buyer@example.com', '+91 9000000222')`, userID); err != nil {
		t.Fatalf("insert user: %v", err)
	}
	return deletionFixture{sellerID: s.SellerID, storeID: storeID, userID: userID, orderID: orderID, repo: repo}
}

// placeOrder writes one order for the fixture shop with a frozen receipt line.
func (f deletionFixture) placeOrder(t *testing.T, status string) {
	t.Helper()
	ctx := context.Background()
	if _, err := f.repo.pool.Exec(ctx, `
		insert into checkout.orders (order_id, order_number, user_id, placed_at, status, total_paisa)
		values ($1, 'FT-1', $2, now(), $3::order_status, 19900)`, f.orderID, f.userID, status); err != nil {
		t.Fatalf("insert order: %v", err)
	}
	if _, err := f.repo.pool.Exec(ctx, `
		insert into checkout.order_items (line_id, order_id, product_id, store_id, name, variant, qty, unit_price_paisa, image_url)
		values ($1, $2, 'prod-deleted', $3, 'Drain Test Item', '500 g', 1, 19900, 'https://cdn.example.com/i.png')`,
		"line-"+f.orderID, f.orderID, f.storeID); err != nil {
		t.Fatalf("insert order line: %v", err)
	}
}

// TestQueueDeletionWaitsForLiveOrders pins phase one: the shop stops selling straight away, but the
// seller row survives while an order is still moving.
func TestQueueDeletionWaitsForLiveOrders(t *testing.T) {
	f := newDeletionFixture(t, "queue")
	ctx := context.Background()
	f.placeOrder(t, fixtureActiveStatus)

	queued, err := f.repo.QueueDeletion(ctx, f.sellerID, "admin-test")
	if err != nil {
		t.Fatalf("QueueDeletion: %v", err)
	}
	if queued.Status != "PENDING_DELETION" {
		t.Fatalf("status = %q, want PENDING_DELETION", queued.Status)
	}
	var live bool
	if err := f.repo.pool.QueryRow(ctx, `select is_live from directory.stores where id = $1`, f.storeID).Scan(&live); err != nil {
		t.Fatalf("read store: %v", err)
	}
	if live {
		t.Fatal("a draining seller's store must stop being live")
	}
	preview, ok, err := f.repo.DeletionPreview(ctx, f.sellerID)
	if err != nil || !ok {
		t.Fatalf("DeletionPreview: ok=%v err=%v", ok, err)
	}
	if preview.ActiveOrderCount != 1 || len(preview.ActiveOrders) != 1 {
		t.Fatalf("preview active orders = %d/%d, want 1", preview.ActiveOrderCount, len(preview.ActiveOrders))
	}
	if preview.Status != "PENDING_DELETION" {
		t.Fatalf("preview status = %q", preview.Status)
	}
}

// TestCancelDeletionRestoresSeller pins the undo path before the drain finishes.
func TestCancelDeletionRestoresSeller(t *testing.T) {
	f := newDeletionFixture(t, "cancel")
	ctx := context.Background()
	f.placeOrder(t, fixtureActiveStatus)

	if _, err := f.repo.QueueDeletion(ctx, f.sellerID, "admin-test"); err != nil {
		t.Fatalf("QueueDeletion: %v", err)
	}
	restored, ok, err := f.repo.CancelDeletion(ctx, f.sellerID, "ACTIVE")
	if err != nil || !ok {
		t.Fatalf("CancelDeletion: ok=%v err=%v", ok, err)
	}
	if restored.Status != "ACTIVE" {
		t.Fatalf("restored status = %q, want ACTIVE", restored.Status)
	}
	var live bool
	if err := f.repo.pool.QueryRow(ctx, `select is_live from directory.stores where id = $1`, f.storeID).Scan(&live); err != nil {
		t.Fatalf("read store: %v", err)
	}
	if !live {
		t.Fatal("cancelling a deletion must publish the seller's stores again")
	}
	if _, ok, _ := f.repo.CancelDeletion(ctx, "sel-does-not-exist", "ACTIVE"); ok {
		t.Fatal("CancelDeletion on a missing seller must report ok=false")
	}
}

// TestPurgeKeepsFrozenReceiptAndDetachesLedger pins phase two: the seller and shop are hard-deleted,
// the receipt line survives with item_removed set and its detachable ids nulled, and the tax ledger
// row keeps its numbers with seller_id detached.
func TestPurgeKeepsFrozenReceiptAndDetachesLedger(t *testing.T) {
	f := newDeletionFixture(t, "purge")
	ctx := context.Background()
	f.placeOrder(t, fixtureDoneStatus)

	if _, err := f.repo.pool.Exec(ctx, `
		insert into payments.settlement_ledger (entry_id, seller_id, cycle, order_value_paisa, commission_paisa, tcs_paisa, net_paisa)
		values ($1, $2, '2026-12', 19900, 1990, 19, 17891)`, "led-"+f.orderID, f.sellerID); err != nil {
		t.Fatalf("insert ledger: %v", err)
	}
	if _, err := f.repo.QueueDeletion(ctx, f.sellerID, "admin-test"); err != nil {
		t.Fatalf("QueueDeletion: %v", err)
	}
	if err := f.repo.PurgeCompletely(ctx, f.sellerID); err != nil {
		t.Fatalf("PurgeCompletely: %v", err)
	}

	var exists bool
	if err := f.repo.pool.QueryRow(ctx, `select exists (select 1 from sellers.sellers where seller_id = $1)`, f.sellerID).Scan(&exists); err != nil {
		t.Fatalf("read seller: %v", err)
	}
	if exists {
		t.Fatal("purge must hard-delete the seller row")
	}
	if err := f.repo.pool.QueryRow(ctx, `select exists (select 1 from directory.stores where id = $1)`, f.storeID).Scan(&exists); err != nil {
		t.Fatalf("read store: %v", err)
	}
	if exists {
		t.Fatal("purge must hard-delete the seller's stores")
	}

	var name, imageURL string
	var qty, unitPrice int64
	var removed bool
	var productID, storeID *string
	if err := f.repo.pool.QueryRow(ctx, `
		select name, image_url, qty, unit_price_paisa, item_removed, product_id, store_id
		  from checkout.order_items where order_id = $1`, f.orderID).
		Scan(&name, &imageURL, &qty, &unitPrice, &removed, &productID, &storeID); err != nil {
		t.Fatalf("receipt line disappeared with the seller: %v", err)
	}
	if name != "Drain Test Item" || qty != 1 || unitPrice != 19900 || imageURL == "" {
		t.Fatalf("frozen receipt line changed: name=%q qty=%d unit=%d image=%q", name, qty, unitPrice, imageURL)
	}
	if !removed {
		t.Fatal("a purged line must be marked item_removed")
	}
	if storeID != nil {
		t.Fatalf("store_id must detach to NULL, got %q", *storeID)
	}

	var sellerID *string
	var netPaisa int64
	if err := f.repo.pool.QueryRow(ctx, `
		select seller_id, net_paisa from payments.settlement_ledger where entry_id = $1`, "led-"+f.orderID).
		Scan(&sellerID, &netPaisa); err != nil {
		t.Fatalf("tax ledger row disappeared with the seller: %v", err)
	}
	if sellerID != nil {
		t.Fatalf("ledger seller_id must detach to NULL, got %q", *sellerID)
	}
	if netPaisa != 17891 {
		t.Fatalf("ledger net changed: %d", netPaisa)
	}
}

// TestDrainPurgeQueueSkipsLiveOrders pins the worker's guard: a queued seller with an order still in
// flight is left alone.
func TestDrainPurgeQueueSkipsLiveOrders(t *testing.T) {
	f := newDeletionFixture(t, "drainlive")
	ctx := context.Background()
	f.placeOrder(t, fixtureActiveStatus)

	if _, err := f.repo.QueueDeletion(ctx, f.sellerID, "admin-test"); err != nil {
		t.Fatalf("QueueDeletion: %v", err)
	}
	if _, err := f.repo.pool.Exec(ctx, `insert into sellers.purge_queue (seller_id) values ($1)`, f.sellerID); err != nil {
		t.Fatalf("enqueue: %v", err)
	}
	if _, err := f.repo.DrainPurgeQueue(ctx); err != nil {
		t.Fatalf("DrainPurgeQueue: %v", err)
	}
	var exists bool
	if err := f.repo.pool.QueryRow(ctx, `select exists (select 1 from sellers.sellers where seller_id = $1)`, f.sellerID).Scan(&exists); err != nil {
		t.Fatalf("read seller: %v", err)
	}
	if !exists {
		t.Fatal("the drainer must not purge a seller whose order is still live")
	}
}

// TestTerminalOrderQueuesPurge pins the trigger: the last live order turning terminal queues the
// seller for the purge without any handler asking for it.
func TestTerminalOrderQueuesPurge(t *testing.T) {
	f := newDeletionFixture(t, "trigger")
	ctx := context.Background()
	f.placeOrder(t, fixtureActiveStatus)

	if _, err := f.repo.QueueDeletion(ctx, f.sellerID, "admin-test"); err != nil {
		t.Fatalf("QueueDeletion: %v", err)
	}
	if _, err := f.repo.pool.Exec(ctx, `delete from sellers.purge_queue where seller_id = $1`, f.sellerID); err != nil {
		t.Fatalf("clear queue: %v", err)
	}
	if _, err := f.repo.pool.Exec(ctx, `update checkout.orders set status = $1::order_status where order_id = $2`, fixtureDoneStatus, f.orderID); err != nil {
		t.Fatalf("finish order: %v", err)
	}
	var queued bool
	if err := f.repo.pool.QueryRow(ctx, `select exists (select 1 from sellers.purge_queue where seller_id = $1)`, f.sellerID).Scan(&queued); err != nil {
		t.Fatalf("read queue: %v", err)
	}
	if !queued {
		t.Fatal("the last terminal order must queue its PENDING_DELETION seller for the purge")
	}
}
