package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/config"
	"github.com/faazio/server/gateway/internal/platform/geo"
	"github.com/faazio/server/gateway/internal/platform/r2"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func newTestServer(t *testing.T) (http.Handler, *pgxpool.Pool, *cache.Cache) {
	t.Helper()
	pool := testenv.Pool(t)
	c := testenv.Cache(t)
	cfg := config.Config{AllowedOrigins: []string{"http://localhost:3000"}}
	h := authtest.Middleware()(NewRouter(Deps{Config: cfg, Pool: pool, Cache: c}))
	return h, pool, c
}

func do(t *testing.T, h http.Handler, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var rdr *bytes.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		rdr = bytes.NewReader(b)
	} else {
		rdr = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, rdr)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// pickInStockProduct returns a product that is available and toggled In stock.
func pickInStockProduct(t *testing.T, pool *pgxpool.Pool) (productID, storeID string) {
	t.Helper()
	err := pool.QueryRow(context.Background(), `
		select p.id, p.store_id
		  from catalog.products p join inventory.stock st on st.product_id = p.id
		 where p.store_id is not null and st.available and coalesce(p.in_stock, true)
		   and coalesce(st.stock_qty, 0) > 0
		 order by st.stock_qty desc, p.id
		 limit 1`).Scan(&productID, &storeID)
	if err != nil {
		t.Fatalf("no in-stock product with a store: %v", err)
	}
	return productID, storeID
}

// openStoreForWindow makes one seeded shop orderable for the whole test. A seeded store carries the
// 0155 default window (09:00–21:00 IST), so an order placed outside those hours is refused with
// store_closed and the test would fail on the wall clock instead of on the behaviour it pins. The
// original window is put back afterwards, so the shared seeded row is left as it was found.
func openStoreForWindow(t *testing.T, pool *pgxpool.Pool, storeID string) {
	t.Helper()
	ctx := context.Background()
	var open, close string
	if err := pool.QueryRow(ctx, `
		select coalesce(open_time,'09:00'), coalesce(close_time,'21:00')
		  from directory.stores where id = $1`, storeID).Scan(&open, &close); err != nil {
		t.Fatalf("read store window: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(
			context.Background(),
			`update directory.stores set open_time = $2, close_time = $3 where id = $1`, storeID, open, close)
	})
	if _, err := pool.Exec(ctx, `
		update directory.stores
		   set open_time = '00:00', close_time = '23:59', manual_closed = false, rush_until = null
		 where id = $1`, storeID); err != nil {
		t.Fatalf("open store for the order: %v", err)
	}
}

// TestRouterRegistersWithDeps exercises every route registration (chi panics on conflicts) using a
// dependency-free router, so a new/duplicated pattern fails fast without a database.
func TestRouterRegistersWithDeps(t *testing.T) {
	if NewRouter(Deps{Config: config.Config{}}) == nil {
		t.Fatal("nil router")
	}
}

// TestAssetsRedirectWithoutOrigin covers the no-CDN public-media route with media disabled/nil signer:
// the stable /assets/{key} path must 404 rather than mint an unsigned URL.
func TestAssetsRedirectWithoutOrigin(t *testing.T) {
	h := NewRouter(Deps{Config: config.Config{}})
	rec := do(t, h, http.MethodGet, "/assets/media/ab/x.jpg", nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", rec.Code)
	}
}

// TestAssetsRedirectPresigns covers the no-CDN public-media route with a signer: /assets/{key} must 302
// to a short-lived presigned GET on the public bucket so cached JSON can hold a stable URL.
func TestAssetsRedirectPresigns(t *testing.T) {
	signer := r2.New(r2.Config{
		AccountID: "acct123", AccessKeyID: "AKIAEXAMPLE", SecretKey: "secret",
		PublicBase: "https://gateway.faazio.com",
	})
	h := NewRouter(Deps{Config: config.Config{}, Signer: signer})
	rec := do(t, h, http.MethodGet, "/assets/media/ab/x.jpg", nil)
	if rec.Code != http.StatusFound {
		t.Fatalf("status = %d, want 302", rec.Code)
	}
	loc := rec.Header().Get("Location")
	if !strings.HasPrefix(loc, "https://acct123.r2.cloudflarestorage.com/faazio-public/media/ab/x.jpg?") {
		t.Fatalf("Location = %q", loc)
	}
	if !strings.Contains(loc, "X-Amz-Signature=") {
		t.Fatalf("Location not presigned: %q", loc)
	}
}

// TestCORSWildcardReflectsOrigin covers the temporary `ALLOWED_ORIGINS=*` posture: any Origin is
// reflected (not "*") so bearer/credentialed calls behave and Vary stays correct.
func TestCORSWildcardReflectsOrigin(t *testing.T) {
	h := NewRouter(Deps{Config: config.Config{AllowedOrigins: []string{"*"}}})
	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	req.Header.Set("Origin", "https://anything.example")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "https://anything.example" {
		t.Fatalf("Allow-Origin = %q", got)
	}
	if got := rec.Header().Get("Vary"); got != "Origin" {
		t.Fatalf("Vary = %q", got)
	}
}

// TestHealthReportsDependencies covers the deeper /health probe shape used by Render's health-check.
func TestHealthReportsDependencies(t *testing.T) {
	h, _, _ := newTestServer(t)
	rec := do(t, h, http.MethodGet, "/health", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var got struct {
		Status       string                    `json:"status"`
		Dependencies map[string]map[string]any `json:"dependencies"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Status != "ok" {
		t.Fatalf("status = %q", got.Status)
	}
	db, ok := got.Dependencies["db"]
	if !ok || db["ok"] != true {
		t.Fatalf("db dependency = %v", got.Dependencies["db"])
	}
	if _, ok := db["ms"]; !ok {
		t.Fatalf("db dependency missing latency: %v", db)
	}
}

// TestCORSRejectsUnlistedOrigin guards the allow-list path: an origin not configured gets no CORS
// headers (the pre-change behavior must keep working).
func TestCORSRejectsUnlistedOrigin(t *testing.T) {
	h := NewRouter(Deps{Config: config.Config{AllowedOrigins: []string{"https://portal.example"}}})
	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	req.Header.Set("Origin", "https://evil.example")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("Allow-Origin = %q, want empty", got)
	}
}

// TestCORSPublicEndpointsAllowProductionWebOrigins is the regression test for the landing page
// (https://www.faazio.com) failing every /public/* call with "No 'Access-Control-Allow-Origin'
// header": ALLOWED_ORIGINS only carries the portal origin, yet the public web origins must always be
// allowed and every preflight must answer 204 with the reflected origin — including before any
// configured origin is set at all.
func TestCORSPublicEndpointsAllowProductionWebOrigins(t *testing.T) {
	const origin = "https://www.faazio.com"
	h := NewRouter(Deps{Config: config.Config{AllowedOrigins: []string{"https://app.faazio.com"}}})
	publicPaths := []string{
		"/public/geo/states",
		"/public/geo/districts",
		"/public/categories",
		"/public/sellers/contract-tiers",
		"/public/media/kyc",
		"/public/sellers",
		"/media/avif",
	}
	for _, p := range publicPaths {
		req := httptest.NewRequest(http.MethodOptions, p, nil)
		req.Header.Set("Origin", origin)
		req.Header.Set("Access-Control-Request-Method", "GET")
		req.Header.Set("Access-Control-Request-Headers", "content-type")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusNoContent {
			t.Fatalf("OPTIONS %s: status = %d, want 204", p, rec.Code)
		}
		if got := rec.Header().Get("Access-Control-Allow-Origin"); got != origin {
			t.Fatalf("OPTIONS %s: Allow-Origin = %q, want %q", p, got, origin)
		}
		if got := rec.Header().Get("Access-Control-Allow-Methods"); !strings.Contains(got, "PATCH") {
			t.Fatalf("OPTIONS %s: Allow-Methods = %q, want PATCH", p, got)
		}
		if got := strings.ToLower(rec.Header().Get("Access-Control-Allow-Headers")); !strings.Contains(got, "authorization") || !strings.Contains(got, "content-type") {
			t.Fatalf("OPTIONS %s: Allow-Headers = %q", p, got)
		}
	}

	// The header must survive responses produced after route matching too: success, chi's 404 and
	// chi's 405 (a route that exists but does not serve GET).
	for _, tc := range []struct {
		method, path string
		want         int
	}{
		{http.MethodGet, "/health", http.StatusOK},
		{http.MethodGet, "/public/does-not-exist", http.StatusNotFound},
		{http.MethodGet, "/media/avif", http.StatusMethodNotAllowed},
	} {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		req.Header.Set("Origin", origin)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Fatalf("%s %s: status = %d, want %d", tc.method, tc.path, rec.Code, tc.want)
		}
		if got := rec.Header().Get("Access-Control-Allow-Origin"); got != origin {
			t.Fatalf("%s %s: Allow-Origin = %q, want %q", tc.method, tc.path, got, origin)
		}
	}
}

// TestCORSPublicGETAgainstDatabase covers the real GET path (route → handler → Postgres) for the
// endpoints the landing page reads on mount: a 200 that carries Access-Control-Allow-Origin.
func TestCORSPublicGETAgainstDatabase(t *testing.T) {
	const origin = "https://www.faazio.com"
	h, _, _ := newTestServer(t)
	for _, p := range []string{"/public/geo/states", "/public/categories"} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		req.Header.Set("Origin", origin)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s: status = %d body=%s", p, rec.Code, rec.Body.String())
		}
		if got := rec.Header().Get("Access-Control-Allow-Origin"); got != origin {
			t.Fatalf("GET %s: Allow-Origin = %q, want %q", p, got, origin)
		}
	}
}

func TestHealth(t *testing.T) {
	h, _, _ := newTestServer(t)
	rec := do(t, h, http.MethodGet, "/health", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	var got map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got["db"] != true {
		t.Fatalf("db = %v, want true", got["db"])
	}
}

func TestSearchEndpoint(t *testing.T) {
	h, _, _ := newTestServer(t)
	rec := do(t, h, http.MethodGet, "/search?q=coffee", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var hits []map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &hits); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(hits) == 0 {
		t.Fatal("expected coffee hits")
	}
}

type stockResp struct {
	ProductID string `json:"productId"`
	InStock   bool   `json:"inStock"`
	Available bool   `json:"available"`
}

func TestCreateOrderKeepsStockCacheConsistent(t *testing.T) {
	h, pool, c := newTestServer(t)
	ctx := context.Background()
	productID, storeID := pickInStockProduct(t, pool)
	openStoreForWindow(t, pool, storeID)

	key := fmt.Sprintf("e2e-order-%d", time.Now().UnixNano())
	rec := do(t, h, http.MethodPost, "/orders", map[string]any{
		"items":          []map[string]any{{"productId": productID, "qty": 1}},
		"idempotencyKey": key,
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("place order status = %d body=%s", rec.Code, rec.Body.String())
	}
	var order struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &order); err != nil || order.ID == "" {
		t.Fatalf("decode order: %v (%s)", err, rec.Body.String())
	}
	t.Cleanup(func() {
		pool.Exec(ctx, `delete from checkout.order_items where order_id = $1`, order.ID)
		pool.Exec(ctx, `delete from checkout.orders where order_id = $1`, order.ID)
		c.Del(ctx, cache.Stock(productID))
	})

	// Prime the cache, then confirm a fresh order keeps it consistent via the Del.
	rec = do(t, h, http.MethodGet, "/stock/"+productID, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("get stock status = %d", rec.Code)
	}
	var st stockResp
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil {
		t.Fatal(err)
	}
	if !st.InStock || !st.Available {
		t.Fatalf("stock = inStock %v available %v, want true/true", st.InStock, st.Available)
	}
}

func TestCreateOrderOutOfStock(t *testing.T) {
	h, pool, _ := newTestServer(t)
	var productID, storeID string
	err := pool.QueryRow(context.Background(), `
		select p.id, coalesce(p.store_id,'') from catalog.products p
		  join inventory.stock st on st.product_id = p.id
		 where st.available and not coalesce(p.in_stock, true)
		 limit 1`).Scan(&productID, &storeID)
	if err != nil {
		t.Fatalf("no out-of-stock product: %v", err)
	}
	if storeID != "" {
		openStoreForWindow(t, pool, storeID)
	}
	rec := do(t, h, http.MethodPost, "/orders", map[string]any{
		"items": []map[string]any{{"productId": productID, "qty": 1}},
	})
	if rec.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409 (%s)", rec.Code, rec.Body.String())
	}
}

func TestCreateOrderIdempotencyLock(t *testing.T) {
	h, pool, c := newTestServer(t)
	testenv.RequireCache(t, c)
	productID, storeID := pickInStockProduct(t, pool)
	openStoreForWindow(t, pool, storeID)

	ctx := context.Background()
	key := fmt.Sprintf("e2e-lock-%d", time.Now().UnixNano())
	if err := c.AcquireLock(ctx, cache.Idempotency(key), 300*time.Second); err != nil {
		t.Fatalf("pre-acquire lock: %v", err)
	}
	t.Cleanup(func() { c.ReleaseLock(ctx, cache.Idempotency(key)) })

	rec := do(t, h, http.MethodPost, "/orders", map[string]any{
		"items":          []map[string]any{{"productId": productID, "qty": 1}},
		"idempotencyKey": key,
	})
	if rec.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409 for held lock (%s)", rec.Code, rec.Body.String())
	}
}

func TestVendorRatingGate(t *testing.T) {
	h, pool, c := newTestServer(t)
	ctx := context.Background()
	productID, storeID := pickInStockProduct(t, pool)
	openStoreForWindow(t, pool, storeID)

	// Establish purchase proof by ordering the product's store.
	rec := do(t, h, http.MethodPost, "/orders", map[string]any{
		"items":          []map[string]any{{"productId": productID, "qty": 1}},
		"idempotencyKey": fmt.Sprintf("e2e-rate-%d", time.Now().UnixNano()),
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("proof order status = %d (%s)", rec.Code, rec.Body.String())
	}
	var order struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &order)
	t.Cleanup(func() {
		pool.Exec(ctx, `delete from checkout.order_items where order_id = $1`, order.ID)
		pool.Exec(ctx, `delete from checkout.orders where order_id = $1`, order.ID)
		pool.Exec(ctx, `delete from reviews.vendor_reviews where id = $1`, "vr-user-1-"+storeID)
		c.Del(ctx, cache.Stock(productID), cache.VendorReviews(storeID))
	})

	rec = do(t, h, http.MethodPut, "/vendors/"+storeID+"/rating", map[string]any{"rating": 5, "comment": "e2e"})
	if rec.Code != http.StatusOK {
		t.Fatalf("eligible rate status = %d (%s)", rec.Code, rec.Body.String())
	}

	// A vendor the user has never ordered from must be rejected.
	var ineligible string
	err := pool.QueryRow(ctx, `
		select id from directory.stores
		 where id <> all (select unnest(vendor_store_ids) from checkout.orders where user_id = 'user-1')
		 limit 1`).Scan(&ineligible)
	if err == nil {
		rec = do(t, h, http.MethodPut, "/vendors/"+ineligible+"/rating", map[string]any{"rating": 1})
		if rec.Code != http.StatusForbidden {
			t.Fatalf("ineligible rate status = %d, want 403 (%s)", rec.Code, rec.Body.String())
		}
	}

	rec = do(t, h, http.MethodPut, "/vendors/"+storeID+"/rating", map[string]any{"rating": 9})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid rating status = %d, want 400", rec.Code)
	}
}

func TestStoresEndpointPaginates(t *testing.T) {
	h, _, _ := newTestServer(t)
	rec := do(t, h, http.MethodGet, "/stores?limit=5", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	if rec.Header().Get("X-Next-Cursor") == "" {
		t.Fatal("expected X-Next-Cursor")
	}
}

func TestStoreProductsEndpoint(t *testing.T) {
	h, pool, _ := newTestServer(t)
	ctx := context.Background()
	storeID := fmt.Sprintf("st-e2e-%d", time.Now().UnixNano())
	sellerID := fmt.Sprintf("sel-e2e-%d", time.Now().UnixNano())
	if _, err := pool.Exec(ctx, `
		insert into sellers.sellers (seller_id, owner_name, state_code)
		values ($1,'O','KA')`, sellerID); err != nil {
		t.Fatalf("seed seller: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, rating, seller_id, approval_status)
		values ($1,'MART','Store Products E2E', 4.2, $2, 'ACTIVE')`, storeID, sellerID); err != nil {
		t.Fatalf("seed store: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from directory.stores where id=$1`, storeID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id=$1`, sellerID)
	})

	pid := fmt.Sprintf("prod-e2e-%d", time.Now().UnixNano())
	if _, err := pool.Exec(ctx, `
		insert into catalog.products (id, app, category, name, price_paisa, store_id, rating, status)
		values ($1,'MART','Test','E2E Active', 10000, $2, 4.2, 'ACTIVE')`, pid, storeID); err != nil {
		t.Fatalf("seed product: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from catalog.products where id=$1`, pid) })

	rec := do(t, h, http.MethodGet, "/stores/"+storeID+"/products", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var got []map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(got) != 1 || got[0]["id"] != pid {
		t.Fatalf("products = %+v, want the seeded ACTIVE row", got)
	}

	// Unknown store → 200 with an empty list (not a 404), so the drill-in renders "no products".
	rec = do(t, h, http.MethodGet, "/stores/does-not-exist/products", nil)
	if rec.Code != http.StatusOK || rec.Body.String() != "[]\n" {
		t.Fatalf("unknown store = %d %q, want 200 []", rec.Code, rec.Body.String())
	}
}

// TestDistrictWriteAPI proves the SUPER_ADMIN write path end-to-end through the real router: create
// → the geo mirror validates the new code → toggle → delete; a district admin is 403 on every write.
func TestDistrictWriteAPI(t *testing.T) {
	h, pool, _ := newTestServer(t)
	ctx := context.Background()
	code := "TZX"
	_, _ = pool.Exec(ctx, `delete from admins.district_master where district_code = $1`, code)
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from admins.district_master where district_code = $1`, code)
	})

	doAs := func(role, method, path string, body any) *httptest.ResponseRecorder {
		var rdr *bytes.Reader
		if body != nil {
			b, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			rdr = bytes.NewReader(b)
		} else {
			rdr = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, path, rdr)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Dev-Role", role)
		req.Header.Set("X-Dev-District", "TTC")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	// A district admin cannot write the platform master.
	if rec := doAs("DISTRICT_ADMIN", http.MethodPost, "/admin/districts",
		map[string]any{"districtCode": code, "name": "E2E District", "stateCode": "TN"}); rec.Code != http.StatusForbidden {
		t.Fatalf("district admin create = %d, want 403", rec.Code)
	}

	rec := doAs("SUPER_ADMIN", http.MethodPost, "/admin/districts",
		map[string]any{"districtCode": code, "name": "E2E District", "stateCode": "TN"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d body=%s", rec.Code, rec.Body.String())
	}
	// The write reloads the in-process mirror, so the brand-new code is immediately valid.
	if !geo.IsValid(code) {
		t.Fatal("geo mirror was not reloaded after create")
	}

	if rec := doAs("SUPER_ADMIN", http.MethodPost, "/admin/districts",
		map[string]any{"districtCode": code, "name": "Dup", "stateCode": "TN"}); rec.Code != http.StatusConflict {
		t.Fatalf("duplicate create = %d, want 409", rec.Code)
	}

	if rec := doAs("SUPER_ADMIN", http.MethodPatch, "/admin/districts/"+code+"/toggle",
		map[string]any{"isActive": false}); rec.Code != http.StatusOK {
		t.Fatalf("toggle = %d body=%s", rec.Code, rec.Body.String())
	}
	// Deactivated: hidden from the picker read but still a valid code for existing references.
	picker := doAs("SUPER_ADMIN", http.MethodGet, "/geo/districts?state=TN", nil)
	if strings.Contains(picker.Body.String(), code) {
		t.Fatal("a deactivated district must not appear in the picker read")
	}
	if !geo.IsValid(code) {
		t.Fatal("a deactivated district must stay valid for references")
	}

	if rec := doAs("SUPER_ADMIN", http.MethodDelete, "/admin/districts/"+code, nil); rec.Code != http.StatusOK {
		t.Fatalf("delete = %d body=%s", rec.Code, rec.Body.String())
	}
	if geo.IsValid(code) {
		t.Fatal("geo mirror was not reloaded after delete")
	}
}

// TestPublicAssetRedirectNeverCaches pins the /assets/* redirect headers: the Location is a presigned
// URL that dies in five minutes, so an edge-cached 302 would replay a dead signature and every reload
// after the TTL would render a broken image.
func TestPublicAssetRedirectNeverCaches(t *testing.T) {
	signer := r2.New(r2.Config{
		AccountID:    "acct123",
		AccessKeyID:  "AKIAEXAMPLE",
		SecretKey:    "secret",
		PublicBucket: "faazio-public",
		CDNBase:      "https://img.faazio.com",
	})
	r := chi.NewRouter()
	r.Get("/assets/*", publicAssetRedirect(signer))

	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/assets/sdui/image/1-poster.webp", nil))

	if rec.Code != http.StatusFound {
		t.Fatalf("redirect status = %d, want 302 (body=%s)", rec.Code, rec.Body.String())
	}
	if loc := rec.Header().Get("Location"); !strings.Contains(loc, "X-Amz-Signature=") {
		t.Fatalf("Location is not a presigned GET: %q", loc)
	}
	for header, want := range map[string]string{
		"Cache-Control":     "private, no-store, max-age=0",
		"CDN-Cache-Control": "no-store",
	} {
		if got := rec.Header().Get(header); got != want {
			t.Fatalf("%s = %q, want %q", header, got, want)
		}
	}
}
