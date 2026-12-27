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
// Payment ledger invariants (docs/qa/DEFECT_REGISTER.md DEF-004 and DEF-005).
//
// These tests drive the real checkout handler and the real repository against a real Postgres
// (testenv.Pool skips loudly when no DB is configured) and assert the DATABASE state, never
// only the status code: a 201 that leaves the ledger or the order gate wrong is the defect.
// ---------------------------------------------------------------------------

// TestPayOrderMalformedBodyRejected: a malformed JSON body used to be treated as
// `{method:"", coinsRedeemed:0}` and recorded a COINS payment of the full total. It must
// answer 400 and write nothing (DEF-004).
func TestPayOrderMalformedBodyRejected(t *testing.T) {
	h, pool, c := newCheckoutRouter(t)
	ctx := context.Background()
	productID, _ := pickInStockProduct(t, pool)

	key := fmt.Sprintf("it-pay-bad-%d", time.Now().UnixNano())
	body := fmt.Sprintf(`{"items":[{"productId":%q,"qty":1}],"idempotencyKey":%q,"paymentMethod":"UPI","fulfillment":"PICKUP"}`, productID, key)
	rec := callAPI(t, h, http.MethodPost, "/orders", body, nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("place status = %d body=%s", rec.Code, rec.Body.String())
	}
	var order struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &order); err != nil || order.ID == "" {
		t.Fatalf("decode order: %v (%s)", err, rec.Body.String())
	}
	t.Cleanup(cleanupOrder(pool, c, order.ID, productID))

	var before int
	pool.QueryRow(ctx, `select count(*) from checkout.payments where order_id=$1`, order.ID).Scan(&before)
	var gateBefore string
	pool.QueryRow(ctx, `select coalesce(payment_status,'') from checkout.orders where order_id=$1`, order.ID).Scan(&gateBefore)

	pay := callAPI(t, h, http.MethodPost, "/orders/"+order.ID+"/payments", `{"method":`, nil)
	if pay.Code != http.StatusBadRequest {
		t.Fatalf("malformed body status = %d, want 400 (%s)", pay.Code, pay.Body.String())
	}
	if !strings.Contains(pay.Body.String(), "bad_request") {
		t.Fatalf("body = %s, want bad_request", pay.Body.String())
	}

	var after int
	pool.QueryRow(ctx, `select count(*) from checkout.payments where order_id=$1`, order.ID).Scan(&after)
	if after != before {
		t.Fatalf("payments = %d after a rejected body, want %d (nothing may be written)", after, before)
	}
	var gateAfter string
	pool.QueryRow(ctx, `select coalesce(payment_status,'') from checkout.orders where order_id=$1`, order.ID).Scan(&gateAfter)
	if gateAfter != gateBefore {
		t.Fatalf("payment_status = %q after a rejected body, want %q", gateAfter, gateBefore)
	}
}

// TestInsertPaymentPaidIsAtomic: the receipt row and the order-level payment gate are written in
// ONE transaction. A receipt insert that fails must leave the gate untouched — the previous two
// separate statements could record a paid row and then fail to clear the gate, leaving the order
// blocked for the seller and for autoDispatch (DEF-005).
func TestInsertPaymentPaidIsAtomic(t *testing.T) {
	h, pool, c := newCheckoutRouter(t)
	ctx := context.Background()
	productID, _ := pickInStockProduct(t, pool)

	key := fmt.Sprintf("it-pay-atomic-%d", time.Now().UnixNano())
	body := fmt.Sprintf(`{"items":[{"productId":%q,"qty":1}],"idempotencyKey":%q,"paymentMethod":"UPI","fulfillment":"PICKUP"}`, productID, key)
	rec := callAPI(t, h, http.MethodPost, "/orders", body, nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("place status = %d body=%s", rec.Code, rec.Body.String())
	}
	var order struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &order); err != nil || order.ID == "" {
		t.Fatalf("decode order: %v (%s)", err, rec.Body.String())
	}
	t.Cleanup(cleanupOrder(pool, c, order.ID, productID))

	// A UPI placement leaves one placeholder payment row and the order gated.
	var placeholderID, gate string
	if err := pool.QueryRow(ctx, `
		select id from checkout.payments where order_id=$1 order by created_at asc limit 1`,
		order.ID).Scan(&placeholderID); err != nil {
		t.Fatalf("no placeholder payment row after a UPI placement: %v", err)
	}
	pool.QueryRow(ctx, `select coalesce(payment_status,'') from checkout.orders where order_id=$1`, order.ID).Scan(&gate)
	if gate == "PAID" {
		t.Fatalf("placement already marks this order PAID; the rollback assertion would be vacuous")
	}

	repo := NewWithCache(pool, c)
	// Reuse the placeholder's primary key: the insert fails and the whole transaction must roll
	// back, so the gate update that follows it never commits either.
	err := repo.InsertPaymentPaid(ctx, Payment{
		ID:          placeholderID,
		OrderID:     order.ID,
		UserID:      "user-1",
		Method:      "COD",
		Amount:      1,
		AmountPaisa: 100,
		Status:      "PAID",
	})
	if err == nil {
		t.Fatal("InsertPaymentPaid with a duplicate payment id succeeded, want the insert to fail")
	}

	var gateAfter string
	pool.QueryRow(ctx, `select coalesce(payment_status,'') from checkout.orders where order_id=$1`, order.ID).Scan(&gateAfter)
	if gateAfter != gate {
		t.Fatalf("payment_status = %q after a rolled-back receipt, want %q (the gate write must be in the same tx)", gateAfter, gate)
	}
}


// TestPayOrderConcurrentRetryRecordsOnePayment: two simultaneous POSTs for the same order are the
// race the sequential check in payOrder cannot cover — both read "no receipt" and both insert.
// payments_one_paid_per_order_uidx (0251) is the backstop: the loser's insert fails on 23505, the
// handler answers with the receipt that committed, and exactly one PAID row survives (DEF-002).
// Without the index this test fails with two PAID rows and 2 rows the same order.
func TestPayOrderConcurrentRetryRecordsOnePayment(t *testing.T) {
	h, pool, c := newCheckoutRouter(t)
	ctx := context.Background()
	productID, _ := pickInStockProduct(t, pool)

	key := fmt.Sprintf("it-pay-race-%d", time.Now().UnixNano())
	body := fmt.Sprintf(`{"items":[{"productId":%q,"qty":1}],"idempotencyKey":%q,"paymentMethod":"UPI","fulfillment":"PICKUP"}`, productID, key)
	rec := callAPI(t, h, http.MethodPost, "/orders", body, nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("place status = %d body=%s", rec.Code, rec.Body.String())
	}
	var order struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &order); err != nil || order.ID == "" {
		t.Fatalf("decode order: %v (%s)", err, rec.Body.String())
	}
	t.Cleanup(cleanupOrder(pool, c, order.ID, productID))

	type result struct {
		code int
		id   string
		body string
	}
	out := make(chan result, 2)
	start := make(chan struct{})
	for i := 0; i < 2; i++ {
		go func() {
			req := httptest.NewRequest(http.MethodPost, "/orders/"+order.ID+"/payments",
				strings.NewReader(`{"method":"COD"}`))
			req.Header.Set("Content-Type", "application/json")
			rr := httptest.NewRecorder()
			<-start
			h.ServeHTTP(rr, req)
			var p struct {
				ID string `json:"id"`
			}
			_ = json.Unmarshal(rr.Body.Bytes(), &p)
			out <- result{rr.Code, p.ID, rr.Body.String()}
		}()
	}
	close(start)
	first, second := <-out, <-out

	if first.code != http.StatusCreated || second.code != http.StatusCreated {
		t.Fatalf("concurrent payments answered %d and %d, want 201 both (%s | %s)",
			first.code, second.code, first.body, second.body)
	}
	if first.id == "" || first.id != second.id {
		t.Fatalf("concurrent payments returned receipts %q and %q, want the same one", first.id, second.id)
	}

	// The UPI placement already wrote its own PAID row (method UPI), so the COD receipt is one
	// more: one COD row, never two.
	var paidCOD, total int
	pool.QueryRow(ctx, `select count(*) from checkout.payments where order_id=$1 and status='PAID' and method='COD'`, order.ID).Scan(&paidCOD)
	pool.QueryRow(ctx, `select count(*) from checkout.payments where order_id=$1`, order.ID).Scan(&total)
	if paidCOD != 1 {
		t.Fatalf("PAID COD rows = %d after two concurrent payments, want 1 (the 0252 index is missing?)", paidCOD)
	}
	if total > 3 {
		t.Fatalf("payment rows = %d, want at most 3 (the UPI row + the one PAID COD receipt)", total)
	}
	var gate string
	pool.QueryRow(ctx, `select coalesce(payment_status,'') from checkout.orders where order_id=$1`, order.ID).Scan(&gate)
	if gate != "PAID" {
		t.Fatalf("payment_status = %q, want PAID", gate)
	}
}
