package checkout

import (
	"context"
	"fmt"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/faazio/server/gateway/internal/cartstock"
	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// Wave 1 verification suite. Drives the real HTTP handlers and repository against the configured
// Postgres (testenv skips cleanly when no DB is configured). Every row created here is removed in
// t.Cleanup.

type wave1CustomerNote struct {
	userID string
	kind   string
	data   map[string]any
}

type wave1SellerNote struct {
	storeIDs []string
	kind     string
	data     map[string]any
}

type wave1Notifier struct {
	mu       sync.Mutex
	customer []wave1CustomerNote
	seller   []wave1SellerNote
}

func (n *wave1Notifier) Enqueue(_ context.Context, userID, kind, _, _ string, data map[string]any) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.customer = append(n.customer, wave1CustomerNote{userID: userID, kind: kind, data: data})
	return nil
}

func (n *wave1Notifier) EnqueueMany(_ context.Context, _ []string, _, _, _ string, _ map[string]any) error {
	return nil
}

func (n *wave1Notifier) EnqueueManyInbox(_ context.Context, _ []string, _, _, _ string, _ map[string]any) error {
	return nil
}

func (n *wave1Notifier) EnqueueSeller(_ context.Context, storeIDs []string, kind, _, _ string, data map[string]any) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.seller = append(n.seller, wave1SellerNote{storeIDs: storeIDs, kind: kind, data: data})
	return nil
}

func (n *wave1Notifier) EnqueueSellerAccount(_ context.Context, _ string, kind, _, _ string, data map[string]any) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.seller = append(n.seller, wave1SellerNote{kind: kind, data: data})
	return nil
}

func (n *wave1Notifier) sellerKindsForOrder(orderID string) []string {
	n.mu.Lock()
	defer n.mu.Unlock()
	var kinds []string
	for _, note := range n.seller {
		if note.data != nil && fmt.Sprint(note.data["orderId"]) == orderID {
			kinds = append(kinds, note.kind)
		}
	}
	return kinds
}

func (n *wave1Notifier) customerKindsForOrder(orderID string) []string {
	n.mu.Lock()
	defer n.mu.Unlock()
	var kinds []string
	for _, note := range n.customer {
		if note.data != nil && fmt.Sprint(note.data["orderId"]) == orderID {
			kinds = append(kinds, note.kind)
		}
	}
	return kinds
}

type wave1Alerts struct {
	mu       sync.Mutex
	resolved [][2]string
}

func (a *wave1Alerts) Upsert(context.Context, string, string, string, string) error { return nil }

func (a *wave1Alerts) Resolve(_ context.Context, orderID, kind string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.resolved = append(a.resolved, [2]string{orderID, kind})
	return nil
}

func (a *wave1Alerts) resolvedKind(orderID string) []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	var kinds []string
	for _, entry := range a.resolved {
		if entry[0] == orderID {
			kinds = append(kinds, entry[1])
		}
	}
	return kinds
}

type wave1Audit struct {
	mu      sync.Mutex
	entries []contracts.AuditEntry
}

func (a *wave1Audit) Audit(_ context.Context, e contracts.AuditEntry) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.entries = append(a.entries, e)
	return nil
}

type wave1Env struct {
	t        *testing.T
	pool     *pgxpool.Pool
	router   http.Handler
	h        *Handler
	notifier *wave1Notifier
	alerts   *wave1Alerts
	audit    *wave1Audit
	userID   string
	orderIDs []string
}

func newWave1Env(t *testing.T) *wave1Env {
	t.Helper()
	pool := testenv.Pool(t)
	c := testenv.Cache(t)
	notifier := &wave1Notifier{}
	alerts := &wave1Alerts{}
	audit := &wave1Audit{}
	repo := NewWithCache(pool, c)
	svc := NewService(repo, cartstock.New(pool), c, nil, nil, nil, nil, nil, nil, nil)
	h := NewHandler(repo, svc, c, audit, notifier, nil, nil, nil, nil)
	h.WithDispatchAlerts(alerts)
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	h.Register(r)
	env := &wave1Env{t: t, pool: pool, router: r, h: h, notifier: notifier, alerts: alerts, audit: audit}
	env.userID = env.insertUser()
	t.Cleanup(env.cleanup)
	return env
}

func (e *wave1Env) cleanup() {
	ctx := context.Background()
	if len(e.orderIDs) > 0 {
		_, _ = e.pool.Exec(ctx, `delete from checkout.orders where order_id = any($1)`, e.orderIDs)
	}
	_, _ = e.pool.Exec(ctx, `delete from notifications.outbox where user_id = $1`, e.userID)
	_, _ = e.pool.Exec(ctx, `delete from checkout.users where user_id = $1`, e.userID)
}

func (e *wave1Env) insertUser() string {
	e.t.Helper()
	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	uid := "wave1-user-" + suffix
	_, err := e.pool.Exec(context.Background(),
		`insert into checkout.users (user_id, name, email, phone) values ($1, 'Wave1 Test', $2, '0000000000')`,
		uid, uid+"@wave1.invalid")
	if err != nil {
		e.t.Fatalf("insert test user: %v", err)
	}
	return uid
}

type wave1OrderSpec struct {
	status        string
	placedAt      time.Time
	storeIDs      []string
	totalPaisa    int64
	method        string
	paymentStatus string
}

func (e *wave1Env) insertOrder(spec wave1OrderSpec) (string, string) {
	e.t.Helper()
	ctx := context.Background()
	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	orderID := "wave1-ord-" + suffix
	orderNumber := "W1" + suffix
	placedAt := spec.placedAt
	if placedAt.IsZero() {
		placedAt = time.Now()
	}
	stores := spec.storeIDs
	if stores == nil {
		stores = []string{}
	}
	_, err := e.pool.Exec(ctx, `
		insert into checkout.orders (order_id, order_number, user_id, placed_at, status, status_date, fulfillment, total_paisa, vendor_store_ids)
		values ($1, $2, $3, $4, $5::order_status, $4, 'DELIVERY', $6, $7)`,
		orderID, orderNumber, e.userID, placedAt, spec.status, spec.totalPaisa, stores)
	if err != nil {
		e.t.Fatalf("insert test order: %v", err)
	}
	e.orderIDs = append(e.orderIDs, orderID)
	paymentID := ""
	if spec.method != "" {
		paymentID = "wave1-pay-" + suffix
		status := spec.paymentStatus
		if status == "" {
			status = "PAID"
		}
		rzp := ""
		if spec.method == "UPI" {
			rzp = "pay_wave1" + suffix
		}
		_, err := e.pool.Exec(ctx, `
			insert into checkout.payments (id, order_id, user_id, method, amount_paisa, status, razorpay_payment_id)
			values ($1, $2, $3, $4, $5, $6, $7)`,
			paymentID, orderID, e.userID, spec.method, spec.totalPaisa, status, rzp)
		if err != nil {
			e.t.Fatalf("insert test payment: %v", err)
		}
	}
	return orderID, paymentID
}

func (e *wave1Env) orderStatus(orderID string) string {
	e.t.Helper()
	var status string
	if err := e.pool.QueryRow(context.Background(),
		`select status::text from checkout.orders where order_id = $1`, orderID).Scan(&status); err != nil {
		e.t.Fatalf("read order status: %v", err)
	}
	return status
}

func (e *wave1Env) paymentStatus(paymentID string) (string, int64) {
	e.t.Helper()
	var status string
	var amount int64
	if err := e.pool.QueryRow(context.Background(),
		`select status, amount_paisa from checkout.payments where id = $1`, paymentID).Scan(&status, &amount); err != nil {
		e.t.Fatalf("read payment: %v", err)
	}
	return status, amount
}

func (e *wave1Env) ownerHeaders() map[string]string {
	return map[string]string{"X-Dev-User": e.userID, "X-Dev-Role": "CUSTOMER"}
}

func (e *wave1Env) storeSeller() (string, string) {
	e.t.Helper()
	var storeID, sellerID string
	err := e.pool.QueryRow(context.Background(),
		`select id, seller_id from directory.stores where coalesce(seller_id, '') <> '' limit 1`).Scan(&storeID, &sellerID)
	if err != nil {
		e.t.Fatalf("no seeded store with a seller: %v", err)
	}
	return storeID, sellerID
}

func TestWave1CustomerCancel(t *testing.T) {
	env := newWave1Env(t)
	storeID, _ := env.storeSeller()

	t.Run("NEW order cancels and notifies customer + seller", func(t *testing.T) {
		orderID, _ := env.insertOrder(wave1OrderSpec{status: "NEW", storeIDs: []string{storeID}, totalPaisa: 10000, method: "COD"})
		rec := callAPI(t, env.router, http.MethodPost, "/orders/"+orderID+"/cancel", `{"reason":"changed my mind"}`, env.ownerHeaders())
		if rec.Code != http.StatusOK {
			t.Fatalf("cancel NEW: status %d body %s", rec.Code, rec.Body.String())
		}
		if got := env.orderStatus(orderID); got != "Cancelled" {
			t.Errorf("order status = %q, want Cancelled", got)
		}
		if kinds := env.notifier.customerKindsForOrder(orderID); !containsString(kinds, "ORDER_CANCELLED") {
			t.Errorf("customer notifications = %v, want ORDER_CANCELLED", kinds)
		}
		if kinds := env.notifier.sellerKindsForOrder(orderID); !containsString(kinds, "SELLER_ORDER_HANDLED") {
			t.Errorf("seller notifications = %v, want SELLER_ORDER_HANDLED", kinds)
		}
	})

	t.Run("ACCEPTED order cancels", func(t *testing.T) {
		orderID, _ := env.insertOrder(wave1OrderSpec{status: "ACCEPTED", storeIDs: []string{storeID}, totalPaisa: 10000, method: "COD"})
		rec := callAPI(t, env.router, http.MethodPost, "/orders/"+orderID+"/cancel", `{"reason":"changed my mind"}`, env.ownerHeaders())
		if rec.Code != http.StatusOK {
			t.Fatalf("cancel ACCEPTED: status %d body %s", rec.Code, rec.Body.String())
		}
		if got := env.orderStatus(orderID); got != "Cancelled" {
			t.Errorf("order status = %q, want Cancelled", got)
		}
	})

	for _, blocked := range []string{"PACKED", "OUT_FOR_DELIVERY", "Delivered"} {
		t.Run(blocked+" order returns 409", func(t *testing.T) {
			orderID, _ := env.insertOrder(wave1OrderSpec{status: blocked, storeIDs: []string{storeID}, totalPaisa: 10000, method: "COD"})
			rec := callAPI(t, env.router, http.MethodPost, "/orders/"+orderID+"/cancel", `{"reason":"nope"}`, env.ownerHeaders())
			if rec.Code != http.StatusConflict {
				t.Errorf("cancel %s: status %d, want 409 (body %s)", blocked, rec.Code, rec.Body.String())
			}
			if got := env.orderStatus(orderID); got != blocked {
				t.Errorf("order status = %q, want unchanged %q", got, blocked)
			}
		})
	}
}

func TestWave1RejectPaidOnlineOrderKeepsPayment(t *testing.T) {
	env := newWave1Env(t)
	storeID, sellerID := env.storeSeller()
	orderID, paymentID := env.insertOrder(wave1OrderSpec{
		status: "NEW", storeIDs: []string{storeID}, totalPaisa: 25000, method: "UPI", paymentStatus: "PAID",
	})
	headers := map[string]string{"X-Dev-User": "wave1-seller-" + sellerID, "X-Dev-Role": "SELLER", "X-Dev-Seller": sellerID}
	rec := callAPI(t, env.router, http.MethodPut, "/seller/orders/"+orderID+"/reject", `{"reason":"store closed"}`, headers)
	if rec.Code != http.StatusOK {
		t.Fatalf("reject paid order: status %d body %s", rec.Code, rec.Body.String())
	}
	status, amount := env.paymentStatus(paymentID)
	if status == "REFUNDED" {
		t.Errorf("payment status = REFUNDED without a Razorpay refund confirmation")
	}
	if status != "REFUND_PENDING" && status != "PAID" {
		t.Errorf("payment status = %q, want REFUND_PENDING (queued) or PAID", status)
	}
	if amount != 25000 {
		t.Errorf("payment amount = %d, want 25000", amount)
	}
	var refundedRows int
	if err := env.pool.QueryRow(context.Background(),
		`select count(*) from checkout.payments where order_id = $1 and status = 'REFUNDED'`, orderID).Scan(&refundedRows); err != nil {
		t.Fatalf("count refunded payments: %v", err)
	}
	if refundedRows != 0 {
		t.Errorf("REFUNDED payment rows = %d, want 0", refundedRows)
	}
	var pendingRefunds int
	if err := env.pool.QueryRow(context.Background(),
		`select count(*) from checkout.payment_refunds r join checkout.payments p on p.id = r.payment_id
		  where p.order_id = $1 and r.status = 'REFUND_PENDING'`, orderID).Scan(&pendingRefunds); err != nil {
		t.Fatalf("count queued refunds: %v", err)
	}
	if pendingRefunds != 1 {
		t.Errorf("queued REFUND_PENDING outbox rows = %d, want 1 (refund must be queued, not fabricated)", pendingRefunds)
	}
	if kinds := env.notifier.sellerKindsForOrder(orderID); !containsString(kinds, "SELLER_ORDER_HANDLED") {
		t.Errorf("seller notifications = %v, want SELLER_ORDER_HANDLED", kinds)
	}
}

func TestWave1SellerAcceptEmitsHandled(t *testing.T) {
	env := newWave1Env(t)
	storeID, sellerID := env.storeSeller()
	orderID, _ := env.insertOrder(wave1OrderSpec{status: "NEW", storeIDs: []string{storeID}, totalPaisa: 12000, method: "COD"})
	headers := map[string]string{"X-Dev-User": "wave1-seller-" + sellerID, "X-Dev-Role": "SELLER", "X-Dev-Seller": sellerID}
	rec := callAPI(t, env.router, http.MethodPut, "/seller/orders/"+orderID+"/accept", `{}`, headers)
	if rec.Code != http.StatusOK {
		t.Fatalf("accept order: status %d body %s", rec.Code, rec.Body.String())
	}
	if kinds := env.notifier.sellerKindsForOrder(orderID); !containsString(kinds, "SELLER_ORDER_HANDLED") {
		t.Errorf("seller notifications = %v, want SELLER_ORDER_HANDLED", kinds)
	}
}

func TestWave1SellerIgnoreAutoCancel(t *testing.T) {
	env := newWave1Env(t)
	storeID, _ := env.storeSeller()
	orderID, _ := env.insertOrder(wave1OrderSpec{
		status: "NEW", placedAt: time.Now().Add(-3 * time.Hour), storeIDs: []string{storeID}, totalPaisa: 15000, method: "COD",
	})
	env.h.WithAutoCancelAfter(time.Minute)
	if err := env.h.AutoCancelStaleSellerOrders(context.Background()); err != nil {
		t.Fatalf("auto-cancel pass: %v", err)
	}
	if got := env.orderStatus(orderID); got != "Cancelled" {
		t.Errorf("order status = %q, want Cancelled", got)
	}
	if kinds := env.alerts.resolvedKind(orderID); !containsString(kinds, "STALE_SELLER_ACCEPT") {
		t.Errorf("resolved alerts = %v, want STALE_SELLER_ACCEPT", kinds)
	}
	if kinds := env.notifier.customerKindsForOrder(orderID); !containsString(kinds, "ORDER_CANCELLED") {
		t.Errorf("customer notifications = %v, want ORDER_CANCELLED", kinds)
	}
	if kinds := env.notifier.sellerKindsForOrder(orderID); !containsString(kinds, "SELLER_ORDER_HANDLED") {
		t.Errorf("seller notifications = %v, want SELLER_ORDER_HANDLED", kinds)
	}
}

func TestWave1DeliveredCODCancelReversal(t *testing.T) {
	env := newWave1Env(t)
	storeID, _ := env.storeSeller()
	orderID, paymentID := env.insertOrder(wave1OrderSpec{
		status: "Delivered", storeIDs: []string{storeID}, totalPaisa: 20000, method: "COD", paymentStatus: "PAID",
	})
	superHeaders := map[string]string{"X-Dev-User": "wave1-super", "X-Dev-Role": "SUPER_ADMIN"}

	t.Run("non Super Admin is rejected", func(t *testing.T) {
		districtHeaders := map[string]string{"X-Dev-User": "wave1-district", "X-Dev-Role": "DISTRICT_ADMIN", "X-Dev-District": "DL"}
		rec := callAPI(t, env.router, http.MethodPut, "/admin/orders/"+orderID+"/status",
			`{"status":"CANCELLED","reason":"cash dispute"}`, districtHeaders)
		if rec.Code != http.StatusForbidden {
			t.Errorf("district admin cancel: status %d, want 403 (body %s)", rec.Code, rec.Body.String())
		}
		if got := env.orderStatus(orderID); got != "Delivered" {
			t.Errorf("order status changed to %q by non Super Admin", got)
		}
	})

	t.Run("empty reason is rejected", func(t *testing.T) {
		rec := callAPI(t, env.router, http.MethodPut, "/admin/orders/"+orderID+"/status",
			`{"status":"CANCELLED"}`, superHeaders)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("empty-reason cancel: status %d, want 400 (body %s)", rec.Code, rec.Body.String())
		}
		if got := env.orderStatus(orderID); got != "Delivered" {
			t.Errorf("order status changed to %q with empty reason", got)
		}
	})

	t.Run("Super Admin with reason reverses COD without touching collected amount", func(t *testing.T) {
		rec := callAPI(t, env.router, http.MethodPut, "/admin/orders/"+orderID+"/status",
			`{"status":"CANCELLED","reason":"cash dispute"}`, superHeaders)
		if rec.Code != http.StatusOK {
			t.Fatalf("super admin cancel: status %d body %s", rec.Code, rec.Body.String())
		}
		status, amount := env.paymentStatus(paymentID)
		if status != "PAID" || amount != 20000 {
			t.Errorf("collected COD payment changed: status=%q amount=%d, want PAID / 20000", status, amount)
		}
		var reversalRows int
		if err := env.pool.QueryRow(context.Background(), `
			select count(*) from checkout.payment_adjustments a
			  join checkout.payments p on p.id = a.payment_id
			 where p.order_id = $1 and a.kind = 'COD_REVERSAL'`, orderID).Scan(&reversalRows); err != nil {
			t.Fatalf("count reversal adjustments: %v", err)
		}
		if reversalRows != 1 {
			t.Errorf("linked COD_REVERSAL adjustments = %d, want 1", reversalRows)
		}
		foundAudit := false
		env.audit.mu.Lock()
		for _, e := range env.audit.entries {
			if e.EntityID == orderID && e.ActorRole == "SUPER_ADMIN" {
				foundAudit = true
			}
		}
		env.audit.mu.Unlock()
		if !foundAudit {
			t.Errorf("audit log has no SUPER_ADMIN entry for order %s", orderID)
		}
	})
}

func containsString(values []string, want string) bool {
	for _, v := range values {
		if v == want {
			return true
		}
	}
	return false
}
