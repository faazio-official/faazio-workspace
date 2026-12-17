// Package sdui compiles ID-only Home layouts into rendered sections. It composes the
// catalog + directory + reco contexts through contracts interfaces only.
package sdui

import (
	"context"
	"errors"
	"log/slog"
	"sort"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/storehours"
)

// cachedHome is the internal Valkey value: compiled sections + the layout version the ETag derives
// from. The key/TTL are unchanged (caching-cloudflare-valkey.md §5); only the value shape is.
type cachedHome struct {
	Version  int64                   `json:"version"`
	Sections []contracts.HomeSection `json:"sections"`
}

// Service compiles the Home feed.
type Service struct {
	layouts  contracts.LayoutSource
	products contracts.ProductReader
	stores   contracts.StoreReader
	cache    *cache.Cache
	// feeder/dishes are optional: nil means the rail serves its admin-pinned ids only (the
	// pre-auto-fill behaviour), so a deployment without these readers keeps working.
	feeder contracts.ProductFeeder
	dishes contracts.DishReader
	// sponsored and sales are optional paid/ranking sources. Nil means a section that asks for
	// sponsored slots or "most_bought" simply serves its organic order — never an invented one.
	sponsored contracts.SponsoredSource
	sales     contracts.ProductSalesRanker
	// now is the clock the IST dayparting window is evaluated against. Nil means time.Now; tests
	// pin it so a scheduled section's liveness is deterministic.
	now func() time.Time
}

// clock returns the service clock (time.Now unless a test pinned one).
func (s *Service) clock() time.Time {
	if s.now != nil {
		return s.now()
	}
	return time.Now()
}

// WithClock pins the clock IST dayparting is evaluated against. Tests use it; production never does.
func (s *Service) WithClock(now func() time.Time) *Service {
	s.now = now
	return s
}

// NewService builds the SDUI service. The layout source is the only section store; a publish goes
// through the same Postgres control store that serves the header theme and widgets.
func NewService(layouts contracts.LayoutSource, products contracts.ProductReader, stores contracts.StoreReader, c *cache.Cache) *Service {
	return &Service{layouts: layouts, products: products, stores: stores, cache: c}
}

// WithAutoFill attaches the district-scoped readers that fill a rail beyond its pinned ids. Passing
// a nil interface for either side leaves that rail pinned-only. It returns the service so main can
// chain it onto NewService.
func (s *Service) WithAutoFill(feeder contracts.ProductFeeder, dishes contracts.DishReader) *Service {
	s.feeder = feeder
	s.dishes = dishes
	return s
}

// WithSponsored attaches the inline-ads source the compile pass interleaves into every organic
// product/food rail that has not switched the rail's toggle off. Nil (or an empty district) leaves
// every rail organic.
func (s *Service) WithSponsored(source contracts.SponsoredSource) *Service {
	s.sponsored = source
	return s
}

// WithSalesRanker attaches the order-volume source behind sort "most_bought". Nil keeps the
// feeder's newest-first order instead of guessing a ranking.
func (s *Service) WithSalesRanker(ranker contracts.ProductSalesRanker) *Service {
	s.sales = ranker
	return s
}

// layoutSections reads one surface's published sections: the district's own document when it has
// one, otherwise PAN_INDIA. Both the compiled feed and the admin read go through it, so one publish
// reaches every reader.
//
// The fallback is enforced here as well, not only inside the source: a scoped read that answers
// "not found" must still serve the surface's layout. Otherwise one district without an override
// document turns GET /sdui/home into a blanket 503 for the shoppers in it. A genuine read failure —
// an unavailable database — still returns the error so the endpoint can log it.
func (s *Service) layoutSections(ctx context.Context, vertical, district string) ([]contracts.SduiSection, int64, error) {
	district = contracts.CanonicalDistrict(district)
	if district == "" {
		return s.layouts.Home(ctx, vertical)
	}
	src, ok := s.layouts.(contracts.DistrictLayoutSource)
	if !ok {
		// A wiring gap, not a DB answer: say so instead of pretending the district has no override.
		slog.WarnContext(ctx, "sdui: layout source has no district support, serving the global document",
			"vertical", vertical, "district", district)
		return s.layouts.Home(ctx, vertical)
	}
	sections, version, err := src.HomeFor(ctx, vertical, district)
	if err == nil && len(sections) > 0 {
		return sections, version, nil
	}
	// A real database failure is never converted into "the district has no override": it reaches the
	// caller, which answers 503. Only the store's own not-found/reset answers fall through.
	if err != nil && !errors.Is(err, contracts.ErrLayoutNotFound) {
		return nil, 0, err
	}
	slog.WarnContext(ctx, "sdui: no district layout, serving the PAN_INDIA document",
		"vertical", vertical, "district", district, "err", err)
	return s.layouts.Home(ctx, vertical)
}

// foodSectionIDs are the shipped Food layout's ids: the curated "Today's Special" dish order and the
// "Top Rated Restaurants" store rail (`mostRatedVenues`, ranked from `directory.stores` with
// `app = 'FOOD'` — the single restaurant source since 0206, distinct from Home's cross-app
// `mostRatedDining`), served on their own endpoint (`GET /sdui/food`) so Food gets independent
// curation and an independent payload/ETag from Home and Mart. The hero banner is the `hero_food`
// widget on the widget plane, never a section.
//
// A published Food document is authoritative: every section it carries (any Studio-authored id,
// in its Studio order) is compiled for the vertical, and this set only decides ownership for a
// document that predates the section-level `vertical` field — plus the shipped fallback layout when
// nothing is published for the surface.
var foodSectionIDs = map[string]struct{}{
	"foodSpecials":    {},
	"mostRatedVenues": {},
}

// pharmaSectionIDs is the Pharma feed's allowlist: the curated OTC "Popular Medicines" order, and
// the "Health Essentials" product rail, served on their own endpoint (`GET /sdui/pharma`) so Pharma
// gets independent curation and an independent payload/ETag from Home. The hero is the `hero_pharma`
// widget on the widget plane. Rx-gated categories are never referenced here.
var pharmaSectionIDs = map[string]struct{}{
	"pharmaPopular":    {},
	"pharmaEssentials": {},
}

// discoverChipLeaves maps each "Discover" chip (the filterFeed rail on Main Home) to the real
// taxonomy.categories leaves it filters on. "For You" carries no leaf list, so it means the newest
// ACTIVE products across the whole district rather than one subcategory.
var discoverChipLeaves = map[string][]string{
	"forYou": nil,
	// No fashion / home-appliance leaves exist in taxonomy v3 yet, and fastFood / hotMeals are FOOD
	// dishes (directory.menus) that this product grid cannot render, so these four stay
	// district-wide newest rather than inventing a leaf. Gap tracked in KNOWN_GAPS.md.
	"trendy":         nil,
	"fashion":        nil,
	"homeAppliances": nil,
	"fastFood":       nil,
	"hotMeals":       nil,
	"snacks":         {"sub_v3_sm_snacks", "sub_v3_sm_biscuit_and_cookies", "sub_v3_sm_chocolate_and_candy"},
	"skincare":       {"sub_v3_sm_personal_care", "sub_v3_sm_cosmetics"},
	"freshVeggies":   {"sub_v3_sm_vegetables", "sub_v3_vegetable", "sub_v3_sm_fruits", "sub_v3_fruits"},
	"coughSyrup":     {"sub_ph2_general_medicine_cough_syrups", "sub_ph2_otc_wellness_otc_cough_drops", "sub_ph2_pediatric_care_pediatric_cough_syrup", "sub_cough"},
}

// railFill is the auto-fill recipe for one Home/Mart/Food/Pharma rail: which app's newest approved
// rows top it up, whether the discounted subset leads (Deals of the Day), whether the source is
// directory.menus dishes instead of catalog products (Today's Special), which taxonomy leaves the
// read is restricted to, and whether it ranks live stores instead of products (dining rails).
type railFill struct {
	app        contracts.App
	discounted bool
	dishes     bool
	// taxonomy restricts the product/dish read to these taxonomy.categories leaves. Empty = every
	// subcategory of the app, which is what a deals or "newest" rail wants.
	taxonomy []string
	// stores makes the rail rank live stores of the district instead of products (dining rails).
	stores bool
	// minDishes is the minimum ACTIVE dish count a store needs before it may lead a dining rail.
	minDishes int
}

// replacePins is gone with the id-keyed recipes: a rail's contents come from what the Studio
// published for it (kind, taxonomy leaves, fill mode, sort, limit), never from its literal id.

// railFillLimit is how many cards an auto-filled rail carries when the section does not set a limit
// (the admin editor can override it per rail). It is also the horizontal-rail cap the phone draws.
const railFillLimit = 12

// railLimitFor is the row cap a rail honours. The `dishRail` and `productRail` widgets are the
// 10–12 card horizontal rails the customer app draws: an unset limit defaults to railFillLimit (12)
// and a larger authored limit is capped at it, so a Studio-authored rail never ships a 30-card
// horizontal strip. Every other widget keeps its own authored limit.
func railLimitFor(section contracts.SduiSection) int {
	limit := section.Limit
	if section.Kind == "dishRail" || section.Kind == "productRail" {
		if limit <= 0 || limit > railFillLimit {
			return railFillLimit
		}
	}
	if limit <= 0 {
		return railFillLimit
	}
	return limit
}

// dishDiscountPercent is a dish card's markdown percentage, derived only from an authored MRP above
// the price. Mirrors discountPercent for products.
func dishDiscountPercent(d contracts.DishCard) int64 {
	if d.Original == nil || *d.Original <= d.Price || *d.Original == 0 {
		return 0
	}
	return (*d.Original - d.Price) * 100 / *d.Original
}

// ratingValue unwraps an optional rating so a row without one keeps the zero value.
func ratingValue(r *float64) float64 {
	if r == nil {
		return 0
	}
	return *r
}

// sortDishes orders a rail's dishes by the section's metric: "discount" leads with the biggest
// markdown, "top_rated" with the highest rating and "price_asc" with the cheapest dish; every other
// mode ("newest", "most_bought", the zero value) keeps the feeder's newest-approval order. A copy is
// sorted so the cached per-scope pool is never mutated.
func sortDishes(rows []contracts.DishCard, order string) []contracts.DishCard {
	if len(rows) < 2 || order == "" || order == "newest" || order == "most_bought" {
		return rows
	}
	sorted := append([]contracts.DishCard(nil), rows...)
	switch order {
	case "discount":
		sort.SliceStable(sorted, func(i, j int) bool {
			di, dj := dishDiscountPercent(sorted[i]), dishDiscountPercent(sorted[j])
			if di != dj {
				return di > dj
			}
			return sorted[i].DishID < sorted[j].DishID
		})
	case "top_rated":
		sort.SliceStable(sorted, func(i, j int) bool {
			ri, rj := ratingValue(sorted[i].Rating), ratingValue(sorted[j].Rating)
			if ri != rj {
				return ri > rj
			}
			return sorted[i].DishID < sorted[j].DishID
		})
	case "price_asc":
		sort.SliceStable(sorted, func(i, j int) bool {
			if sorted[i].Price != sorted[j].Price {
				return sorted[i].Price < sorted[j].Price
			}
			return sorted[i].DishID < sorted[j].DishID
		})
	default:
		return rows
	}
	return sorted
}

// retiredKinds are the widget presets this plane no longer serves: `adShelves` and `adRail` were the
// standalone paid shelves, replaced by inline sponsored cards inside the organic rails (0208).
// `heroCarousel` was the old section-plane hero; banners are served only by the widget plane's
// `HERO_PROMO_BANNER` now, so any stored hero section is dropped instead of reaching a feed.
// The kinds stay valid on legacy documents so one old publish still compiles its rails.
var retiredKinds = map[string]bool{
	"adShelves":    true,
	"adRail":       true,
	"heroCarousel": true,
}

// fillableKinds are the locked widget presets that resolve their own rows from the catalog. A section
// published with one of these kinds is filled even when it has no id-keyed recipe, so a Studio-created
// rail ("New arrivals", "Fresh picks", "Biryani nights") behaves exactly like a built-in one.
// `dishRail` is the Food counterpart of `productRail`: its rows are `directory.menus` dishes, not
// catalog products, so a Food rail can show what a restaurant actually published.
var fillableKinds = map[string]bool{
	"productRail":  true,
	"dishRail":     true,
	"audienceGrid": true,
	"chipGrid":     true,
	"storeRail":    true,
}

// verticalApp maps a surface to the catalog app its rails read. Main Home is the cross-app surface
// (`""` = every app), so a rail authored there is never pinned to one catalog.
func verticalApp(vertical string) contracts.App {
	switch vertical {
	case verticalMart:
		return contracts.AppMart
	case verticalFood:
		return contracts.AppFood
	case verticalPharma:
		return contracts.AppPharma
	}
	return ""
}

// sectionApp picks the catalog app a section fills from. A store rail reads the vendors of its own
// surface, so a Mart store rail ranks Mart shops and a Food store rail ranks dining venues. Legacy ids
// keep their app through their prefix; everything else on a vertical surface fills from that surface's
// app, and Main Home fills from every app.
func sectionApp(section contracts.SduiSection) contracts.App {
	if section.Kind == "storeRail" {
		return verticalApp(surfaceOf(section))
	}
	switch {
	case strings.HasPrefix(section.ID, "food"):
		return contracts.AppFood
	case strings.HasPrefix(section.ID, "pharma"):
		return contracts.AppPharma
	case surfaceOf(section) == verticalHome:
		return ""
	default:
		return verticalApp(surfaceOf(section))
	}
}

// seeAllVerticalFor names the surface a section's "View all" CTA drills into. A vertical compile
// names its own surface; a Main Home compile derives it from the widget kind, because a dish or store
// rail still lists Food rows there. Mirrors the Studio's `deriveAutoSeeAllRoute`.
func seeAllVerticalFor(vertical string, section contracts.SduiSection) string {
	switch vertical {
	case verticalMart, verticalFood, verticalPharma:
		return vertical
	}
	switch section.Kind {
	case "dishRail", "storeRail":
		return verticalFood
	}
	if sectionApp(section) == contracts.AppPharma {
		return verticalPharma
	}
	return verticalMart
}

// autoSeeAllRoute derives the trailing CTA destination for a section published with a label but no
// route (every document written before auto-wiring). A picked category or sub-category drills into
// that vertical's category list, a store rail opens its venue list (`faazio://food` on Food), and a
// metric-only rail (discount / newest / top rated) opens the deals list for its own section id.
func autoSeeAllRoute(vertical string, section contracts.SduiSection) string {
	target := seeAllVerticalFor(vertical, section)
	if len(section.TaxonomyCategoryIDs) > 0 {
		if id := strings.TrimSpace(section.TaxonomyCategoryIDs[0]); id != "" {
			return "faazio://" + target + "/category/" + id
		}
	}
	if section.Kind == "storeRail" {
		if target == verticalFood {
			return "faazio://food"
		}
		return "faazio://" + target + "/stores"
	}
	return "faazio://deals/section/" + section.ID
}

// sectionFill resolves the fill recipe of a published section from what the Studio authored for it
// (`kind`, `taxonomyCategoryIds`, `fillMode`, `sort`). There are no id-keyed recipes: a rail's
// contents come from its own authored fields, so renaming a rail never changes what it shows.
//
// A rail authored on Main Home is not pinned to one catalog app: Main Home merchandises across MART,
// FOOD and PHARMA, so its pool is every active app's rows and the pinned ids, taxonomy leaves and
// sort decide what shows.
func sectionFill(section contracts.SduiSection) (railFill, bool) {
	taxonomyDriven := len(section.TaxonomyCategoryIDs) > 0
	autoMode := dropPins(section.FillMode) || section.FillMode == "pinned_auto"
	if !taxonomyDriven && !autoMode && !fillableKinds[section.Kind] {
		return railFill{}, false
	}
	rule := railFill{app: sectionApp(section)}
	// "Auto Discounted" is authored as sort=discount: the pool must come from the discounted
	// feeder, not from newest approved rows merely ranked by markdown.
	rule.discounted = section.Sort == "discount"
	if section.Kind == "storeRail" {
		rule.stores = true
	}
	// A dish rail fills from directory.menus, never from catalog.products: a Food seller has no
	// catalogue row at all (the gateway refuses one), so a product rail on the Food screen would
	// serve the legacy migrated rows and never the dish the restaurant actually published today.
	if section.Kind == "dishRail" {
		rule.dishes = true
	}
	if taxonomyDriven {
		rule.taxonomy = section.TaxonomyCategoryIDs
	}
	// The dining rails' dish-count rule is a Food rule: only the Food store read requires menus.
	if rule.stores && rule.app == contracts.AppFood && rule.minDishes == 0 {
		rule.minDishes = 10
	}
	return rule, true
}

// taxonomyPinsDropped reports whether a section ignores its pinned ids: an explicit "auto" mode or a
// live taxonomy list, which always wins over a demo pin.
func taxonomyPinsDropped(section contracts.SduiSection) bool {
	return dropPins(section.FillMode) || len(section.TaxonomyCategoryIDs) > 0
}

// verticalSectionIDs is the union of the Food and Pharma allowlists. Those rails belong to their own
// screens, so the Main Home feed must never serve them.
var verticalSectionIDs = func() map[string]struct{} {
	out := make(map[string]struct{}, len(foodSectionIDs)+len(pharmaSectionIDs))
	for _, set := range []map[string]struct{}{foodSectionIDs, pharmaSectionIDs} {
		for id := range set {
			out[id] = struct{}{}
		}
	}
	return out
}()


// verticalOwned reports whether a section belongs to a vertical feed rather than Main Home. A
// Studio-created section names its surface explicitly (`vertical`), so that wins; a document that
// predates the field keeps the id-prefix ownership the feeds were built around.
func verticalOwned(section contracts.SduiSection) bool {
	if v := strings.ToLower(strings.TrimSpace(section.Vertical)); v != "" {
		return v != verticalHome
	}
	if _, ok := verticalSectionIDs[section.ID]; ok {
		return true
	}
	return strings.HasPrefix(section.ID, "mart") || strings.HasPrefix(section.ID, "food") || strings.HasPrefix(section.ID, "pharma")
}

// homeFeed is the compiled layout minus every vertical-owned section and any retired hero section.
func homeFeed(sections []contracts.HomeSection) []contracts.HomeSection {
	out := make([]contracts.HomeSection, 0, len(sections))
	for _, section := range sections {
		if verticalOwned(section.SduiSection) || retiredKinds[KindOf(section.SduiSection)] {
			continue
		}
		out = append(out, section)
	}
	return out
}

// Home returns the compiled Home feed (ID-only sections + joined products) and the layout version.
// district scopes every auto-filled rail to the shopper's active district; empty means nationwide.
// Mart/Food/Pharma sections stay out of it even though they share the layout document.
func (s *Service) Home(ctx context.Context, locale, district string) ([]contracts.HomeSection, int64, error) {
	district = contracts.CanonicalDistrict(district)
	sections, version, err := s.compile(ctx, verticalHome, locale, district, cache.SduiHome(localeOrDefault(locale), district))
	if err != nil {
		return nil, 0, err
	}
	return homeFeed(sections), version, nil
}

// Mart returns the compiled Mart sections of the Mart document joined to the catalog, and the
// layout version. Cached separately from the Home feed.
func (s *Service) Mart(ctx context.Context, locale, district string) ([]contracts.HomeSection, int64, error) {
	return s.compile(ctx, verticalMart, locale, district, cache.SduiMart(localeOrDefault(locale), district))
}

// Food returns the compiled Food sections of the Food document joined to the directory/catalog, and
// the layout version. Cached separately from the Home feed.
func (s *Service) Food(ctx context.Context, locale, district string) ([]contracts.HomeSection, int64, error) {
	return s.compile(ctx, verticalFood, locale, district, cache.SduiFood(localeOrDefault(locale), district))
}

// HomeGeo / MartGeo / FoodGeo are the located variants of Home / Mart / Food: a request that carries
// the shopper's coordinate bounds every item/store section server-side — the section's authored
// MaxDistanceKm, or the 25 km service radius when it authored none. The cache is still shared
// per locale+district and holds the unfiltered feed — the coordinate is never part of a cache key.
func (s *Service) HomeGeo(ctx context.Context, locale, district string, geo *GeoPoint) ([]contracts.HomeSection, int64, error) {
	sections, version, err := s.compileWith(ctx, verticalHome, locale, district, cache.SduiHome(localeOrDefault(locale), district), geo)
	if err != nil {
		return nil, 0, err
	}
	return homeFeed(sections), version, nil
}

func (s *Service) MartGeo(ctx context.Context, locale, district string, geo *GeoPoint) ([]contracts.HomeSection, int64, error) {
	return s.compileWith(ctx, verticalMart, locale, district, cache.SduiMart(localeOrDefault(locale), district), geo)
}

func (s *Service) FoodGeo(ctx context.Context, locale, district string, geo *GeoPoint) ([]contracts.HomeSection, int64, error) {
	return s.compileWith(ctx, verticalFood, locale, district, cache.SduiFood(localeOrDefault(locale), district), geo)
}

// Pharma returns the compiled Pharma sections of the Pharma document joined to the catalog, and the
// layout version. Cached separately from the Home feed.
func (s *Service) Pharma(ctx context.Context, locale, district string) ([]contracts.HomeSection, int64, error) {
	return s.PharmaGeo(ctx, locale, district, nil)
}

// PharmaGeo is the located variant of Pharma: a request that carries the shopper's coordinate bounds
// every Pharma item rail to the section's authored MaxDistanceKm, or the 25 km service radius when it
// authored none (the same rule HomeGeo/MartGeo/FoodGeo apply).
func (s *Service) PharmaGeo(ctx context.Context, locale, district string, geo *GeoPoint) ([]contracts.HomeSection, int64, error) {
	return s.compileWith(ctx, verticalPharma, locale, district, cache.SduiPharma(localeOrDefault(locale), district), geo)
}

// cachedCampaigns is the internal Valkey value for the anon editorial-campaign projection.
type cachedCampaigns struct {
	Version   int64                    `json:"version"`
	Campaigns []contracts.CampaignView `json:"campaigns"`
}

type cachedCampaign struct {
	Version  int64                  `json:"version"`
	Campaign contracts.CampaignView `json:"campaign"`
}

// Campaigns returns the compiled editorial campaigns (every section's ID-only campaign definitions
// joined to their store + products), plus the layout version. Anon merchandising read, cached apart
// from the SDUI feeds and purged write-around on publish.
func (s *Service) Campaigns(ctx context.Context, locale string) ([]contracts.CampaignView, int64, error) {
	locale = localeOrDefault(locale)
	key := cache.HomeCampaigns(locale)
	var cached cachedCampaigns
	if s.cache.GetJSON(ctx, key, &cached) {
		restampCampaigns(cached.Campaigns, s.clock())
		return cached.Campaigns, cached.Version, nil
	}
	sections, version, err := s.layouts.Home(ctx, verticalHome)
	if err != nil {
		return nil, 0, err
	}
	views, err := s.compileCampaigns(ctx, sections)
	if err != nil {
		return nil, 0, err
	}
	restampCampaigns(views, s.clock())
	s.cache.SetJSON(ctx, key, cachedCampaigns{Version: version, Campaigns: views}, cache.TTLHomeCampaign)
	return views, version, nil
}

// Campaign returns one compiled editorial campaign by id (found=false when unknown) plus the layout
// version. Reads the per-id cache first, else derives from the (cached) list.
func (s *Service) Campaign(ctx context.Context, locale, id string) (contracts.CampaignView, int64, bool, error) {
	locale = localeOrDefault(locale)
	key := cache.HomeCampaign(locale, id)
	var cached cachedCampaign
	if s.cache.GetJSON(ctx, key, &cached) {
		restampProducts(cached.Campaign.Products, s.clock())
		return cached.Campaign, cached.Version, true, nil
	}
	views, version, err := s.Campaigns(ctx, locale)
	if err != nil {
		return contracts.CampaignView{}, 0, false, err
	}
	for _, v := range views {
		if v.ID == id {
			s.cache.SetJSON(ctx, key, cachedCampaign{Version: version, Campaign: v}, cache.TTLHomeCampaign)
			return v, version, true, nil
		}
	}
	return contracts.CampaignView{}, version, false, nil
}

// compileCampaigns joins every section's campaign definitions to their store + products in one batch
// (de-duplicated across sections), preserving section then campaign then product order.
func (s *Service) compileCampaigns(ctx context.Context, sections []contracts.SduiSection) ([]contracts.CampaignView, error) {
	type def struct {
		campaign contracts.SduiCampaign
	}
	var defs []def
	productSeen := map[string]struct{}{}
	productIDs := make([]string, 0)
	storeSeen := map[string]struct{}{}
	storeIDs := make([]string, 0)
	for _, section := range sections {
		for _, c := range section.Campaigns {
			defs = append(defs, def{campaign: c})
			for _, id := range c.ProductIDs {
				if _, ok := productSeen[id]; ok {
					continue
				}
				productSeen[id] = struct{}{}
				productIDs = append(productIDs, id)
			}
			if c.StoreID != "" {
				if _, ok := storeSeen[c.StoreID]; !ok {
					storeSeen[c.StoreID] = struct{}{}
					storeIDs = append(storeIDs, c.StoreID)
				}
			}
		}
	}
	productsByID := map[string]contracts.Product{}
	if len(productIDs) > 0 {
		products, err := s.products.ByIDs(ctx, productIDs)
		if err != nil {
			return nil, err
		}
		for _, p := range products {
			productsByID[p.ID] = p
		}
	}
	storesByID := map[string]contracts.Store{}
	if len(storeIDs) > 0 {
		stores, err := s.stores.ByIDs(ctx, storeIDs)
		if err != nil {
			return nil, err
		}
		for _, st := range stores {
			storesByID[st.ID] = st
		}
	}
	out := make([]contracts.CampaignView, 0, len(defs))
	for _, d := range defs {
		products := make([]contracts.Product, 0, len(d.campaign.ProductIDs))
		for _, id := range d.campaign.ProductIDs {
			if p, ok := productsByID[id]; ok {
				products = append(products, p)
			}
		}
		view := contracts.CampaignView{
			ID:       d.campaign.ID,
			Carousel: d.campaign.Carousel,
			StoreID:  d.campaign.StoreID,
			Products: products,
		}
		if st, ok := storesByID[d.campaign.StoreID]; ok {
			store := st
			view.Store = &store
		}
		out = append(out, view)
	}
	return out, nil
}

func localeOrDefault(locale string) string {
	if locale == "" {
		return "en"
	}
	return locale
}

// compile joins one layout's sections to the catalog/directory and caches the result. `only`, when
// non-nil, keeps just the allow-listed section ids (the Mart projection); the layout version and
// ETag semantics are shared with the full Home feed.
func (s *Service) compile(ctx context.Context, vertical, locale, district, cacheKey string) ([]contracts.HomeSection, int64, error) {
	return s.compileWith(ctx, vertical, locale, district, cacheKey, nil)
}

// GeoPoint is the shopper's coordinate for distance-bounded rails. Both zero (or nil) means the
// request carries no location: no radius is applied at all (the shopper sees the combined
// all-districts feed) and nothing is guessed.
type GeoPoint struct {
	Lat float64
	Lng float64
}

// compileWith is compile plus the optional shopper location. The layout is cached per locale+district
// (a shopper's coordinate must never key the cache), so the cache always holds the unfiltered
// compiled feed and a located request re-filters a copy per request: one stores batch read, no
// catalog join. That keeps a located read from ever baking one shopper's radius into the shared
// cache, so a no-fix request still gets every district and another shopper's coordinate is
// measured against their own position.
func (s *Service) compileWith(ctx context.Context, vertical, locale, district, cacheKey string, geo *GeoPoint) ([]contracts.HomeSection, int64, error) {
	if locale == "" {
		locale = "en"
	}
	now := s.clock()
	var cached cachedHome
	if s.cache.GetJSON(ctx, cacheKey, &cached) {
		// The cached feed was filtered against the clock at write time, but liveness is a property of
		// the clock, not the catalog. Re-deciding it here makes a section appear and disappear on the
		// exact minute its IST window (or ActiveWindows set) opens or closes, instead of up to TTLSdui
		// (300s) late.
		out := revalidateCached(cached.Sections, district, now)
		if geo != nil {
			filtered, err := s.applyDistance(ctx, out, *geo)
			if err != nil {
				return nil, 0, err
			}
			out = filtered
		}
		restampAvailability(out, now)
		return out, cached.Version, nil
	}
	sections, version, err := s.layoutSections(ctx, vertical, district)
	if err != nil {
		return nil, 0, err
	}
	// One published layout serves all five languages: the authored `*_i18n` maps are resolved into
	// the plain copy the phone renders before the join and before the cache write, so the cached
	// body (keyed per locale) is already in the requested language and a cached read needs no pass.
	sections = localizedSections(sections, locale)
	out, err := s.compileDraftWith(ctx, sections, district, vertical, nil)
	if err != nil {
		return nil, 0, err
	}
	s.cache.SetJSON(ctx, cacheKey, cachedHome{Version: version, Sections: out}, cache.TTLSdui)
	if geo != nil {
		filtered, err := s.applyDistance(ctx, out, *geo)
		if err != nil {
			return nil, 0, err
		}
		out = filtered
	}
	return out, version, nil
}

// revalidateCached re-applies IST liveness to a cached feed. The join is already done, so this is an
// in-memory pass; retired sections (including the old hero carousel) are dropped so a pre-deploy
// cached body can never leak one after the upgrade.
func revalidateCached(sections []contracts.HomeSection, district string, now time.Time) []contracts.HomeSection {
	out := make([]contracts.HomeSection, 0, len(sections))
	for _, section := range sections {
		if retiredKinds[KindOf(section.SduiSection)] || !SectionLive(section.SduiSection, district, now) {
			continue
		}
		out = append(out, section)
	}
	return out
}

// defaultServiceRadiusKm is the straight-line service radius every item/store rail promises when the
// Studio left its MaxDistanceKm at 0: a located shopper never sees an item or shop more than 25 km
// away, whatever a single section authored. It matches SERVICE_RADIUS_KM on the phone and the nearby
// read's 25 km default, so one number bounds every surface.
const defaultServiceRadiusKm = 25

// defaultRadiusKinds are the section kinds whose rows are items or shops and therefore follow the
// 25 km service radius when the section authored no MaxDistanceKm. Editorial kinds (chips, audience
// grid, promo cards, nearby-offer pins) carry their own authored scope and are never bounded here.
var defaultRadiusKinds = map[string]bool{
	"productRail": true,
	"dishRail":    true,
	"storeRail":   true,
	"recentRail":  true,
}

// withinDefaultRadius reports whether a section's rows follow the 25 km service radius when it
// authored no MaxDistanceKm. A legacy row whose kind is still empty after normalization counts
// when it carries item/store rows — it is one of the same rails, just published before `kind`.
func withinDefaultRadius(section contracts.HomeSection) bool {
	kind := KindOf(section.SduiSection)
	if defaultRadiusKinds[kind] {
		return true
	}
	if kind == "" {
		return len(section.Products) > 0 || len(section.Stores) > 0 || len(section.Dishes) > 0
	}
	return false
}

// applyDistance bounds every item/store section to its authored MaxDistanceKm — or the 25 km service
// radius when the section authored none (0) — keeping only the products, dishes and stores whose
// shop is within that straight-line band of the shopper. An editorial section (chips, audience grid,
// nearby-offer pins, promo cards) is never touched. A row whose store coordinates are unknown is
// dropped: an unverifiable row is not "probably close enough", and a rail that empties collapses
// (HideWhenEmpty) rather than showing rows outside the radius.
func (s *Service) applyDistance(ctx context.Context, sections []contracts.HomeSection, geo GeoPoint) ([]contracts.HomeSection, error) {
	if s.stores == nil {
		return sections, nil
	}
	limits := make(map[int]float64, len(sections))
	for i, section := range sections {
		limit := section.MaxDistanceKm
		if limit <= 0 {
			if !withinDefaultRadius(section) {
				continue
			}
			limit = defaultServiceRadiusKm
		}
		limits[i] = limit
	}
	if len(limits) == 0 {
		return sections, nil
	}
	ids := make([]string, 0, 32)
	seen := make(map[string]struct{}, 32)
	add := func(id string) {
		if id == "" {
			return
		}
		if _, ok := seen[id]; ok {
			return
		}
		seen[id] = struct{}{}
		ids = append(ids, id)
	}
	for i := range sections {
		if _, ok := limits[i]; !ok {
			continue
		}
		for _, p := range sections[i].Products {
			add(p.StoreID)
		}
		for _, st := range sections[i].Stores {
			add(st.ID)
		}
		for _, d := range sections[i].Dishes {
			add(d.VenueID)
		}
	}
	if len(ids) == 0 {
		return sections, nil
	}
	stores, err := s.stores.ByIDs(ctx, ids)
	if err != nil {
		return nil, err
	}
	distance := make(map[string]float64, len(stores))
	for _, store := range stores {
		if store.Latitude == nil || store.Longitude == nil {
			continue
		}
		distance[store.ID] = haversineKm(geo.Lat, geo.Lng, *store.Latitude, *store.Longitude)
	}
	out := make([]contracts.HomeSection, len(sections))
	copy(out, sections)
	for i := range out {
		limit, ok := limits[i]
		if !ok {
			continue
		}
		products := make([]contracts.Product, 0, len(out[i].Products))
		for _, p := range out[i].Products {
			if d, ok := distance[p.StoreID]; ok && d <= limit {
				products = append(products, p)
			}
		}
		stores := make([]contracts.Store, 0, len(out[i].Stores))
		for _, st := range out[i].Stores {
			if d, ok := distance[st.ID]; ok && d <= limit {
				stores = append(stores, st)
			}
		}
		dishes := make([]contracts.DishCard, 0, len(out[i].Dishes))
		for _, dish := range out[i].Dishes {
			if d, ok := distance[dish.VenueID]; ok && d <= limit {
				dishes = append(dishes, dish)
			}
		}
		out[i].Products = products
		out[i].Stores = stores
		out[i].Dishes = dishes
	}
	return out, nil
}

// maxInlineAds caps how many bought items one rail interleaves, whichever rail it is.
const maxInlineAds = 4

// inlineAdsWanted reports whether a section may carry inline sponsored cards: only an organic
// product or food rail, and only while the Studio has not switched the rail's toggle off (nil = ON).
// A store rail, grid, chip feed or banner plane never carries one.
func inlineAdsWanted(section contracts.HomeSection) bool {
	if section.InlineAds != nil && !*section.InlineAds {
		return false
	}
	if section.Kind != "productRail" && section.Kind != "" {
		return false
	}
	rule, ok := sectionFill(section.SduiSection)
	return ok && !rule.stores
}

// applySponsored injects up to maxInlineAds bought items into every organic product/food rail that
// allows them (0208). A candidate is matched strictly by the rail's vertical, the rail's taxonomy when
// it filters by one, the shopper's district (enforced by the ads read) and the item's own IST window.
// The cards are interleaved between two or three organic rows and carry the server's "Ad" flag, the
// slot they were bought through and the impression token a click bills with.
func (s *Service) applySponsored(ctx context.Context, sections []contracts.HomeSection, district string) ([]contracts.HomeSection, error) {
	if s.sponsored == nil || district == "" {
		return sections, nil
	}
	wanted := false
	for _, section := range sections {
		if inlineAdsWanted(section) {
			wanted = true
			break
		}
	}
	if !wanted {
		return sections, nil
	}
	// One ads read per vertical ("" = every vertical, what a Main Home rail asks for).
	pools := map[string][]contracts.SponsoredAd{}
	load := func(vertical string) ([]contracts.SponsoredAd, error) {
		if rows, ok := pools[vertical]; ok {
			return rows, nil
		}
		rows, err := s.sponsored.LiveInline(ctx, vertical, district)
		if err != nil {
			return nil, err
		}
		pools[vertical] = rows
		return rows, nil
	}
	out := make([]contracts.HomeSection, len(sections))
	copy(out, sections)
	for i := range out {
		section := &out[i]
		if !inlineAdsWanted(*section) {
			continue
		}
		rule, _ := sectionFill(section.SduiSection)
		rows, err := load(string(rule.app))
		if err != nil {
			return nil, err
		}
		if len(rows) == 0 {
			continue
		}
		// A dish rail interleaves dishes, a product rail products: the two card shapes are not
		// interchangeable, so a DISH ad never lands in a product grid (or the reverse).
		wantDish := len(section.Dishes) > 0 || rule.dishes
		if wantDish {
			section.Dishes = interleaveSponsored(section.Dishes,
				dishAds(rows, section, maxInlineAds))
			continue
		}
		section.Products = interleaveSponsored(section.Products,
			productAds(rows, section, maxInlineAds))
	}
	return out, nil
}

// productAds builds the sponsored product cards a rail may take: the item is a PRODUCT, it is not
// already an organic row of this rail, it is inside its own IST window, and — when the rail filters by
// taxonomy — its leaf or its leaf's parent is one of the rail's categories.
func productAds(rows []contracts.SponsoredAd, section *contracts.HomeSection, limit int) []contracts.Product {
	chosen := make([]contracts.Product, 0, limit)
	for _, ad := range rows {
		if len(chosen) >= limit {
			break
		}
		if ad.ItemType != "PRODUCT" || ad.ProductID == "" {
			continue
		}
		if !categoryMatches(ad, section.TaxonomyCategoryIDs) {
			continue
		}
		if containsProduct(section.Products, ad.ProductID) || containsProduct(chosen, ad.ProductID) {
			continue
		}
		chosen = append(chosen, contracts.Product{
			ID:                 ad.ProductID,
			App:                contracts.App(ad.Vertical),
			Name:               ad.Name,
			NameTA:             ad.NameTA,
			Price:              ad.Price,
			OriginalPrice:      ad.OriginalPrice,
			Rating:             ratingOf(ad),
			Emoji:              ad.Emoji,
			Image:              ad.Image,
			Shop:               ad.StoreName,
			StoreID:            ad.StoreID,
			OpenTime:           ad.OpenTime,
			CloseTime:          ad.CloseTime,
			ManualClosed:       ad.ManualClosed,
			IsOpen:             ad.IsOpen,
			AvailabilitySlots:  ad.Availability,
			// No stock row: the serve read already dropped a closed store, an out-of-stock item and
			// an item outside its IST window, and restampAvailability recomputes IsAvailableNow for
			// this injected row — so the card claims nothing the ads read did not verify.
			TaxonomyCategoryID: ad.SubCategoryID,
			ParentCategoryID:   ad.ParentCategoryID,
			IsSponsored:        true,
			SlotID:             ad.SlotID,
			ImpressionToken:    ad.ImpressionToken,
		})
	}
	return chosen
}

// dishAds is productAds for a Food rail: only DISH items, rendered as the rail's own dish card.
func dishAds(rows []contracts.SponsoredAd, section *contracts.HomeSection, limit int) []contracts.DishCard {
	chosen := make([]contracts.DishCard, 0, limit)
	seen := map[string]struct{}{}
	for _, d := range section.Dishes {
		seen[d.DishID] = struct{}{}
	}
	for _, ad := range rows {
		if len(chosen) >= limit {
			break
		}
		if ad.ItemType != "DISH" || ad.ProductID == "" {
			continue
		}
		if !categoryMatches(ad, section.TaxonomyCategoryIDs) {
			continue
		}
		if _, dup := seen[ad.ProductID]; dup {
			continue
		}
		seen[ad.ProductID] = struct{}{}
		chosen = append(chosen, contracts.DishCard{
			DishID:            ad.ProductID,
			VenueID:           ad.StoreID,
			Venue:             ad.StoreName,
			Name:              ad.Name,
			NameTA:            ad.NameTA,
			Price:             ad.Price,
			Original:          ad.OriginalPrice,
			Image:             ad.Image,
			Rating:            ad.Rating,
			InStock:           true,
			AvailabilitySlots: ad.Availability,
			OpenTime:          ad.OpenTime,
			CloseTime:         ad.CloseTime,
			ManualClosed:      ad.ManualClosed,
			IsOpen:            ad.IsOpen,
			IsSponsored:       true,
			SlotID:            ad.SlotID,
			ImpressionToken:   ad.ImpressionToken,
		})
	}
	return chosen
}

// categoryMatches reports whether an ad belongs to a rail's taxonomy filter. A rail with no category
// filter matches every active campaign of its vertical; a filtered rail matches the ad item's leaf or the
// leaf's parent category (a rail targeted at a root covers its children).
func categoryMatches(ad contracts.SponsoredAd, taxonomy []string) bool {
	if len(taxonomy) == 0 {
		return true
	}
	if ad.SubCategoryID == "" && ad.ParentCategoryID == "" {
		return false
	}
	for _, id := range taxonomy {
		if id == ad.SubCategoryID || id == ad.ParentCategoryID {
			return true
		}
	}
	return false
}

// ratingOf unwraps the optional rating so a card without one keeps the zero value.
func ratingOf(ad contracts.SponsoredAd) float64 {
	if ad.Rating == nil {
		return 0
	}
	return *ad.Rating
}

// containsProduct reports whether id is already in rows.
func containsProduct(rows []contracts.Product, id string) bool {
	for _, p := range rows {
		if p.ID == id {
			return true
		}
	}
	return false
}

// interleaveSponsored places the paid rows between the organic ones: the first after two organic
// cards, then after every two or three, alternating — so a rail never opens with an ad and two ads are
// never adjacent. Every organic row keeps its position relative to the others.
func interleaveSponsored[T any](organic, paid []T) []T {
	out := make([]T, 0, len(organic)+len(paid))
	oi, pi := 0, 0
	slot, step := 2, 2
	for oi < len(organic) || pi < len(paid) {
		if pi < len(paid) && oi > 0 && len(out) >= slot {
			out = append(out, paid[pi])
			pi++
			slot = len(out) + step
			step = 5 - step
			continue
		}
		if oi < len(organic) {
			out = append(out, organic[oi])
			oi++
			continue
		}
		out = append(out, paid[pi])
		pi++
	}
	return out
}

// rankBySales orders a rail's rows by recent paid-order unit volume. The copy keeps the shared fill
// pool (sliced by other rails) untouched.
func (s *Service) rankBySales(ctx context.Context, rows []contracts.Product) ([]contracts.Product, error) {
	if s.sales == nil || len(rows) < 2 {
		return rows, nil
	}
	ids := make([]string, 0, len(rows))
	for _, p := range rows {
		ids = append(ids, p.ID)
	}
	counts, err := s.sales.SalesCounts(ctx, ids)
	if err != nil {
		return nil, err
	}
	sorted := append([]contracts.Product(nil), rows...)
	sort.SliceStable(sorted, func(i, j int) bool {
		ci, cj := counts[sorted[i].ID], counts[sorted[j].ID]
		if ci != cj {
			return ci > cj
		}
		return sorted[i].ID < sorted[j].ID
	})
	return sorted, nil
}

// compileDraft runs the compile pass over an in-memory section document: the same normalize, IST
// window / district filter, batch join and fill-source cascade the live feed uses, with no cache
// read and no cache write. The Studio's preview endpoint calls it with an unsaved draft, so a super
// admin sees what the app would render for `fillMode: "auto"` before anything is published.
func (s *Service) compileDraft(ctx context.Context, sections []contracts.SduiSection, district, vertical string) ([]contracts.HomeSection, error) {
	return s.compileDraftWith(ctx, sections, district, vertical, nil)
}

// compileDraftWith is compileDraft plus the optional shopper location (distance thresholds).
//
// `vertical` names the surface being compiled: the scoped documents already contain only their own
// screen's sections, but a section that names another vertical (or, on a legacy mixed document, owns
// another vertical's ids) is dropped here. This keeps a Mart publish from ever leaking a Mart rail
// onto Food now that the allowlist no longer decides ownership — and, unlike the allowlist, it keeps
// a Studio-authored rail whose id nobody predicted.
func (s *Service) compileDraftWith(ctx context.Context, sections []contracts.SduiSection, district, vertical string, geo *GeoPoint) ([]contracts.HomeSection, error) {
	// Legacy documents predate the kind field; normalize here so the feed (and the Studio) always
	// reads an explicit kind, then drop the sections outside their IST window / district scope.
	sections = NormalizeKinds(sections)
	now := s.clock()
	live := make([]contracts.SduiSection, 0, len(sections))
	for _, section := range sections {
		// Hidden sections stay in the document so the Studio's visibility toggle survives publish +
		// reload; every compiled feed drops them here, so the phone never receives one.
		if section.Hidden {
			continue
		}
		// Retired ad widgets never reach the phone: a standalone ad shelf/rail is gone with 0208 —
		// paid items are interleaved into the organic rails instead — so a document that still
		// carries one serves nothing for it rather than an empty shelf.
		if retiredKinds[section.Kind] {
			continue
		}
		if !SectionLive(section, district, now) {
			continue
		}
		live = append(live, section)
	}
	sections = live
	if vertical != "" {
		kept := make([]contracts.SduiSection, 0, len(sections))
		for _, section := range sections {
			if surfaceOf(section) != vertical {
				continue
			}
			kept = append(kept, section)
		}
		sections = kept
	}

	// One batch join across every section's product ids (was one round-trip per section). The read
	// is district-scoped so a pin only resolves where that product is actually sold, and the fill
	// sources are loaded once per app rather than once per rail.
	byID, err := s.productsByID(ctx, sections, district)
	if err != nil {
		return nil, err
	}
	// Dining rails reference stores instead of products; join them in the same pass.
	storesByID, err := s.storesByID(ctx, sections)
	if err != nil {
		return nil, err
	}
	fills, err := s.railFillSource(ctx, sections, district)
	if err != nil {
		return nil, err
	}

	out := make([]contracts.HomeSection, 0, len(sections))
	for _, section := range sections {
		products := make([]contracts.Product, 0, len(section.ProductIDs))
		rule, filled := sectionFill(section)
		// "Curated Pins" means exactly the authored ids, in the authored order: a pinned rail never
		// grows live rows behind them, so the Studio's data-source mode says what the app draws.
		pinnedOnly := section.FillMode == "pinned"
		// A rail whose contents come from live data only never renders a seeded demo card: its pins
		// are dropped, so an empty district shows an empty rail, not a fake one.
		if !taxonomyPinsDropped(section) {
			for _, id := range section.ProductIDs {
				if p, ok := byID[id]; ok {
					products = append(products, p)
				}
			}
		}
		rendered := contracts.HomeSection{SduiSection: section}
		// A CTA published before auto-wiring carries a label with no route: derive it here from the
		// same category / kind / metric rule the Studio uses, so an older document still opens its
		// full list instead of a dead control.
		if rendered.SeeAllLabel != "" && rendered.SeeAllRoute == "" {
			rendered.SeeAllRoute = autoSeeAllRoute(vertical, section)
		}
		limit := railLimitFor(section)
		if filled && !pinnedOnly {
			products = append(products, fills.top(rule, section.ID, section.Sort, limit)...)
			if rule.dishes {
				// The Food rail is the same 10–12 card horizontal strip as a product rail: order the
				// dishes by the section's metric, then apply the row cap the section authored.
				dishes := sortDishes(fills.dishes(section.ID), section.Sort)
				if len(dishes) > limit {
					dishes = dishes[:limit]
				}
				rendered.Dishes = dishes
				rendered.Cuisines = fills.cuisines(section.ID)
			}
			if len(section.Chips) > 0 {
				// Discover: the server owns each chip's rows now. Chip ids are curated leaves, so a
				// chip shows its own subcategory window (and "For You" the district's newest) instead
				// of the legacy pinned id lists in the layout document.
				chipIDs := make([]string, 0, len(section.Chips))
				for _, chip := range section.Chips {
					chipIDs = append(chipIDs, chip.ID)
				}
				byChip := fills.chipsFor(section.ID, chipIDs, limit)
				chips := make([]contracts.SduiChip, len(rendered.Chips))
				copy(chips, rendered.Chips)
				for i, chip := range chips {
					pool, ok := byChip[chip.ID]
					if !ok {
						continue
					}
					ids := make([]string, 0, len(pool))
					for _, p := range pool {
						ids = append(ids, p.ID)
					}
					chips[i].ProductIDs = ids
				}
				rendered.Chips = chips
			}
		}
		// A "most_bought" rail ranks its whole pool by recent paid-order volume before the variant fold
		// and the row cap, so the cap keeps the genuinely best-selling rows rather than the newest ones.
		if section.Sort == "most_bought" {
			products, err = s.rankBySales(ctx, products)
			if err != nil {
				return nil, err
			}
		}
		// One card per variant group on every section, filled or pinned: a rail, grid, feed or
		// "recently viewed" row never repeats one product once per pack, and every surviving card
		// carries HasVariants so its Add reads its options. Folding before the limit means siblings
		// cannot eat a slot the group's single card should hold.
		products = contracts.CollapseVariants(products)
		// The published `limit` is the section's row cap whatever filled it. A pinned-ahead rail used
		// to ship every curated pin regardless, so Studio's "max rows" said one thing and the app
		// drew another; the cap now applies to pinned and filled alike (0 = the compile default).
		if len(products) > limit {
			products = products[:limit]
		}
		stores := make([]contracts.Store, 0, len(section.StoreIDs))
		// A pinned store rail keeps exactly the stores the admin picked; a filled one ranks the live
		// vendors of its own surface. The two never mix.
		if !(filled && rule.stores) || pinnedOnly {
			for _, id := range section.StoreIDs {
				if st, ok := storesByID[id]; ok {
					stores = append(stores, st)
				}
			}
		}
		if filled && rule.stores && !pinnedOnly {
			stores = fills.stores(section.ID, section.Sort, limit)
			if len(stores) == 0 {
				stores = make([]contracts.Store, 0)
			}
		}
		if section.HideWhenEmpty == nil && filled {
			// Dynamic rails collapse by default: a district with no rows renders 0px, never a shell.
			hide := true
			rendered.HideWhenEmpty = &hide
		}
		rendered.Products = products
		rendered.Stores = stores
		out = append(out, rendered)
	}
	// Distance first (an out-of-range row must not consume a paid slot), then the paid promotion.
	if geo != nil {
		out, err = s.applyDistance(ctx, out, *geo)
		if err != nil {
			return nil, err
		}
	}
	out, err = s.applySponsored(ctx, out, district)
	if err != nil {
		return nil, err
	}
	restampAvailability(out, now)
	return out, nil
}

// PreviewDraft compiles an unsaved section draft against the live catalog and store readers. It is
// read-only by construction: no layout document is written and the feed cache is never touched, so
// the Studio can preview any arrangement — including a `fillMode: "auto"` rail — before publishing.
// `locale` resolves the draft's `*_i18n` maps, so the Studio previews the same language it will
// publish in rather than always English.
func (s *Service) PreviewDraft(ctx context.Context, district, locale string, sections []contracts.SduiSection) ([]contracts.HomeSection, error) {
	return s.compileDraft(ctx, localizedSections(sections, locale), district, "")
}

// restampAvailability re-evaluates every card's IST selling window at serve time. The compiled feed
// is cached for TTLSdui, but "open right now" is a property of the clock, not of the catalog: the
// stored flags are correct only at cache-write time. The store window and the item slots travel with
// each card, so the current answer is one pure call away.
//
// The seller's pause (0199) is absolute: a card whose shop is paused reads closed no matter what its
// window says. That makes the flag self-healing even if a pause lands between a feed recompile and
// this restamp, so no card can promise an order a paused shop would refuse.
func restampAvailability(sections []contracts.HomeSection, now time.Time) {
	for i := range sections {
		restampProducts(sections[i].Products, now)
		for j := range sections[i].Dishes {
			d := &sections[i].Dishes[j]
			if d.ManualClosed {
				d.IsAvailableNow, d.NextAvailableAt, d.IsOpen = false, "", false
				continue
			}
			d.IsAvailableNow, d.NextAvailableAt = restampItem(
				d.OpenTime, d.CloseTime, d.AvailabilitySlots, d.IsOpen, now)
		}
	}
}

// restampProducts is restampAvailability for a bare product list (campaign carousels).
func restampProducts(products []contracts.Product, now time.Time) {
	for i := range products {
		p := &products[i]
		if p.ManualClosed {
			p.IsAvailableNow, p.NextAvailableAt, p.IsOpen = false, "", false
			continue
		}
		p.IsAvailableNow, p.NextAvailableAt = restampItem(
			p.OpenTime, p.CloseTime, p.AvailabilitySlots, p.IsOpen, now)
	}
}

// restampItem re-evaluates ONE card's selling window at serve time. The restamp is about the clock,
// not about re-deciding the shop: `shopOpen` is the verdict the gateway already stamped on the row
// (live, approved, unpaused, inside the hours or a running hours override — 0213), so an open shop is
// fed to the item rule as an override that ends in a moment. That keeps an item's own slots as the
// finer authority without ever re-opening a shop the server has already called closed, and a closed
// shop still gets its next-window label rather than an empty card.
func restampItem(open, close string, slots []storehours.TimeSlot, shopOpen bool, now time.Time) (bool, string) {
	if !shopOpen {
		_, next := storehours.IsItemAvailable(false, nil, nil, open, close, slots, now)
		return false, next
	}
	overrideUntil := now.Add(time.Second)
	return storehours.IsItemAvailable(false, nil, &overrideUntil, open, close, slots, now)
}

// restampCampaigns keeps anon campaign carousels on the same "as of now" footing as the rails.
func restampCampaigns(views []contracts.CampaignView, now time.Time) {
	for i := range views {
		restampProducts(views[i].Products, now)
	}
}

// dropPins reports whether a rail ignores its admin-pinned ids entirely ("auto" mode).
func dropPins(fillMode string) bool { return fillMode == "auto" }

// fillSource is the per-app auto-fill pool computed once per compile pass: the newest approved rows
// of each app (and, for Food, the newest dishes + cuisine pills). Rails slice from it, so twelve
// auto-filled rails cost one query per app instead of twelve.
type fillSource struct {
	// byRail is the pool one rail draws from, keyed by rail id so two rails that share an app but
	// not a taxonomy (Daily Essentials vs Deals of the Day) never render the same rows.
	byRail map[string][]contracts.Product
	// chips is the per-chip pool for the Discover rail, keyed by chip id.
	chips          map[string][]contracts.Product
	storesByRail   map[string][]contracts.Store
	dishesByRail   map[string][]contracts.DishCard
	cuisinesByRail map[string][]contracts.CuisinePill
}

// top returns the rail's rows trimmed to limit. order ranks the whole pool before trimming, so a
// "top_rated" rail shows the highest-rated rows in the district rather than the newest ones sorted.
// The pool slice is never mutated: a copy is sorted.
func (f fillSource) top(rule railFill, railID, order string, limit int) []contracts.Product {
	pool := f.byRail[railID]
	if order != "" && order != "newest" && len(pool) > 1 {
		sorted := append([]contracts.Product(nil), pool...)
		SortProducts(sorted, order)
		pool = sorted
	}
	if len(pool) > limit {
		return pool[:limit]
	}
	return pool
}

func (f fillSource) chipsFor(railID string, chipIDs []string, limit int) map[string][]contracts.Product {
	out := make(map[string][]contracts.Product, len(chipIDs))
	for _, id := range chipIDs {
		// Fold sibling packs before the slice: a multi-pack listing must not consume two chip slots.
		pool := contracts.CollapseVariants(f.chips[railID+"|"+id])
		if len(pool) > limit {
			pool = pool[:limit]
		}
		out[id] = pool
	}
	return out
}

// stores returns the store rail's rows trimmed to limit, ranked by order before trimming.
func (f fillSource) stores(railID, order string, limit int) []contracts.Store {
	pool := f.storesByRail[railID]
	if order == "top_rated" && len(pool) > 1 {
		sorted := append([]contracts.Store(nil), pool...)
		SortStores(sorted, order)
		pool = sorted
	}
	if len(pool) > limit {
		return pool[:limit]
	}
	return pool
}

func (f fillSource) dishes(railID string) []contracts.DishCard { return f.dishesByRail[railID] }

func (f fillSource) cuisines(railID string) []contracts.CuisinePill { return f.cuisinesByRail[railID] }

// poolKey identifies one district read: same app, same discounted flag and same taxonomy leaf set
// share a query, so Daily Essentials (two rails, one leaf list) costs the database one round-trip.
func poolKey(app contracts.App, discounted bool, taxonomy []string) string {
	key := string(app)
	if discounted {
		key += "|deal"
	}
	if len(taxonomy) > 0 {
		sorted := append([]string(nil), taxonomy...)
		sort.Strings(sorted)
		key += "|" + strings.Join(sorted, ",")
	}
	return key
}

// railFillSource loads the newest approved catalogue rows each auto-filled rail draws from, scoped to
// the shopper's district and to the rail's taxonomy leaves. Apps without a feeder, and a deployment
// without the optional readers, yield empty pools — the rail then renders empty rather than falling
// back to seeded demo ids.
func (s *Service) railFillSource(ctx context.Context, sections []contracts.SduiSection, district string) (fillSource, error) {
	src := fillSource{
		byRail:         map[string][]contracts.Product{},
		chips:          map[string][]contracts.Product{},
		storesByRail:   map[string][]contracts.Store{},
		dishesByRail:   map[string][]contracts.DishCard{},
		cuisinesByRail: map[string][]contracts.CuisinePill{},
	}
	limit := railFillLimit
	for _, section := range sections {
		if section.Limit > limit {
			limit = section.Limit
		}
	}
	dishRails := false
	hasStores := false
	for _, section := range sections {
		rule, ok := sectionFill(section)
		if !ok {
			continue
		}
		if rule.dishes {
			dishRails = true
		}
		if rule.stores {
			hasStores = true
		}
	}
	feeder := s.feeder
	if feeder == nil {
		feeder, _ = s.products.(contracts.ProductFeeder)
	}
	rater, _ := s.stores.(contracts.StoreFeeder)
	if rater == nil && s.dishes != nil {
		// The directory repo is wired as a DishReader; it also ranks stores.
		rater, _ = s.dishes.(contracts.StoreFeeder)
	}
	pools := map[string][]contracts.Product{}
	if feeder != nil {
		// One read per distinct (app, discounted, taxonomy) recipe, then each rail slices its pool.
		load := func(rule railFill) ([]contracts.Product, error) {
			key := poolKey(rule.app, rule.discounted, rule.taxonomy)
			if pool, ok := pools[key]; ok {
				return pool, nil
			}
			rows := []contracts.Product{}
			var err error
			if rule.discounted {
				rows, err = feeder.NewestDiscounted(ctx, rule.app, district, rule.taxonomy, limit)
			} else {
				rows, err = feeder.NewestApproved(ctx, rule.app, district, rule.taxonomy, limit)
			}
			if err != nil {
				return nil, err
			}
			// Fewer discounted rows than the rail needs: top the discounted pool up with the newest
			// approved items of the same taxonomy so a thin discount week still fills Deals of the Day.
			if rule.discounted && len(rows) < limit {
				approved, err := feeder.NewestApproved(ctx, rule.app, district, rule.taxonomy, limit)
				if err != nil {
					return nil, err
				}
				seen := make(map[string]struct{}, len(rows))
				for _, p := range rows {
					seen[p.ID] = struct{}{}
				}
				for _, p := range approved {
					if len(rows) >= limit {
						break
					}
					if _, dup := seen[p.ID]; dup {
						continue
					}
					rows = append(rows, p)
				}
			}
			pools[key] = rows
			return rows, nil
		}
		for _, section := range sections {
			rule, ok := sectionFill(section)
			if !ok || rule.dishes || rule.stores {
				continue
			}
			pool, err := load(rule)
			if err != nil {
				return src, err
			}
			src.byRail[section.ID] = pool
			// Discover: every chip draws its own taxonomy window; "For You" is the rail's pool
			// (newest ACTIVE across the district).
			for _, chip := range section.Chips {
				leaves, known := discoverChipLeaves[chip.ID]
				if !known {
					continue
				}
				chipRule := rule
				chipRule.taxonomy = leaves
				if len(leaves) == 0 {
					src.chips[section.ID+"|"+chip.ID] = pool
					continue
				}
				chipPool, err := load(chipRule)
				if err != nil {
					return src, err
				}
				src.chips[section.ID+"|"+chip.ID] = chipPool
			}
		}
	}
	if dishRails && s.dishes != nil {
		// One read per distinct taxonomy scope: two dish rails that share a leaf list (or both
		// carry none) share a query, so a screen with several dish rails still costs one round
		// trip per scope. The cuisine pills are district-wide, so they are read once.
		cuisines, err := s.dishes.CuisinePills(ctx, district, limit)
		if err != nil {
			return src, err
		}
		dishPools := map[string][]contracts.DishCard{}
		for _, section := range sections {
			rule, ok := sectionFill(section)
			if !ok || !rule.dishes {
				continue
			}
			key := poolKey(rule.app, false, rule.taxonomy)
			pool, loaded := dishPools[key]
			if !loaded {
				pool, err = s.dishes.NewestDishes(ctx, district, rule.taxonomy, limit)
				if err != nil {
					return src, err
				}
				dishPools[key] = pool
			}
			src.dishesByRail[section.ID] = pool
			src.cuisinesByRail[section.ID] = cuisines
		}
	}
	if hasStores && rater != nil {
		for _, section := range sections {
			rule, ok := sectionFill(section)
			if !ok || !rule.stores {
				continue
			}
			stores, err := rater.TopRatedStores(ctx, string(rule.app), district, rule.taxonomy, rule.minDishes, limit)
			if err != nil {
				return src, err
			}
			src.storesByRail[section.ID] = stores
		}
	}
	return src, nil
}

// productsByID fetches every referenced product in a single query, de-duplicating ids while
// preserving section order for the caller's fan-out. When the reader supports district scoping the
// ids resolve only where the product is actually sold (and only while ACTIVE), so a stale pin for a
// delisted or out-of-district product simply drops out instead of rendering a dead card.
func (s *Service) productsByID(ctx context.Context, sections []contracts.SduiSection, district string) (map[string]contracts.Product, error) {
	seen := map[string]struct{}{}
	ids := make([]string, 0)
	for _, section := range sections {
		for _, id := range section.ProductIDs {
			if _, ok := seen[id]; ok {
				continue
			}
			seen[id] = struct{}{}
			ids = append(ids, id)
		}
	}
	byID := make(map[string]contracts.Product, len(ids))
	if len(ids) == 0 {
		return byID, nil
	}
	var (
		products []contracts.Product
		err      error
	)
	if feeder, ok := s.products.(contracts.ProductFeeder); ok && feeder != nil {
		products, err = feeder.ByIDsScoped(ctx, ids, district)
	} else {
		products, err = s.products.ByIDs(ctx, ids)
	}
	if err != nil {
		return nil, err
	}
	for _, p := range products {
		byID[p.ID] = p
	}
	return byID, nil
}

// storesByID fetches every store referenced by a section's StoreIDs in a single query,
// de-duplicating ids while preserving section order for the caller's fan-out.
func (s *Service) storesByID(ctx context.Context, sections []contracts.SduiSection) (map[string]contracts.Store, error) {
	seen := map[string]struct{}{}
	ids := make([]string, 0)
	for _, section := range sections {
		for _, id := range section.StoreIDs {
			if _, ok := seen[id]; ok {
				continue
			}
			seen[id] = struct{}{}
			ids = append(ids, id)
		}
	}
	byID := make(map[string]contracts.Store, len(ids))
	if len(ids) == 0 {
		return byID, nil
	}
	stores, err := s.stores.ByIDs(ctx, ids)
	if err != nil {
		return nil, err
	}
	for _, st := range stores {
		byID[st.ID] = st
	}
	return byID, nil
}
