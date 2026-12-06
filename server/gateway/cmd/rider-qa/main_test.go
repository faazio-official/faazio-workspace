package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/auth"
)

type stubResolver struct{}

func (stubResolver) ResolveUserID(_ context.Context, authUID string) (string, error) {
	return authUID, nil
}

// TestMintedTokenPassesGatewayVerifier proves the harness authenticates through the gateway's own
// verifier: the identity the handler sees is the identity the scenario minted, and a token signed
// with a different secret gets no identity at all.
func TestMintedTokenPassesGatewayVerifier(t *testing.T) {
	const secret = "qa-test-secret"
	const phone = "+919876543210"

	seen := struct {
		user, role, seller, phone string
	}{}
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen.user = auth.UserID(r.Context())
		seen.role = auth.Role(r.Context())
		seen.seller = auth.SellerID(r.Context())
		seen.phone = auth.Phone(r.Context())
		w.WriteHeader(http.StatusOK)
	})

	mw := auth.Middleware(auth.Config{JWTSecret: []byte(secret), Resolver: stubResolver{}})
	srv := httptest.NewServer(mw(h))
	defer srv.Close()

	issuer := newTokenIssuer([]byte(secret))
	tok, err := issuer.mint(tokenClaims{
		Sub:      personaSub("rider:" + phone),
		Phone:    phone,
		AppRole:  "SELLER",
		SellerID: "seller-1",
	})
	if err != nil {
		t.Fatalf("mint: %v", err)
	}

	call := func(token string) int {
		req, _ := http.NewRequest(http.MethodGet, srv.URL, nil)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("request: %v", err)
		}
		defer resp.Body.Close()
		return resp.StatusCode
	}

	call(tok)
	if want := personaSub("rider:" + phone); seen.user != want {
		t.Fatalf("resolved user = %q, want %q", seen.user, want)
	}
	if seen.phone != phone {
		t.Fatalf("phone claim = %q, want %q", seen.phone, phone)
	}
	if seen.role != "SELLER" {
		t.Fatalf("role = %q, want SELLER", seen.role)
	}
	if seen.seller != "seller-1" {
		t.Fatalf("seller = %q, want seller-1", seen.seller)
	}

	seen.user, seen.phone = "", ""
	other, err := newTokenIssuer([]byte("different-secret")).mint(tokenClaims{Sub: personaSub("rider:" + phone), Phone: phone})
	if err != nil {
		t.Fatalf("mint other: %v", err)
	}
	call(other)
	if seen.user != "" || seen.phone != "" {
		t.Fatalf("token signed with another secret was accepted: user=%q phone=%q", seen.user, seen.phone)
	}
}

func TestPersonaSubIsStableUUID(t *testing.T) {
	a := personaSub("rider:+919876543210")
	b := personaSub("rider:+919876543210")
	if a != b {
		t.Fatalf("sub is not deterministic: %q vs %q", a, b)
	}
	if len(a) != 36 || a[14] != '5' {
		t.Fatalf("sub %q is not a v5-shaped uuid", a)
	}
	if personaSub("customer:+919876543210") == a {
		t.Fatal("different personas share a sub")
	}
}

// TestStaggerOrdersByDistance pins the geometry the fleet-cascade "nearest wins" assertion relies on.
func TestStaggerOrdersByDistance(t *testing.T) {
	store := point{Lat: 12.9716, Lng: 77.5946}
	pts := stagger(store, 8)
	if len(pts) != 8 {
		t.Fatalf("got %d points", len(pts))
	}
	prev := 0.0
	for i, p := range pts {
		d := distanceMeters(store, p)
		if d <= prev {
			t.Fatalf("point %d is not further from the store than its predecessor (%f <= %f)", i, d, prev)
		}
		if i > 0 {
			step := d - prev
			if step < 240 || step > 260 {
				t.Fatalf("point %d is %f m behind point %d, want ~250 m", i, step, i-1)
			}
		}
		prev = d
	}
}

func TestDeliveryOTPFromInbox(t *testing.T) {
	orderID := "11111111-1111-1111-1111-111111111111"
	items := []inboxItem{
		{Title: "Order confirmed", Body: "Order " + orderID + " is confirmed", Data: json.RawMessage(`{"orderId":"` + orderID + `"}`)},
		{Title: "Delivery OTP", Body: "Share 4821 with your rider for " + orderID, Data: json.RawMessage(`{"orderId":"` + orderID + `"}`)},
	}
	otp, ok := deliveryOTPFromInbox(items, orderID)
	if !ok || otp != "4821" {
		t.Fatalf("got otp=%q ok=%v, want 4821", otp, ok)
	}
	if _, ok := deliveryOTPFromInbox(items, "22222222-2222-2222-2222-222222222222"); ok {
		t.Fatal("OTP from another order was accepted")
	}
}

func TestParseAndValidateFlags(t *testing.T) {
	cfg := appConfig{Scenario: "full-trip", RiderPhone: normalizePhone("9876543210"), CustomerPhone: normalizePhone("9123456780"), SellerID: "s", ProductID: "p", AddressID: "a"}
	if err := validate(cfg); err != nil {
		t.Fatalf("valid full-trip rejected: %v", err)
	}
	if err := validate(appConfig{Scenario: "nonsense"}); err == nil {
		t.Fatal("unknown scenario accepted")
	}
	if err := validate(appConfig{Scenario: "fleet-cascade", RiderPhone: "+9198", CustomerPhone: "+9199", SellerID: "s", ProductID: "p", AddressID: "a"}); err == nil {
		t.Fatal("fleet-cascade without a rider pool accepted")
	}
	if normalizePhone("9876543210") != "+919876543210" {
		t.Fatal("phone normalization is wrong")
	}
}
