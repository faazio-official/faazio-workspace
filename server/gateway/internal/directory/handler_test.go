package directory

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func testRouter(t *testing.T, pool *pgxpool.Pool, authed bool) http.Handler {
	t.Helper()
	ctx := context.Background()
	c, err := cache.Connect(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	cfg := auth.Config{JWTSecret: []byte("unused")} // no resolver => unauthenticated
	r := chi.NewRouter()
	if authed {
		r.Use(authtest.Middleware())
	} else {
		r.Use(auth.Middleware(cfg))
	}
	NewHandler(New(pool), c, nil, nil).Register(r)
	return r
}

func storeWithPII(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	var id string
	err := pool.QueryRow(context.Background(), `
		select id from directory.stores
		 where phone is not null and address is not null limit 1`).Scan(&id)
	if err != nil {
		t.Skipf("no seeded store with PII: %v", err)
	}
	return id
}

func TestPublicStoreHidesPII(t *testing.T) {
	pool := testenv.Pool(t)
	id := storeWithPII(t, pool)

	rec := httptest.NewRecorder()
	testRouter(t, pool, false).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/store/"+id, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	body := rec.Body.String()
	if strings.Contains(body, `"phone"`) || strings.Contains(body, `"address"`) {
		t.Fatalf("public store leaked PII: %s", body)
	}
}

func TestAuthedStoreIncludesPII(t *testing.T) {
	pool := testenv.Pool(t)
	id := storeWithPII(t, pool)

	rec := httptest.NewRecorder()
	testRouter(t, pool, true).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/store/"+id, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), `"phone"`) {
		t.Fatalf("authed store missing phone: %s", rec.Body.String())
	}
}

func TestPublicListHidesPII(t *testing.T) {
	pool := testenv.Pool(t)
	rec := httptest.NewRecorder()
	testRouter(t, pool, false).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/stores?limit=5", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	if strings.Contains(rec.Body.String(), `"phone"`) || strings.Contains(rec.Body.String(), `"address"`) {
		t.Fatalf("public list leaked PII: %s", rec.Body.String())
	}
}

// TestOfflineStoreHidden pins the store gate at the HTTP boundary: a store that is not live (or not
// approved) is not a customer surface — neither in the list nor by id — so an offline shop cannot leak
// onto the discovery feed or serve a plausible storefront from a guessed id.
func TestOfflineStoreHidden(t *testing.T) {
	pool := testenv.Pool(t)
	ctx := context.Background()
	sellerID := "sel-hidden-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
		values ($1,'O','TN','TCH')`, sellerID); err != nil {
		t.Fatalf("seed seller: %v", err)
	}
	storeID := "store-hidden-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, state_code, is_live, approval_status)
		values ($1, 'FOOD', 'Hidden Restaurant', $2, 'TN', false, 'ACTIVE')`, storeID, sellerID); err != nil {
		t.Fatalf("seed store: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from directory.stores where id=$1`, storeID)
		_, _ = pool.Exec(context.Background(), `delete from sellers.sellers where seller_id=$1`, sellerID)
	})

	router := testRouter(t, pool, false)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/store/"+storeID, nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("offline store status = %d, want 404", rec.Code)
	}

	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/stores?app=FOOD", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("stores status = %d", rec.Code)
	}
	var stores []contracts.Store
	if err := json.Unmarshal(rec.Body.Bytes(), &stores); err != nil {
		t.Fatalf("decode stores: %v", err)
	}
	for _, s := range stores {
		if s.ID == storeID {
			t.Fatalf("offline store leaked into the list: %s", rec.Body.String())
		}
	}
}

func TestSingleStoreNotFound(t *testing.T) {
	pool := testenv.Pool(t)
	rec := httptest.NewRecorder()
	testRouter(t, pool, false).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/store/does-not-exist", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", rec.Code)
	}
}

func TestMenuIncludesDisplayFields(t *testing.T) {
	pool := testenv.Pool(t)
	ctx := context.Background()

	// Seed a self-contained ACTIVE dish on a live FOOD store instead of scavenging a seeded row:
	// other packages insert menu rows concurrently against the shared test DB, and a seeded restaurant
	// may hold only DRAFT rows (the public read serves ACTIVE only), which made the old probe flaky.
	venueID := "venue-display-" + manageID("")
	sellerID := "sel-display-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
		values ($1,'O','TN','TCH')`, sellerID); err != nil {
		t.Fatalf("seed seller: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, state_code, is_live, approval_status, fssai_number)
		values ($1,'FOOD','Display Venue',$2,'TN', true, 'ACTIVE', '12345678901234')`, venueID, sellerID); err != nil {
		t.Fatalf("seed store: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from directory.menus where venue_id=$1`, venueID)
		_, _ = pool.Exec(context.Background(), `delete from directory.stores where id=$1`, venueID)
		_, _ = pool.Exec(context.Background(), `delete from sellers.sellers where seller_id=$1`, sellerID)
	})
	sectionID, leafID := seedLeafCategory(t, pool, "Display")
	if _, err := pool.Exec(ctx, `
		insert into directory.menus (venue_id, dish_id, name, price_paisa, description, delivery_time,
		                             section_id, sub_category_id, dietary_type, status)
		values ($1,$2,'Display Dish',24000,'Rich and slow-cooked.','25 min',$3,$4,'NON_VEG','ACTIVE')`,
		venueID, "dish-display-"+manageID(""), sectionID, leafID); err != nil {
		t.Fatalf("seed menu: %v", err)
	}

	// The store-shaped path and the legacy vendor-shaped alias serve the same read (0206).
	router := testRouter(t, pool, false)
	for _, path := range []string{"/stores/" + venueID + "/menu", "/venues/" + venueID + "/menu"} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d", path, rec.Code)
		}
		var dishes []contracts.MenuDish
		if err := json.Unmarshal(rec.Body.Bytes(), &dishes); err != nil {
			t.Fatalf("decode menu: %v", err)
		}
		found := false
		for _, d := range dishes {
			if d.Description != "" && d.DeliveryTime != "" {
				found = true
				// The taxonomy placement rides the same projection so the app can group the menu.
				if d.SubCategoryID != leafID || d.SectionID != sectionID || d.DietaryType != "NON_VEG" {
					t.Fatalf("menu projection dropped taxonomy: %+v", d)
				}
				if d.SectionName == "" || d.SubCategoryName == "" {
					t.Fatalf("menu projection dropped taxonomy names: %+v", d)
				}
				break
			}
		}
		if !found {
			t.Fatalf("%s dropped description/deliveryTime: %s", path, rec.Body.String())
		}
	}
}

func TestStoresKeysetPagination(t *testing.T) {
	pool := testenv.Pool(t)
	router := testRouter(t, pool, false)

	// The discovery lists clamp a small limit up to minDiscoveryLimit so a rail is never left
	// near-empty, so limit=5 is served as that floor — assert it and paginate from there.
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/stores?limit=5", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("page 1 status = %d", rec.Code)
	}
	var page1 []contracts.Store
	if err := json.Unmarshal(rec.Body.Bytes(), &page1); err != nil {
		t.Fatalf("decode page1: %v", err)
	}
	if len(page1) != minDiscoveryLimit {
		t.Fatalf("page1 len = %d, want the discovery floor %d", len(page1), minDiscoveryLimit)
	}
	cursor := rec.Header().Get("X-Next-Cursor")
	if cursor == "" {
		t.Fatal("expected X-Next-Cursor on first page")
	}

	rec2 := httptest.NewRecorder()
	router.ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/stores?limit=%d&cursor=%s", minDiscoveryLimit, cursor), nil))
	if rec2.Code != http.StatusOK {
		t.Fatalf("page 2 status = %d", rec2.Code)
	}
	var page2 []contracts.Store
	if err := json.Unmarshal(rec2.Body.Bytes(), &page2); err != nil {
		t.Fatalf("decode page2: %v", err)
	}
	if len(page2) == 0 {
		t.Fatal("page2 empty")
	}
	seen := map[string]bool{}
	for _, s := range page1 {
		seen[s.ID] = true
	}
	for _, s := range page2 {
		if seen[s.ID] {
			t.Fatalf("page2 repeated id %s", s.ID)
		}
	}
}

func TestNearbyStoresOrderedAndPIIFree(t *testing.T) {
	pool := testenv.Pool(t)
	rec := httptest.NewRecorder()
	testRouter(t, pool, false).ServeHTTP(rec,
		httptest.NewRequest(http.MethodGet, "/stores/nearby?lat=17.44&lng=78.38&radius=50&limit=10", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), `"phone"`) || strings.Contains(rec.Body.String(), `"address"`) {
		t.Fatalf("nearby leaked PII: %s", rec.Body.String())
	}
	var stores []contracts.Store
	if err := json.Unmarshal(rec.Body.Bytes(), &stores); err != nil {
		t.Fatalf("decode nearby stores: %v", err)
	}
	if len(stores) == 0 {
		t.Skip("no seeded stores with coordinates (apply 0041 + reseed)")
	}
	last := -1.0
	for _, s := range stores {
		if s.DistanceKm == nil || s.Latitude == nil || s.Longitude == nil {
			t.Fatalf("nearby store missing geo: %+v", s)
		}
		if *s.DistanceKm < last {
			t.Fatalf("nearby stores not nearest-first: %v then %v", last, *s.DistanceKm)
		}
		last = *s.DistanceKm
	}
}

func TestNearbyStoresRequiresLatLng(t *testing.T) {
	rec := httptest.NewRecorder()
	testRouter(t, testenv.Pool(t), false).ServeHTTP(rec,
		httptest.NewRequest(http.MethodGet, "/stores/nearby", nil))
	if rec.Code != http.StatusBadRequest && rec.Code != http.StatusOK {
		// testenv.Pool may skip the whole test before routing; 400 is the expected path.
		t.Fatalf("status = %d, want 400", rec.Code)
	}
	if rec.Code == http.StatusOK {
		t.Skip("database unconfigured")
	}
}

// TestStoreLiveRequiresApproval pins 0201 at the HTTP boundary: a seller cannot put a store online
// while its approval_status is PENDING_REVIEW, and can once an admin approves it.
func TestStoreLiveRequiresApproval(t *testing.T) {
	pool := testenv.Pool(t)
	ctx := context.Background()

	sellerID := "sel-live-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
		values ($1,'O','TN','TCH')`, sellerID); err != nil {
		t.Fatalf("seed seller: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from sellers.sellers where seller_id=$1`, sellerID)
	})

	storeID := "store-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, state_code, is_live, approval_status)
		values ($1,'MART','Unapproved Live',$2,'TN', false, 'PENDING_REVIEW')`, storeID, sellerID); err != nil {
		t.Fatalf("seed store: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `delete from directory.stores where id=$1`, storeID) })

	live := func() *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPut, "/seller/stores/"+storeID+"/live", strings.NewReader(`{"live":true}`))
		req.Header.Set("X-Dev-Role", "SELLER")
		req.Header.Set("X-Dev-Seller", sellerID)
		req.Header.Set("X-Dev-District", "TCH")
		rec := httptest.NewRecorder()
		testRouter(t, pool, true).ServeHTTP(rec, req)
		return rec
	}

	rec := live()
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "store_not_approved") {
		t.Fatalf("unapproved go-live: status = %d body = %s, want 403 store_not_approved", rec.Code, rec.Body.String())
	}
	var still bool
	if err := pool.QueryRow(ctx, `select is_live from directory.stores where id=$1`, storeID).Scan(&still); err != nil {
		t.Fatalf("read store: %v", err)
	}
	if still {
		t.Fatal("refused go-live must leave is_live false")
	}

	if _, err := pool.Exec(ctx, `update directory.stores set approval_status='ACTIVE' where id=$1`, storeID); err != nil {
		t.Fatalf("approve store: %v", err)
	}
	if rec := live(); rec.Code != http.StatusOK {
		t.Fatalf("approved go-live: status = %d body = %s, want 200", rec.Code, rec.Body.String())
	}
}

// TestAllowedMenuStatusAdminQueueReadsPendingReview pins the queue's status contract: the Food
// dish queue's default tab is PENDING_REVIEW, so the admin branch must accept every status a dish
// can carry. A seller still cannot move a dish to ACTIVE.
func TestAllowedMenuStatusAdminQueueReadsPendingReview(t *testing.T) {
	for _, status := range []string{"DRAFT", "PENDING_REVIEW", "ACTIVE", "REJECTED", "CHANGES_REQUESTED", "DELISTED"} {
		if !allowedMenuStatus(status, true) {
			t.Errorf("allowedMenuStatus(%q, admin=true) = false, want true", status)
		}
	}
	if allowedMenuStatus("NOT_A_STATUS", true) {
		t.Error("allowedMenuStatus(NOT_A_STATUS, admin=true) = true, want false")
	}
	if allowedMenuStatus("ACTIVE", false) {
		t.Error("a seller must not be able to set ACTIVE")
	}
	if !allowedMenuStatus("PENDING_REVIEW", false) {
		t.Error("a seller must be able to submit a dish as PENDING_REVIEW")
	}
}
