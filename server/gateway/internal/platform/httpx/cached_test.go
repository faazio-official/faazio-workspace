package httpx

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/cache"
)

// disabledCache is the no-Valkey build (VALKEY_URL unset): every call must fall through to load and
// still answer a full, ETagged body — the cache is an accelerator, never a dependency.
func disabledCache(t *testing.T) *cache.Cache {
	t.Helper()
	c, err := cache.Connect(context.Background(), "")
	if err != nil {
		t.Fatalf("cache.Connect(disabled): %v", err)
	}
	if c.Enabled() {
		t.Fatal("cache.Connect(\"\") must build a disabled cache")
	}
	return c
}

func TestServeCachedJSONETag(t *testing.T) {
	c := disabledCache(t)
	key := cache.SellerList("k")
	loads := 0
	load := func(context.Context) (any, error) {
		loads++
		return []map[string]any{{"sellerId": "sel-1"}}, nil
	}

	first := httptest.NewRecorder()
	ServeCachedJSON(first, httptest.NewRequest(http.MethodGet, "/sellers", nil), c, key, time.Second, load)
	if first.Code != http.StatusOK {
		t.Fatalf("first status = %d, want 200", first.Code)
	}
	etag := first.Header().Get("ETag")
	if etag == "" {
		t.Fatal("a cached read must carry an ETag")
	}
	if got := first.Header().Get("Cache-Control"); got != "private, no-cache" {
		t.Fatalf("Cache-Control = %q, want private, no-cache", got)
	}

	// A poll that echoes the validator pays no body: the row is re-read (no Valkey here) but the
	// client receives 0 bytes and skips the payload parse.
	second := httptest.NewRequest(http.MethodGet, "/sellers", nil)
	second.Header.Set("If-None-Match", etag)
	rec := httptest.NewRecorder()
	ServeCachedJSON(rec, second, c, key, time.Second, load)
	if rec.Code != http.StatusNotModified {
		t.Fatalf("conditional status = %d, want 304", rec.Code)
	}
	if rec.Body.Len() != 0 {
		t.Fatalf("304 body = %q, want empty", rec.Body.String())
	}
	if loads != 2 {
		t.Fatalf("loads = %d, want 2 (a disabled cache always loads)", loads)
	}
}

func TestServeCachedJSONFailCode(t *testing.T) {
	c := disabledCache(t)
	load := func(context.Context) (any, error) { return nil, errors.New("db gone") }
	rec := httptest.NewRecorder()
	ServeCachedJSONCode(rec, httptest.NewRequest(http.MethodGet, "/sellers", nil), c,
		cache.SellerList("k"), time.Second, "sellers_unavailable", "sellers unavailable", load)
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
	if body := rec.Body.String(); !contains(body, `"code":"sellers_unavailable"`) {
		t.Fatalf("body = %q, want the endpoint's own code", body)
	}
	if body := rec.Body.String(); contains(body, "db gone") {
		t.Fatalf("body = %q, must never leak the underlying error", body)
	}
}

func TestCachedValueDecodesForPostProcessing(t *testing.T) {
	c := disabledCache(t)
	var got []struct {
		OrderID string `json:"orderId"`
	}
	err := CachedValue(context.Background(), c, cache.SellerOrders("scope", "q"), time.Second,
		func(context.Context) (any, error) {
			return []map[string]string{{"orderId": "ord-1"}}, nil
		}, &got)
	if err != nil {
		t.Fatalf("CachedValue: %v", err)
	}
	if len(got) != 1 || got[0].OrderID != "ord-1" {
		t.Fatalf("decoded = %+v, want one ord-1", got)
	}
}

func contains(haystack, needle string) bool { return strings.Contains(haystack, needle) }
