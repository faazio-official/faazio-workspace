package checkout

import (
	"net/http"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestSellerPickupHandoverIsOTPOnly(t *testing.T) {
	h := NewHandler(nil, nil, nil, nil, nil, nil, nil, nil, nil)
	r := chi.NewRouter()
	h.Register(r)

	var routes []string
	if err := chi.Walk(r, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		routes = append(routes, method+" "+route)
		return nil
	}); err != nil {
		t.Fatalf("walk routes: %v", err)
	}
	all := strings.Join(routes, "\n")
	if strings.Contains(all, "pickup-qr") {
		t.Fatalf("pickup-qr route must stay removed, found:\n%s", all)
	}
	if !strings.Contains(all, "GET /seller/orders/{orderID}/pickup-otp") {
		t.Fatalf("pickup-otp route missing, found:\n%s", all)
	}
}
