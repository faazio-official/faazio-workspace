package checkout

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// 0255 — the auto-dispatch error is no longer discarded. These tests drive the real checkout
// handler + repo against Postgres (testenv.Pool skips cleanly when no DB is configured) with the
// delivery engine and the store reader stubbed: the DB work under test (the order transition and
// the admins.order_alerts row) is real, the two cross-context reads are collaborators.

// dispatchStores answers one seeded store for the pack-time dispatch.
type dispatchStores struct{ store contracts.Store }

func (s dispatchStores) ByApp(context.Context, string) ([]contracts.Store, error) { return nil, nil }

func (s dispatchStores) ByID(_ context.Context, id string) (contracts.Store, bool, error) {
	if id != s.store.ID {
		return contracts.Store{}, false, nil
	}
	return s.store, true, nil
}

func (s dispatchStores) ByIDs(context.Context, []string) ([]contracts.Store, error) { return nil, nil }

// dispatchEngine is the delivery context's DispatchOrder. Only the wiring is pinned here (that
// checkout calls it and reads its error); the dispatch engine has its own integration suite. The
// call counter is mutex-guarded: the pack path dispatches from a background goroutine, so the
// test reads it from another one.
type dispatchEngine struct {
	assigned bool
	err      error

	mu    sync.Mutex
	calls int
}

func (d *dispatchEngine) DispatchOrder(context.Context, contracts.DeliveryDispatchRequest) (bool, error) {
	d.mu.Lock()
	d.calls++
	d.mu.Unlock()
	return d.assigned, d.err
}

func (d *dispatchEngine) callCount() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.calls
}

// dispatchFixture is one ACCEPTED order on one store split, ready for the seller's "Mark packed".
type dispatchFixture struct {
	pool           *pgxpool.Pool
	repo           *Repo
	storeID, order string
	store          contracts.Store
}

func seedDispatchFixture(t *testing.T) dispatchFixture {
	t.Helper()
	pool := testenv.Pool(t)
	ctx := context.Background()

	sellerID := "sel-dsp-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into sellers.sellers (seller_id, owner_name, state_code)
		values ($1,'D','KA')`, sellerID); err != nil {
		t.Fatalf("seed dispatch seller: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id=$1`, sellerID) })

	storeID := "store-dsp-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into directory.stores
		  (id, app, name, seller_id, state_code, approval_status, latitude, longitude, address)
		values ($1,'MART','Dispatch Store',$2,'KA','ACTIVE',12.9716,77.5946,'1 Counter St')`,
		storeID, sellerID); err != nil {
		t.Fatalf("seed dispatch store: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from directory.stores where id=$1`, storeID) })

	orderID := "ORD-DSP-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into checkout.orders
		  (order_id, order_number, user_id, placed_at, status, total_paisa, vendor_store_ids,
		   payment_status, fulfillment, delivery_latitude, delivery_longitude)
		values ($1,'#D', 'user-1', now(), 'ACCEPTED', 1000, array[$2], 'PAID', 'DELIVERY',
		        12.9720, 77.5950)`, orderID, storeID); err != nil {
		t.Fatalf("seed dispatch order: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from admins.order_alerts where customer_order_id=$1`, orderID)
		_, _ = pool.Exec(ctx, `delete from checkout.orders where order_id=$1`, orderID)
	})

	lat, lng := 12.9716, 77.5946
	return dispatchFixture{
		pool: pool, repo: New(pool), storeID: storeID, order: orderID,
		store: contracts.Store{
			ID: storeID, Name: "Dispatch Store", Address: "1 Counter St",
			StateCode: "KA", Latitude: &lat, Longitude: &lng,
		},
	}
}

func dispatchRouter(t *testing.T, f dispatchFixture, engine contracts.DeliveryDispatcher) http.Handler {
	t.Helper()
	// A zero-value cache is the documented no-op cache, so the pack path needs no Valkey.
	h := NewHandler(f.repo, nil, &cache.Cache{}, nil, nil, nil, dispatchStores{store: f.store}, engine, nil)
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	h.Register(r)
	return r
}

// openAutoDispatchAlert reads the open STALE_AUTO_DISPATCH alert for the order. found=false means
// no open row exists (the alert was never written or it already resolved).
func openAutoDispatchAlert(t *testing.T, pool *pgxpool.Pool, orderID string) (detail string, found bool) {
	t.Helper()
	err := pool.QueryRow(context.Background(), `
		select coalesce(detail,'') from admins.order_alerts
		 where customer_order_id=$1 and kind=$2 and resolved_at is null`,
		orderID, OrderAlertStaleAutoDispatch).Scan(&detail)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false
	}
	if err != nil {
		t.Fatalf("read the auto-dispatch alert: %v", err)
	}
	return detail, true
}

// TestPackSucceedsWhenAutoDispatchFails pins the two halves of the fix: the seller's "Mark
// packed" still answers 200 when the delivery dispatch fails, the failure is recorded as an open
// STALE_AUTO_DISPATCH alert, and the order stays PACKED for the retry sweeper.
func TestPackSucceedsWhenAutoDispatchFails(t *testing.T) {
	f := seedDispatchFixture(t)
	ctx := context.Background()
	engine := &dispatchEngine{err: errors.New("routes matrix unavailable")}
	router := dispatchRouter(t, f, engine)

	req := httptest.NewRequest(http.MethodPut, "/seller/orders/"+f.order+"/pack", nil)
	req.Header.Set("X-Dev-Role", "SELLER")
	req.Header.Set("X-Dev-Seller", sellerOfStore(t, f.pool, f.storeID))
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("seller pack status = %d body = %s, want 200 despite the dispatch failure", rec.Code, rec.Body)
	}

	// The dispatch runs in the background goroutine, so the alert write is awaited.
	deadline := time.Now().Add(5 * time.Second)
	var detail string
	var found bool
	for time.Now().Before(deadline) {
		if detail, found = openAutoDispatchAlert(t, f.pool, f.order); found {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if !found {
		t.Fatal("no open STALE_AUTO_DISPATCH alert was written for the failed pack-time dispatch")
	}
	if detail == "" {
		t.Error("the alert detail is empty: the failure reason must be recorded")
	}
	if engine.callCount() != 1 {
		t.Errorf("dispatcher calls = %d, want 1", engine.callCount())
	}

	var status string
	if err := f.pool.QueryRow(ctx, `select status::text from checkout.orders where order_id=$1`, f.order).
		Scan(&status); err != nil {
		t.Fatalf("read the packed order: %v", err)
	}
	if status != "PACKED" {
		t.Errorf("order status = %q, want PACKED (a failed dispatch never moves the order)", status)
	}

	// The sweeper retries with a healthy delivery engine: the order gets a job and the open
	// alert resolves, so the Super Admin bell only ever shows live failures.
	healthy := &dispatchEngine{assigned: true}
	healthyHandler := NewHandler(f.repo, nil, &cache.Cache{}, nil, nil, nil,
		dispatchStores{store: f.store}, healthy, nil)
	if err := healthyHandler.RetryOrderDispatch(ctx, f.order); err != nil {
		t.Fatalf("retry after the dispatch recovers: %v", err)
	}
	if healthy.callCount() != 1 {
		t.Errorf("retry dispatcher calls = %d, want 1", healthy.callCount())
	}
	if _, stillOpen := openAutoDispatchAlert(t, f.pool, f.order); stillOpen {
		t.Error("the STALE_AUTO_DISPATCH alert must resolve once the order has a delivery job")
	}
}

// TestRetryOrderDispatchRepeatsFailure pins the sweeper's failure path: a retry that fails
// again returns the error (so the sweeper logs it) and leaves the alert open for the next tick.
func TestRetryOrderDispatchRepeatsFailure(t *testing.T) {
	f := seedDispatchFixture(t)
	ctx := context.Background()
	engine := &dispatchEngine{err: errors.New("routes matrix unavailable")}
	h := NewHandler(f.repo, nil, &cache.Cache{}, nil, nil, nil,
		dispatchStores{store: f.store}, engine, nil)

	if err := h.RetryOrderDispatch(ctx, f.order); err == nil {
		t.Fatal("a failed dispatch retry must return its error, not swallow it")
	}
	if _, found := openAutoDispatchAlert(t, f.pool, f.order); !found {
		t.Fatal("the failed retry must leave an open STALE_AUTO_DISPATCH alert")
	}
	// A second failure refreshes the one open row instead of stacking a second alert.
	if err := h.RetryOrderDispatch(ctx, f.order); err == nil {
		t.Fatal("the repeated failed retry must return its error")
	}
	var rows int
	if err := f.pool.QueryRow(ctx, `
		select count(*) from admins.order_alerts
		 where customer_order_id=$1 and kind=$2`, f.order, OrderAlertStaleAutoDispatch).Scan(&rows); err != nil {
		t.Fatalf("count the auto-dispatch alerts: %v", err)
	}
	if rows != 1 {
		t.Errorf("order_alerts rows = %d, want 1 (one open alert per order + kind)", rows)
	}
}

// sellerOfStore resolves the seller that owns a store, so the test can act as that seller.
func sellerOfStore(t *testing.T, pool *pgxpool.Pool, storeID string) string {
	t.Helper()
	var sellerID string
	if err := pool.QueryRow(context.Background(),
		`select seller_id from directory.stores where id=$1`, storeID).Scan(&sellerID); err != nil {
		t.Fatalf("resolve the store's seller: %v", err)
	}
	return sellerID
}
