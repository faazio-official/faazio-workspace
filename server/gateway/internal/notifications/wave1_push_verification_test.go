package notifications

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
	"golang.org/x/oauth2"
)

// Wave 1 verification: the seller new-order push must wake the app's background handler, so the FCM
// HTTP v1 payload is data-only with android.priority=high (no `notification` block).
func TestWave1SellerNewOrderPushIsDataOnlyHighPriority(t *testing.T) {
	var captured map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := json.NewDecoder(r.Body).Decode(&captured); err != nil {
			t.Errorf("decode FCM request: %v", err)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	sender := &FCMSender{
		projectID:  "wave1-project",
		endpoint:   srv.URL,
		httpClient: srv.Client(),
		tokenSrc:   staticTokenSource{tok: &oauth2.Token{AccessToken: "test-token"}},
	}
	data, _ := json.Marshal(map[string]any{
		"orderId": "order-wave1",
		"kind":    "SELLER_ORDER_NEW",
		"url":     "/seller/orders/order-wave1",
	})
	if err := sender.Send(context.Background(), "device-token-1", "New order",
		"Order W1 is waiting for your decision.", data); err != nil {
		t.Fatalf("send: %v", err)
	}
	message, _ := captured["message"].(map[string]any)
	if message == nil {
		t.Fatalf("captured payload missing message: %v", captured)
	}
	if _, hasNotification := message["notification"]; hasNotification {
		t.Errorf("SELLER_ORDER_NEW payload must have NO notification block (data-only), got %v", message["notification"])
	}
	android, _ := message["android"].(map[string]any)
	if android == nil || android["priority"] != "high" {
		t.Errorf("SELLER_ORDER_NEW android.priority = %v, want high", android)
	}
}

// Wave 1 verification: a seller signed in on two devices keeps both push tokens, and an outbox row
// of each kind fans out to both device tokens (neither device replaces the other in Register).
func TestWave1SellerPushReachesEveryDeviceToken(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool, nil)
	ctx := context.Background()
	const userID = "notif-wave1-multi-device"
	const tokenA = "wave1-device-token-a"
	const tokenB = "wave1-device-token-b"
	if _, err := pool.Exec(ctx, `
		insert into checkout.users (user_id, name, email, phone)
		values ($1, 'Wave1 Multi Device', 'wave1-md@faazio.in', '9999999902')
		on conflict (user_id) do nothing`, userID); err != nil {
		t.Fatalf("seed user: %v", err)
	}
	t.Cleanup(func() {
		for _, q := range []string{
			`delete from notifications.push_tokens where user_id = $1`,
			`delete from notifications.outbox where user_id = $1`,
			`delete from checkout.users where user_id = $1`,
		} {
			_, _ = pool.Exec(ctx, q, userID)
		}
	})
	if err := repo.Register(ctx, userID, tokenA, "android", TokenKindPush); err != nil {
		t.Fatalf("register device A: %v", err)
	}
	if err := repo.Register(ctx, userID, tokenB, "android", TokenKindPush); err != nil {
		t.Fatalf("register device B: %v", err)
	}
	for _, kind := range []string{"SELLER_ORDER_NEW", "SELLER_ORDER_HANDLED"} {
		if err := repo.Enqueue(ctx, userID, kind, "Order", "Order handled", map[string]any{
			"orderId": "order-wave1-md",
			"kind":    kind,
		}); err != nil {
			t.Fatalf("enqueue %s: %v", kind, err)
		}
	}
	rows, err := repo.Pending(ctx, 200, false)
	if err != nil {
		t.Fatalf("Pending: %v", err)
	}
	got := map[string]map[string]bool{}
	for _, row := range rows {
		if row.UserID != userID {
			continue
		}
		var data map[string]any
		if err := json.Unmarshal(row.Data, &data); err != nil {
			continue
		}
		kind, _ := data["kind"].(string)
		if got[kind] == nil {
			got[kind] = map[string]bool{}
		}
		got[kind][row.Token] = true
	}
	for _, kind := range []string{"SELLER_ORDER_NEW", "SELLER_ORDER_HANDLED"} {
		if !got[kind][tokenA] || !got[kind][tokenB] {
			t.Errorf("%s tokens = %v, want both device A and device B", kind, got[kind])
		}
	}
}
