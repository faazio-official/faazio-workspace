package checkout

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// ---------------------------------------------------------------------------
// Concurrent placement (docs/qa/DEFECT_REGISTER.md DEF-006).
//
// Re-scoped after reading `Service.CreateOrder`: inventory.stock is a BOOLEAN now
// (in_stock + available, no unit count), so nothing is decremented at checkout and the
// "last unit" oversell this defect first described cannot happen. The real concurrency
// invariant left is the one below: two placements of the SAME idempotency key racing each
// other must produce exactly ONE order — the Redis lock admits one writer and the
// idempotency_keys row is the backstop the other one must land on.
//
// The sequential replay and the lock-held case are already pinned in
// place_order_integration_test.go; neither covers two requests in flight at once.
// ---------------------------------------------------------------------------

// TestPlaceOrderConcurrentSameKeyWritesOneOrder: two identical POST /orders in flight
// together must leave one order, its lines and its payment — never two orders for one key.
// The loser is either a replay (201, same id) or the held-lock refusal (409); both are
// acceptable answers, a second order row is not.
func TestPlaceOrderConcurrentSameKeyWritesOneOrder(t *testing.T) {
	h, pool, c := newCheckoutRouter(t)
	ctx := context.Background()
	productID, _ := pickInStockProduct(t, pool)

	key := fmt.Sprintf("it-race-place-%d", time.Now().UnixNano())
	body := fmt.Sprintf(`{"items":[{"productId":%q,"qty":1}],"idempotencyKey":%q,"paymentMethod":"COD","fulfillment":"PICKUP"}`, productID, key)

	type result struct {
		code int
		id   string
		body string
	}
	out := make(chan result, 2)
	start := make(chan struct{})
	for i := 0; i < 2; i++ {
		go func() {
			req := httptest.NewRequest(http.MethodPost, "/orders", strings.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			rr := httptest.NewRecorder()
			<-start
			h.ServeHTTP(rr, req)
			var o struct {
				ID string `json:"id"`
			}
			_ = json.Unmarshal(rr.Body.Bytes(), &o)
			out <- result{rr.Code, o.ID, rr.Body.String()}
		}()
	}
	close(start)
	first, second := <-out, <-out

	for i, r := range []result{first, second} {
		if r.code != http.StatusCreated && r.code != http.StatusConflict {
			t.Fatalf("request #%d answered %d, want 201 or 409 (%s)", i+1, r.code, r.body)
		}
	}
	created := 0
	orderID := ""
	for _, r := range []result{first, second} {
		if r.code == http.StatusCreated {
			created++
			if orderID == "" {
				orderID = r.id
			}
		}
	}
	if created == 0 || orderID == "" {
		t.Fatalf("neither request created the order (%s | %s)", first.body, second.body)
	}
	// If both answered 201 they must name the same order: a second id is a duplicate order.
	if created == 2 && (first.id != second.id || first.id == "") {
		t.Fatalf("both requests answered 201 with different orders: %q vs %q", first.id, second.id)
	}
	t.Cleanup(cleanupOrder(pool, c, orderID, productID))

	var orders, items, payments, keys int
	pool.QueryRow(ctx, `select count(*) from checkout.orders where order_id=$1`, orderID).Scan(&orders)
	pool.QueryRow(ctx, `select count(*) from checkout.order_items where order_id=$1`, orderID).Scan(&items)
	pool.QueryRow(ctx, `select count(*) from checkout.payments where order_id=$1`, orderID).Scan(&payments)
	pool.QueryRow(ctx, `select count(*) from checkout.idempotency_keys where "key"=$1`, key).Scan(&keys)
	if orders != 1 || payments != 1 || keys != 1 || items < 1 {
		t.Fatalf("rows: order=%d items=%d payments=%d idem=%d (want 1,>=1,1,1)", orders, items, payments, keys)
	}
}
