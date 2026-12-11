// SDUI feed plane 1.3: titles, see-all CTA, sort, IST dayparting, district scoping.

package sdui

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/cache"
)

func newTestCache(t *testing.T) *cache.Cache {
	t.Helper()
	c, err := cache.Connect(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestLegacySectionsNormalizeKindAndCarryCopy(t *testing.T) {
	svc := NewService(
		&fakeLayouts{sections: []contracts.SduiSection{
			{ID: "adBanner", Title: "Offers"},
			{ID: "dealsOfDay", Title: "Deals", TitleTa: "இன்றைய டீல்கள்", SeeAllLabel: "See all", SeeAllRoute: "faazio://mart/deals", ProductIDs: []string{"md-1"}},
			{ID: "filterFeed", Title: "Discover"},
			{ID: "hotBrandDeals", Title: "Brands"},
		}},
		fakeProducts{byID: map[string]contracts.Product{"md-1": {ID: "md-1", Name: "Milk", Price: 60}}},
		fakeStores{},
		newTestCache(t),
	)

	sections, _, err := svc.Home(context.Background(), "en", "")
	if err != nil {
		t.Fatal(err)
	}
	// A retired paid shelf (0208) is dropped, not compiled: `hotBrandDeals` still normalizes to
	// `adShelves`, but the standalone shelf is gone — paid items are interleaved into the organic
	// rails instead — so the document serves three sections, never an empty shelf.
	want := map[string]string{
		"adBanner":   "heroCarousel",
		"dealsOfDay": "productRail",
		"filterFeed": "chipGrid",
	}
	if len(sections) != len(want) {
		t.Fatalf("sections = %d, want %d", len(sections), len(want))
	}
	for _, section := range sections {
		if got := section.Kind; got != want[section.ID] {
			t.Fatalf("section %s kind = %q, want %q", section.ID, got, want[section.ID])
		}
	}
	// The authored copy must survive compiling: title, Tamil title and the see-all CTA.
	deals := sections[1]
	if deals.TitleTa != "இன்றைய டீல்கள்" || deals.SeeAllLabel != "See all" || deals.SeeAllRoute != "faazio://mart/deals" {
		t.Fatalf("see-all copy lost: %+v", deals.SduiSection)
	}
	// Normalizing must not mutate the source document the next compile reads.
	if svc.layouts.(*fakeLayouts).sections[0].Kind != "" {
		t.Fatalf("layout document mutated: %+v", svc.layouts.(*fakeLayouts).sections[0])
	}
}

func TestSectionSortOrdersResolvedRails(t *testing.T) {
	mrp := func(v int64) *int64 { return &v }
	sections := []contracts.SduiSection{
		{ID: "prices", Kind: "productRail", FillMode: "auto", Sort: "price_asc"},
		{ID: "discounts", Kind: "productRail", FillMode: "auto", Sort: "discount"},
		{ID: "rated", Kind: "productRail", FillMode: "auto", Sort: "top_rated"},
		{ID: "newest", Kind: "productRail", FillMode: "auto", Sort: "newest"},
	}
	pool := []contracts.Product{
		{ID: "p-cheap", Name: "Cheap", Price: 40, Rating: 3, OriginalPrice: mrp(50)},
		{ID: "p-deep", Name: "Deep", Price: 50, Rating: 4, OriginalPrice: mrp(100)},
		{ID: "p-best", Name: "Best", Price: 90, Rating: 5, OriginalPrice: mrp(100)},
	}
	svc := NewService(
		&fakeLayouts{sections: sections},
		fakeProducts{newest: pool},
		fakeStores{},
		newTestCache(t),
	)
	compiled, _, err := svc.Home(context.Background(), "en", "")
	if err != nil {
		t.Fatal(err)
	}
	first := func(idx int) string {
		if len(compiled[idx].Products) == 0 {
			t.Fatalf("section %s resolved no rows", compiled[idx].ID)
		}
		return compiled[idx].Products[0].ID
	}
	// price_asc keeps the cheapest row first even though the feeder returned it last-but-one.
	if got := first(0); got != "p-cheap" {
		t.Fatalf("price_asc first = %s", got)
	}
	// 50% off beats 10% off regardless of price.
	if got := first(1); got != "p-deep" {
		t.Fatalf("discount first = %s", got)
	}
	if got := first(2); got != "p-best" {
		t.Fatalf("top_rated first = %s", got)
	}
	// "newest" keeps the feeder's own newest-first order untouched.
	if got := first(3); got != "p-cheap" {
		t.Fatalf("newest first = %s", got)
	}
	// The shared pool is never reordered in place by one section's sort.
	if svc.products.(fakeProducts).newest[0].ID != "p-cheap" {
		t.Fatalf("feeder pool mutated: %+v", svc.products.(fakeProducts).newest)
	}
}

func TestDailySectionsRespectISTWindows(t *testing.T) {
	mk := func(now time.Time) []contracts.HomeSection {
		svc := NewService(
			&fakeLayouts{sections: []contracts.SduiSection{
				{ID: "always", Title: "Always", ProductIDs: []string{"md-1"}},
				{ID: "evening", Title: "Evening", ActiveFrom: "18:00", ActiveTo: "23:00", ProductIDs: []string{"md-1"}},
				{ID: "morning", Title: "Morning", ActiveFrom: "09:00", ActiveTo: "17:00", ProductIDs: []string{"md-1"}},
				{ID: "lateNight", Title: "Late", ActiveFrom: "22:00", ActiveTo: "02:00", ProductIDs: []string{"md-1"}},
			}},
				fakeProducts{byID: map[string]contracts.Product{"md-1": {ID: "md-1", Name: "Milk", Price: 60}}},
			fakeStores{},
			newTestCache(t),
		).WithClock(func() time.Time { return now })
		out, _, err := svc.Home(context.Background(), "en", "")
		if err != nil {
			t.Fatal(err)
		}
		return out
	}

	ids := func(sections []contracts.HomeSection) map[string]bool {
		m := map[string]bool{}
		for _, s := range sections {
			m[s.ID] = true
		}
		return m
	}

	// 19:00 IST: the evening block is live, the morning block is not, the wrap window has not opened.
	at19 := ids(mk(time.Date(2026, 12, 6, 19, 0, 0, 0, istZone)))
	if !at19["always"] || !at19["evening"] || at19["morning"] || at19["lateNight"] {
		t.Fatalf("19:00 IST liveness = %+v", at19)
	}
	// 23:30 IST: the wrap window (22:00–02:00) is open and the evening block has closed.
	at2330 := ids(mk(time.Date(2026, 12, 6, 23, 30, 0, 0, istZone)))
	if !at2330["lateNight"] || at2330["evening"] {
		t.Fatalf("23:30 IST liveness = %+v", at2330)
	}
	// 10:00 IST: only the morning window.
	at10 := ids(mk(time.Date(2026, 12, 6, 10, 0, 0, 0, istZone)))
	if !at10["morning"] || !at10["always"] || at10["evening"] {
		t.Fatalf("10:00 IST liveness = %+v", at10)
	}
}

func TestSectionDistrictScoping(t *testing.T) {
	newSvc := func() *Service {
		return NewService(
			&fakeLayouts{sections: []contracts.SduiSection{
				{ID: "national", Title: "Everywhere", ProductIDs: []string{"md-1"}},
				{ID: "annanagar", Title: "Anna Nagar", DistrictIDs: []string{"annanagar"}, ProductIDs: []string{"md-1"}},
			}},
				fakeProducts{byID: map[string]contracts.Product{"md-1": {ID: "md-1", Name: "Milk", Price: 60}}},
			fakeStores{},
			newTestCache(t),
		)
	}
	for _, tc := range []struct {
		district string
		want     int
	}{
		{"annanagar", 2},
		{"velachery", 1},
		// An unresolved district never sees a scoped block: the feed does not guess a location.
		{"", 1},
	} {
		out, _, err := newSvc().Home(context.Background(), "en", tc.district)
		if err != nil {
			t.Fatal(err)
		}
		if len(out) != tc.want {
			t.Fatalf("district %q sections = %d, want %d", tc.district, len(out), tc.want)
		}
	}
}

func TestBannerSchedulesAndTapTargets(t *testing.T) {
	svc := NewService(
		&fakeLayouts{sections: []contracts.SduiSection{
			{ID: "heroHome", Title: "Highlights", Banners: []contracts.SduiBanner{
				{ID: "hb-live", Title: "Live", ImageURL: "https://img.example/live.jpg", Route: "faazio://mart/category/dairy", CouponCode: "MILK40"},
				{ID: "hb-night", Title: "Night", ImageURL: "https://img.example/night.jpg", ActiveFrom: "22:00", ActiveTo: "02:00"},
				{ID: "hb-morning", Title: "Morning", ImageURL: "https://img.example/morning.jpg", ActiveFrom: "09:00", ActiveTo: "11:00"},
			}},
		}},
		fakeProducts{},
		fakeStores{},
		newTestCache(t),
	).WithClock(func() time.Time { return time.Date(2026, 12, 6, 10, 0, 0, 0, istZone) })

	out, _, err := svc.Home(context.Background(), "en", "")
	if err != nil {
		t.Fatal(err)
	}
	slides := out[0].Banners
	if len(slides) != 2 {
		t.Fatalf("live slides = %d, want 2 (23:00 slide is outside its window)", len(slides))
	}
	if slides[0].ID != "hb-live" || slides[1].ID != "hb-morning" {
		t.Fatalf("slide order = %+v", slides)
	}
	if slides[0].Route != "faazio://mart/category/dairy" || slides[0].CouponCode != "MILK40" {
		t.Fatalf("tap target lost: %+v", slides[0])
	}
}

func TestDefaultLayoutCarriesMainHomeMeta(t *testing.T) {
	sections, err := defaultHomeSections()
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]contracts.SduiSection{}
	for _, s := range sections {
		byID[s.ID] = s
	}
	withCTA := 0
	for id, meta := range defaultSectionMeta {
		section, ok := byID[id]
		if !ok {
			continue
		}
		if section.TitleTa != meta.TitleTa {
			t.Fatalf("%s titleTa = %q", id, section.TitleTa)
		}
		if section.SeeAllRoute != meta.SeeAllRoute || section.SeeAllLabel != meta.SeeAllLabel {
			t.Fatalf("%s see-all = %q/%q", id, section.SeeAllLabel, section.SeeAllRoute)
		}
		if section.Sort != meta.Sort {
			t.Fatalf("%s sort = %q", id, section.Sort)
		}
		if meta.SeeAllRoute != "" {
			withCTA++
		}
	}
	if withCTA < 10 {
		t.Fatalf("default layout carries %d see-all CTAs, want >= 10", withCTA)
	}
}

func TestHeaderThemeSectorTilesValidate(t *testing.T) {
	withTheme := func(mutate func(map[string]any)) *ValidationError {
		var doc map[string]any
		if err := json.Unmarshal([]byte(seedLayoutJSON), &doc); err != nil {
			t.Fatal(err)
		}
		theme := doc["header_theme"].(map[string]any)
		theme["search_placeholders"] = []any{"Search for milk", "Search for biryani"}
		theme["sector_tiles"] = []any{
			map[string]any{"id": "mart_tile", "label": "Mart", "badge": "20 MINS", "accent_hex": "#1D4ED8", "app": "mart", "enabled": true},
			map[string]any{"id": "food_tile", "label": "Food", "accent_hex": "#B91C1C", "app": "food", "route": "faazio://food/home", "enabled": true},
		}
		mutate(doc)
		raw, err := json.Marshal(doc)
		if err != nil {
			t.Fatal(err)
		}
		_, verr := DecodePayload(raw)
		return verr
	}

	if verr := withTheme(func(map[string]any) {}); verr != nil {
		t.Fatalf("valid sector tiles rejected: %v", verr.Errors)
	}
	bad := withTheme(func(doc map[string]any) {
		tiles := doc["header_theme"].(map[string]any)["sector_tiles"].([]any)
		tiles[0].(map[string]any)["app"] = "grocery"
	})
	if bad == nil {
		t.Fatal("unknown sector app accepted")
	}
	dup := withTheme(func(doc map[string]any) {
		tiles := doc["header_theme"].(map[string]any)["sector_tiles"].([]any)
		tiles[1].(map[string]any)["id"] = "mart_tile"
	})
	if dup == nil {
		t.Fatal("duplicate sector tile id accepted")
	}
}
