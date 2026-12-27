package delivery

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ---------------------------------------------------------------------------
// Workflows 2–6 — rider offer accept/reject, seller-OTP pickup handover, the
// AT_PICKUP→PICKED_UP OTP gate, COD payment-received gate, and the customer
// OTP delivery. These drive the real delivery HTTP handler + repo against a
// real Postgres (testenv.Pool skips when unconfigured). The handler is built
// in-package so tests can mint OTP hashes with the same unexported helpers
// production uses.
// ---------------------------------------------------------------------------

func newDeliveryRouter(t *testing.T) (http.Handler, *pgxpool.Pool, *cache.Cache, *Handler) {
	t.Helper()
	pool := testenv.Pool(t)
	c := testenv.Cache(t)
	repo := New(pool)
	h := NewHandler(repo, c, nil, nil, nil, nil, 5)
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	h.Register(r)
	return r, pool, c, h
}

type deliverySeed struct {
	status          string
	riderAvailable  bool
	riderLoad       int
	paymentRequired bool
	paymentReceived bool
	otp             string
	otpExpired      bool
	pickupStatus    string
	pickupVerified  bool
	dropStatus      string
}

type riderFixture struct {
	riderID, phone, customerOrderID, orderID, pickupStopID, dropStopID string
}

func seedDelivery(t *testing.T, pool *pgxpool.Pool, s deliverySeed) riderFixture {
	t.Helper()
	ctx := context.Background()
	if s.status == "" {
		s.status = OrderAssigned
	}
	if s.pickupStatus == "" {
		s.pickupStatus = StopPending
	}
	if s.dropStatus == "" {
		s.dropStatus = StopPending
	}
	sfx := fmt.Sprintf("%d", time.Now().UnixNano())
	f := riderFixture{
		riderID:         "rider-it-" + sfx,
		phone:           "+9190000" + sfx[len(sfx)-5:],
		customerOrderID: "co-" + sfx,
		orderID:         "dlv-it-" + sfx,
		pickupStopID:    "stop-p-" + sfx,
		dropStopID:      "stop-d-" + sfx,
	}
	if _, err := pool.Exec(ctx, `
		insert into delivery.delivery_boys
		  (rider_id, user_id, phone, full_name, state_code, hub_zone, city, pincode,
		   vehicle_type, max_capacity, status, is_available, current_load)
		values ($1,'user-1',$2,'IT Rider','KA','HUB','Bengaluru','560001','TWO_WHEELER',2,$3,$4,$5)`,
		f.riderID, f.phone, StatusActive, s.riderAvailable, s.riderLoad); err != nil {
		t.Fatalf("seed rider: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		insert into delivery.delivery_orders
		  (order_id, customer_order_id, store_id, rider_id, status, route_sequence,
		   payment_method, payment_required, payment_received)
		values ($1,$2,'store-it',$3,$4::delivery_order_status,'[]'::jsonb,'COD',$5,$6)`,
		f.orderID, f.customerOrderID, f.riderID, s.status, s.paymentRequired, s.paymentReceived); err != nil {
		pool.Exec(ctx, `delete from delivery.delivery_boys where rider_id=$1`, f.riderID)
		t.Fatalf("seed delivery order: %v", err)
	}
	var pickupVerifiedAt any
	if s.pickupVerified {
		pickupVerifiedAt = time.Now()
	}
	if _, err := pool.Exec(ctx, `
		insert into delivery.delivery_stops
		  (stop_id, delivery_order_id, sequence, stop_type, status, label, address, pickup_verified_at)
		values ($1,$2,1,'PICKUP',$3::delivery_stop_status,'Store','1 Store St',$4)`,
		f.pickupStopID, f.orderID, s.pickupStatus, pickupVerifiedAt); err != nil {
		t.Fatalf("seed pickup stop: %v", err)
	}
	var otpHash any
	var otpExpires any
	if s.otp != "" {
		otpHash = hashOTP(s.otp, f.dropStopID)
		if s.otpExpired {
			otpExpires = time.Now().Add(-time.Minute)
		} else {
			otpExpires = time.Now().Add(10 * time.Minute)
		}
	}
	if _, err := pool.Exec(ctx, `
		insert into delivery.delivery_stops
		  (stop_id, delivery_order_id, sequence, stop_type, status, label, address,
		   customer_otp_hash, otp_expires_at)
		values ($1,$2,2,'DROP',$3::delivery_stop_status,'Customer','2 Drop Rd',$4,$5)`,
		f.dropStopID, f.orderID, s.dropStatus, otpHash, otpExpires); err != nil {
		t.Fatalf("seed drop stop: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from delivery.delivery_stops where delivery_order_id=$1`, f.orderID)
		_, _ = pool.Exec(ctx, `delete from delivery.delivery_orders where order_id=$1`, f.orderID)
		_, _ = pool.Exec(ctx, `delete from delivery.delivery_boys where rider_id=$1`, f.riderID)
	})
	return f
}

func riderCall(t *testing.T, h http.Handler, method, path, body, phone string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if phone != "" {
		req.Header.Set("X-Dev-Phone", phone)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// seedPickupOTP writes the seller pickup code the way IssuePickupHandover does: a stop-bound hash
// and plaintext seller code in Valkey with a TTL; nothing touches Postgres.
func seedPickupOTP(t *testing.T, c *cache.Cache, stopID, code string, ttl time.Duration) {
	t.Helper()
	if c == nil {
		t.Fatalf("pickup OTP requires Valkey (TEST_VALKEY_URL)")
	}
	if _, err := c.IssuePickupOTP(context.Background(), stopID, code, hashOTP(code, stopID), ttl); err != nil {
		t.Fatalf("seed pickup otp: %v", err)
	}
}

// freshPickupTTL is inside the 2-hour pickup window.
func freshPickupTTL() time.Duration { return 90 * time.Minute }

func orderStatus(t *testing.T, pool *pgxpool.Pool, orderID string) string {
	t.Helper()
	var s string
	if err := pool.QueryRow(context.Background(),
		`select status::text from delivery.delivery_orders where order_id=$1`, orderID).Scan(&s); err != nil {
		t.Fatalf("read order status: %v", err)
	}
	return s
}

func stopStatus(t *testing.T, pool *pgxpool.Pool, stopID string) string {
	t.Helper()
	var s string
	if err := pool.QueryRow(context.Background(),
		`select status::text from delivery.delivery_stops where stop_id=$1`, stopID).Scan(&s); err != nil {
		t.Fatalf("read stop status: %v", err)
	}
	return s
}

func riderLoad(t *testing.T, pool *pgxpool.Pool, riderID string) int {
	t.Helper()
	var load int
	if err := pool.QueryRow(context.Background(),
		`select current_load from delivery.delivery_boys where rider_id=$1`, riderID).Scan(&load); err != nil {
		t.Fatalf("read rider load: %v", err)
	}
	return load
}

// --- Workflow 2: offer accept / reject -------------------------------------

func TestDeliveryAcceptOrder(t *testing.T) {
	h, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{status: OrderAssigned, riderAvailable: true})

	rec := riderCall(t, h, http.MethodPost, "/delivery/"+f.orderID+"/accept", "", f.phone)
	if rec.Code != http.StatusOK {
		t.Fatalf("accept status = %d body=%s", rec.Code, rec.Body.String())
	}
	if got := orderStatus(t, pool, f.orderID); got != OrderAccepted {
		t.Fatalf("order status = %q, want ACCEPTED", got)
	}
	var load int
	pool.QueryRow(context.Background(), `select current_load from delivery.delivery_boys where rider_id=$1`, f.riderID).Scan(&load)
	if load != 1 {
		t.Fatalf("rider load = %d, want 1", load)
	}
}

func TestDeliveryAcceptOrderNotAvailable(t *testing.T) {
	h, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{status: OrderAssigned, riderAvailable: false})

	rec := riderCall(t, h, http.MethodPost, "/delivery/"+f.orderID+"/accept", "", f.phone)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "not_available") {
		t.Fatalf("status = %d body=%s, want 409 not_available", rec.Code, rec.Body.String())
	}
}

func TestDeliveryRejectOrder(t *testing.T) {
	h, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{status: OrderAssigned, riderAvailable: true})

	rec := riderCall(t, h, http.MethodPost, "/delivery/"+f.orderID+"/reject", "", f.phone)
	if rec.Code != http.StatusOK {
		t.Fatalf("reject status = %d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Reassigned bool `json:"reassigned"`
		Exhausted  bool `json:"exhausted"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode reject: %v (%s)", err, rec.Body.String())
	}
	if got := orderStatus(t, pool, f.orderID); got != OrderRejected {
		t.Fatalf("order status = %q, want REJECTED", got)
	}
}

// --- Workflow 3: seller pickup OTP -----------------------------------------

func TestDeliveryVerifyPickupValid(t *testing.T) {
	h, pool, c, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{status: OrderAccepted, pickupStatus: StopAtPickup})
	seedPickupOTP(t, c, f.pickupStopID, "4821", freshPickupTTL())

	rec := riderCall(t, h, http.MethodPost, "/delivery/pickup/verify",
		fmt.Sprintf(`{"stopId":%q,"otp":"4821"}`, f.pickupStopID), f.phone)
	if rec.Code != http.StatusOK {
		t.Fatalf("verify status = %d body=%s", rec.Code, rec.Body.String())
	}
	var stopStatus string
	var verified bool
	pool.QueryRow(context.Background(), `
		select status::text, pickup_verified_at is not null
		  from delivery.delivery_stops where stop_id=$1`, f.pickupStopID).Scan(&stopStatus, &verified)
	if stopStatus != StopPickedUp || !verified {
		t.Fatalf("pickup = (%s, verified=%v), want (PICKED_UP, true)", stopStatus, verified)
	}
}

func TestDeliveryVerifyPickupRejectsWrongExpiredAndMissingOtp(t *testing.T) {
	h, pool, c, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{status: OrderAccepted, pickupStatus: StopAtPickup})

	// No code issued yet: the seller has not opened the pickup OTP for this order.
	rec := riderCall(t, h, http.MethodPost, "/delivery/pickup/verify",
		fmt.Sprintf(`{"stopId":%q,"otp":"1111"}`, f.pickupStopID), f.phone)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "pickup_otp_required") {
		t.Fatalf("missing code: status = %d body=%s, want 409 pickup_otp_required", rec.Code, rec.Body.String())
	}

	// Wrong code for the stop.
	seedPickupOTP(t, c, f.pickupStopID, "4821", freshPickupTTL())
	rec = riderCall(t, h, http.MethodPost, "/delivery/pickup/verify",
		fmt.Sprintf(`{"stopId":%q,"otp":"1111"}`, f.pickupStopID), f.phone)
	if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), "invalid_pickup_otp") {
		t.Fatalf("wrong code: status = %d body=%s, want 401 invalid_pickup_otp", rec.Code, rec.Body.String())
	}

	// A code minted for a different stop never verifies here. IssuePickupOTP is idempotent while
	// a code is live, so clear the stop's live record before installing the foreign-bound hash.
	c.Del(context.Background(), cache.PickupOTPKey(f.pickupStopID), cache.PickupOTPAttemptsKey(f.pickupStopID), cache.PickupOTPIssuedKey(f.pickupStopID))
	if _, err := c.IssuePickupOTP(context.Background(), f.pickupStopID, "4821", hashOTP("4821", "stop-other"), freshPickupTTL()); err != nil {
		t.Fatalf("rebind hash: %v", err)
	}
	rec = riderCall(t, h, http.MethodPost, "/delivery/pickup/verify",
		fmt.Sprintf(`{"stopId":%q,"otp":"4821"}`, f.pickupStopID), f.phone)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("foreign binding: status = %d body=%s, want 401", rec.Code, rec.Body.String())
	}

	// Expired code.
	f2 := seedDelivery(t, pool, deliverySeed{status: OrderAccepted, pickupStatus: StopAtPickup})
	seedPickupOTP(t, c, f2.pickupStopID, "4821", time.Millisecond)
	time.Sleep(20 * time.Millisecond)
	rec = riderCall(t, h, http.MethodPost, "/delivery/pickup/verify",
		fmt.Sprintf(`{"stopId":%q,"otp":"4821"}`, f2.pickupStopID), f2.phone)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "pickup_otp_expired") {
		t.Fatalf("expired: status = %d body=%s, want 409 pickup_otp_expired", rec.Code, rec.Body.String())
	}

	// Valid code but the rider has not arrived at the store yet (still PENDING).
	f3 := seedDelivery(t, pool, deliverySeed{status: OrderAccepted, pickupStatus: StopPending})
	seedPickupOTP(t, c, f3.pickupStopID, "4821", freshPickupTTL())
	rec = riderCall(t, h, http.MethodPost, "/delivery/pickup/verify",
		fmt.Sprintf(`{"stopId":%q,"otp":"4821"}`, f3.pickupStopID), f3.phone)
	if rec.Code != http.StatusConflict {
		t.Fatalf("before arrival: status = %d body=%s, want 409", rec.Code, rec.Body.String())
	}
}

func TestDeliveryVerifyPickupLockout(t *testing.T) {
	h, pool, c, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{status: OrderAccepted, pickupStatus: StopAtPickup})
	seedPickupOTP(t, c, f.pickupStopID, "4821", freshPickupTTL())

	// maxOTPAttempts = 5: five wrong guesses are consumed, the sixth locks out — even the right code.
	for i := 0; i < maxOTPAttempts; i++ {
		rec := riderCall(t, h, http.MethodPost, "/delivery/pickup/verify",
			fmt.Sprintf(`{"stopId":%q,"otp":"1111"}`, f.pickupStopID), f.phone)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d: status = %d body=%s, want 401", i+1, rec.Code, rec.Body.String())
		}
	}
	rec := riderCall(t, h, http.MethodPost, "/delivery/pickup/verify",
		fmt.Sprintf(`{"stopId":%q,"otp":"4821"}`, f.pickupStopID), f.phone)
	if rec.Code != http.StatusTooManyRequests || !strings.Contains(rec.Body.String(), "pickup_otp_locked") {
		t.Fatalf("locked: status = %d body=%s, want 429 pickup_otp_locked", rec.Code, rec.Body.String())
	}
	// The stop state never advanced while guesses were failing.
	if s := stopStatus(t, pool, f.pickupStopID); s != StopAtPickup {
		t.Fatalf("stop status = %q, want AT_PICKUP", s)
	}
}

// --- Workflow 4: plain status may not complete a pickup without the OTP -----

func TestDeliveryPlainStatusRefusesPickedUpWithoutOtp(t *testing.T) {
	h, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{status: OrderAccepted, pickupStatus: StopAtPickup})

	rec := riderCall(t, h, http.MethodPut, "/delivery/stop/"+f.pickupStopID+"/status", `{"status":"PICKED_UP"}`, f.phone)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "pickup_otp_required") {
		t.Fatalf("status = %d body=%s, want 409 pickup_otp_required", rec.Code, rec.Body.String())
	}
}

func TestDeliveryPickupAdvancesAtPickupThenPickedUp(t *testing.T) {
	h, pool, c, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{status: OrderAccepted, pickupStatus: StopPending})

	rec := riderCall(t, h, http.MethodPut, "/delivery/stop/"+f.pickupStopID+"/status", `{"status":"AT_PICKUP"}`, f.phone)
	if rec.Code != http.StatusOK {
		t.Fatalf("arrive status = %d body=%s", rec.Code, rec.Body.String())
	}
	seedPickupOTP(t, c, f.pickupStopID, "4821", freshPickupTTL())
	rec = riderCall(t, h, http.MethodPost, "/delivery/pickup/verify",
		fmt.Sprintf(`{"stopId":%q,"otp":"4821"}`, f.pickupStopID), f.phone)
	if rec.Code != http.StatusOK {
		t.Fatalf("verify status = %d body=%s", rec.Code, rec.Body.String())
	}
	if s := stopStatus(t, pool, f.pickupStopID); s != StopPickedUp {
		t.Fatalf("pickup status = %q, want PICKED_UP", s)
	}
}

// --- Workflow 5: COD payment received --------------------------------------

func TestDeliveryMarkPaymentReceived(t *testing.T) {
	h, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{status: OrderAccepted, paymentRequired: true})

	rec := riderCall(t, h, http.MethodPost,
		"/delivery/"+f.orderID+"/stop/"+f.dropStopID+"/payment-received", "", f.phone)
	if rec.Code != http.StatusOK {
		t.Fatalf("payment-received status = %d body=%s", rec.Code, rec.Body.String())
	}
	var received bool
	pool.QueryRow(context.Background(), `select payment_received from delivery.delivery_orders where order_id=$1`, f.orderID).Scan(&received)
	if !received {
		t.Fatal("payment_received = false, want true")
	}

	// Payment is collected at the DROP stop; a pickup stop must be refused.
	rec = riderCall(t, h, http.MethodPost,
		"/delivery/"+f.orderID+"/stop/"+f.pickupStopID+"/payment-received", "", f.phone)
	if rec.Code != http.StatusConflict {
		t.Fatalf("payment on pickup: status = %d, want 409", rec.Code)
	}
}

func TestDeliveryDeliveredGateAndRouteComplete(t *testing.T) {
	h, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{
		status: OrderAccepted, riderLoad: 1, paymentRequired: true, paymentReceived: false,
		pickupStatus: StopPickedUp, pickupVerified: true, dropStatus: StopAtCustomer,
	})

	// DELIVERED before "Payment received" is refused.
	rec := riderCall(t, h, http.MethodPut, "/delivery/stop/"+f.dropStopID+"/status", `{"status":"DELIVERED"}`, f.phone)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "payment_not_received") {
		t.Fatalf("unpaid delivery: status = %d body=%s, want 409 payment_not_received", rec.Code, rec.Body.String())
	}

	// Confirm payment, then deliver → route completes and capacity frees.
	rec = riderCall(t, h, http.MethodPost, "/delivery/"+f.orderID+"/stop/"+f.dropStopID+"/payment-received", "", f.phone)
	if rec.Code != http.StatusOK {
		t.Fatalf("payment-received status = %d body=%s", rec.Code, rec.Body.String())
	}
	rec = riderCall(t, h, http.MethodPut, "/delivery/stop/"+f.dropStopID+"/status", `{"status":"DELIVERED"}`, f.phone)
	if rec.Code != http.StatusOK {
		t.Fatalf("delivered status = %d body=%s", rec.Code, rec.Body.String())
	}
	if got := orderStatus(t, pool, f.orderID); got != OrderRouteComplete {
		t.Fatalf("order status = %q, want ROUTE_COMPLETE", got)
	}
	var load, completed int
	pool.QueryRow(context.Background(), `select current_load, completed_orders from delivery.delivery_boys where rider_id=$1`, f.riderID).Scan(&load, &completed)
	if load != 0 || completed != 1 {
		t.Fatalf("rider = (load=%d, completed=%d), want (0,1)", load, completed)
	}
}

// --- Workflow 6: customer OTP delivery -------------------------------------

// TestMarkingDropAtCustomerRearmsHandoverOTP pins the handover dead-end fix: a code that expired
// while the rider was still on the road must be re-armed when the DROP stop reaches AT_CUSTOMER, so
// the customer can hand over the parcel without the rider having to chase a resend.
func TestMarkingDropAtCustomerRearmsHandoverOTP(t *testing.T) {
	h, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{
		status: OrderAccepted, otp: "1234", otpExpired: true,
		pickupStatus: StopPickedUp, pickupVerified: true, dropStatus: StopPending,
	})

	rec := riderCall(t, h, http.MethodPut, "/delivery/stop/"+f.dropStopID+"/status", `{"status":"AT_CUSTOMER"}`, f.phone)
	if rec.Code != http.StatusOK {
		t.Fatalf("at_customer status = %d body=%s", rec.Code, rec.Body.String())
	}
	var expires time.Time
	if err := pool.QueryRow(context.Background(),
		`select otp_expires_at from delivery.delivery_stops where stop_id=$1`, f.dropStopID).Scan(&expires); err != nil {
		t.Fatalf("read expiry: %v", err)
	}
	if time.Until(expires) < 25*time.Minute {
		t.Fatalf("expiry = %s, want a fresh 30-minute window", expires)
	}
	rec = riderCall(t, h, http.MethodPost, "/delivery/otp/verify",
		fmt.Sprintf(`{"stopId":%q,"otp":"1234"}`, f.dropStopID), f.phone)
	if rec.Code != http.StatusOK {
		t.Fatalf("verify after re-arm: status = %d body=%s", rec.Code, rec.Body.String())
	}
}

// TestDeliveryOtpResendRearmsExpiry covers the rider's escape hatch when the code expired or locked:
// /otp/resend mints a fresh code with a new 30-minute window and resets the attempt counter.
func TestDeliveryOtpResendRearmsExpiry(t *testing.T) {
	h, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{
		status: OrderAccepted, otp: "1234", otpExpired: true,
		pickupStatus: StopPickedUp, pickupVerified: true, dropStatus: StopAtCustomer,
	})

	rec := riderCall(t, h, http.MethodPost, "/delivery/"+f.orderID+"/otp/resend",
		fmt.Sprintf(`{"stopId":%q}`, f.dropStopID), f.phone)
	if rec.Code != http.StatusOK {
		t.Fatalf("resend status = %d body=%s", rec.Code, rec.Body.String())
	}
	var expires time.Time
	var attempts int
	if err := pool.QueryRow(context.Background(),
		`select otp_expires_at, otp_attempts from delivery.delivery_stops where stop_id=$1`,
		f.dropStopID).Scan(&expires, &attempts); err != nil {
		t.Fatalf("read expiry: %v", err)
	}
	if time.Until(expires) < 25*time.Minute {
		t.Fatalf("expiry = %s, want a fresh 30-minute window", expires)
	}
	if attempts != 0 {
		t.Fatalf("otp_attempts = %d, want 0 after the resend", attempts)
	}
}

// TestDeliveryOtpDuplicateSubmitIsIdempotent pins the flaky-network replay: submitting the code that
// already completed the handover answers 200 with the terminal order instead of failing or burning
// another attempt.
func TestDeliveryOtpDuplicateSubmitIsIdempotent(t *testing.T) {
	h, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{
		status: OrderAccepted, otp: "1234",
		pickupStatus: StopPickedUp, pickupVerified: true, dropStatus: StopAtCustomer,
	})

	body := fmt.Sprintf(`{"stopId":%q,"otp":"1234"}`, f.dropStopID)
	rec := riderCall(t, h, http.MethodPost, "/delivery/otp/verify", body, f.phone)
	if rec.Code != http.StatusOK {
		t.Fatalf("first verify: status = %d body=%s", rec.Code, rec.Body.String())
	}
	rec = riderCall(t, h, http.MethodPost, "/delivery/otp/verify", body, f.phone)
	if rec.Code != http.StatusOK {
		t.Fatalf("duplicate verify: status = %d body=%s, want idempotent 200", rec.Code, rec.Body.String())
	}
	if got := orderStatus(t, pool, f.orderID); got != OrderRouteComplete {
		t.Fatalf("order status = %q, want ROUTE_COMPLETE", got)
	}
}

func TestDeliveryOtpVerifySuccess(t *testing.T) {
	h, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{
		status: OrderAccepted, otp: "1234",
		pickupStatus: StopPickedUp, pickupVerified: true, dropStatus: StopAtCustomer,
	})

	rec := riderCall(t, h, http.MethodPost, "/delivery/otp/verify",
		fmt.Sprintf(`{"stopId":%q,"otp":"1234"}`, f.dropStopID), f.phone)
	if rec.Code != http.StatusOK {
		t.Fatalf("otp status = %d body=%s", rec.Code, rec.Body.String())
	}
	if got := orderStatus(t, pool, f.orderID); got != OrderRouteComplete {
		t.Fatalf("order status = %q, want ROUTE_COMPLETE", got)
	}
}

func TestDeliveryOtpIncorrectThenCorrect(t *testing.T) {
	h, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{
		status: OrderAccepted, otp: "1234",
		pickupStatus: StopPickedUp, pickupVerified: true, dropStatus: StopAtCustomer,
	})

	rec := riderCall(t, h, http.MethodPost, "/delivery/otp/verify",
		fmt.Sprintf(`{"stopId":%q,"otp":"0000"}`, f.dropStopID), f.phone)
	if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), "otp_incorrect") {
		t.Fatalf("wrong otp: status = %d body=%s, want 401 otp_incorrect", rec.Code, rec.Body.String())
	}
	rec = riderCall(t, h, http.MethodPost, "/delivery/otp/verify",
		fmt.Sprintf(`{"stopId":%q,"otp":"1234"}`, f.dropStopID), f.phone)
	if rec.Code != http.StatusOK {
		t.Fatalf("correct otp after one miss: status = %d body=%s", rec.Code, rec.Body.String())
	}
}

func TestDeliveryOtpNotRequired(t *testing.T) {
	h, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{
		status: OrderAccepted, pickupStatus: StopPickedUp, pickupVerified: true, dropStatus: StopAtCustomer,
	})

	rec := riderCall(t, h, http.MethodPost, "/delivery/otp/verify",
		fmt.Sprintf(`{"stopId":%q,"otp":"1234"}`, f.dropStopID), f.phone)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "otp_not_required") {
		t.Fatalf("status = %d body=%s, want 409 otp_not_required", rec.Code, rec.Body.String())
	}
}

func TestDeliveryOtpExpired(t *testing.T) {
	h, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{
		status: OrderAccepted, otp: "1234", otpExpired: true,
		pickupStatus: StopPickedUp, pickupVerified: true, dropStatus: StopAtCustomer,
	})

	rec := riderCall(t, h, http.MethodPost, "/delivery/otp/verify",
		fmt.Sprintf(`{"stopId":%q,"otp":"1234"}`, f.dropStopID), f.phone)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "otp_expired") {
		t.Fatalf("status = %d body=%s, want 409 otp_expired", rec.Code, rec.Body.String())
	}
}

func TestDeliveryOtpLockout(t *testing.T) {
	h, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{
		status: OrderAccepted, otp: "1234",
		pickupStatus: StopPickedUp, pickupVerified: true, dropStatus: StopAtCustomer,
	})

	// maxOTPAttempts = 5: five wrong guesses are accepted (and consumed), the sixth locks.
	for i := 0; i < maxOTPAttempts; i++ {
		rec := riderCall(t, h, http.MethodPost, "/delivery/otp/verify",
			fmt.Sprintf(`{"stopId":%q,"otp":"0000"}`, f.dropStopID), f.phone)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d: status = %d body=%s, want 401", i+1, rec.Code, rec.Body.String())
		}
	}
	rec := riderCall(t, h, http.MethodPost, "/delivery/otp/verify",
		fmt.Sprintf(`{"stopId":%q,"otp":"1234"}`, f.dropStopID), f.phone)
	if rec.Code != http.StatusTooManyRequests || !strings.Contains(rec.Body.String(), "otp_locked") {
		t.Fatalf("status = %d body=%s, want 429 otp_locked", rec.Code, rec.Body.String())
	}
}

// --- Workflow 7: order cancellation → CANCELLED / RTO (0194) ----------------

func TestCancelForCustomerOrderBeforePickup(t *testing.T) {
	_, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{
		status: OrderAccepted, riderLoad: 1,
		pickupStatus: StopAtPickup, dropStatus: StopPending,
	})

	out, err := New(pool).CancelForCustomerOrder(context.Background(), f.customerOrderID, "customer cancelled")
	if err != nil {
		t.Fatalf("cancel: %v", err)
	}
	if !out.Found || out.Mode != CancelModeCancelled {
		t.Fatalf("outcome = %+v, want CANCELLED", out)
	}
	if got := orderStatus(t, pool, f.orderID); got != OrderCancelled {
		t.Fatalf("job status = %q, want CANCELLED", got)
	}
	for _, stop := range []string{f.pickupStopID, f.dropStopID} {
		if got := stopStatus(t, pool, stop); got != StopFailed {
			t.Fatalf("stop %s = %q, want FAILED", stop, got)
		}
	}
	if got := riderLoad(t, pool, f.riderID); got != 0 {
		t.Fatalf("rider load = %d, want 0", got)
	}
	// Idempotent: the job is terminal now, a repeat is a no-op.
	again, err := New(pool).CancelForCustomerOrder(context.Background(), f.customerOrderID, "customer cancelled")
	if err != nil || again.Found {
		t.Fatalf("repeat = (%+v, %v), want not-found/no-error", again, err)
	}
}

func TestCancelForCustomerOrderAfterPickupBecomesRTO(t *testing.T) {
	_, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{
		status: OrderAccepted, riderLoad: 1,
		pickupStatus: StopPickedUp, pickupVerified: true, dropStatus: StopAtCustomer,
	})

	out, err := New(pool).CancelForCustomerOrder(context.Background(), f.customerOrderID, "customer cancelled")
	if err != nil {
		t.Fatalf("cancel: %v", err)
	}
	if !out.Found || out.Mode != CancelModeRTO {
		t.Fatalf("outcome = %+v, want RTO", out)
	}
	if out.RiderUserID == "" {
		t.Fatal("RTO outcome carries no rider user id for the notification")
	}
	if got := orderStatus(t, pool, f.orderID); got != OrderRTO {
		t.Fatalf("job status = %q, want RTO", got)
	}
	if got := stopStatus(t, pool, f.pickupStopID); got != StopPickedUp {
		t.Fatalf("pickup stop = %q, want PICKED_UP (goods are with the rider)", got)
	}
	if got := stopStatus(t, pool, f.dropStopID); got != StopFailed {
		t.Fatalf("drop stop = %q, want FAILED (return to store)", got)
	}
	// The rider still holds the goods: capacity is not released until the return.
	if got := riderLoad(t, pool, f.riderID); got != 1 {
		t.Fatalf("rider load = %d, want 1", got)
	}
	// The RTO trip stays visible in the rider's active list.
	orders, err := New(pool).ActiveOrders(context.Background(), f.riderID)
	if err != nil {
		t.Fatalf("active orders: %v", err)
	}
	found := false
	for _, o := range orders {
		if o.OrderID == f.orderID {
			found = true
			if o.RTOAt == "" {
				t.Fatal("RTO job has no rtoAt on the wire")
			}
		}
	}
	if !found {
		t.Fatal("RTO job missing from the rider's active orders")
	}
}

func TestCompleteRTOClosesJobAndFreesRider(t *testing.T) {
	h, pool, _, _ := newDeliveryRouter(t)
	f := seedDelivery(t, pool, deliverySeed{
		status: OrderAccepted, riderLoad: 1,
		pickupStatus: StopPickedUp, pickupVerified: true, dropStatus: StopAtCustomer,
	})
	// A non-RTO job refuses the return action.
	rec := riderCall(t, h, http.MethodPost, "/delivery/"+f.orderID+"/rto/returned", "", f.phone)
	if rec.Code != http.StatusConflict {
		t.Fatalf("non-RTO return: status = %d body=%s, want 409", rec.Code, rec.Body.String())
	}

	if _, err := New(pool).CancelForCustomerOrder(context.Background(), f.customerOrderID, "customer cancelled"); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	rec = riderCall(t, h, http.MethodPost, "/delivery/"+f.orderID+"/rto/returned", "", f.phone)
	if rec.Code != http.StatusOK {
		t.Fatalf("return: status = %d body=%s", rec.Code, rec.Body.String())
	}
	if got := orderStatus(t, pool, f.orderID); got != OrderCancelled {
		t.Fatalf("job status = %q, want CANCELLED", got)
	}
	if got := riderLoad(t, pool, f.riderID); got != 0 {
		t.Fatalf("rider load = %d, want 0", got)
	}
	// Returning twice is refused, not silently accepted.
	rec = riderCall(t, h, http.MethodPost, "/delivery/"+f.orderID+"/rto/returned", "", f.phone)
	if rec.Code != http.StatusConflict {
		t.Fatalf("second return: status = %d body=%s, want 409", rec.Code, rec.Body.String())
	}
}
