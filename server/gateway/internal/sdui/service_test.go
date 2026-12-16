package sdui

import (
	"context"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/storehours"
)

// fakeLayouts serves one section list per surface, exactly as the Postgres document for that surface
// would: a published surface answers its own sections, an unpublished one its shipped layout.
type fakeLayouts struct {
	sections   []contracts.SduiSection
	byVertical map[string][]contracts.SduiSection
	version    int64
}

func (f *fakeLayouts) Home(_ context.Context, vertical string) ([]contracts.SduiSection, int64, error) {
	if sections, ok := f.byVertical[vertical]; ok {
		return sections, f.version, nil
	}
	return f.sections, f.version, nil
}

type fakeProducts struct {
	byID       map[string]contracts.Product
	newest     []contracts.Product
	discounted []contracts.Product
}

func (f fakeProducts) ByID(_ context.Context, id string) (contracts.Product, bool, error) {
	p, ok := f.byID[id]
	return p, ok, nil
}
func (f fakeProducts) ByIDs(_ context.Context, ids []string) ([]contracts.Product, error) {
	out := make([]contracts.Product, 0, len(ids))
	for _, id := range ids {
		if p, ok := f.byID[id]; ok {
			out = append(out, p)
		}
	}
	return out, nil
}
func (f fakeProducts) Search(context.Context, string, string, string, int) ([]contracts.Product, error) {
	return nil, nil
}

func (f fakeProducts) ByIDsScoped(ctx context.Context, ids []string, _ string) ([]contracts.Product, error) {
	return f.ByIDs(ctx, ids)
}

func (f fakeProducts) NewestApproved(_ context.Context, _ string, _ string, _ []string, limit int) ([]contracts.Product, error) {
	if len(f.newest) > limit {
		return f.newest[:limit], nil
	}
	return f.newest, nil
}
func (f fakeProducts) NewestDiscounted(_ context.Context, _ string, _ string, _ []string, limit int) ([]contracts.Product, error) {
	if len(f.discounted) > limit {
		return f.discounted[:limit], nil
	}
	return f.discounted, nil
}

type fakeStores struct {
	byID     map[string]contracts.Store
	topRated []contracts.Store
}

func (fakeStores) ByApp(context.Context, string) ([]contracts.Store, error) { return nil, nil }
func (f fakeStores) ByID(_ context.Context, id string) (contracts.Store, bool, error) {
	s, ok := f.byID[id]
	return s, ok, nil
}
func (f fakeStores) ByIDs(_ context.Context, ids []string) ([]contracts.Store, error) {
	out := make([]contracts.Store, 0, len(ids))
	for _, id := range ids {
		if s, ok := f.byID[id]; ok {
			out = append(out, s)
		}
	}
	return out, nil
}
func (f fakeStores) TopRatedStores(_ context.Context, _ string, _ string, _ []string, _ int, limit int) ([]contracts.Store, error) {
	if len(f.topRated) > limit {
		return f.topRated[:limit], nil
	}
	return f.topRated, nil
}

func TestHomeCompilesSectionsWithProducts(t *testing.T) {
	ctx := context.Background()
	c, err := cache.Connect(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	svc := NewService(
		&fakeLayouts{sections: []contracts.SduiSection{
			{ID: "deals", Title: "Deals", ProductIDs: []string{"md-1", "md-2"}},
			{ID: "empty", Title: "Empty", ProductIDs: []string{}},
			{ID: "mostRatedDining", Kind: "storeRail", Title: "Dining", StoreIDs: []string{"store-f1", "store-f2"}},
			// A section-plane hero id from an old document: the hero is a widget now, so it never compiles.
			{ID: "mainHero", Kind: "heroCarousel", Title: "Highlights"},
		}},
		fakeProducts{byID: map[string]contracts.Product{
			"md-1": {ID: "md-1", Name: "Milk", Price: 60},
			"md-2": {ID: "md-2", Name: "Bread", Price: 40},
		}},
		fakeStores{
			byID: map[string]contracts.Store{
				"store-f1": {ID: "store-f1", Name: "Hawker Lane"},
				"store-f2": {ID: "store-f2", Name: "Ramen House"},
			},
			topRated: []contracts.Store{{ID: "store-f2", Name: "Ramen House"}, {ID: "store-f1", Name: "Hawker Lane"}},
		},
		c,
	)

	sections, _, err := svc.Home(ctx, "en", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(sections) != 3 {
		t.Fatalf("sections = %d, want 3 (the retired hero section dropped)", len(sections))
	}
	if len(sections[0].Products) != 2 || sections[0].Products[0].ID != "md-1" {
		t.Fatalf("deals products = %+v", sections[0].Products)
	}
	if len(sections[1].Products) != 0 {
		t.Fatalf("empty section products = %+v", sections[1].Products)
	}
	// mostRatedDining is live-data-only now: the seeded store ids are ignored and the rail ranks the
	// district's rated restaurants from the store feeder instead.
	if len(sections[2].Stores) != 2 || sections[2].Stores[0].ID != "store-f2" {
		t.Fatalf("dining stores = %+v", sections[2].Stores)
	}
	for _, section := range sections {
		if section.ID == "mainHero" || section.Kind == "heroCarousel" {
			t.Fatalf("retired hero section leaked into the feed: %+v", section)
		}
	}
}

// The Mart/Food/Pharma rails share the layout document with Main Home; a section id that names a
// vertical (or a Studio-created one prefixed with it) must never reach the Home feed.
func TestHomeFeedWithholdsVerticalSections(t *testing.T) {
	got := homeFeed([]contracts.HomeSection{
		{SduiSection: contracts.SduiSection{ID: "adBanner"}},
		{SduiSection: contracts.SduiSection{ID: "martHero"}},
		{SduiSection: contracts.SduiSection{ID: "martDeals"}},
		{SduiSection: contracts.SduiSection{ID: "martEssentials"}},
		{SduiSection: contracts.SduiSection{ID: "foodHero"}},
		{SduiSection: contracts.SduiSection{ID: "foodSpecials"}},
		{SduiSection: contracts.SduiSection{ID: "pharmaHero"}},
		{SduiSection: contracts.SduiSection{ID: "mart_studio_new"}},
		{SduiSection: contracts.SduiSection{ID: "dealsOfDay"}},
		{SduiSection: contracts.SduiSection{ID: "diningSpecials"}},
	})
	want := []string{"dealsOfDay", "diningSpecials"}
	if len(got) != len(want) {
		t.Fatalf("home feed = %d sections (%+v), want %d", len(got), got, len(want))
	}
	for i, id := range want {
		if got[i].ID != id {
			t.Fatalf("home feed[%d] = %q, want %q", i, got[i].ID, id)
		}
	}
}

func TestMartCompilesOnlyMartSections(t *testing.T) {
	ctx := context.Background()
	c, err := cache.Connect(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	svc := NewService(
		&fakeLayouts{sections: []contracts.SduiSection{
			{ID: "martHero", Title: "Highlights"},
			{ID: "adBanner", Title: "Offers"},
			{ID: "martDeals", Title: "Deals", FillMode: "auto", Sort: "discount", ProductIDs: []string{"pin-only"}},
			{ID: "mostRatedDining", Kind: "storeRail", Title: "Dining", StoreIDs: []string{"store-f1"}},
			{ID: "martEssentials", Title: "Essentials", FillMode: "auto", ProductIDs: []string{"gr-p3"}},
		}},
		fakeProducts{
			byID: map[string]contracts.Product{
				"md-1":     {ID: "md-1", Name: "Milk", Price: 60},
				"gr-p3":    {ID: "gr-p3", Name: "Fresh Milk", Price: 75},
				"pin-only": {ID: "pin-only", Name: "Pinned Demo", Price: 10},
			},
			// Deals of the Day draws the discounted pool; once it runs short the rail tops up with
			// the newest approved rows (md-1 here), never the seeded pin.
			discounted: []contracts.Product{{ID: "sale-p1", Name: "Rice 5kg", Price: 399}},
			newest:     []contracts.Product{{ID: "md-1", Name: "Milk", Price: 60}},
		},
		fakeStores{
			byID:     map[string]contracts.Store{"store-f1": {ID: "store-f1"}},
			topRated: []contracts.Store{{ID: "store-f1"}},
		},
		c,
	)

	sections, _, err := svc.Mart(ctx, "en", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(sections) != 2 {
		t.Fatalf("sections = %d, want 2 (only Mart rails; the hero section is retired)", len(sections))
	}
	byID := map[string]contracts.HomeSection{}
	for _, s := range sections {
		byID[s.ID] = s
	}
	if _, ok := byID["martHero"]; ok {
		t.Fatalf("martHero leaked into the Mart feed")
	}
	if _, ok := byID["adBanner"]; ok {
		t.Fatalf("adBanner leaked into the Mart feed")
	}
	// martDeals is "Auto Discounted": it draws the discounted pool, tops up with the newest
	// approved rows, and never renders its seeded pin.
	dealRows := byID["martDeals"].Products
	if len(dealRows) != 2 {
		t.Fatalf("martDeals products = %+v, want the discounted + newest approved rows", dealRows)
	}
	seen := map[string]bool{}
	for _, row := range dealRows {
		if row.ID == "pin-only" {
			t.Fatalf("pinned demo id leaked into the auto rail: %+v", dealRows)
		}
		seen[row.ID] = true
	}
	if !seen["sale-p1"] || !seen["md-1"] {
		t.Fatalf("martDeals products = %+v, want sale-p1 and md-1", dealRows)
	}
	// martEssentials is pinned-off: the seeded "gr-p3" is replaced by the newest approved row.
	if len(byID["martEssentials"].Products) != 1 || byID["martEssentials"].Products[0].ID != "md-1" {
		t.Fatalf("martEssentials products = %+v", byID["martEssentials"].Products)
	}
}

func TestFoodCompilesOnlyFoodSections(t *testing.T) {
	ctx := context.Background()
	c, err := cache.Connect(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	svc := NewService(
		&fakeLayouts{sections: []contracts.SduiSection{
			{ID: "foodHero", Title: "Highlights"},
			{ID: "adBanner", Title: "Offers"},
			{ID: "martDeals", Title: "Deals", ProductIDs: []string{"md-1"}},
			{ID: "foodSpecials", Title: "Specials", ProductIDs: []string{"sp-1", "sp-2"}},
			{ID: "mostRatedDining", Title: "Dining", StoreIDs: []string{"store-f1", "store-f2"}},
			{ID: "mostRatedVenues", Kind: "storeRail", Title: "Top Rated", StoreIDs: []string{"tr-1", "tr-2"}},
		}},
		fakeProducts{byID: map[string]contracts.Product{
			"md-1": {ID: "md-1", Name: "Milk", Price: 60},
			"sp-1": {ID: "sp-1", Name: "Biryani", Price: 499},
			"sp-2": {ID: "sp-2", Name: "Dum Biryani", Price: 320},
		}},
		fakeStores{
			byID: map[string]contracts.Store{
				"store-f1": {ID: "store-f1"},
				"store-f2": {ID: "store-f2"},
			},
			topRated: []contracts.Store{{ID: "store-f2"}, {ID: "store-f1"}},
		},
		c,
	)

	sections, _, err := svc.Food(ctx, "en", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(sections) != 2 {
		t.Fatalf("sections = %d, want 2 (only Food rails; the hero section is retired)", len(sections))
	}
	byID := map[string]contracts.HomeSection{}
	for _, s := range sections {
		byID[s.ID] = s
	}
	if _, ok := byID["foodHero"]; ok {
		t.Fatalf("foodHero leaked into the Food feed")
	}
	if _, ok := byID["adBanner"]; ok {
		t.Fatalf("adBanner leaked into the Food feed")
	}
	if _, ok := byID["martDeals"]; ok {
		t.Fatalf("martDeals leaked into the Food feed")
	}
	// Food's venue rail is `mostRatedVenues`. It no longer shows the legacy Greenwood City `tr-*`
	// pins; the rail ranks the district's live restaurants from the store feeder.
	if got := byID["mostRatedVenues"].Stores; len(got) != 2 || got[0].ID != "store-f2" {
		t.Fatalf("mostRatedVenues stores = %+v", got)
	}
	if len(byID["foodSpecials"].Products) != 2 || byID["foodSpecials"].Products[0].ID != "sp-1" {
		t.Fatalf("foodSpecials products = %+v", byID["foodSpecials"].Products)
	}
}

func TestPharmaCompilesOnlyPharmaSections(t *testing.T) {
	ctx := context.Background()
	c, err := cache.Connect(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	svc := NewService(
		&fakeLayouts{sections: []contracts.SduiSection{
			{ID: "pharmaHero", Title: "Highlights"},
			{ID: "adBanner", Title: "Offers"},
			{ID: "martDeals", Title: "Deals", ProductIDs: []string{"md-1"}},
			{ID: "pharmaPopular", Title: "Popular Medicines", ProductIDs: []string{"ph-t1", "ph-c1"}},
			{ID: "pharmaEssentials", Title: "Health Essentials", ProductIDs: []string{"ph-om1"}},
		}},
		fakeProducts{byID: map[string]contracts.Product{
			"md-1":   {ID: "md-1", Name: "Milk", Price: 60},
			"ph-t1":  {ID: "ph-t1", Name: "Turmeric Gummies", Price: 810},
			"ph-c1":  {ID: "ph-c1", Name: "Tulsi Syrup", Price: 145},
			"ph-om1": {ID: "ph-om1", Name: "Omega-3", Price: 649},
		}},
		fakeStores{},
		c,
	)

	sections, _, err := svc.Pharma(ctx, "en", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(sections) != 2 {
		t.Fatalf("sections = %d, want 2 (only Pharma rails; the hero section is retired)", len(sections))
	}
	byID := map[string]contracts.HomeSection{}
	for _, s := range sections {
		byID[s.ID] = s
	}
	if _, ok := byID["pharmaHero"]; ok {
		t.Fatalf("pharmaHero leaked into the Pharma feed")
	}
	if _, ok := byID["adBanner"]; ok {
		t.Fatalf("adBanner leaked into the Pharma feed")
	}
	if _, ok := byID["martDeals"]; ok {
		t.Fatalf("martDeals leaked into the Pharma feed")
	}
	if len(byID["pharmaPopular"].Products) != 2 || byID["pharmaPopular"].Products[0].ID != "ph-t1" {
		t.Fatalf("pharmaPopular products = %+v", byID["pharmaPopular"].Products)
	}
	if len(byID["pharmaEssentials"].Products) != 1 || byID["pharmaEssentials"].Products[0].ID != "ph-om1" {
		t.Fatalf("pharmaEssentials products = %+v", byID["pharmaEssentials"].Products)
	}
}

func TestCampaignsCompileJoinsStoreAndProducts(t *testing.T) {
	ctx := context.Background()
	c, err := cache.Connect(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	svc := NewService(
		&fakeLayouts{sections: []contracts.SduiSection{
			{ID: "adBanner", Title: "Offers"},
			{ID: "hotBrandDeals", Title: "Deals of the day", Campaigns: []contracts.SduiCampaign{
				{ID: "camp-a", StoreID: "store-m1", ProductIDs: []string{"fm-m1", "fm-m2"}, Carousel: 1},
				{ID: "camp-b", StoreID: "store-m9", ProductIDs: []string{"fm-x1"}, Carousel: 2},
			}},
		}},
		fakeProducts{byID: map[string]contracts.Product{
			"fm-m1": {ID: "fm-m1", Name: "Phone Pro", Price: 89999},
			"fm-m2": {ID: "fm-m2", Name: "Flip 5G", Price: 69999},
			"fm-x1": {ID: "fm-x1", Name: "Missing Store Product", Price: 100},
		}},
		fakeStores{byID: map[string]contracts.Store{
			"store-m1": {ID: "store-m1", Name: "Darling Mobiles"},
		}},
		c,
	)

	campaigns, _, err := svc.Campaigns(ctx, "en")
	if err != nil {
		t.Fatal(err)
	}
	if len(campaigns) != 2 {
		t.Fatalf("campaigns = %d, want 2", len(campaigns))
	}
	a := campaigns[0]
	if a.ID != "camp-a" || a.Carousel != 1 || a.Store == nil || a.Store.ID != "store-m1" {
		t.Fatalf("camp-a = %+v", a)
	}
	if len(a.Products) != 2 || a.Products[0].ID != "fm-m1" {
		t.Fatalf("camp-a products = %+v", a.Products)
	}
	// Unknown store -> store omitted (products still join), never a fabricated store.
	b := campaigns[1]
	if b.Store != nil {
		t.Fatalf("camp-b store = %+v, want nil", b.Store)
	}
	if len(b.Products) != 1 || b.Products[0].ID != "fm-x1" {
		t.Fatalf("camp-b products = %+v", b.Products)
	}

	one, _, found, err := svc.Campaign(ctx, "en", "camp-b")
	if err != nil || !found {
		t.Fatalf("Campaign(camp-b) found=%v err=%v", found, err)
	}
	if one.ID != "camp-b" || one.Carousel != 2 {
		t.Fatalf("one = %+v", one)
	}
	if _, _, found, _ := svc.Campaign(ctx, "en", "nope"); found {
		t.Fatalf("unknown campaign should not be found")
	}
}

// TestAutoDiscountedReadsDiscountedPool pins the "Auto Discounted" data source: a section authored
// as sort=discount with no id-keyed recipe must fill from the discounted feeder, not merely rank
// newest approved rows by markdown.
func TestAutoDiscountedReadsDiscountedPool(t *testing.T) {
	ctx := context.Background()
	c, err := cache.Connect(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	mrp := int64(8000)
	svc := NewService(
		&fakeLayouts{sections: []contracts.SduiSection{
			{ID: "studioDealRail", Title: "Deals", Kind: "productRail", FillMode: "auto", Sort: "discount", Limit: 1},
			{ID: "studioFreshRail", Title: "Fresh", Kind: "productRail", FillMode: "auto", Sort: "newest", Limit: 1},
		}},
		fakeProducts{
			newest:     []contracts.Product{{ID: "md-new", Name: "New Bread", Price: 40}},
			discounted: []contracts.Product{{ID: "md-sale", Name: "Sale Milk", Price: 50, OriginalPrice: &mrp}},
		},
		fakeStores{},
		c,
	)

	sections, _, err := svc.Home(ctx, "en", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(sections) != 2 {
		t.Fatalf("sections = %d, want 2", len(sections))
	}
	if got := sections[0].Products; len(got) != 1 || got[0].ID != "md-sale" {
		t.Fatalf("auto-discounted products = %+v, want [md-sale]", got)
	}
	if got := sections[1].Products; len(got) != 1 || got[0].ID != "md-new" {
		t.Fatalf("auto-newest products = %+v, want [md-new]", got)
	}
}

// TestCachedFeedReevaluatesDayparting pins the cache-boundary bug: the compiled feed is cached under a
// key with no time bucket for TTLSdui (300s), so a window that closed after the write must be re-decided
// on the cached read — otherwise a breakfast rail lingers through dinner, or appears minutes late.
func TestCachedFeedReevaluatesDayparting(t *testing.T) {
	now := time.Date(2026, 12, 8, 21, 0, 0, 0, istZone)
	cached := []contracts.HomeSection{
		{SduiSection: contracts.SduiSection{ID: "breakfast", ActiveFrom: "07:00", ActiveTo: "10:30"}},
		{SduiSection: contracts.SduiSection{ID: "dinner", ActiveWindows: []storehours.TimeSlot{{Start: "19:00", End: "23:00"}}}},
		{SduiSection: contracts.SduiSection{ID: "always"}},
	}
	got := revalidateCached(cached, "", now)
	if len(got) != 2 {
		t.Fatalf("revalidated sections = %d (%v), want 2", len(got), got)
	}
	if got[0].ID != "dinner" || got[1].ID != "always" {
		t.Fatalf("revalidated order = [%s %s], want [dinner always]", got[0].ID, got[1].ID)
	}
}

// TestSectionLiveActiveWindows: one section row can carry a breakfast and a dinner window; it is live
// inside any one of them and dark between them, without duplicating the section's title and CTA.
func TestSectionLiveActiveWindows(t *testing.T) {
	section := contracts.SduiSection{
		ID: "specials",
		ActiveWindows: []storehours.TimeSlot{
			{Start: "07:00", End: "10:30"},
			{Start: "19:00", End: "23:00"},
		},
	}
	cases := map[string]struct {
		at   int
		live bool
	}{
		"breakfast": {8, true},
		"afternoon": {15, false},
		"dinner":    {20, true},
		"late":      {23, false},
	}
	for name, c := range cases {
		at := time.Date(2026, 12, 8, c.at, 0, 0, 0, istZone)
		if got := SectionLive(section, "", at); got != c.live {
			t.Fatalf("%s at %02d:00 live = %v, want %v", name, c.at, got, c.live)
		}
	}
	// No windows authored means all day, never "off".
	if !SectionLive(contracts.SduiSection{ID: "all-day"}, "", time.Date(2026, 12, 8, 3, 0, 0, 0, istZone)) {
		t.Fatal("a section with no windows must be live all day")
	}
}


// A store rail ranks the vendors of its own surface: a Mart rail must never be filled with dining
// venues, a Food rail stays dining, and a Main Home rail stays the cross-app surface.
func TestStoreRailFillsFromItsOwnSurface(t *testing.T) {
	cases := []struct {
		vertical string
		id       string
		want     contracts.App
	}{
		{verticalMart, "martStores1", contracts.AppMart},
		{verticalFood, "foodStores1", contracts.AppFood},
		{verticalPharma, "pharmaStores1", contracts.AppPharma},
		{verticalHome, "stores1", ""},
	}
	for _, tc := range cases {
		rule, ok := sectionFill(contracts.SduiSection{ID: tc.id, Kind: "storeRail", Vertical: tc.vertical})
		if !ok {
			t.Fatalf("%s: store rail is not fillable", tc.id)
		}
		if rule.app != tc.want || !rule.stores {
			t.Fatalf("%s: rule = %+v, want app %q and stores", tc.id, rule, tc.want)
		}
	}
}

// "Curated Pins" ships exactly the authored rows in the authored order, and a pinned store rail
// ships exactly the authored stores — no auto-filled row is appended behind them.
func TestPinnedFillKeepsOnlyAuthoredRows(t *testing.T) {
	ctx := context.Background()
	c, err := cache.Connect(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	svc := NewService(
		&fakeLayouts{sections: []contracts.SduiSection{
			{ID: "martRail1", Kind: "productRail", Vertical: verticalMart, FillMode: "pinned",
				ProductIDs: []string{"md-1"}},
			{ID: "martStores1", Kind: "storeRail", Vertical: verticalMart, FillMode: "pinned",
				StoreIDs: []string{"store-f1"}},
		}},
		fakeProducts{
			byID:   map[string]contracts.Product{"md-1": {ID: "md-1", Name: "Milk", Price: 60}},
			newest: []contracts.Product{{ID: "md-2", Name: "Bread", Price: 40}},
		},
		fakeStores{
			byID:     map[string]contracts.Store{"store-f1": {ID: "store-f1"}},
			topRated: []contracts.Store{{ID: "store-f2"}},
		},
		c,
	)
	sections, _, err := svc.Mart(ctx, "en", "")
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]contracts.HomeSection{}
	for _, s := range sections {
		byID[s.ID] = s
	}
	if rows := byID["martRail1"].Products; len(rows) != 1 || rows[0].ID != "md-1" {
		t.Fatalf("pinned rail rows = %+v, want the authored md-1 only", rows)
	}
	if rows := byID["martStores1"].Stores; len(rows) != 1 || rows[0].ID != "store-f1" {
		t.Fatalf("pinned store rail = %+v, want the authored store-f1 only", rows)
	}
}

// A located request bounds every item/store rail to the 25 km service radius when the Studio left
// MaxDistanceKm at 0, and leaves editorial rails (chips, audience grid, nearby pins) untouched. A dish
// rail follows its venue store's distance too.
func TestLocatedRequestDefaultsItemRailsTo25Km(t *testing.T) {
	ctx := context.Background()
	c, err := cache.Connect(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	latNear, lngNear := 17.44, 78.38
	// ~51 km north of the shopper: outside the 25 km default (and any authored band here).
	latFar := 17.9
	svc := NewService(
		&fakeLayouts{},
		fakeProducts{},
		fakeStores{byID: map[string]contracts.Store{
			"store-near": {ID: "store-near", Latitude: &latNear, Longitude: &lngNear},
			"store-far":  {ID: "store-far", Latitude: &latFar, Longitude: &lngNear},
		}},
		c,
	)
	sections := []contracts.HomeSection{
		{SduiSection: contracts.SduiSection{ID: "deals", Kind: "productRail", Title: "Deals"},
			Products: []contracts.Product{{ID: "near-p", StoreID: "store-near"}, {ID: "far-p", StoreID: "store-far"}}},
		{SduiSection: contracts.SduiSection{ID: "dining", Kind: "storeRail", Title: "Dining"},
			Stores: []contracts.Store{{ID: "store-near"}, {ID: "store-far"}}},
		{SduiSection: contracts.SduiSection{ID: "filterFeed", Kind: "chipGrid", Title: "Discover"},
			Products: []contracts.Product{{ID: "near-p", StoreID: "store-near"}, {ID: "far-p", StoreID: "store-far"}}},
	}
	out, err := svc.applyDistance(ctx, sections, GeoPoint{Lat: latNear, Lng: lngNear})
	if err != nil {
		t.Fatal(err)
	}
	if got := out[0].Products; len(got) != 1 || got[0].ID != "near-p" {
		t.Fatalf("product rail = %+v, want only the store within 25 km", got)
	}
	if got := out[1].Stores; len(got) != 1 || got[0].ID != "store-near" {
		t.Fatalf("store rail = %+v, want only the store within 25 km", got)
	}
	if got := out[2].Products; len(got) != 2 {
		t.Fatalf("chip grid = %+v, want the editorial rail untouched", got)
	}
	// An authored limit still replaces the 25 km default.
	custom := []contracts.HomeSection{{
		SduiSection: contracts.SduiSection{ID: "deals", Kind: "productRail", MaxDistanceKm: 5},
		Products:    sections[0].Products,
	}}
	out, err = svc.applyDistance(ctx, custom, GeoPoint{Lat: latNear, Lng: lngNear})
	if err != nil {
		t.Fatal(err)
	}
	if got := out[0].Products; len(got) != 1 || got[0].ID != "near-p" {
		t.Fatalf("authored 5 km rail = %+v", got)
	}
	// The dish rail is bounded by its venue store's distance.
	dishSections := []contracts.HomeSection{{
		SduiSection: contracts.SduiSection{ID: "foodSpecials", Kind: "dishRail"},
		Dishes: []contracts.DishCard{
			{DishID: "d-near", VenueID: "store-near"},
			{DishID: "d-far", VenueID: "store-far"},
		},
	}}
	out, err = svc.applyDistance(ctx, dishSections, GeoPoint{Lat: latNear, Lng: lngNear})
	if err != nil {
		t.Fatal(err)
	}
	if got := out[0].Dishes; len(got) != 1 || got[0].DishID != "d-near" {
		t.Fatalf("dish rail = %+v, want only the dish within 25 km", got)
	}
}
