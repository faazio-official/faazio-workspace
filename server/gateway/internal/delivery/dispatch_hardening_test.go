package delivery

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/jackc/pgx/v5/pgxpool"
)

// 0255 — dispatch hardening. The DB-level double-dispatch guard (partial unique index on
// delivery.delivery_orders) and the packed-order retry sweeper. Both drive the real repo
// against Postgres (testenv.Pool skips cleanly when no DB is configured).

// packedRetryAfter is the same 60 s grace the running sweeper uses in
// Handler.RetryAwaitingDispatch: an order packed inside that window is not a candidate yet.
const packedRetryAfter = 60 * time.Second

// seedHardeningOrder inserts a PACKED checkout order for one store split. statusDate is when
// it was packed, paymentStatus is the 0077 payment gate, paymentMode is the 0221 payment mode
// column (UPI / COD_CASH / COD_UPI) and fulfillment is the enum value.
func seedHardeningOrder(t *testing.T, pool *pgxpool.Pool, orderID, storeID string, statusDate time.Time, paymentStatus, paymentMode, fulfillment string) {
	t.Helper()
	sellerID := "sel-" + storeID
	if _, err := pool.Exec(context.Background(), `
		insert into sellers.sellers (seller_id, owner_name, state_code)
		values ($1,'Sweep Seller','KA')
		on conflict (seller_id) do nothing`, sellerID); err != nil {
		t.Fatalf("fatal error seeding the retry-sweeper seller %s: %v", sellerID, err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from sellers.sellers where seller_id=$1`, sellerID)
	})
	if _, err := pool.Exec(context.Background(), `
		insert into directory.stores (id, app, name, seller_id, state_code, approval_status, latitude, longitude, address)
		values ($1,'MART','Sweep Store',$2,'KA','ACTIVE',12.9716,77.5946,'1 Counter St')
		on conflict (id) do nothing`, storeID, sellerID); err != nil {
		t.Fatalf("fatal error seeding the retry-sweeper store %s: %v", storeID, err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from directory.stores where id=$1`, storeID)
	})
	if _, err := pool.Exec(context.Background(), `
		insert into checkout.orders
		  (order_id, order_number, user_id, placed_at, status, total_paisa, status_date,
		   vendor_store_ids, payment_status, payment_mode, fulfillment,
		   delivery_latitude, delivery_longitude)
		values ($1,$2,'user-1',$3,'PACKED',1000,$3,array[$4],$5,$6,$7::fulfillment_mode,
		        12.9720,77.5950)`,
		orderID, "#"+orderID, statusDate, storeID, paymentStatus, paymentMode, fulfillment); err != nil {
		t.Fatalf("fatal error seeding the retry-sweeper checkout order %s: %v", orderID, err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from checkout.orders where order_id=$1`, orderID)
	})
}

// seedHardeningJob inserts one delivery job for the split in the given status and returns its
// order id, so the attempt cap can be reached with REJECTED rows (which the unique index does
// not cover).
func seedHardeningJob(t *testing.T, pool *pgxpool.Pool, riderID, customerOrderID, storeID, status string) string {
	t.Helper()
	orderID := "dlv-hrd-" + shortID()
	if _, err := pool.Exec(context.Background(), `
		insert into delivery.delivery_orders
		  (order_id, customer_order_id, store_id, rider_id, status, route_sequence)
		values ($1,$2,$3,$4,$5::delivery_order_status,'[]'::jsonb)`,
		orderID, customerOrderID, storeID, riderID, status); err != nil {
		t.Fatalf("fatal error seeding the retry-sweeper delivery job %s: %v", orderID, err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from delivery.delivery_orders where order_id=$1`, orderID)
	})
	return orderID
}

func seedHardeningRider(t *testing.T, pool *pgxpool.Pool, tag string) string {
	t.Helper()
	sfx := fmt.Sprintf("%d", time.Now().UnixNano())
	riderID := "rider-hrd-" + tag + "-" + sfx
	if _, err := pool.Exec(context.Background(), `
		insert into delivery.delivery_boys
		  (rider_id, user_id, phone, full_name, state_code, hub_zone, city, pincode,
		   vehicle_type, max_capacity, status, is_available, current_load)
		values ($1,'user-1',$2,'Hardening Rider','KA','HUB','Bengaluru','560001',
		   'TWO_WHEELER',2,$3,true,0)`,
		riderID, "+9198"+sfx[len(sfx)-8:], StatusActive); err != nil {
		t.Fatalf("fatal error seeding the hardening rider: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from delivery.delivery_boys where rider_id=$1`, riderID)
	})
	return riderID
}

// TestCreateOrderConcurrentSameSplitCreatesOneJob pins the DB-level double-dispatch guard: two
// concurrent CreateOrder calls for the same customer order + store split must leave exactly one
// live job row, and the loser must get ErrAlreadyDispatched (never a duplicate job, never a raw
// Postgres unique-violation error).
func TestCreateOrderConcurrentSameSplitCreatesOneJob(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	riderID := seedHardeningRider(t, pool, "race")
	sfx := shortID()
	customerOrderID := "co-race-" + sfx
	storeID := "store-race-" + sfx
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`delete from delivery.delivery_orders where customer_order_id=$1`, customerOrderID)
	})

	// Two dispatches for the same split, each with its own job id (the real race: both pass
	// HasCustomerOrder before either insert lands). The dispatch path always marshals a route
	// sequence before CreateOrder and the column is NOT NULL, so the fixture carries the empty
	// one — a nil route would fail the insert before the unique index is ever checked.
	start := make(chan struct{})
	results := make(chan error, 2)
	for i := 0; i < 2; i++ {
		orderID := "dlv-race-" + sfx + "-" + fmt.Sprintf("%d", i)
		go func() {
			<-start
			_, err := repo.CreateOrder(ctx, Order{
				OrderID: orderID, CustomerOrderID: customerOrderID, StoreID: storeID,
				RiderID: riderID, Status: OrderAssigned, RouteSequence: json.RawMessage(`[]`),
			}, nil, "", nil, nil, false)
			results <- err
		}()
	}
	close(start)

	var created, duplicates int
	for i := 0; i < 2; i++ {
		switch err := <-results; {
		case err == nil:
			created++
		case errors.Is(err, ErrAlreadyDispatched):
			duplicates++
			if !errors.Is(err, ErrConflict) {
				t.Errorf("ErrAlreadyDispatched must wrap ErrConflict so the admin path answers 409: %v", err)
			}
		default:
			t.Fatalf("fatal error dispatching the split twice: %v", err)
		}
	}
	if created != 1 || duplicates != 1 {
		t.Fatalf("fatal error: created=%d duplicates=%d, want exactly 1 live job and 1 idempotent loser", created, duplicates)
	}

	var jobs int
	if err := pool.QueryRow(ctx, `
		select count(*) from delivery.delivery_orders
		 where customer_order_id=$1 and store_id=$2`, customerOrderID, storeID).Scan(&jobs); err != nil {
		t.Fatalf("fatal error counting the race jobs: %v", err)
	}
	if jobs != 1 {
		t.Fatalf("fatal error: delivery_orders rows = %d, want 1 (no duplicate job for the same split)", jobs)
	}
}

// recordingRetrier is the checkout half of the retry sweeper: it records the order ids the
// sweeper asked to re-dispatch (the sweep's own DB work stays real).
type recordingRetrier struct {
	calls []string
	err   error
}

func (r *recordingRetrier) RetryOrderDispatch(_ context.Context, customerOrderID string) error {
	r.calls = append(r.calls, customerOrderID)
	return r.err
}

func (r *recordingRetrier) saw(orderID string) bool {
	for _, id := range r.calls {
		if id == orderID {
			return true
		}
	}
	return false
}

// TestRetryAwaitingDispatchSelectsOnlyEligiblePackedOrders pins the sweeper's candidate query
// and its handler: a PACKED delivery order older than the retry delay with no live job is
// retried; one that already has a live job, one at the dispatch-attempt cap, one whose payment
// has not been confirmed and one packed seconds ago are all skipped.
func TestRetryAwaitingDispatchSelectsOnlyEligiblePackedOrders(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	riderID := seedHardeningRider(t, pool, "sweep")
	sfx := shortID()
	storeID := "store-sweep-" + sfx
	old := time.Now().UTC().Add(-2 * time.Minute)

	waiting := "co-sweep-wait-" + sfx     // PACKED, old, no job → retried
	hasJob := "co-sweep-job-" + sfx       // PACKED, old, live ASSIGNED job → skipped
	atCap := "co-sweep-cap-" + sfx        // PACKED, old, 5 REJECTED jobs → skipped
	unpaid := "co-sweep-unpaid-" + sfx    // PACKED, old, PENDING_PAYMENT → skipped
	justPacked := "co-sweep-fresh-" + sfx // PACKED 10 s ago → skipped

	seedHardeningOrder(t, pool, waiting, storeID, old, "PAID", "COD_CASH", "DELIVERY")
	seedHardeningOrder(t, pool, hasJob, storeID, old, "PAID", "UPI", "DELIVERY")
	seedHardeningOrder(t, pool, atCap, storeID, old, "PAID", "UPI", "DELIVERY")
	seedHardeningOrder(t, pool, unpaid, storeID, old, "PENDING_PAYMENT", "UPI", "DELIVERY")
	seedHardeningOrder(t, pool, justPacked, storeID, time.Now().UTC().Add(-10*time.Second), "PAID", "UPI", "DELIVERY")

	seedHardeningJob(t, pool, riderID, hasJob, storeID, OrderAssigned)
	for i := 0; i < 5; i++ {
		seedHardeningJob(t, pool, riderID, atCap, storeID, OrderRejected)
	}

	t.Run("candidate query", func(t *testing.T) {
		// The widest batch the repo allows, so another fixture's PACKED order can never crowd
		// the seeded one out of the list this test asserts on.
		ids, err := repo.PackedOrdersAwaitingDispatch(ctx, packedRetryAfter, 5, 200)
		if err != nil {
			t.Fatalf("fatal error in the packed-order candidate read: %v", err)
		}
		found := map[string]bool{}
		for _, id := range ids {
			found[id] = true
		}
		if !found[waiting] {
			t.Errorf("waiting order %s missing from the retry candidates (%v)", waiting, ids)
		}
		for _, id := range []string{hasJob, atCap, unpaid, justPacked} {
			if found[id] {
				t.Errorf("order %s must not be retried (%v)", id, ids)
			}
		}
	})

	t.Run("payment mode is read from payment_mode", func(t *testing.T) {
		// checkout.orders has no payment_method column (0221): the awaiting-dispatch read
		// must use payment_mode and normalise COD_CASH / COD_UPI to the checkout method.
		orders, err := repo.AwaitingDispatch(ctx, packedRetryAfter, 200)
		if err != nil {
			t.Fatalf("fatal error in the awaiting-dispatch read: %v", err)
		}
		for _, o := range orders {
			if o.OrderID != waiting {
				continue
			}
			if o.PaymentMethod != "COD" {
				t.Errorf("paymentMethod = %q, want COD for a COD_CASH order", o.PaymentMethod)
			}
			return
		}
		t.Errorf("waiting order %s missing from AwaitingDispatch", waiting)
	})

	t.Run("sweeper calls checkout", func(t *testing.T) {
		h := NewHandler(repo, nil, nil, nil, nil, nil, 5)
		retrier := &recordingRetrier{}
		h.WithAutoDispatchRetrier(retrier)
		if _, err := h.RetryAwaitingDispatch(ctx); err != nil {
			t.Fatalf("fatal error in the packed-order retry sweep: %v", err)
		}
		if !retrier.saw(waiting) {
			t.Errorf("sweeper did not retry the waiting order %s (calls=%v)", waiting, retrier.calls)
		}
		for _, id := range []string{hasJob, atCap, unpaid, justPacked} {
			if retrier.saw(id) {
				t.Errorf("sweeper retried %s, want it skipped", id)
			}
		}
		// A failing retry is logged, never swallowed: the sweep still returns cleanly and the
		// remaining candidates are still attempted.
		failing := &recordingRetrier{err: errors.New("routes matrix unavailable")}
		h.WithAutoDispatchRetrier(failing)
		if _, err := h.RetryAwaitingDispatch(ctx); err != nil {
			t.Fatalf("a per-order retry failure must not fail the sweep: %v", err)
		}
		if !failing.saw(waiting) {
			t.Errorf("sweeper skipped %s after a retry error (calls=%v)", waiting, failing.calls)
		}
	})

	t.Run("no retrier is inert", func(t *testing.T) {
		h := NewHandler(repo, nil, nil, nil, nil, nil, 5)
		n, err := h.RetryAwaitingDispatch(ctx)
		if err != nil || n != 0 {
			t.Fatalf("unwired sweeper = (%d, %v), want (0, nil)", n, err)
		}
	})
}

// TestOfferWindowDefaultsAndBounds pins the offer TTL the handler uses when no explicit value is
// configured, and that an out-of-bounds value falls back to the default window.
func TestOfferWindowDefaultsAndBounds(t *testing.T) {
	h := NewHandler(nil, nil, nil, nil, nil, nil, 5)
	if got := h.offerWindow(); got != DefaultOfferTTL {
		t.Fatalf("default offer window = %s, want %s", got, DefaultOfferTTL)
	}
	if got := (&Handler{}).offerWindow(); got != DefaultOfferTTL {
		t.Fatalf("zero-value offer window = %s, want %s", got, DefaultOfferTTL)
	}
	if got := h.WithOfferTTL(45 * time.Second).offerWindow(); got != 45*time.Second {
		t.Fatalf("configured offer window = %s, want 45s", got)
	}
	if got := h.WithOfferTTL(5 * time.Second).offerWindow(); got != 15*time.Second {
		t.Fatalf("short offer window = %s, want the 15s floor", got)
	}
	if got := h.WithOfferTTL(10 * time.Minute).offerWindow(); got != 120*time.Second {
		t.Fatalf("long offer window = %s, want the 120s ceiling", got)
	}
}
