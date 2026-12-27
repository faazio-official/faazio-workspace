package favourites

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/go-chi/chi/v5"
)

func TestFavouritesRequireAuth(t *testing.T) {
	h := NewHandler(New(nil), nil)
	r := chi.NewRouter()
	h.Register(r)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/favourites", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated list = %d, want 401", rec.Code)
	}
}

func TestFavouritesRejectBadIDsAndFailClosedWithoutDatabase(t *testing.T) {
	h := NewHandler(New(nil), nil)
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	h.Register(r)

	longID := strings.Repeat("p", maxFavouriteIDLen+1)
	req := httptest.NewRequest(http.MethodPut, "/favourites/"+longID, nil)
	req.Header.Set("X-Dev-Role", "CUSTOMER")
	req.Header.Set("X-Dev-User", "customer-1")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("oversized product id = %d, want 400", rec.Code)
	}

	req = httptest.NewRequest(http.MethodDelete, "/favourites/product-1", nil)
	req.Header.Set("X-Dev-Role", "CUSTOMER")
	req.Header.Set("X-Dev-User", "customer-1")
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("unconfigured repo = %d, want 500", rec.Code)
	}
}

func TestFavouritesRepoWithoutDatabaseFailsClosed(t *testing.T) {
	repo := New(nil)
	ctx := context.Background()
	if _, err := repo.List(ctx, "customer-1"); err == nil {
		t.Fatal("List with nil pool returned nil error")
	}
	if err := repo.Add(ctx, "customer-1", "product-1"); err == nil {
		t.Fatal("Add with nil pool returned nil error")
	}
	if err := repo.Remove(ctx, "customer-1", "product-1"); err == nil {
		t.Fatal("Remove with nil pool returned nil error")
	}
}
