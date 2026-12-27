package catalog

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/go-chi/chi/v5"
)

// A SUPER_ADMIN has no seller record, so the review dialog relies on the admin scope path of
// GET /seller/products/{id}. This pins that path end-to-end against the configured database.
func TestSuperAdminCanReadSellerProductDetail(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool, "")

	var id string
	if err := pool.QueryRow(context.Background(),
		`select id from catalog.products where deleted_at is null limit 1`).Scan(&id); err != nil {
		t.Fatalf("seed data missing: no product rows to read: %v", err)
	}

	r := chi.NewRouter()
	NewHandler(repo, nil, nil, nil, nil).Register(r)
	ctx := auth.WithIdentity(context.Background(), auth.Identity{
		UserID: "test-super-admin", Role: auth.RoleSuperAdmin, Portal: true,
	})
	req := httptest.NewRequest(http.MethodGet, "/seller/products/"+id, nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("GET /seller/products/%s = %d, want 200: %s", id, rec.Code, rec.Body.String())
	}
}
