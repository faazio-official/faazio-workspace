package search

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/go-chi/chi/v5"
)

type fakeReader struct {
	called       bool
	q, app       string
	catID, subID string
}

func (f *fakeReader) ByID(context.Context, string) (contracts.Product, bool, error) {
	return contracts.Product{}, false, nil
}
func (f *fakeReader) ByIDs(context.Context, []string) ([]contracts.Product, error) { return nil, nil }
func (f *fakeReader) Search(_ context.Context, q, app, _ string, _ int) ([]contracts.Product, error) {
	f.called, f.q, f.app = true, q, app
	return []contracts.Product{}, nil
}
func (f *fakeReader) VoiceSearch(_ context.Context, candidates []string, app, _ string, _ int) ([]contracts.Product, error) {
	f.called, f.q, f.app = true, strings.Join(candidates, " "), app
	return []contracts.Product{}, nil
}
func (f *fakeReader) BrowseByCategory(_ context.Context, app, categoryID, subcategoryID, _ string, _ int) ([]contracts.Product, error) {
	f.called, f.app, f.catID, f.subID = true, app, categoryID, subcategoryID
	return []contracts.Product{}, nil
}

func testRouter(t *testing.T, reader Reader) http.Handler {
	t.Helper()
	c, err := cache.Connect(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	r := chi.NewRouter()
	NewHandler(reader, c).Register(r)
	return r
}

func TestEmptyQuerySkipsReader(t *testing.T) {
	reader := &fakeReader{}
	rec := httptest.NewRecorder()
	testRouter(t, reader).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/search", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	if reader.called {
		t.Fatal("empty q must not hit the reader")
	}
	if got := strings.TrimSpace(rec.Body.String()); got != "[]" {
		t.Fatalf("body = %q, want []", got)
	}
}

func TestVoicePassesCandidatesAndApp(t *testing.T) {
	reader := &fakeReader{}
	rec := httptest.NewRecorder()
	target := "/search/voice?" + url.Values{
		"q1":  {"show me dosai"},
		"q2":  {"masala dosa"},
		"app": {"food"},
	}.Encode()
	testRouter(t, reader).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, target, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	if !reader.called {
		t.Fatal("voice search must hit the reader")
	}
	if reader.app != "FOOD" {
		t.Fatalf("app = %q, want FOOD", reader.app)
	}
	if reader.q != "dosa masala dosa" {
		t.Fatalf("candidates = %q, want %q", reader.q, "dosa masala dosa")
	}
}

func TestVoiceEmptyQuerySkipsReader(t *testing.T) {
	reader := &fakeReader{}
	rec := httptest.NewRecorder()
	testRouter(t, reader).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/search/voice", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	if reader.called {
		t.Fatal("empty voice query must not hit the reader")
	}
	if got := strings.TrimSpace(rec.Body.String()); got != "[]" {
		t.Fatalf("body = %q, want []", got)
	}
}

func TestAppWhitelist(t *testing.T) {
	cases := map[string]string{
		"":        "",
		"EVIL":    "",
		"mart":    "MART",
		" PHARMA": "PHARMA",
	}
	for in, want := range cases {
		reader := &fakeReader{}
		rec := httptest.NewRecorder()
		target := "/search?" + url.Values{"q": {"coffee"}, "app": {in}}.Encode()
		testRouter(t, reader).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, target, nil))
		if reader.app != want {
			t.Fatalf("app=%q normalized to %q, want %q", in, reader.app, want)
		}
	}
}

// The Mart home grid drills in by id, not by keyword: category_id/subcategory_id must reach the
// id-based read with no `q=` at all (the blank-grid regression was a 401 + keyword-only read).
func TestCategoryDrillInBrowsesById(t *testing.T) {
	cases := []struct {
		query    string
		cat, sub string
	}{
		{"category_id=cat_v3_supermarket&app=mart", "cat_v3_supermarket", ""},
		{"subcategory_id=sub_v3_dairy&app=MART", "", "sub_v3_dairy"},
	}
	for _, tc := range cases {
		reader := &fakeReader{}
		rec := httptest.NewRecorder()
		testRouter(t, reader).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/search?"+tc.query, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: status = %d", tc.query, rec.Code)
		}
		if !reader.called {
			t.Fatalf("%s: id drill-in must hit BrowseByCategory", tc.query)
		}
		if reader.catID != tc.cat || reader.subID != tc.sub {
			t.Fatalf("%s: ids = (%q,%q), want (%q,%q)", tc.query, reader.catID, reader.subID, tc.cat, tc.sub)
		}
	}
}

func TestCategoryAndSubcategoryTogetherRejected(t *testing.T) {
	reader := &fakeReader{}
	rec := httptest.NewRecorder()
	testRouter(t, reader).ServeHTTP(rec, httptest.NewRequest(http.MethodGet,
		"/search?category_id=cat_v3_supermarket&subcategory_id=sub_v3_dairy", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
	if reader.called {
		t.Fatal("a rejected id pair must not hit the reader")
	}
}
