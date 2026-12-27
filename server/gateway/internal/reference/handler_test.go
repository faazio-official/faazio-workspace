package reference

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/go-chi/chi/v5"
)

func TestReferenceRoutesRequireAuthAndDB(t *testing.T) {
	h := NewHandler(NewRepo(nil))

	unauthRouter := chi.NewRouter()
	h.Register(unauthRouter)
	rec := httptest.NewRecorder()
	unauthRouter.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/geo/states", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated /geo/states = %d, want 401", rec.Code)
	}

	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	h.Register(r)

	req := httptest.NewRequest(http.MethodGet, "/geo/states", nil)
	req.Header.Set("X-Dev-Role", "CUSTOMER")
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("/geo/states with nil repo = %d, want 500", rec.Code)
	}

	req = httptest.NewRequest(http.MethodGet, "/public/geo/states", nil)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("/public/geo/states with nil repo = %d, want 500", rec.Code)
	}
}
