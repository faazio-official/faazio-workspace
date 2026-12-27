package alerts

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/go-chi/chi/v5"
)

func TestAlertsRejectSellersAndFailClosedWithoutDatabase(t *testing.T) {
	h := NewHandler(New(nil))
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	h.Register(r)

	req := httptest.NewRequest(http.MethodGet, "/admin/alerts", nil)
	req.Header.Set("X-Dev-Role", "SELLER")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("seller alerts = %d, want 403", rec.Code)
	}

	req = httptest.NewRequest(http.MethodGet, "/admin/alerts", nil)
	req.Header.Set("X-Dev-Role", "DISTRICT_ADMIN")
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("alerts with nil repo = %d, want 503", rec.Code)
	}

	req = httptest.NewRequest(http.MethodPost, "/admin/alerts/alert-1/ack", nil)
	req.Header.Set("X-Dev-Role", "SUPER_ADMIN")
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("ack with nil repo = %d, want 503", rec.Code)
	}
}
