package legal

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func legalID(prefix string) string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return prefix + hex.EncodeToString(b)
}

func legalRouter(t *testing.T, pool *pgxpool.Pool) http.Handler {
	t.Helper()
	c, err := cache.Connect(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	NewHandler(New(pool), c, nil).Register(r)
	return r
}

// TestLegalDocumentUpdateBumpsVersion covers the Super Admin surface: a document is readable by
// slug and audience, an update rewrites its text and increments the version in place (no create
// and no delete route exists), and an unknown slug answers 404.
func TestLegalDocumentUpdateBumpsVersion(t *testing.T) {
	pool := testenv.Pool(t)
	h := legalRouter(t, pool)
	ctx := context.Background()

	slug := strings.ToUpper(legalID("LEGTEST_"))
	if _, err := pool.Exec(ctx, `
		insert into admins.legal_documents (slug, audience, title, summary, body_md, version)
		values ($1,'SELLER','Test Terms','Summary','# Test', 1)`, slug); err != nil {
		t.Fatalf("seed document: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from admins.legal_documents where slug=$1`, slug) })

	// Public read by slug.
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/public/legal/"+slug, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("public read = %d: %s", rec.Code, rec.Body.String())
	}
	var doc Document
	if err := json.Unmarshal(rec.Body.Bytes(), &doc); err != nil {
		t.Fatalf("decode document: %v", err)
	}
	if doc.Slug != slug || doc.Version != 1 {
		t.Fatalf("public document = %+v, want version 1", doc)
	}

	// The audience filter carries SELLER rows (and the ALL rows) but never a CUSTOMER one.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/public/legal?audience=SELLER", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("public list = %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"slug":"`+slug+`"`) {
		t.Fatalf("audience=SELLER list omitted %s: %s", slug, rec.Body.String())
	}

	// Super Admin update: version increments and updatedBy records the actor.
	body := `{"title":"Test Terms v2","summary":"Updated summary","bodyMd":"# Test\n\nUpdated text."}`
	req := httptest.NewRequest(http.MethodPut, "/admin/legal/"+slug, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Dev-Role", "SUPER_ADMIN")
	req.Header.Set("X-Dev-User", "pu-super-test")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("update = %d: %s", rec.Code, rec.Body.String())
	}
	var updated Document
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode updated: %v", err)
	}
	if updated.Version != 2 || updated.Title != "Test Terms v2" || updated.UpdatedBy != "pu-super-test" {
		t.Fatalf("updated = %+v, want version 2 by pu-super-test", updated)
	}

	// The update is what the public read now serves.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/public/legal/"+slug, nil))
	if !strings.Contains(rec.Body.String(), `"version":2`) {
		t.Fatalf("public read after update = %s", rec.Body.String())
	}

	// A seller cannot update a legal document.
	req = httptest.NewRequest(http.MethodPut, "/admin/legal/"+slug, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Dev-Role", "SELLER")
	req.Header.Set("X-Dev-Seller", "sel-test")
	req.Header.Set("X-Dev-User", "sel-test")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("seller update = %d, want 403", rec.Code)
	}

	// An unknown slug is 404 both ways — there is no create route.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/public/legal/DOES_NOT_EXIST", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("unknown slug read = %d, want 404", rec.Code)
	}
	req = httptest.NewRequest(http.MethodPut, "/admin/legal/DOES_NOT_EXIST", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Dev-Role", "SUPER_ADMIN")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("unknown slug update = %d, want 404", rec.Code)
	}
}
