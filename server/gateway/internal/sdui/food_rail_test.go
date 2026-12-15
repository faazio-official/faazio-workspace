package sdui

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/go-chi/chi/v5"
)

// fakeDishes is the directory.menus read the Food rails fill from: it filters by the section's
// taxonomy scope the way the repo does (a dish matches its leaf sub-category or its root section)
// and honours the row limit.
type fakeDishes struct {
	dishes []contracts.DishCard
}

func (f fakeDishes) NewestDishes(_ context.Context, _ string, taxonomyCategoryIDs []string, limit int) ([]contracts.DishCard, error) {
	out := make([]contracts.DishCard, 0, len(f.dishes))
	for _, dish := range f.dishes {
		if len(taxonomyCategoryIDs) > 0 &&
			!contains(taxonomyCategoryIDs, dish.SubCategoryID) &&
			!contains(taxonomyCategoryIDs, dish.SectionID) {
			continue
		}
		out = append(out, dish)
	}
	if limit > 0 && len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func (f fakeDishes) CuisinePills(context.Context, string, int) ([]contracts.CuisinePill, error) {
	return nil, nil
}

// TestFoodFeedCapsRailsAndAutoWiresSeeAll pins the Food rail contract end to end: GET /sdui/food
// serves every section of the published Food document in the Studio's order (including a
// Studio-created rail whose id is not in the shipped allowlist), keeps each section's
// taxonomyCategoryIds, caps a horizontal dish/product rail at 12 rows, and derives the CTA route
// for a section published with a label but no route (category list, deals list, venue list).
func TestFoodFeedCapsRailsAndAutoWiresSeeAll(t *testing.T) {
	dishes := make([]contracts.DishCard, 0, 15)
	for i := 0; i < 15; i++ {
		dishes = append(dishes, contracts.DishCard{
			DishID:        fmt.Sprintf("dish-%02d", i),
			VenueID:       "venue-1",
			Name:          fmt.Sprintf("Dish %02d", i),
			Price:         int64(100 + i),
			SubCategoryID: "sub_v3_biryani",
			SectionID:     "sec_biryani",
			InStock:       true,
		})
	}
	products := make([]contracts.Product, 0, 15)
	for i := 0; i < 15; i++ {
		products = append(products, contracts.Product{
			ID:    fmt.Sprintf("food-p-%02d", i),
			Name:  fmt.Sprintf("Product %02d", i),
			Price: int64(50 + i),
		})
	}

	layouts := &fakeLayouts{version: 11, byVertical: map[string][]contracts.SduiSection{
		verticalFood: {
			{
				ID: "foodSpecials", Title: "Today's Special", Kind: "dishRail", FillMode: "auto",
				Vertical: verticalFood, Limit: 30, TaxonomyCategoryIDs: []string{"sub_v3_biryani"},
				SeeAllLabel: "View all",
			},
			{
				ID: "studioFoodRail", Title: "Biryani Nights", Kind: "dishRail", FillMode: "auto",
				Vertical: verticalFood, Limit: 10, TaxonomyCategoryIDs: []string{"sub_v3_biryani"},
				SeeAllLabel: "See all",
			},
			{
				ID: "foodProducts", Title: "Fresh Picks", Kind: "productRail", FillMode: "auto",
				Vertical: verticalFood, SeeAllLabel: "View all",
			},
			{
				ID: "foodStores", Title: "Top Rated Restaurants", Kind: "storeRail", FillMode: "auto",
				Vertical: verticalFood, SeeAllLabel: "View all",
			},
		},
	}}

	c, err := cache.Connect(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	feeder := fakeProducts{newest: products}
	svc := NewService(layouts, feeder, fakeStores{}, c).WithAutoFill(feeder, fakeDishes{dishes: dishes})
	router := chi.NewRouter()
	router.Use(authtest.Middleware())
	NewHandler(svc, nil).Register(router)

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/sdui/food", nil))
	feed := decodeFeed(t, rec)

	wantOrder := []string{"foodSpecials", "studioFoodRail", "foodProducts", "foodStores"}
	if len(feed) != len(wantOrder) {
		t.Fatalf("sections = %d, want the %d published Food rails", len(feed), len(wantOrder))
	}
	for i, id := range wantOrder {
		if feed[i].ID != id {
			t.Fatalf("section[%d] = %q, want %q (Studio order)", i, feed[i].ID, id)
		}
	}

	// A dish rail respects its authored limit capped at the 12-card horizontal rail, keeps its
	// taxonomy scope, and gets its CTA derived from that category.
	specials := feed[0]
	if len(specials.Dishes) != railFillLimit {
		t.Fatalf("foodSpecials dishes = %d, want the %d-row rail cap", len(specials.Dishes), railFillLimit)
	}
	if len(specials.TaxonomyCategoryIDs) != 1 || specials.TaxonomyCategoryIDs[0] != "sub_v3_biryani" {
		t.Fatalf("foodSpecials taxonomyCategoryIds = %v, want [sub_v3_biryani]", specials.TaxonomyCategoryIDs)
	}
	if specials.SeeAllRoute != "faazio://food/category/sub_v3_biryani" {
		t.Fatalf("foodSpecials seeAllRoute = %q, want the category list", specials.SeeAllRoute)
	}

	// A Studio-created rail (id absent from the shipped allowlist) is served with its own limit.
	studio := feed[1]
	if len(studio.Dishes) != 10 {
		t.Fatalf("studioFoodRail dishes = %d, want its authored 10", len(studio.Dishes))
	}
	if studio.SeeAllRoute != "faazio://food/category/sub_v3_biryani" {
		t.Fatalf("studioFoodRail seeAllRoute = %q, want the category list", studio.SeeAllRoute)
	}

	// A product rail with no category is a metric-only rail: capped at 12 and pointed at its own
	// section list.
	productRail := feed[2]
	if len(productRail.Products) != railFillLimit {
		t.Fatalf("foodProducts rows = %d, want the %d-row rail cap", len(productRail.Products), railFillLimit)
	}
	if productRail.SeeAllRoute != "faazio://deals/section/foodProducts" {
		t.Fatalf("foodProducts seeAllRoute = %q, want the metric section list", productRail.SeeAllRoute)
	}

	// A Food venue rail opens the Food surface.
	if feed[3].SeeAllRoute != "faazio://food" {
		t.Fatalf("foodStores seeAllRoute = %q, want faazio://food", feed[3].SeeAllRoute)
	}

	// The same published rails must never leak into the Main Home feed, even when their ids do not
	// carry the vertical prefix: their `vertical` names the surface.
	home := homeFeed(feed)
	if len(home) != 0 {
		t.Fatalf("home feed served vertical rails: %+v", home)
	}
}
