package sdui

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/edgecache"
	"github.com/faazio/server/gateway/internal/platform/locale"
	"github.com/faazio/server/gateway/internal/platform/r2"
	"github.com/faazio/server/gateway/internal/platform/storehours"
	"github.com/go-chi/chi/v5"
)

// TestUploadPosterContract pins POST /admin/sdui/media end to end: the cropper's raw bytes and their
// Content-Type reach object storage unchanged, the response carries the immutable URL and key, and
// every rejection states the reason the Studio surfaces in its toast (never a silent no-op).
func TestUploadPosterContract(t *testing.T) {
	type put struct {
		path string
		ct   string
		body []byte
	}
	var (
		mu   sync.Mutex
		puts []put
	)
	storage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Errorf("reading the stored poster body: %v", err)
		}
		mu.Lock()
		puts = append(puts, put{path: r.URL.Path, ct: r.Header.Get("Content-Type"), body: body})
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer storage.Close()

	signer := r2.New(r2.Config{
		AccountID:   "test-account",
		AccessKeyID: "test-key",
		SecretKey:   "test-secret",
		Endpoint:    storage.URL,
		PublicBase:  storage.URL,
	})
	if signer == nil || !signer.Enabled() {
		t.Fatal("test signer is disabled")
	}
	handler := NewControlHandler(nil, nil, signer, nil, ControlOptions{})
	router := chi.NewRouter()
	router.Use(authtest.Middleware())
	handler.Register(router)

	upload := func(ct string, body []byte) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/admin/sdui/media", bytes.NewReader(body))
		req.Header.Set("X-Dev-Role", auth.RoleSuperAdmin)
		if ct != "" {
			req.Header.Set("Content-Type", ct)
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}

	poster := []byte("RIFF\x24\x00\x00\x00WEBPVP8 ")
	rec := upload("image/webp", poster)
	if rec.Code != http.StatusOK {
		t.Fatalf("valid poster: got %d, body %s", rec.Code, rec.Body.String())
	}
	var out struct {
		URL string `json:"url"`
		Key string `json:"key"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decoding upload response: %v", err)
	}
	if !strings.HasSuffix(out.Key, ".webp") {
		t.Fatalf("key %q does not carry the webp extension", out.Key)
	}
	if !strings.Contains(out.URL, out.Key) {
		t.Fatalf("url %q does not address key %q", out.URL, out.Key)
	}
	mu.Lock()
	stored := append([]put(nil), puts...)
	mu.Unlock()
	if len(stored) != 1 {
		t.Fatalf("storage received %d writes, want 1", len(stored))
	}
	if stored[0].ct != "image/webp" {
		t.Fatalf("stored content type %q, want image/webp", stored[0].ct)
	}
	if !bytes.Equal(stored[0].body, poster) {
		t.Fatalf("stored %d bytes, want %d unchanged bytes", len(stored[0].body), len(poster))
	}
	if !strings.Contains(stored[0].path, out.Key) {
		t.Fatalf("stored path %q does not address key %q", stored[0].path, out.Key)
	}

	for _, tc := range []struct {
		name string
		ct   string
		body []byte
		code int
		want string
	}{
		{"gif is rejected", "image/gif", poster, http.StatusBadRequest, "poster must be a WebP, JPEG or PNG image"},
		{"missing content type is rejected", "", poster, http.StatusBadRequest, "poster must be a WebP, JPEG or PNG image"},
		{"empty body is rejected", "image/png", nil, http.StatusBadRequest, "poster is empty"},
		{"oversize is rejected", "image/png", bytes.Repeat([]byte("a"), maxPosterBytes+1), http.StatusRequestEntityTooLarge, "poster exceeds 8 MiB"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := upload(tc.ct, tc.body)
			if rec.Code != tc.code {
				t.Fatalf("got %d, want %d (body %s)", rec.Code, tc.code, rec.Body.String())
			}
			var body struct {
				Error string `json:"error"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatalf("decoding error response: %v", err)
			}
			if body.Error != tc.want {
				t.Fatalf("error %q, want %q", body.Error, tc.want)
			}
		})
	}

	t.Run("media disabled without a signer", func(t *testing.T) {
		disabled := chi.NewRouter()
		disabled.Use(authtest.Middleware())
		NewControlHandler(nil, nil, nil, nil, ControlOptions{}).Register(disabled)
		req := httptest.NewRequest(http.MethodPost, "/admin/sdui/media", bytes.NewReader(poster))
		req.Header.Set("X-Dev-Role", auth.RoleSuperAdmin)
		req.Header.Set("Content-Type", "image/webp")
		rec := httptest.NewRecorder()
		disabled.ServeHTTP(rec, req)
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("got %d, want 503", rec.Code)
		}
	})
}

func newAdminRouter(t *testing.T, layouts *fakeLayouts) http.Handler {
	t.Helper()
	c, err := cache.Connect(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	svc := NewService(layouts, fakeProducts{}, fakeStores{}, c)
	NewHandler(svc, nil).Register(r)
	return r
}

func newFeedRouter(t *testing.T, layouts *fakeLayouts, products fakeProducts, stores fakeStores) http.Handler {
	t.Helper()
	c, err := cache.Connect(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	svc := NewService(layouts, products, stores, c)
	NewHandler(svc, nil).Register(r)
	return r
}

// TestPublishValidatesSections keeps the section bounds on the single publish path: a document the
// Studio sends is rejected whole (422) when one section is malformed, so a half-written screen can
// never become live.
func TestPublishValidatesSections(t *testing.T) {
	longRef := strings.Repeat("x", 65)
	cases := []struct {
		name string
		body string
		want int
	}{
		{"missing id", `{"sections":[{"title":"x","productIds":[]}]}`, http.StatusUnprocessableEntity},
		{"overlong product id", `{"sections":[{"id":"deals","title":"Deals","accent":"#111","productIds":["` + longRef + `"]}]}`, http.StatusUnprocessableEntity},
		{"valid publishes", `{"sections":[{"id":"deals","title":"Deals","accent":"#111827","productIds":["md-1"]}]}`, http.StatusCreated},
		{"valid banners publish", `{"sections":[{"id":"martHero","title":"Highlights","accent":"#F25C3D","productIds":[],"banners":[{"id":"hb-1","title":"Big Savings","subtitle":"UP TO 50% OFF","accent":"#FFF8D6","imageUrl":"https://img.example/hb1.jpg"}]}]}`, http.StatusCreated},
		{"overlong banner image url", `{"sections":[{"id":"martHero","title":"Highlights","accent":"#F25C3D","productIds":[],"banners":[{"id":"hb-1","title":"Big Savings","imageUrl":"` + strings.Repeat("x", 513) + `"}]}]}`, http.StatusUnprocessableEntity},
		{"valid campaigns publish", `{"sections":[{"id":"hotBrandDeals","title":"Deals of the day","accent":"#1162D3","productIds":[],"campaigns":[{"id":"camp-a","storeId":"store-m1","productIds":["fm-m1"],"carousel":1}]}]}`, http.StatusCreated},
		{"campaign bad carousel", `{"sections":[{"id":"hotBrandDeals","title":"Deals","accent":"#1162D3","productIds":[],"campaigns":[{"id":"camp-a","storeId":"store-m1","productIds":["fm-m1"],"carousel":3}]}]}`, http.StatusUnprocessableEntity},
		{"campaign missing store", `{"sections":[{"id":"hotBrandDeals","title":"Deals","accent":"#1162D3","productIds":[],"campaigns":[{"id":"camp-a","productIds":["fm-m1"],"carousel":1}]}]}`, http.StatusUnprocessableEntity},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := &fakeControlStore{}
			body := `{"vertical":"home","screen":"home","district_id":"","note":"sections","payload":` +
				withHeaderTheme(tc.body) + `}`
			rec := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodPost, "/admin/sdui/layouts/publish", strings.NewReader(body))
			req.Header.Set("X-Dev-Role", auth.RoleSuperAdmin)
			newControlRouter(store).ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Fatalf("status = %d, want %d (body %s)", rec.Code, tc.want, rec.Body.String())
			}
			if got := len(store.published); tc.want == http.StatusCreated && got != 1 {
				t.Fatalf("valid publish did not reach the writer: %d", got)
			} else if tc.want != http.StatusCreated && got != 0 {
				t.Fatalf("rejected publish reached the writer: %d", got)
			}
		})
	}
}

// withHeaderTheme folds a sections-only body into a complete layout document, so each case varies
// only what it is about.
func withHeaderTheme(sections string) string {
	var doc map[string]any
	if err := json.Unmarshal([]byte(sections), &doc); err != nil {
		panic(err)
	}
	doc["schema_version"] = SchemaVersion
	doc["header_theme"] = map[string]any{
		"background_hex":    "#0B5FFF",
		"search_bar_bg_hex": "#0B5FFF",
		"status_bar_style":  "light",
	}
	doc["widgets"] = []any{}
	out, err := json.Marshal(doc)
	if err != nil {
		panic(err)
	}
	return string(out)
}

// TestMartServesItsOwnDocument pins the surface split: each vertical feed serves the sections stored
// in its own document, and a section another surface owns never leaks into it.
func TestMartServesOnlyMartSections(t *testing.T) {
	layouts := &fakeLayouts{version: 2, byVertical: map[string][]contracts.SduiSection{
		verticalMart: {
			{ID: "martHero", Title: "Highlights"},
			{ID: "martDeals", Title: "Deals", ProductIDs: []string{"md-1"}},
		},
		verticalHome: {
			{ID: "adBanner", Title: "Offers"},
			{ID: "martDeals", Title: "Deals", ProductIDs: []string{"md-1"}},
		},
	}}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/sdui/mart", nil)
	newAdminRouter(t, layouts).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body %s)", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("ETag"); got != `"mart-v2"` {
		t.Fatalf("etag = %q, want \"mart-v2\"", got)
	}
	var out []contracts.SduiSection
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out) != 2 || out[0].ID != "martHero" || out[1].ID != "martDeals" {
		t.Fatalf("sections = %+v, want the Mart document only", out)
	}
}

func TestFoodServesOnlyFoodSections(t *testing.T) {
	layouts := &fakeLayouts{version: 5, byVertical: map[string][]contracts.SduiSection{
		verticalFood: {
			{ID: "foodHero", Title: "Highlights"},
			{ID: "foodSpecials", Title: "Specials", ProductIDs: []string{"sp-1"}},
			{ID: "mostRatedVenues", Title: "Top Rated", StoreIDs: []string{"tr-1"}},
		},
		verticalHome: {
			{ID: "adBanner", Title: "Offers"},
			{ID: "foodSpecials", Title: "Specials", ProductIDs: []string{"sp-1"}},
		},
	}}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/sdui/food", nil)
	newAdminRouter(t, layouts).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body %s)", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("ETag"); got != `"food-v5"` {
		t.Fatalf("etag = %q, want \"food-v5\"", got)
	}
	var out []contracts.SduiSection
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out) != 3 || out[0].ID != "foodHero" || out[1].ID != "foodSpecials" || out[2].ID != "mostRatedVenues" {
		t.Fatalf("sections = %+v, want the Food document only", out)
	}
}

func TestPharmaServesOnlyPharmaSections(t *testing.T) {
	layouts := &fakeLayouts{version: 7, byVertical: map[string][]contracts.SduiSection{
		verticalPharma: {
			{ID: "pharmaHero", Title: "Highlights", Banners: []contracts.SduiBanner{{ID: "phb-1", Title: "Health Essentials"}}},
			{ID: "pharmaPopular", Title: "Popular Medicines", ProductIDs: []string{"ph-t1"}},
			{ID: "pharmaEssentials", Title: "Health Essentials", ProductIDs: []string{"ph-om1"}},
		},
		verticalHome: {
			{ID: "adBanner", Title: "Offers"},
			{ID: "pharmaPopular", Title: "Popular Medicines", ProductIDs: []string{"ph-t1"}},
		},
	}}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/sdui/pharma", nil)
	newFeedRouter(t, layouts, fakeProducts{}, fakeStores{}).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body %s)", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("ETag"); got != `"pharma-v7"` {
		t.Fatalf("etag = %q, want \"pharma-v7\"", got)
	}
	var out []contracts.SduiSection
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out) != 3 || out[0].ID != "pharmaHero" || out[1].ID != "pharmaPopular" || out[2].ID != "pharmaEssentials" {
		t.Fatalf("sections = %+v, want the Pharma document only", out)
	}
}

// TestHomeFeedWithholdsVerticalOwnedSections keeps the safety net on the Home feed: a Home document
// that still carries a Mart/Food/Pharma rail (a legacy document) must not paint it on Main Home.
func TestHomeFeedWithholdsVerticalOwnedSections(t *testing.T) {
	layouts := &fakeLayouts{version: 3, sections: []contracts.SduiSection{
		{ID: "adBanner", Title: "Offers"},
		{ID: "martDeals", Title: "Deals", ProductIDs: []string{"md-1"}},
		{ID: "studioRail", Title: "Fresh picks", Kind: "productRail"},
	}}
	rec := httptest.NewRecorder()
	newAdminRouter(t, layouts).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/sdui/home", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body %s)", rec.Code, rec.Body.String())
	}
	var out []contracts.SduiSection
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out) != 2 || out[0].ID != "adBanner" || out[1].ID != "studioRail" {
		t.Fatalf("sections = %+v, want [adBanner studioRail]", out)
	}
}

func TestResetRequiresSuperAdmin(t *testing.T) {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/admin/sdui/layouts/reset",
		strings.NewReader(`{"vertical":"home","screen":"home"}`))
	req.Header.Set("X-Dev-Role", auth.RoleSeller)
	newControlRouter(&fakeControlStore{}).ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", rec.Code)
	}
}

func TestPublishRequiresSuperAdmin(t *testing.T) {
	store := &fakeControlStore{}
	body := `{"vertical":"home","screen":"home","payload":{"schema_version":"` + SchemaVersion +
		`","header_theme":{"background_hex":"#0B5FFF"},"widgets":[],"sections":[]}}`
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/admin/sdui/layouts/publish", strings.NewReader(body))
	req.Header.Set("X-Dev-Role", auth.RoleSeller)
	newControlRouter(store).ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403 (body %s)", rec.Code, rec.Body.String())
	}
	if store.published != nil {
		t.Fatal("a forbidden publish reached the store")
	}
}

func TestCampaignsEndpointServesCompiledList(t *testing.T) {
	layouts := &fakeLayouts{version: 4, sections: []contracts.SduiSection{
		{ID: "hotBrandDeals", Title: "Deals of the day", Campaigns: []contracts.SduiCampaign{
			{ID: "camp-a", StoreID: "store-m1", ProductIDs: []string{"fm-m1"}, Carousel: 1},
		}},
	}}
	products := fakeProducts{byID: map[string]contracts.Product{"fm-m1": {ID: "fm-m1", Name: "Phone", Price: 89999}}}
	stores := fakeStores{byID: map[string]contracts.Store{"store-m1": {ID: "store-m1", Name: "Darling Mobiles"}}}
	r := newFeedRouter(t, layouts, products, stores)

	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/home/campaigns", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("list status = %d, want 200 (body %s)", rec.Code, rec.Body.String())
	}
	var list []contracts.CampaignView
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].ID != "camp-a" || list[0].Store == nil || len(list[0].Products) != 1 {
		t.Fatalf("campaigns = %+v", list)
	}

	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/home/campaigns/camp-a", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("single status = %d, want 200 (body %s)", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("ETag"); got != `"home-campaign-v4"` {
		t.Fatalf("etag = %q, want \"home-campaign-v4\"", got)
	}

	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/home/campaigns/unknown", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("unknown status = %d, want 404", rec.Code)
	}
}

// Regression: the legacy /sdui/{home,mart,food,pharma} feeds embed live product rows (price, stock,
// hasVariants), so their Cloudflare copy must never outlive the origin's Valkey entry. A two-hour
// edge copy compiled before a variant backfill made a product lose its "Add ⌃" caret on the rail
// while "View all" (live /products/batch) still had it.
func TestFeedEdgeCacheBoundedToOriginTTL(t *testing.T) {
	layouts := &fakeLayouts{version: 3, sections: []contracts.SduiSection{
		{ID: "martEssentials", Title: "Daily Essentials", ProductIDs: []string{"gr-p3"}},
		// The Home feed stays home-owned (mart rails are withheld), so it needs its own live row for
		// the hasVariants assertion below.
		{ID: "dealsOfDay", Title: "Deals of the day", ProductIDs: []string{"gr-p3"}},
	}}
	products := fakeProducts{
		byID: map[string]contracts.Product{
			"gr-p3": {ID: "gr-p3", Name: "Fresh Farm Whole Milk", Price: 65, HasVariants: true},
		},
		// martEssentials now auto-fills from the district's newest approved rows instead of its
		// seeded pin, so the live row the assertion looks for comes from the feeder pool.
		newest: []contracts.Product{{ID: "gr-p3", Name: "Fresh Farm Whole Milk", Price: 65, HasVariants: true}},
	}
	r := newFeedRouter(t, layouts, products, fakeStores{})
	for _, path := range []string{"/sdui/home", "/sdui/mart"} {
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d, want 200 (body %s)", path, rec.Code, rec.Body.String())
		}
		if got := rec.Header().Get("Cache-Control"); got != "no-cache" {
			t.Fatalf("%s device Cache-Control = %q, want \"no-cache\"", path, got)
		}
		edge := rec.Header().Get("Cloudflare-CDN-Cache-Control")
		for _, want := range []string{
			"public",
			fmt.Sprintf("max-age=%d", int(cache.TTLSdui.Seconds())),
			"stale-while-revalidate=60",
			fmt.Sprintf("stale-if-error=%d", edgecache.StaleIfErrorSeconds),
		} {
			if !strings.Contains(edge, want) {
				t.Fatalf("%s edge directive %q missing from %q", path, want, edge)
			}
		}
		if !strings.Contains(rec.Body.String(), `"hasVariants":true`) {
			t.Fatalf("%s body lost hasVariants: %s", path, rec.Body.String())
		}
	}
}

func TestFeedRewritesLegacyBannerAssetsOnRead(t *testing.T) {
	signer := r2.New(r2.Config{
		AccountID:     "acct123",
		AccessKeyID:   "AKIAEXAMPLE",
		SecretKey:     "secret",
		PublicBucket:  "faazio-public",
		PrivateBucket: "faazio-private",
		CDNBase:       "https://img.faazio.com/",
	})
	sections := []contracts.HomeSection{{
		SduiSection: contracts.SduiSection{ID: "heroCarousel", Banners: []contracts.SduiBanner{
			{ID: "legacy", ImageURL: "https://api.faazio.com/assets/sdui/image/a-poster.webp"},
			{ID: "canonical", ImageURL: "https://img.faazio.com/sdui/image/b-poster.webp"},
			{ID: "external", ImageURL: "https://images.example.com/c.webp"},
		}},
	},
	}

	got := (&Handler{signer: signer}).cdnSections(sections)
	if got[0].Banners[0].ImageURL != "https://img.faazio.com/sdui/image/a-poster.webp" {
		t.Fatalf("legacy banner not rewritten: %q", got[0].Banners[0].ImageURL)
	}
	if got[0].Banners[1].ImageURL != "https://img.faazio.com/sdui/image/b-poster.webp" {
		t.Fatalf("canonical banner changed: %q", got[0].Banners[1].ImageURL)
	}
	if got[0].Banners[2].ImageURL != "https://images.example.com/c.webp" {
		t.Fatalf("external banner changed: %q", got[0].Banners[2].ImageURL)
	}

	// A gateway running without R2 credentials keeps the stored value untouched.
	raw := []contracts.HomeSection{{SduiSection: contracts.SduiSection{
		Banners: []contracts.SduiBanner{{ImageURL: "/assets/sdui/image/a-poster.webp"}},
	}}}
	if got := (&Handler{}).cdnSections(raw); got[0].Banners[0].ImageURL != "/assets/sdui/image/a-poster.webp" {
		t.Fatalf("nil signer rewrote the stored value: %q", got[0].Banners[0].ImageURL)
	}
}

const seedLayoutJSON = `{
  "schema_version": "1.2",
  "header_theme": {
    "background_hex": "#2B0909",
    "search_bar_bg_hex": "#421414",
    "status_bar_style": "light"
  },
  "widgets": [
    {
      "widget_id": "hero_rush_091",
      "type": "HERO_PROMO_BANNER",
      "slot": "hero_banner",
      "priority": 1,
      "copy": {"eyebrow": "ROYAL FEAST", "headline": "Flat 40% OFF", "accent_headline": "40%", "code_label": "CODE:", "code": "FESTIVE40", "cta": "Order Now"},
      "schedule": {"starts_at_utc": "2026-11-28T10:40:00Z", "expires_at_utc": "2026-11-28T10:50:00Z", "on_expire_action": "SWAP_TO_FALLBACK", "fallback_widget_id": "hero_default_001"},
      "action": {"type": "DEEP_LINK", "route": "faazio://food/offers/FESTIVE40", "auto_apply_coupon": "FESTIVE40"}
    },
    {
      "widget_id": "hero_default_001",
      "type": "HERO_PROMO_BANNER",
      "slot": "hero_banner",
      "priority": 2,
      "copy": {"eyebrow": "FAAZIO DELIVERS", "headline": "Hot meals, 30 minutes", "cta": "Browse restaurants"},
      "action": {"type": "NONE"}
    }
  ]
}`

func TestDecodePayloadAcceptsSeedLayout(t *testing.T) {
	p, verr := DecodePayload([]byte(seedLayoutJSON))
	if verr != nil {
		t.Fatalf("seed layout rejected: %v", verr.Errors)
	}
	if p.SchemaVersion != SchemaVersion || len(p.Widgets) != 2 {
		t.Fatalf("unexpected payload %+v", p)
	}
	if p.Widgets[0].Schedule == nil || p.Widgets[0].Schedule.FallbackWidgetID != "hero_default_001" {
		t.Fatalf("schedule lost in decode: %+v", p.Widgets[0])
	}
}

func TestWidgetSectionKnobsRoundTrip(t *testing.T) {
	raw := `{"schema_version":"1.2","header_theme":{"background_hex":"#0B5FFF","search_bar_bg_hex":"#0B5FFF","status_bar_style":"light"},
	 "widgets":[{"widget_id":"hero_knobs_001","type":"HERO_PROMO_BANNER","slot":"hero_banner","priority":1,
	  "copy":{"headline":"Knobs"},
	  "activeWindows":[{"start":"09:00","end":"22:00"}],"maxDistanceKm":12.5,
	  "inlineAds":false}]}`
	p, verr := DecodePayload([]byte(raw))
	if verr != nil {
		t.Fatalf("payload rejected: %v", verr.Errors)
	}
	w := p.Widgets[0]
	if len(w.ActiveWindows) != 1 || w.ActiveWindows[0].Start != "09:00" ||
		w.MaxDistanceKm != 12.5 || w.InlineAds == nil || *w.InlineAds {
		t.Fatalf("section knobs lost in decode: %+v", w)
	}
	out, err := json.Marshal(w)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"activeWindows"`, `"maxDistanceKm"`, `"inlineAds"`} {
		if !strings.Contains(string(out), key) {
			t.Fatalf("%s dropped on the way out: %s", key, out)
		}
	}
}

func TestDecodePayloadRejectsMalformedLayouts(t *testing.T) {
	base := func(mutate func(map[string]any)) string {
		var m map[string]any
		if err := json.Unmarshal([]byte(seedLayoutJSON), &m); err != nil {
			t.Fatal(err)
		}
		mutate(m)
		b, err := json.Marshal(m)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	widget := func(m map[string]any) map[string]any {
		return m["widgets"].([]any)[0].(map[string]any)
	}

	cases := []struct {
		name string
		raw  string
		path string
	}{
		{"wrong schema version", base(func(m map[string]any) { m["schema_version"] = "1.1" }), "schema_version"},
		{"bad header hex", base(func(m map[string]any) {
			m["header_theme"].(map[string]any)["background_hex"] = "maroon"
		}), "header_theme.background_hex"},
		{"unknown widget type", base(func(m map[string]any) { widget(m)["type"] = "CAROUSEL_X" }), "widgets[0].type"},
		{"duplicate priority", base(func(m map[string]any) {
			m["widgets"].([]any)[1].(map[string]any)["priority"] = float64(1)
		}), "widgets[1].priority"},
		{"missing fallback widget", base(func(m map[string]any) {
			widget(m)["schedule"].(map[string]any)["fallback_widget_id"] = "nope_001"
		}), "widgets[0].schedule.fallback_widget_id"},
		{"expiry before start", base(func(m map[string]any) {
			widget(m)["schedule"].(map[string]any)["expires_at_utc"] = "2026-11-28T10:39:00Z"
		}), "widgets[0].schedule.expires_at_utc"},
		{"unknown root field", base(func(m map[string]any) { m["surprise"] = true }), "$"},
		{"maxDistanceKm out of range", base(func(m map[string]any) { widget(m)["maxDistanceKm"] = float64(250) }), "widgets[0].maxDistanceKm"},
		{"bad active window", base(func(m map[string]any) {
			widget(m)["activeWindows"] = []any{map[string]any{"start": "25:00", "end": "22:00"}}
		}), "widgets[0].activeWindows"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, verr := DecodePayload([]byte(tc.raw))
			if verr == nil {
				t.Fatal("payload was accepted")
			}
			for _, fe := range verr.Errors {
				if fe.Path == tc.path {
					return
				}
			}
			t.Fatalf("want an error at %s, got %+v", tc.path, verr.Errors)
		})
	}

	if _, verr := DecodePayload([]byte(`{"schema_version":`)); verr == nil || verr.Errors[0].Path != "$" {
		t.Fatalf("syntax error should be reported at $: %+v", verr)
	}
}

// fakeControlStore implements ControlStore without a database.
type fakeControlStore struct {
	live      LiveLayout
	epoch     int64
	missing   bool
	published []PublishInput
	rollback  string
	versions  []VersionRow
	districts []District
}

func (f *fakeControlStore) Resolve(context.Context, string, string, string) (LiveLayout, error) {
	if f.live.VersionID == "" {
		return LiveLayout{}, ErrVersionNotFound
	}
	return f.live, nil
}

func (f *fakeControlStore) Epoch(context.Context, string, string, string) (int64, error) {
	if f.missing {
		return 0, ErrVersionNotFound
	}
	return f.epoch, nil
}

func (f *fakeControlStore) Pointers(context.Context, string, string) ([]PointerRow, error) {
	return nil, nil
}

func (f *fakeControlStore) Versions(context.Context, string, string, string, int) ([]VersionRow, error) {
	return f.versions, nil
}

func (f *fakeControlStore) Publish(_ context.Context, in PublishInput) (VersionRow, error) {
	f.published = append(f.published, in)
	payload, err := json.Marshal(in.Payload)
	if err != nil {
		return VersionRow{}, err
	}
	// The live pointer moves to this version, exactly as the store transaction does, so a read-back
	// through Resolve answers the document that was just published.
	f.live = LiveLayout{
		VersionID:   "v-new",
		VersionNum:  len(f.published),
		Epoch:       f.epoch + 1,
		DistrictID:  in.DistrictID,
		DistrictSet: in.DistrictID != "",
		Payload:     payload,
		PublishedAt: time.Now().UTC(),
	}
	return VersionRow{
		ID: "v-new", Vertical: in.Vertical, Screen: in.Screen, DistrictID: in.DistrictID,
		VersionNum: f.live.VersionNum, SchemaVersion: in.Payload.SchemaVersion, IsLive: true,
	}, nil
}

func (f *fakeControlStore) Rollback(_ context.Context, _, _, _, versionID, _ string) (PointerRow, error) {
	if versionID != "v-1" {
		return PointerRow{}, ErrVersionNotFound
	}
	f.rollback = versionID
	return PointerRow{VersionID: versionID, Epoch: 4}, nil
}

func (f *fakeControlStore) Districts(context.Context) ([]District, error) { return f.districts, nil }

func newControlRouter(store ControlStore) http.Handler {
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	NewControlHandler(store, nil, nil, nil, ControlOptions{}).Register(r)
	return r
}

func TestControlPublicLayoutServesCompiledPayload(t *testing.T) {
	store := &fakeControlStore{live: LiveLayout{
		VersionID: "v-1", VersionNum: 3, Epoch: 2, DistrictID: "",
		Payload: json.RawMessage(seedLayoutJSON),
	}}
	rec := httptest.NewRecorder()
	newControlRouter(store).ServeHTTP(rec,
		httptest.NewRequest(http.MethodGet, "/sdui/layout?vertical=food&screen=home&district_id=CHN", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", rec.Code, rec.Body.String())
	}
	var got LayoutResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.SchemaVersion != "1.2" || got.HeaderTheme.BackgroundHex != "#2B0909" || len(got.Widgets) != 2 {
		t.Fatalf("payload did not round-trip: %+v", got)
	}
	if got.ServerTimestampUTC == "" || got.TTLSeconds != LayoutTTLSeconds || got.VersionNum != 3 || got.SduiEpoch != 2 {
		t.Fatalf("envelope incomplete: %+v", got)
	}
}

func TestControlPublicLayoutUnknownScopeIs404(t *testing.T) {
	rec := httptest.NewRecorder()
	newControlRouter(&fakeControlStore{}).ServeHTTP(rec,
		httptest.NewRequest(http.MethodGet, "/sdui/layout?vertical=food", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", rec.Code)
	}
	rec = httptest.NewRecorder()
	newControlRouter(&fakeControlStore{}).ServeHTTP(rec,
		httptest.NewRequest(http.MethodGet, "/sdui/layout?vertical=food&district_id=bad!", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid district status = %d, want 400", rec.Code)
	}
}

func TestControlPublishValidatesThenStores(t *testing.T) {
	store := &fakeControlStore{}
	bad := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/admin/sdui/layouts/publish",
		strings.NewReader(`{"vertical":"food","payload":{"schema_version":"1.0"}}`))
	req.Header.Set("X-Dev-Role", auth.RoleSuperAdmin)
	newControlRouter(store).ServeHTTP(bad, req)
	if bad.Code != http.StatusUnprocessableEntity {
		t.Fatalf("invalid publish status = %d, want 422 (%s)", bad.Code, bad.Body.String())
	}
	if len(store.published) != 0 {
		t.Fatal("invalid payload reached the store")
	}

	body := `{"vertical":"food","screen":"home","district_id":"","note":"festive","payload":` + seedLayoutJSON + `}`
	ok := httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/admin/sdui/layouts/publish", strings.NewReader(body))
	req.Header.Set("X-Dev-Role", auth.RoleSuperAdmin)
	newControlRouter(store).ServeHTTP(ok, req)
	if ok.Code != http.StatusCreated {
		t.Fatalf("valid publish status = %d (%s)", ok.Code, ok.Body.String())
	}
	if len(store.published) != 1 || store.published[0].Note != "festive" {
		t.Fatalf("publish did not reach the store: %+v", store.published)
	}
}

func TestControlRollbackRejectsForeignVersion(t *testing.T) {
	store := &fakeControlStore{}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/admin/sdui/layouts/rollback",
		strings.NewReader(`{"vertical":"food","version_id":"v-999"}`))
	req.Header.Set("X-Dev-Role", auth.RoleSuperAdmin)
	newControlRouter(store).ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", rec.Code)
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/admin/sdui/layouts/rollback",
		strings.NewReader(`{"vertical":"food","version_id":"v-1"}`))
	req.Header.Set("X-Dev-Role", auth.RoleSuperAdmin)
	newControlRouter(store).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || store.rollback != "v-1" {
		t.Fatalf("rollback status = %d (%s)", rec.Code, rec.Body.String())
	}
}

// seededControlStore is a published layout for the header/edge tests below.
func seededControlStore() *fakeControlStore {
	return &fakeControlStore{live: LiveLayout{
		VersionID: "v-1", VersionNum: 3, Epoch: 2,
		Payload: json.RawMessage(seedLayoutJSON),
	}}
}

// Regression: GET /sdui/layout must be answerable by the Cloudflare edge without waking the gateway,
// while the device keeps revalidating on every poll. Before this the response carried only
// `Cache-Control: no-cache`, which Cloudflare reads as "store, but revalidate on every request" — so
// the documented edge hold never happened and every 30 s poll from every app cost a Valkey +
// Postgres round trip.
func TestControlPublicLayoutIsEdgeCacheable(t *testing.T) {
	rec := httptest.NewRecorder()
	newControlRouter(seededControlStore()).ServeHTTP(rec,
		httptest.NewRequest(http.MethodGet, "/sdui/layout?vertical=food&screen=home&district_id=CHN", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-cache" {
		t.Fatalf("device Cache-Control = %q, want %q", got, "no-cache")
	}
	edge := rec.Header().Get("Cloudflare-CDN-Cache-Control")
	for _, want := range []string{
		"public",
		fmt.Sprintf("max-age=%d", int(EdgeLayoutTTL.Seconds())),
		fmt.Sprintf("stale-while-revalidate=%d", int(EdgeLayoutStaleWhileRevalidate.Seconds())),
		fmt.Sprintf("stale-if-error=%d", edgecache.StaleIfErrorSeconds),
	} {
		if !strings.Contains(edge, want) {
			t.Fatalf("edge directive %q missing from %q", want, edge)
		}
	}
	if rec.Header().Get("ETag") == "" {
		t.Fatal("missing ETag")
	}
}

// Regression: a 304 must never be storeable at the edge. A cold client (no ETag, no body) served a
// cached 304 would keep an empty layout and render a blank hero.
func TestControlPublicLayout304IsNotEdgeStoreable(t *testing.T) {
	router := newControlRouter(seededControlStore())
	path := "/sdui/layout?vertical=food&screen=home"

	first := httptest.NewRecorder()
	router.ServeHTTP(first, httptest.NewRequest(http.MethodGet, path, nil))
	etag := first.Header().Get("ETag")
	if etag == "" {
		t.Fatal("first read carried no ETag")
	}

	req := httptest.NewRequest(http.MethodGet, path, nil)
	req.Header.Set("If-None-Match", etag)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotModified {
		t.Fatalf("status = %d, want 304", rec.Code)
	}
	if got := rec.Header().Get("Cloudflare-CDN-Cache-Control"); got != "no-store" {
		t.Fatalf("304 edge directive = %q, want no-store", got)
	}
	if rec.Body.Len() != 0 {
		t.Fatalf("304 carried a body of %d bytes", rec.Body.Len())
	}
}

// Regression: a transient miss or a bad request must not be pinned at the edge for the
// stale-if-error window.
func TestControlPublicLayoutErrorsAreNoStore(t *testing.T) {
	rec := httptest.NewRecorder()
	newControlRouter(&fakeControlStore{}).ServeHTTP(rec,
		httptest.NewRequest(http.MethodGet, "/sdui/layout?vertical=food", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", rec.Code)
	}
	if got := rec.Header().Get("Cloudflare-CDN-Cache-Control"); got != "no-store" {
		t.Fatalf("404 edge directive = %q, want no-store", got)
	}

	rec = httptest.NewRecorder()
	newControlRouter(&fakeControlStore{}).ServeHTTP(rec,
		httptest.NewRequest(http.MethodGet, "/sdui/layout?vertical=food&district_id=bad!", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("400 Cache-Control = %q, want no-store", got)
	}
}

// countingControlStore counts origin resolves so the stampede test can prove the collapse.
type countingControlStore struct {
	*fakeControlStore
	resolves atomic.Int32
	delay    time.Duration
}

func (c *countingControlStore) Resolve(ctx context.Context, vertical, screen, district string) (LiveLayout, error) {
	c.resolves.Add(1)
	time.Sleep(c.delay)
	return c.fakeControlStore.Resolve(ctx, vertical, screen, district)
}

// Regression: a cold key under load (publish flush, deploy, cache restart) is exactly when every
// device polls at once. The burst must compile once, not once per device.
func TestControlPublicLayoutCollapsesConcurrentMisses(t *testing.T) {
	store := &countingControlStore{fakeControlStore: seededControlStore(), delay: 150 * time.Millisecond}
	router := newControlRouter(store)

	const readers = 16
	start := make(chan struct{})
	codes := make([]int, readers)
	var wg sync.WaitGroup
	for i := 0; i < readers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/sdui/layout?vertical=food&screen=home", nil))
			codes[i] = rec.Code
		}(i)
	}
	close(start)
	wg.Wait()

	for i, code := range codes {
		if code != http.StatusOK {
			t.Fatalf("reader %d status = %d, want 200", i, code)
		}
	}
	if got := store.resolves.Load(); got != 1 {
		t.Fatalf("origin resolves = %d for %d concurrent cold reads, want 1", got, readers)
	}
}

// recordingPurger captures the URLs a publish asks Cloudflare to drop.
type recordingPurger struct {
	mu   sync.Mutex
	urls []string
	done chan struct{}
}

func (p *recordingPurger) Enabled() bool { return true }

func (p *recordingPurger) PurgeURLs(_ context.Context, urls []string) error {
	p.mu.Lock()
	p.urls = append(p.urls, urls...)
	p.mu.Unlock()
	select {
	case p.done <- struct{}{}:
	default:
	}
	return nil
}

func (p *recordingPurger) purged() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]string(nil), p.urls...)
}

// Regression: the edge key includes district_id, and a district-less read falls back to PAN_INDIA, so
// a publish has to drop both — otherwise the other districts keep the old poster until their TTL.
//
// It drops only the surface that was edited: each surface compiles from its own document, so a Food
// publish cannot change what Home, Mart or Pharma render, and purging them bought nothing but a
// recompile of every district of every surface.
func TestControlPublishPurgesEveryEdgeVariant(t *testing.T) {
	store := &fakeControlStore{districts: []District{{Code: "CHN"}, {Code: "HYD"}, {Code: "TRICHY"}}}
	purger := &recordingPurger{done: make(chan struct{}, 1)}
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	NewControlHandler(store, nil, nil, nil, ControlOptions{
		PublicBaseURL: "https://gateway.faazio.com/",
		Edge:          purger,
	}).Register(r)

	body := `{"vertical":"food","screen":"home","district_id":"","note":"festive","payload":` + seedLayoutJSON + `}`
	req := httptest.NewRequest(http.MethodPost, "/admin/sdui/layouts/publish", strings.NewReader(body))
	req.Header.Set("X-Dev-Role", auth.RoleSuperAdmin)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("publish status = %d (%s)", rec.Code, rec.Body.String())
	}

	select {
	case <-purger.done:
	case <-time.After(2 * time.Second):
		t.Fatal("publish did not purge the edge")
	}

	got := purger.purged()
	for _, want := range []string{
		"https://gateway.faazio.com/sdui/layout?vertical=food&screen=home",
		"https://gateway.faazio.com/sdui/layout?vertical=food&screen=home&district_id=CHN",
		"https://gateway.faazio.com/sdui/layout?vertical=food&screen=home&district_id=TRICHY",
		"https://gateway.faazio.com/sdui/food",
		"https://gateway.faazio.com/sdui/food?district=CHN",
		"https://gateway.faazio.com/sdui/food?district=HYD",
	} {
		found := false
		for _, actual := range got {
			if actual == want {
				found = true
				break
			}
		}
		if !found {
			t.Errorf("missing edge purge URL %q in %v", want, got)
		}
	}
	for _, unwanted := range []string{
		"https://gateway.faazio.com/sdui/home",
		"https://gateway.faazio.com/sdui/mart",
		"https://gateway.faazio.com/sdui/pharma",
	} {
		for _, actual := range got {
			if actual == unwanted || strings.HasPrefix(actual, unwanted+"?") {
				t.Errorf("purged another surface's feed %q: %v", actual, got)
			}
		}
	}
}

// TestFlushPrefixesAreScopedToTheEditedSurface pins the scoped write-around: a Mart publish drops
// Mart's compiled layouts and feeds in every language and nothing else — each surface compiles from
// its own document, so recompiling Home/Food/Pharma (and the Home campaign plane) bought nothing and
// cost every district of every surface its cached feed.
func TestFlushPrefixesAreScopedToTheEditedSurface(t *testing.T) {
	mart := flushPrefixes("mart", "home")
	if len(mart) != 1+len(locale.Languages) {
		t.Fatalf("mart prefixes = %v, want the layout subtree and one feed prefix per language", mart)
	}
	for _, prefix := range mart {
		if !strings.Contains(prefix, "mart") {
			t.Errorf("a Mart publish would drop %q", prefix)
		}
	}
	for _, lang := range locale.Languages {
		want := "faazio:v1:gateway:sdui:" + lang + "/mart:"
		found := false
		for _, prefix := range mart {
			if prefix == want {
				found = true
				break
			}
		}
		if !found {
			t.Errorf("missing the %s Mart feed prefix in %v", lang, mart)
		}
	}
	if !containsString(mart, "sdui:screen:mart:home:") {
		t.Errorf("missing the Mart layout subtree in %v", mart)
	}

	// A Home publish also drops the campaign projection the Home document supplies; no other
	// surface does, because campaigns come from the Home document only.
	home := flushPrefixes("home", "home")
	if !containsString(home, cache.HomeCampaignsPrefix()) {
		t.Errorf("a Home publish left the campaign projection in %v", home)
	}
	if !containsString(home, "faazio:v1:gateway:sdui:en/home:") {
		t.Errorf("missing the Home feed prefix in %v", home)
	}
}

func containsString(list []string, want string) bool {
	for _, value := range list {
		if value == want {
			return true
		}
	}
	return false
}

// TestControlConflictRefusesAStalePublish pins the lost-update guard: the Studio publishes the whole
// section plane, so a document loaded before another admin's publish must be refused with the live
// version instead of silently erasing that publish.
func TestControlConflictRefusesAStalePublish(t *testing.T) {
	store := &conflictingControlStore{}
	stale := `{"vertical":"mart","screen":"home","district_id":"CHN","base_version_num":3,"payload":` +
		seedLayoutJSON + `}`
	rec := doPublish(t, store, stale)
	if rec.Code != http.StatusConflict {
		t.Fatalf("stale publish status = %d, want 409 (%s)", rec.Code, rec.Body.String())
	}
	var out struct {
		Code    string            `json:"code"`
		Details map[string]string `json:"details"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Code != "sdui_version_conflict" || out.Details["current_version_num"] != "5" {
		t.Fatalf("conflict body = %+v, want the live version 5", out)
	}
	if len(store.published) != 0 {
		t.Fatal("a stale publish reached the store")
	}

	// The same document at the live version publishes, so the guard never blocks a correct save.
	fresh := `{"vertical":"mart","screen":"home","district_id":"CHN","base_version_num":5,"payload":` +
		seedLayoutJSON + `}`
	rec = doPublish(t, store, fresh)
	if rec.Code != http.StatusCreated {
		t.Fatalf("current-base publish status = %d, want 201 (%s)", rec.Code, rec.Body.String())
	}
	if len(store.published) != 1 || store.published[0].BaseVersionNum == nil || *store.published[0].BaseVersionNum != 5 {
		t.Fatalf("publish did not reach the store with its base: %+v", store.published)
	}
}

// conflictingControlStore is a store whose live version is 5 and which refuses any other base.
type conflictingControlStore struct {
	fakeControlStore
}

func (c *conflictingControlStore) Publish(_ context.Context, in PublishInput) (VersionRow, error) {
	if in.BaseVersionNum == nil || *in.BaseVersionNum != 5 {
		return VersionRow{}, &VersionConflict{Current: 5}
	}
	return c.fakeControlStore.Publish(context.Background(), in)
}

// TestControlDuplicatePublishAnswersTheRow pins a replayed click's answer: it carries the version
// the first click wrote, so the Studio reports "already published" with a real version instead of an
// empty acknowledgement it read as "vundefined".
func TestControlDuplicatePublishAnswersTheRow(t *testing.T) {
	store := &fakeControlStore{versions: []VersionRow{{
		ID: "v-4", Vertical: "mart", Screen: "home", VersionNum: 4,
		SchemaVersion: SchemaVersion, IsLive: true,
	}}}
	h := &ControlHandler{store: store}
	rec := httptest.NewRecorder()
	h.writeDuplicatePublish(rec,
		httptest.NewRequest(http.MethodPost, "/admin/sdui/layouts/publish", nil), "mart", "home", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("duplicate status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	var out duplicatePublish
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if !out.Duplicate || out.ID != "v-4" || out.VersionNum != 4 {
		t.Fatalf("duplicate answer = %+v, want the live row v-4 with duplicate: true", out)
	}

	// A pointer that cannot be read still acknowledges the click; only the row is missing.
	rec = httptest.NewRecorder()
	(&ControlHandler{store: &fakeControlStore{}}).writeDuplicatePublish(rec,
		httptest.NewRequest(http.MethodPost, "/admin/sdui/layouts/publish", nil), "mart", "home", "")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"duplicate":true`) {
		t.Fatalf("unreadable pointer answer = %d %s", rec.Code, rec.Body.String())
	}
}

// A rollback must invalidate the edge the same way a publish does.
func TestControlRollbackPurgesEdge(t *testing.T) {
	store := &fakeControlStore{}
	purger := &recordingPurger{done: make(chan struct{}, 1)}
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	NewControlHandler(store, nil, nil, nil, ControlOptions{
		PublicBaseURL: "https://gateway.faazio.com",
		Edge:          purger,
	}).Register(r)

	req := httptest.NewRequest(http.MethodPost, "/admin/sdui/layouts/rollback",
		strings.NewReader(`{"vertical":"food","screen":"home","version_id":"v-1"}`))
	req.Header.Set("X-Dev-Role", auth.RoleSuperAdmin)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("rollback status = %d (%s)", rec.Code, rec.Body.String())
	}
	select {
	case <-purger.done:
	case <-time.After(2 * time.Second):
		t.Fatal("rollback did not purge the edge")
	}
}

// doPublish posts one document to the single publish endpoint as the Super Admin.
func doPublish(t *testing.T, store ControlStore, body string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/admin/sdui/layouts/publish", strings.NewReader(body))
	req.Header.Set("X-Dev-Role", auth.RoleSuperAdmin)
	newControlRouter(store).ServeHTTP(rec, req)
	return rec
}

// doReadLayout reloads one scope's stored document (what the Studio does on browser reload). The
// section plane is the authoring document, so it is an admin read: GET /admin/sdui/layout.
func doReadLayout(t *testing.T, store ControlStore, query string) LayoutResponse {
	t.Helper()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/admin/sdui/layout?"+query, nil)
	req.Header.Set("X-Dev-Role", auth.RoleSuperAdmin)
	newControlRouter(store).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("read status = %d, want 200 (body %s)", rec.Code, rec.Body.String())
	}
	var out LayoutResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode layout: %v (body %s)", err, rec.Body.String())
	}
	return out
}

// TestStudioPublishReadBackRoundTrip pins the one-document contract the Studio depends on: the
// sections, header theme and widgets written by Publish are the ones a browser reload reads back,
// version after version, with every structured field intact.
func TestStudioPublishReadBackRoundTrip(t *testing.T) {
	store := &fakeControlStore{}
	keepVisible := false
	// Its own value, the opposite of keepVisible, so the round-trip proves the two booleans are not
	// swapped on the way through the control plane.
	inlineAds := true
	sections := []contracts.SduiSection{{
		ID: "studioRail", Title: "Fresh picks", TitleTa: "நிலையான பகுதி", Subtitle: "Persisted subtitle",
		Accent: "#1162D3", Kind: "productRail", FillMode: "pinned_auto", Sort: "top_rated", Limit: 8,
		Vertical: verticalMart, Screen: "home",
		TaxonomyCategoryIDs: []string{"sub_v3_fresh"}, ProductIDs: []string{"p1"}, StoreIDs: []string{"s1"},
		Chips:         []contracts.SduiChip{{ID: "chip-a", Label: "Fruit", Accent: "#1162D3", ProductIDs: []string{"p1"}}},
		Banners:       []contracts.SduiBanner{{ID: "banner-a", Title: "Banner", ImageURL: "https://img.example/a.webp"}},
		Preset:        map[string]any{"columns": float64(3)},
		ActiveWindows: []storehours.TimeSlot{{Start: "07:00", End: "10:00"}},
		DistrictIDs:   []string{"TRICHY"},
		HideWhenEmpty: &keepVisible,
		SeeAllLabel:   "View all", SeeAllRoute: "faazio://mart",
		MaxDistanceKm: 12.5, InlineAds: &inlineAds,
	}}
	sectionsJSON, err := json.Marshal(sections)
	if err != nil {
		t.Fatal(err)
	}
	body := `{"vertical":"mart","screen":"home","district_id":"CHN","note":"rail","payload":{` +
		`"schema_version":"` + SchemaVersion + `",` +
		`"header_theme":{"background_hex":"#0B5FFF","search_bar_bg_hex":"#0B5FFF","status_bar_style":"light","search_placeholders":["Milk"]},` +
		`"widgets":[],"sections":` + string(sectionsJSON) + `}}`
	if rec := doPublish(t, store, body); rec.Code != http.StatusCreated {
		t.Fatalf("publish status = %d (body %s)", rec.Code, rec.Body.String())
	}

	first := doReadLayout(t, store, "vertical=mart&screen=home&district_id=CHN")
	if !first.SectionsPublished {
		t.Fatal("sections_published = false after a publish that carried sections")
	}
	if first.VersionNum == 0 {
		t.Fatal("version_num = 0 after publish")
	}
	if first.HeaderTheme.BackgroundHex != "#0B5FFF" {
		t.Errorf("header theme lost: %+v", first.HeaderTheme)
	}
	if len(first.Sections) != 1 {
		t.Fatalf("sections = %d, want 1", len(first.Sections))
	}
	section := first.Sections[0]
	if section.Title != sections[0].Title || section.TitleTa != sections[0].TitleTa ||
		section.Subtitle != sections[0].Subtitle || section.Accent != sections[0].Accent {
		t.Errorf("copy fields changed: %+v", section)
	}
	if section.Kind != "productRail" || section.FillMode != "pinned_auto" || section.Sort != "top_rated" || section.Limit != 8 {
		t.Errorf("layout fields changed: %+v", section)
	}
	if len(section.ActiveWindows) != 1 || section.ActiveWindows[0] != sections[0].ActiveWindows[0] {
		t.Errorf("activeWindows changed: %+v", section.ActiveWindows)
	}
	if section.MaxDistanceKm != 12.5 || section.InlineAds == nil || !*section.InlineAds {
		t.Errorf("advanced fields changed: %+v", section)
	}
	if section.HideWhenEmpty == nil || *section.HideWhenEmpty || len(section.TaxonomyCategoryIDs) != 1 ||
		len(section.ProductIDs) != 1 || len(section.StoreIDs) != 1 {
		t.Errorf("references/booleans changed: %+v", section)
	}
	if len(section.Chips) != 1 || section.SeeAllLabel != "View all" || section.SeeAllRoute != "faazio://mart" {
		t.Errorf("nested content changed: %+v", section)
	}

	// A second publish replaces the document; the reload must never answer the previous poster.
	replaced := strings.Replace(body, `"Fresh picks"`, `"New headline"`, 1)
	replaced = strings.Replace(replaced, "https://img.example/a.webp", "https://img.example/new.webp", 1)
	if rec := doPublish(t, store, replaced); rec.Code != http.StatusCreated {
		t.Fatalf("replace publish status = %d (body %s)", rec.Code, rec.Body.String())
	}
	second := doReadLayout(t, store, "vertical=mart&screen=home&district_id=CHN")
	if second.Sections[0].Title != "New headline" || second.Sections[0].Banners[0].ImageURL != "https://img.example/new.webp" {
		t.Fatalf("reload served the old document: %+v", second.Sections[0])
	}
	if second.VersionNum <= first.VersionNum {
		t.Fatalf("version did not advance: %d -> %d", first.VersionNum, second.VersionNum)
	}
}

// TestLayoutReadUnpublishedScopeServesShipped pins the honest fallback: a scope with no published
// document answers the shipped layout and says so, so the Studio can show a mismatch instead of a
// blank screen.
func TestLayoutReadUnpublishedScopeServesShipped(t *testing.T) {
	got := doReadLayout(t, &fakeControlStore{}, "vertical=pharma&screen=home")
	if got.SectionsPublished {
		t.Fatal("sections_published = true with no document")
	}
	want := defaultSectionsFor(verticalPharma)
	if len(got.Sections) != len(want) {
		t.Fatalf("sections = %d, want the %d shipped pharma sections", len(got.Sections), len(want))
	}
}

func decodeFeed(t *testing.T, rec *httptest.ResponseRecorder) []contracts.HomeSection {
	t.Helper()
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body %s)", rec.Code, rec.Body.String())
	}
	var out []contracts.HomeSection
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode feed: %v (body %s)", err, rec.Body.String())
	}
	return out
}

// TestFeedCompilesFromPublishedDocument pins publish -> shopper feed: the sections stored in a
// surface's document are the ones GET /sdui/<surface> renders, with the Studio fields intact and an
// explicit hideWhenEmpty:false honoured.
func TestFeedCompilesFromPublishedDocument(t *testing.T) {
	store := &fakeControlStore{}
	keepVisible := false
	sections := []contracts.SduiSection{
		{
			ID: "mainHero", Title: "Highlights", Kind: "heroCarousel", Accent: "#111827",
			ProductIDs: []string{},
			Banners:    []contracts.SduiBanner{{ID: "hb-1", Title: "Big Savings", Subtitle: "UP TO 50% OFF", Accent: "#FFF8D6", ImageURL: "https://img.example/hb1.jpg"}},
		},
		{
			ID: "studioRail", Title: "Fresh picks", Kind: "productRail", Accent: "#1162D3",
			Preset:              map[string]any{"columns": 3, "imageAspect": "1:1"},
			TaxonomyCategoryIDs: []string{"sub_v3_fresh"},
			HideWhenEmpty:       &keepVisible,
			Limit:               4,
			ProductIDs:          []string{},
		},
	}
	sectionsJSON, err := json.Marshal(sections)
	if err != nil {
		t.Fatal(err)
	}
	body := `{"vertical":"home","screen":"home","district_id":"","payload":{` +
		`"schema_version":"` + SchemaVersion + `",` +
		`"header_theme":{"background_hex":"#0B5FFF","search_bar_bg_hex":"#0B5FFF","status_bar_style":"light"},` +
		`"widgets":[],"sections":` + string(sectionsJSON) + `}}`
	if rec := doPublish(t, store, body); rec.Code != http.StatusCreated {
		t.Fatalf("publish status = %d (body %s)", rec.Code, rec.Body.String())
	}

	c, err := cache.Connect(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	NewHandler(NewService(NewLayouts(store), fakeProducts{}, fakeStores{}, c), nil).Register(r)

	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/sdui/home", nil))
	feed := decodeFeed(t, rec)
	if len(feed) != 2 {
		t.Fatalf("feed sections = %d, want the two published sections", len(feed))
	}
	if feed[0].ID != "mainHero" || len(feed[0].Banners) != 1 {
		t.Errorf("hero section = %+v, want mainHero with one banner", feed[0].SduiSection)
	}
	if feed[1].Kind != "productRail" || feed[1].Preset["imageAspect"] != "1:1" {
		t.Errorf("compiled rail lost its kind/preset: %+v", feed[1].SduiSection)
	}
	if feed[1].HideWhenEmpty == nil || *feed[1].HideWhenEmpty {
		t.Errorf("compiled hideWhenEmpty = %v, want explicit false", feed[1].HideWhenEmpty)
	}
	if len(feed[1].TaxonomyCategoryIDs) != 1 {
		t.Errorf("compiled taxonomyCategoryIds = %v, want one leaf", feed[1].TaxonomyCategoryIDs)
	}
}

// TestResetRestoresShippedSections pins reset: publishing a shipped-layout document for the scope
// replaces a custom section set, and the scope reads back as published (not as a silent fallback).
func TestResetRestoresShippedSections(t *testing.T) {
	store := &fakeControlStore{}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/admin/sdui/layouts/reset",
		strings.NewReader(`{"vertical":"pharma","screen":"home"}`))
	req.Header.Set("X-Dev-Role", auth.RoleSuperAdmin)
	newControlRouter(store).ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("reset status = %d (body %s)", rec.Code, rec.Body.String())
	}
	got := doReadLayout(t, store, "vertical=pharma&screen=home")
	if !got.SectionsPublished {
		t.Fatal("sections_published = false after a reset publish")
	}
	want := defaultSectionsFor(verticalPharma)
	if len(got.Sections) != len(want) || got.Sections[0].ID != want[0].ID {
		t.Fatalf("reset sections = %d (first %q), want %d (first %q)",
			len(got.Sections), got.Sections[0].ID, len(want), want[0].ID)
	}
}

// TestStudioReadIsNoStore pins that the Studio's reload of a stored document never comes from an
// edge or browser cache: a just-published document must be the one it reads.
func TestStudioReadIsNoStore(t *testing.T) {
	h := newControlRouter(&fakeControlStore{})
	targets := []struct {
		url, role string
	}{
		{"/sdui/layout?vertical=home&screen=home", ""},
		{"/admin/sdui/layout?vertical=home&screen=home&district_id=TRICHY", auth.RoleSuperAdmin},
	}
	for _, target := range targets {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, target.url, nil)
		if target.role != "" {
			req.Header.Set("X-Dev-Role", target.role)
		}
		h.ServeHTTP(rec, req)
		if got := rec.Header().Get("Cache-Control"); got != "no-store" {
			t.Errorf("%s Cache-Control = %q, want no-store", target.url, got)
		}
		if got := rec.Header().Get("Cloudflare-CDN-Cache-Control"); got != "no-store" {
			t.Errorf("%s Cloudflare-CDN-Cache-Control = %q, want no-store", target.url, got)
		}
	}
}

// TestSectionPlaneReadIsSuperAdminOnly pins the section plane's gate: the stored document names
// hidden rails, district targeting and dayparting the public feed withholds, so the public route
// refuses to hand it out and the admin route is what the Studio reads.
func TestSectionPlaneReadIsSuperAdminOnly(t *testing.T) {
	store := &fakeControlStore{live: LiveLayout{
		VersionID: "v-1", VersionNum: 3, Epoch: 2, Payload: json.RawMessage(seedLayoutJSON),
	}}
	h := newControlRouter(store)

	// The public read with `include=sections` asks for the authoring document: refused, and never
	// edge-cacheable, so no shared cache can replay it either.
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/sdui/layout?vertical=food&include=sections", nil))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("anonymous section read status = %d, want 403 (%s)", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Cloudflare-CDN-Cache-Control"); got != "no-store" {
		t.Fatalf("forbidden read edge directive = %q, want no-store", got)
	}

	// A signed-in seller is still not a super admin.
	rec = httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/admin/sdui/layout?vertical=food", nil)
	req.Header.Set("X-Dev-Role", auth.RoleSeller)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("seller admin read status = %d, want 403", rec.Code)
	}

	// The public compiled read stays open to every caller (it is what the apps fetch before login).
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/sdui/layout?vertical=food", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("public compiled read status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
}

// TestSectionsReadNamesInheritedDocument pins the flag that stops a nationwide document reading as
// a district's own: a district with no override answers PAN_INDIA's sections and says so.
func TestSectionsReadNamesInheritedDocument(t *testing.T) {
	store := &fakeControlStore{live: LiveLayout{
		VersionID: "v-1", VersionNum: 3, Epoch: 2, DistrictID: "", DistrictSet: false,
		Payload: json.RawMessage(seedLayoutJSON),
	}}
	inherited := doReadLayout(t, store, "vertical=mart&screen=home&district_id=CHN")
	if !inherited.SectionsInherited {
		t.Fatal("a district read of the nationwide document did not say it was inherited")
	}
	if inherited.TTLSeconds != LayoutTTLSeconds {
		t.Fatalf("ttl_seconds = %d, want %d (the read never carries 0)", inherited.TTLSeconds, LayoutTTLSeconds)
	}

	// The same document read by the scope that owns it is its own, not an inheritance.
	own := doReadLayout(t, store, "vertical=mart&screen=home")
	if own.SectionsInherited {
		t.Fatal("the nationwide read claimed to inherit itself")
	}

	// A district that does own a document is never inherited either.
	owned := &fakeControlStore{live: LiveLayout{
		VersionID: "v-9", VersionNum: 1, Epoch: 1, DistrictID: "CHN", DistrictSet: true,
		Payload: json.RawMessage(seedLayoutJSON),
	}}
	if got := doReadLayout(t, owned, "vertical=mart&screen=home&district_id=CHN"); got.SectionsInherited {
		t.Fatal("a district's own document was reported as inherited")
	}
}

// TestEpochProbeAnswersTheKillSwitch pins GET /sdui/epoch: the cheap per-scope probe a client uses
// to learn a layout moved without downloading it, and the honest answer for a scope that has never
// been published.
func TestEpochProbeAnswersTheKillSwitch(t *testing.T) {
	h := newControlRouter(&fakeControlStore{epoch: 7})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/sdui/epoch?vertical=mart&screen=home", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("epoch status = %d (%s)", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("epoch Cache-Control = %q, want no-store", got)
	}
	var probe epochResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &probe); err != nil {
		t.Fatal(err)
	}
	if probe.Epoch != 7 || !probe.Published || probe.Vertical != "mart" || probe.Screen != "home" {
		t.Fatalf("epoch probe = %+v, want mart/home epoch 7 published", probe)
	}

	// Nothing published: epoch 0 and published=false, not a 404 a poller must special-case.
	unpublished := &fakeControlStore{epoch: 0, missing: true}
	rec = httptest.NewRecorder()
	newControlRouter(unpublished).ServeHTTP(rec,
		httptest.NewRequest(http.MethodGet, "/sdui/epoch?vertical=pharma&screen=home", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("unpublished epoch status = %d, want 200", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &probe); err != nil {
		t.Fatal(err)
	}
	if probe.Published || probe.Epoch != 0 {
		t.Fatalf("unpublished probe = %+v, want epoch 0 published=false", probe)
	}

	// A bad scope is still a bad request, so a typo is never read as "nothing published".
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/sdui/epoch?vertical=grocery", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid scope epoch status = %d, want 400", rec.Code)
	}
}

// TestControlPublishHeaderOnlyWithEmptyWidgets pins that a header theme can be published before any
// hero banner exists: the Studio sends header_theme with widgets: [] and must not be rejected.
func TestControlPublishHeaderOnlyWithEmptyWidgets(t *testing.T) {
	store := &fakeControlStore{}
	body := `{"vertical":"food","screen":"home","district_id":"","note":"header only","payload":{
	  "schema_version":"1.2",
	  "header_theme":{"background_hex":"#2B0909","search_bar_bg_hex":"#421414","status_bar_style":"light"},
	  "widgets":[]
	}}`
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/admin/sdui/layouts/publish", strings.NewReader(body))
	req.Header.Set("X-Dev-Role", auth.RoleSuperAdmin)
	newControlRouter(store).ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("header-only publish status = %d, want 201 (%s)", rec.Code, rec.Body.String())
	}
	if len(store.published) != 1 {
		t.Fatalf("header-only publish did not reach the store: %+v", store.published)
	}
	if len(store.published[0].Payload.Widgets) != 0 {
		t.Fatalf("stored widgets = %d, want 0", len(store.published[0].Payload.Widgets))
	}
}

// TestNormalizeWidgetMediaRewritesLegacyAssetsOnRead pins the read-time healing of the layout plane: a
// widget published while R2_CDN_BASE was unset carries api.faazio.com/assets/… and must resolve to the
// CDN custom domain in the response, without mutating the cached compile.
func TestNormalizeWidgetMediaRewritesLegacyAssetsOnRead(t *testing.T) {
	signer := r2.New(r2.Config{
		AccountID:    "acct123",
		AccessKeyID:  "AKIAEXAMPLE",
		SecretKey:    "secret",
		PublicBucket: "faazio-public",
		CDNBase:      "https://img.faazio.com",
	})
	h := &ControlHandler{signer: signer}
	const legacy = "https://api.faazio.com/assets/sdui/image/1-poster.webp"
	widgets := []Widget{{
		WidgetID: "w-1",
		Media:    &WidgetMedia{Kind: "image", URL: legacy, FallbackImageURL: legacy},
	}}

	got := h.normalizeWidgetMedia(widgets)
	const want = "https://img.faazio.com/sdui/image/1-poster.webp"
	if got[0].Media.URL != want || got[0].Media.FallbackImageURL != want {
		t.Fatalf("media = %q / %q, want %q", got[0].Media.URL, got[0].Media.FallbackImageURL, want)
	}
	if widgets[0].Media.URL != legacy {
		t.Fatalf("stored widget mutated: %q", widgets[0].Media.URL)
	}

	noSigner := &ControlHandler{}
	if passed := noSigner.normalizeWidgetMedia(widgets); passed[0].Media.URL != legacy {
		t.Fatalf("no signer rewrote: %q", passed[0].Media.URL)
	}
}

// TestAdminPreviewCompilesDraftAgainstLiveCatalog pins POST /admin/sdui/preview: the response carries
// the real live rows an `fillMode: "auto"` draft rail resolves to, the CTA fields round-trip, and the
// stored layout is never written — preview is a read, not a save.
func TestAdminPreviewCompilesDraftAgainstLiveCatalog(t *testing.T) {
	layouts := &fakeLayouts{version: 9, sections: []contracts.SduiSection{
		{ID: "storedOnly", Title: "Stored", ProductIDs: []string{}},
	}}
	ctx := context.Background()
	c, err := cache.Connect(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	svc := NewService(layouts, fakeProducts{newest: []contracts.Product{
		{ID: "live-1", Name: "Milk", Price: 6000},
		{ID: "live-2", Name: "Atta", Price: 4500},
	}}, fakeStores{}, c)
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	NewHandler(svc, nil).Register(r)

	body := `{"sections":[{"id":"todaysSpecial","title":"Today's Special","accent":"#111827",` +
		`"kind":"productRail","fillMode":"auto","limit":4,` +
		`"seeAllLabel":"View all","seeAllRoute":"faazio://mart"}]}`
	req := httptest.NewRequest(http.MethodPost, "/admin/sdui/preview", strings.NewReader(body))
	req.Header.Set("X-Dev-Role", auth.RoleSuperAdmin)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body %s)", rec.Code, rec.Body.String())
	}
	var out previewResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out.Sections) != 1 {
		t.Fatalf("sections = %d, want the single drafted section", len(out.Sections))
	}
	got := out.Sections[0]
	if got.ID != "todaysSpecial" {
		t.Fatalf("compiled the stored layout (%q) instead of the draft", got.ID)
	}
	if len(got.Products) != 2 || got.Products[0].ID != "live-1" {
		t.Fatalf("products = %+v, want the two live catalog rows", got.Products)
	}
	if got.SeeAllLabel != "View all" || got.SeeAllRoute != "faazio://mart" {
		t.Fatalf("see-all = %q / %q, want the drafted CTA", got.SeeAllLabel, got.SeeAllRoute)
	}
	if out.CompiledAt.IsZero() || out.Locale != "en" {
		t.Fatalf("envelope = %+v, want locale en and a compile stamp", out)
	}
	if got := len(layouts.sections); got != 1 || layouts.sections[0].ID != "storedOnly" {
		t.Fatalf("preview changed the served layout: %+v", layouts.sections)
	}
}

// TestAdminPreviewRejectsInvalidSections keeps the preview on the publish plane's own rules, so a
// draft that cannot publish cannot be previewed either — and it says which field is wrong.
func TestAdminPreviewRejectsInvalidSections(t *testing.T) {
	cases := []struct {
		name string
		body string
		path string
	}{
		{"no id", `{"sections":[{"title":"no id","productIds":[]}]}`, "sections[0].id"},
		// The publish path refuses duplicate section ids; the preview used to accept the draft and
		// only fail at publish time, after the admin had arranged the whole screen.
		{"duplicate id", `{"sections":[
			{"id":"hero","title":"Hero","accent":"#111827","productIds":[]},
			{"id":"hero","title":"Again","accent":"#111827","productIds":[]}]}`, "sections[1].id"},
		{"unknown vertical", `{"sections":[
			{"id":"rail1","title":"Rail","accent":"#111827","vertical":"grocery","productIds":[]}]}`,
			"sections[0].vertical"},
		{"title too long", `{"sections":[{"id":"rail1","title":"` + strings.Repeat("x", 121) +
			`","accent":"#111827","productIds":[]}]}`, "sections[0].title"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodPost, "/admin/sdui/preview", strings.NewReader(tc.body))
			req.Header.Set("X-Dev-Role", auth.RoleSuperAdmin)
			newAdminRouter(t, &fakeLayouts{version: 1}).ServeHTTP(rec, req)
			if rec.Code != http.StatusUnprocessableEntity {
				t.Fatalf("status = %d, want 422 (body %s)", rec.Code, rec.Body.String())
			}
			var out struct {
				Errors []FieldError `json:"errors"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
				t.Fatal(err)
			}
			for _, fe := range out.Errors {
				if fe.Path == tc.path {
					return
				}
			}
			t.Fatalf("want an error at %s, got %+v", tc.path, out.Errors)
		})
	}
}

// TestAdminPreviewAcceptsAnEmptyDraft pins the empty draft: every rail can be deleted, and
// `sections: []` is a document the publish plane accepts, so the canvas compiles nothing instead of
// answering a 400 that made the Studio post an empty draft it could do nothing with.
func TestAdminPreviewAcceptsAnEmptyDraft(t *testing.T) {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/admin/sdui/preview", strings.NewReader(`{"sections":[]}`))
	req.Header.Set("X-Dev-Role", auth.RoleSuperAdmin)
	newAdminRouter(t, &fakeLayouts{version: 1}).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("empty draft status = %d, want 200 (body %s)", rec.Code, rec.Body.String())
	}
	var out previewResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out.Sections) != 0 {
		t.Fatalf("empty draft compiled %d sections, want 0", len(out.Sections))
	}
}

// TestHomeScopeCasingIsCanonical pins district scope on the one document plane: a scope written from
// a query parameter, an X-District-Code header or the body resolves to the same canonical code, so a
// publish under "trichy" and every app's read under "TRICHY" address one document and one cache key.
func TestHomeScopeCasingIsCanonical(t *testing.T) {
	fromQuery := httptest.NewRequest(http.MethodPut, "/admin/sdui/layouts/publish?district=trichy", nil)
	if got := adminDistrict(fromQuery, ""); got != "TRICHY" {
		t.Errorf("query scope = %q, want TRICHY", got)
	}
	fromHeader := httptest.NewRequest(http.MethodPut, "/admin/sdui/layouts/publish", nil)
	fromHeader.Header.Set("X-District-Code", "trichy")
	if got := adminDistrict(fromHeader, ""); got != "TRICHY" {
		t.Errorf("header scope = %q, want TRICHY", got)
	}
	fromBody := httptest.NewRequest(http.MethodPut, "/admin/sdui/layouts/publish", nil)
	if got := adminDistrict(fromBody, " trichy "); got != "TRICHY" {
		t.Errorf("body scope = %q, want TRICHY", got)
	}
	global := httptest.NewRequest(http.MethodPut, "/admin/sdui/layouts/publish", nil)
	if got := adminDistrict(global, ""); got != "" {
		t.Errorf("global scope = %q, want empty (the default layout)", got)
	}
	for _, alias := range []string{"global", " GLOBAL ", "all", "pan_india", "PAN_INDIA"} {
		req := httptest.NewRequest(http.MethodPut, "/admin/sdui/layouts/publish", nil)
		if got := adminDistrict(req, alias); got != "" {
			t.Errorf("alias %q scope = %q, want empty (the default layout)", alias, got)
		}
	}
	if got, want := layoutCacheKey("home", "home", "trichy"), "sdui:screen:home:home:TRICHY"; got != want {
		t.Errorf("district cache key = %q, want %q", got, want)
	}
	if got, want := layoutCacheKey("home", "home", ""), "sdui:screen:home:home:PAN_INDIA"; got != want {
		t.Errorf("global cache key = %q, want %q", got, want)
	}
	if got, want := layoutCacheKey("home", "home", "global"), "sdui:screen:home:home:PAN_INDIA"; got != want {
		t.Errorf("global alias cache key = %q, want %q", got, want)
	}
}
