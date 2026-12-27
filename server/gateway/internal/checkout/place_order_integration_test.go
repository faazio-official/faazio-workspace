package checkout

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/cartstock"
	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ---------------------------------------------------------------------------
// Workflow 1 — customer places a COD order (transaction + idempotency) and pays.
//
// These tests drive the real checkout HTTP handler against a real Postgres
// (testenv.Pool skips cleanly when no DB is configured) with the identity
// injected by authtest. External collaborators that place-order does not need
// (rewards, promo, ads, surge, weather, festivals, notifier, razorpay, signer)
// are intentionally nil so the test exercises the transaction/lock/gate paths.
// ---------------------------------------------------------------------------

func newCheckoutRouter(t *testing.T) (http.Handler, *pgxpool.Pool, *cache.Cache) {
	t.Helper()
	pool := testenv.Pool(t)
	c := testenv.Cache(t)
	repo := NewWithCache(pool, c)
	svc := NewService(repo, cartstock.New(pool), c, nil, nil, nil, nil, nil, nil, nil)
	h := NewHandler(repo, svc, c, nil, nil, nil, nil, nil, nil)
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	h.Register(r)
	return r, pool, c
}

func callAPI(t *testing.T, h http.Handler, method, path, body string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// pickInStockProduct returns a product with a store that is available and toggled In stock, and opens
// that store for the duration of the test. A seeded shop carries the 0155 default window
// (09:00–21:00 IST), so a placement made outside those hours is refused with store_closed and the
// test would fail on the wall clock instead of on the transaction it pins.
func pickInStockProduct(t *testing.T, pool *pgxpool.Pool) (productID, storeID string) {
	t.Helper()
	err := pool.QueryRow(context.Background(), `
		select p.id, p.store_id
		  from catalog.products p
		  join inventory.stock st on st.product_id = p.id
		  join directory.stores s on s.id = p.store_id
		 where p.store_id is not null and st.available and coalesce(p.in_stock, true)
		   and coalesce(st.stock_qty, 0) > 0
		   and not coalesce(st.is_prescription, false)
		   and coalesce(nullif(p.drug_schedule, ''), 'OTC') in ('OTC', 'NONE')
		   and s.app <> 'PHARMA'::app_brand
		 order by st.stock_qty desc, p.id
		 limit 1`).Scan(&productID, &storeID)
	if err != nil {
		t.Fatalf("no in-stock product with a store: %v", err)
	}
	openStoreForTest(t, pool, storeID)
	// The same fixture rule for the ITEM (0195/0213): the commit re-checks each line's own selling
	// windows, so a seeded window that does not cover the wall clock would refuse the placement as
	// item_unavailable and this test would fail on the hour instead of on the transaction it pins.
	openItemForTest(t, pool, productID)
	return productID, storeID
}

// openItemForTest clears one product's IST selling windows for the test and puts them back afterwards.
func openItemForTest(t *testing.T, pool *pgxpool.Pool, productID string) {
	t.Helper()
	ctx := context.Background()
	var slots []byte
	if err := pool.QueryRow(ctx, `
		select coalesce(availability_slots, '[]'::jsonb)
		  from catalog.products where id = $1`, productID).Scan(&slots); err != nil {
		t.Fatalf("read product window: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`update catalog.products set availability_slots = $2::jsonb where id = $1`, productID, slots)
	})
	if _, err := pool.Exec(ctx, `
		update catalog.products set availability_slots = '[]'::jsonb where id = $1`, productID); err != nil {
		t.Fatalf("open product for the order: %v", err)
	}
}

// openStoreForTest widens one shop's selling window to the whole day and puts the original window back
// afterwards, so the shared seeded row is left as it was found.
func openStoreForTest(t *testing.T, pool *pgxpool.Pool, storeID string) {
	t.Helper()
	ctx := context.Background()
	var open, close string
	if err := pool.QueryRow(ctx, `
		select coalesce(open_time,'09:00'), coalesce(close_time,'21:00')
		  from directory.stores where id = $1`, storeID).Scan(&open, &close); err != nil {
		t.Fatalf("read store window: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`update directory.stores set open_time = $2, close_time = $3 where id = $1`, storeID, open, close)
	})
	if _, err := pool.Exec(ctx, `
		update directory.stores
		   set open_time = '00:00', close_time = '23:59', manual_closed = false,
		       manual_close_reason = '', paused_until = null, rush_until = null,
		       open_override_until = null
		 where id = $1`, storeID); err != nil {
		t.Fatalf("open store for the order: %v", err)
	}
}

// cleanupOrder reverses a placed order.
func cleanupOrder(pool *pgxpool.Pool, c *cache.Cache, orderID, productID string) func() {
	return func() {
		ctx := context.Background()
		_, _ = pool.Exec(ctx, `delete from checkout.payments where order_id = $1`, orderID)
		_, _ = pool.Exec(ctx, `delete from checkout.order_items where order_id = $1`, orderID)
		_, _ = pool.Exec(ctx, `delete from checkout.idempotency_keys where order_id = $1`, orderID)
		_, _ = pool.Exec(ctx, `delete from checkout.orders where order_id = $1`, orderID)
		c.Del(ctx, cache.Stock(productID))
	}
}

func TestPlaceOrderCODHappyPathTransaction(t *testing.T) {
	h, pool, c := newCheckoutRouter(t)
	ctx := context.Background()
	productID, _ := pickInStockProduct(t, pool)

	key := fmt.Sprintf("it-cod-%d", time.Now().UnixNano())
	body := fmt.Sprintf(`{"items":[{"productId":%q,"qty":1}],"idempotencyKey":%q,"paymentMethod":"COD","fulfillment":"PICKUP"}`, productID, key)
	rec := callAPI(t, h, http.MethodPost, "/orders", body, nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var order struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &order); err != nil || order.ID == "" {
		t.Fatalf("decode order: %v (%s)", err, rec.Body.String())
	}
	t.Cleanup(cleanupOrder(pool, c, order.ID, productID))

	// All four rows land in one transaction.
	var orders, items, payments, idem int
	pool.QueryRow(ctx, `select count(*) from checkout.orders where order_id=$1`, order.ID).Scan(&orders)
	pool.QueryRow(ctx, `select count(*) from checkout.order_items where order_id=$1`, order.ID).Scan(&items)
	pool.QueryRow(ctx, `select count(*) from checkout.payments where order_id=$1`, order.ID).Scan(&payments)
	pool.QueryRow(ctx, `select count(*) from checkout.idempotency_keys where "key"=$1`, key).Scan(&idem)
	if orders != 1 || items < 1 || payments != 1 || idem != 1 {
		t.Fatalf("rows: order=%d items=%d payments=%d idem=%d (want 1,>=1,1,1)", orders, items, payments, idem)
	}
	var method, status string
	pool.QueryRow(ctx, `select method, status from checkout.payments where order_id=$1`, order.ID).Scan(&method, &status)
	if method != "COD" || status != "PAID" {
		t.Fatalf("payment = (%s,%s), want (COD,PAID)", method, status)
	}
}

func TestPlaceOrderIdempotencyReplay(t *testing.T) {
	h, pool, c := newCheckoutRouter(t)
	ctx := context.Background()
	productID, _ := pickInStockProduct(t, pool)

	key := fmt.Sprintf("it-replay-%d", time.Now().UnixNano())
	body := fmt.Sprintf(`{"items":[{"productId":%q,"qty":1}],"idempotencyKey":%q,"paymentMethod":"COD","fulfillment":"PICKUP"}`, productID, key)

	first := callAPI(t, h, http.MethodPost, "/orders", body, nil)
	if first.Code != http.StatusCreated {
		t.Fatalf("first status = %d body=%s", first.Code, first.Body.String())
	}
	var o1, o2 struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(first.Body.Bytes(), &o1)
	t.Cleanup(cleanupOrder(pool, c, o1.ID, productID))

	second := callAPI(t, h, http.MethodPost, "/orders", body, nil)
	if second.Code != http.StatusCreated {
		t.Fatalf("replay status = %d body=%s", second.Code, second.Body.String())
	}
	_ = json.Unmarshal(second.Body.Bytes(), &o2)
	if o1.ID == "" || o2.ID != o1.ID {
		t.Fatalf("replay order id %q != original %q (duplicate order!)", o2.ID, o1.ID)
	}

	var orders int
	pool.QueryRow(ctx, `select count(*) from checkout.orders where order_id=$1`, o1.ID).Scan(&orders)
	if orders != 1 {
		t.Fatalf("orders = %d, want 1", orders)
	}
}

func TestPlaceOrderIdempotencyLockHeld(t *testing.T) {
	h, pool, c := newCheckoutRouter(t)
	testenv.RequireCache(t, c)
	productID, _ := pickInStockProduct(t, pool)

	ctx := context.Background()
	key := fmt.Sprintf("it-lock-%d", time.Now().UnixNano())
	if err := c.AcquireLock(ctx, cache.Idempotency(key), 300*time.Second); err != nil {
		t.Fatalf("pre-acquire lock: %v", err)
	}
	t.Cleanup(func() { c.ReleaseLock(ctx, cache.Idempotency(key)) })

	body := fmt.Sprintf(`{"items":[{"productId":%q,"qty":1}],"idempotencyKey":%q,"fulfillment":"PICKUP"}`, productID, key)
	rec := callAPI(t, h, http.MethodPost, "/orders", body, nil)
	if rec.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409 for held idempotency lock (%s)", rec.Code, rec.Body.String())
	}
}

func TestPlaceOrderEmptyItems(t *testing.T) {
	h, _, _ := newCheckoutRouter(t)
	rec := callAPI(t, h, http.MethodPost, "/orders", `{"items":[],"fulfillment":"PICKUP"}`, nil)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 (%s)", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "empty_items") {
		t.Fatalf("body = %s, want empty_items", rec.Body.String())
	}
}

func TestPlaceOrderOutOfStockRollsBack(t *testing.T) {
	h, pool, _ := newCheckoutRouter(t)
	ctx := context.Background()
	var productID string
	if err := pool.QueryRow(ctx, `
		select p.id from catalog.products p
		  join inventory.stock st on st.product_id = p.id
		 where st.available and not coalesce(p.in_stock, true)
		 limit 1`).Scan(&productID); err != nil {
		t.Fatalf("no out-of-stock product: %v", err)
	}

	key := fmt.Sprintf("it-oos-%d", time.Now().UnixNano())
	body := fmt.Sprintf(`{"items":[{"productId":%q,"qty":1}],"idempotencyKey":%q,"fulfillment":"PICKUP"}`, productID, key)
	rec := callAPI(t, h, http.MethodPost, "/orders", body, nil)
	if rec.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409 out_of_stock (%s)", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "out_of_stock") {
		t.Fatalf("body = %s, want out_of_stock", rec.Body.String())
	}
	// Atomic rollback: no idempotency row.
	var idem int
	pool.QueryRow(ctx, `select count(*) from checkout.idempotency_keys where "key"=$1`, key).Scan(&idem)
	if idem != 0 {
		t.Fatalf("idempotency rows = %d, want 0 (tx must roll back)", idem)
	}
}

func TestPlaceOrderAddressNotOwned(t *testing.T) {
	h, pool, _ := newCheckoutRouter(t)
	productID, _ := pickInStockProduct(t, pool)
	body := fmt.Sprintf(`{"items":[{"productId":%q,"qty":1}],"addressId":"addr-not-mine-xyz","fulfillment":"DELIVERY"}`, productID)
	rec := callAPI(t, h, http.MethodPost, "/orders", body, nil)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 invalid_address (%s)", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "invalid_address") {
		t.Fatalf("body = %s, want invalid_address", rec.Body.String())
	}
}

func TestPlaceOrderInvalidDiscountCard(t *testing.T) {
	h, pool, _ := newCheckoutRouter(t)
	productID, _ := pickInStockProduct(t, pool)
	body := fmt.Sprintf(`{"items":[{"productId":%q,"qty":1}],"useDiscountCard":true,"fulfillment":"PICKUP"}`, productID)
	rec := callAPI(t, h, http.MethodPost, "/orders", body, nil)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "invalid_discount_card") {
		t.Fatalf("status = %d body=%s, want 400 invalid_discount_card", rec.Code, rec.Body.String())
	}
	_ = pool
}

func TestPlaceOrderInvalidCoupon(t *testing.T) {
	h, pool, _ := newCheckoutRouter(t)
	productID, _ := pickInStockProduct(t, pool)
	body := fmt.Sprintf(`{"items":[{"productId":%q,"qty":1}],"couponCode":"NOPE-CODE","fulfillment":"PICKUP"}`, productID)
	rec := callAPI(t, h, http.MethodPost, "/orders", body, nil)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "invalid_coupon") {
		t.Fatalf("status = %d body=%s, want 400 invalid_coupon", rec.Code, rec.Body.String())
	}
}

func TestPayOrderCODCreatesReceiptAndInvalidatesCache(t *testing.T) {
	h, pool, c := newCheckoutRouter(t)
	ctx := context.Background()
	productID, _ := pickInStockProduct(t, pool)

	key := fmt.Sprintf("it-pay-%d", time.Now().UnixNano())
	body := fmt.Sprintf(`{"items":[{"productId":%q,"qty":1}],"idempotencyKey":%q,"paymentMethod":"UPI","fulfillment":"PICKUP"}`, productID, key)
	rec := callAPI(t, h, http.MethodPost, "/orders", body, nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("place status = %d body=%s", rec.Code, rec.Body.String())
	}
	var order struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &order)
	t.Cleanup(cleanupOrder(pool, c, order.ID, productID))

	// Prime the orders cache, then switch-to-COD: a recorded payment must purge it.
	c.SetJSON(ctx, cache.Orders("user-1"), []Order{{ID: order.ID}}, time.Minute)

	pay := callAPI(t, h, http.MethodPost, "/orders/"+order.ID+"/payments", `{"method":"COD"}`, nil)
	if pay.Code != http.StatusCreated {
		t.Fatalf("payment status = %d body=%s", pay.Code, pay.Body.String())
	}
	var p struct {
		Method string `json:"method"`
		Status string `json:"status"`
	}
	_ = json.Unmarshal(pay.Body.Bytes(), &p)
	if p.Method != "COD" || p.Status != "PAID" {
		t.Fatalf("payment = (%s,%s), want (COD,PAID)", p.Method, p.Status)
	}
	var cached []Order
	if c.GetJSON(ctx, cache.Orders("user-1"), &cached) {
		t.Fatal("orders cache was not invalidated by payOrder")
	}
	// The UPI gate is cleared by the recorded payment.
	var payStatus string
	pool.QueryRow(ctx, `select payment_status from checkout.orders where order_id=$1`, order.ID).Scan(&payStatus)
	if payStatus != "PAID" {
		t.Fatalf("payment_status = %q, want PAID", payStatus)
	}
}

// TestPayOrderRepeatedIsIdempotent pins the fixed flaw: POST /orders/{id}/payments used to insert
// a SECOND payment ledger row on every retry (double-tap, network re-send, switch-to-COD after a
// partial UPI attempt), unlike placeOrder which is guarded by an idempotency key. A retry must now
// answer with the receipt that already exists and leave exactly one PAID row behind. (DEF-001 in
// docs/qa/DEFECT_REGISTER.md; the same end state is asserted against a concurrent pair in
// payment_idempotency_test.go.)
func TestPayOrderRepeatedIsIdempotent(t *testing.T) {
	h, pool, c := newCheckoutRouter(t)
	ctx := context.Background()
	productID, _ := pickInStockProduct(t, pool)

	key := fmt.Sprintf("it-pay2-%d", time.Now().UnixNano())
	body := fmt.Sprintf(`{"items":[{"productId":%q,"qty":1}],"idempotencyKey":%q,"paymentMethod":"COD","fulfillment":"PICKUP"}`, productID, key)
	rec := callAPI(t, h, http.MethodPost, "/orders", body, nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("place status = %d body=%s", rec.Code, rec.Body.String())
	}
	var order struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &order)
	t.Cleanup(cleanupOrder(pool, c, order.ID, productID))

	// Placement already records one COD payment row (paymentMethod != "").
	var before int
	pool.QueryRow(ctx, `select count(*) from checkout.payments where order_id=$1`, order.ID).Scan(&before)
	if before != 1 {
		t.Fatalf("payments after placement = %d, want 1", before)
	}

	var firstID string
	for i := 0; i < 2; i++ {
		r := callAPI(t, h, http.MethodPost, "/orders/"+order.ID+"/payments", `{"method":"COD"}`, nil)
		if r.Code != http.StatusCreated {
			t.Fatalf("payment #%d status = %d body=%s", i+1, r.Code, r.Body.String())
		}
		var p struct {
			ID     string `json:"id"`
			Method string `json:"method"`
			Status string `json:"status"`
		}
		if err := json.Unmarshal(r.Body.Bytes(), &p); err != nil || p.ID == "" {
			t.Fatalf("payment #%d decode: %v (%s)", i+1, err, r.Body.String())
		}
		if firstID == "" {
			firstID = p.ID
		} else if p.ID != firstID {
			t.Fatalf("retry returned payment %q, want the original receipt %q", p.ID, firstID)
		}
		if p.Method != "COD" || p.Status != "PAID" {
			t.Fatalf("payment = (%s,%s), want (COD,PAID)", p.Method, p.Status)
		}
	}

	var after, paid int
	pool.QueryRow(ctx, `select count(*) from checkout.payments where order_id=$1`, order.ID).Scan(&after)
	pool.QueryRow(ctx, `select count(*) from checkout.payments where order_id=$1 and status='PAID'`, order.ID).Scan(&paid)
	if after != before {
		t.Fatalf("payments = %d after two retries, want %d (a retry must not insert a row)", after, before)
	}
	if paid != 1 {
		t.Fatalf("PAID rows = %d, want 1", paid)
	}
	var payStatus string
	pool.QueryRow(ctx, `select payment_status from checkout.orders where order_id=$1`, order.ID).Scan(&payStatus)
	if payStatus != "PAID" {
		t.Fatalf("payment_status = %q, want PAID", payStatus)
	}
}

// TestCommitRecheckRefusesAvailabilityChangedAfterPricePass pins the in-transaction gate in
// CreateOrder (service.go:871-887). The price pass reads the shop, item windows and stock BEFORE
// the order transaction opens; a concurrent change committed in that gap must still refuse the
// order when the transaction re-reads them via AssertStoresOpenTx and EnsureInStock. Each case opens
// the order transaction first, changes the row from a second connection, then runs the commit-time
// check on the open transaction — exactly the window the gate exists to close.
func TestCommitRecheckRefusesAvailabilityChangedAfterPricePass(t *testing.T) {
	pool := testenv.Pool(t)
	c := testenv.Cache(t)
	ctx := context.Background()
	productID, storeID := pickInStockProduct(t, pool)

	repo := NewWithCache(pool, c)
	stock := cartstock.New(pool)

	// 1) Shop paused after the transaction began → ErrStoreClosed.
	var wasManualClosed bool
	if err := pool.QueryRow(ctx, `select coalesce(manual_closed, false) from directory.stores where id = $1`, storeID).Scan(&wasManualClosed); err != nil {
		t.Fatalf("read store manual_closed: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `update directory.stores set manual_closed = $2 where id = $1`, storeID, wasManualClosed)
	})

	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatalf("begin tx: %v", err)
	}
	if _, err := pool.Exec(ctx, `update directory.stores set manual_closed = true where id = $1`, storeID); err != nil {
		tx.Rollback(ctx)
		t.Fatalf("pause store: %v", err)
	}
	err = repo.AssertStoresOpenTx(ctx, tx, []string{storeID}, []string{productID})
	tx.Rollback(ctx)
	if !errors.Is(err, ErrStoreClosed) {
		t.Fatalf("AssertStoresOpenTx after pause = %v, want ErrStoreClosed", err)
	}
	if _, err := pool.Exec(ctx, `update directory.stores set manual_closed = $2 where id = $1`, storeID, wasManualClosed); err != nil {
		t.Fatalf("restore store: %v", err)
	}

	// 2) Stock drained after the transaction began → EnsureInStock returns false.
	var wasAvailable bool
	if err := pool.QueryRow(ctx, `select available from inventory.stock where product_id = $1`, productID).Scan(&wasAvailable); err != nil {
		t.Fatalf("read stock available: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `update inventory.stock set available = $2 where product_id = $1`, productID, wasAvailable)
	})

	tx, err = pool.Begin(ctx)
	if err != nil {
		t.Fatalf("begin tx: %v", err)
	}
	if _, err := pool.Exec(ctx, `update inventory.stock set available = false where product_id = $1`, productID); err != nil {
		tx.Rollback(ctx)
		t.Fatalf("drain stock: %v", err)
	}
	ok, err := stock.EnsureInStock(ctx, tx, productID)
	tx.Rollback(ctx)
	if err != nil {
		t.Fatalf("EnsureInStock: %v", err)
	}
	if ok {
		t.Fatalf("EnsureInStock after drain = true, want false")
	}
	if _, err := pool.Exec(ctx, `update inventory.stock set available = $2 where product_id = $1`, productID, wasAvailable); err != nil {
		t.Fatalf("restore stock: %v", err)
	}

	// 3) Item's own selling window closed after the transaction began → ItemUnavailableError.
	nowIST := time.Now().In(time.FixedZone("IST", 5*3600+30*60))
	mins := nowIST.Hour()*60 + nowIST.Minute()
	start, end := mins+120, mins+180
	if end >= 1440 {
		start, end = mins-180, mins-120
	}
	slot := fmt.Sprintf(`[{"start":"%02d:%02d","end":"%02d:%02d"}]`, start/60, start%60, end/60, end%60)
	if _, err := pool.Exec(ctx, `update catalog.products set availability_slots = $2::jsonb where id = $1`, productID, slot); err != nil {
		t.Fatalf("close item window: %v", err)
	}

	tx, err = pool.Begin(ctx)
	if err != nil {
		t.Fatalf("begin tx: %v", err)
	}
	err = repo.AssertStoresOpenTx(ctx, tx, []string{storeID}, []string{productID})
	tx.Rollback(ctx)
	var windowErr *ItemUnavailableError
	if !errors.As(err, &windowErr) {
		t.Fatalf("AssertStoresOpenTx after window close = %v, want ItemUnavailableError", err)
	}
}
