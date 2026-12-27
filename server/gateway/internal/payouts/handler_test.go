package payouts

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/go-chi/chi/v5"
)

func TestPayoutsRoleAndInputGuards(t *testing.T) {
	h := NewHandler(New(nil), nil, nil)
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	h.Register(r)

	call := func(method, path, body, role string, extra map[string]string) int {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("X-Dev-Role", role)
		req.Header.Set("X-Dev-User", "admin-1")
		for k, v := range extra {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec.Code
	}

	if got := call(http.MethodGet, "/seller/payments", "", "DISTRICT_ADMIN", nil); got != http.StatusForbidden {
		t.Fatalf("admin on seller payments = %d, want 403", got)
	}
	if got := call(http.MethodGet, "/seller/payments", "", "SELLER", map[string]string{"X-Dev-Seller": "seller-1"}); got != http.StatusInternalServerError {
		t.Fatalf("seller payments with nil repo = %d, want 500", got)
	}
	if got := call(http.MethodPost, "/admin/seller/payouts/seller-1/mark-paid", "{", "SUPER_ADMIN", nil); got != http.StatusBadRequest {
		t.Fatalf("mark-paid invalid JSON = %d, want 400", got)
	}
	if got := call(http.MethodPost, "/admin/seller/payouts/seller-1/mark-paid",
		`{"cycle":"2026-12","amountPaisa":0}`,
		"SUPER_ADMIN", nil); got != http.StatusBadRequest {
		t.Fatalf("mark-paid zero amount = %d, want 400", got)
	}
	if got := call(http.MethodPost, "/admin/seller/payouts/seller-1/mark-paid",
		`{"cycle":"2026-12","amountPaisa":100}`,
		"DISTRICT_ADMIN", nil); got != http.StatusForbidden {
		t.Fatalf("district admin mark-paid = %d, want 403", got)
	}
	if got := call(http.MethodPost, "/admin/seller/payouts/seller-1/mark-paid",
		`{"cycle":"2026-12","amountPaisa":100}`,
		"SUPER_ADMIN", nil); got != http.StatusInternalServerError {
		t.Fatalf("super admin mark-paid with nil repo = %d, want 500", got)
	}
}
