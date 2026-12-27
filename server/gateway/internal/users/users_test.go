package users

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/go-chi/chi/v5"
)

func TestUser360RepoFailsClosedWithoutDatabase(t *testing.T) {
	repo := NewRepo(nil)
	if _, err := repo.ThreeSixty(context.Background(), "customer-1"); err == nil {
		t.Fatal("ThreeSixty with nil pool returned nil error")
	}
}

func TestUser360RequiresAuthAndUserID(t *testing.T) {
	h := NewHandler(NewRepo(nil))
	r := chi.NewRouter()
	h.Register(r)

	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/admin/users/customer-1/360", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated 360 = %d, want 401", rec.Code)
	}

	req := httptest.NewRequest(http.MethodGet, "/admin/users/%20/360", nil)
	req = req.WithContext(auth.WithIdentity(req.Context(), auth.Identity{
		UserID:       "admin-1",
		Role:         auth.RoleSuperAdmin,
		Capabilities: []string{"orders.read"},
	}))
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("blank user id = %d, want 400", rec.Code)
	}
}
