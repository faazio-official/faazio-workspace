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
	writer   contracts.LayoutWriter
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

// NewService builds the SDUI service.
func NewService(layouts contracts.LayoutSource, writer contracts.LayoutWriter, products contracts.ProductReader, stores contracts.StoreReader, c *cache.Cache) *Service {
	return &Service{layouts: layouts, writer: writer, products: products, stores: stores, cache: c}
}

// WithAutoFill attaches the district-scoped readers that fill a rail beyond its pinned ids. Passing
// a nil interface for either side leaves that rail pinned-only. It returns the service so main can
// chain it onto NewService.
func (s *Service) WithAutoFill(feeder contracts.ProductFeeder, dishes contracts.DishReader) *Service {
	s.feeder = feeder
	s.dishes = dishes
	return s
}

// WithSponsored attaches the paid-rail source the compile pass promotes into a section that sets
// AllowSponsored. Nil (or an empty district) leaves every rail organic.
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

// Layout returns the raw ID-only Home sections + version (no product/store join) for the admin
// editor. It reads the source directly so a just-saved layout is never masked by the feed cache.
func (s *Service) Layout(ctx context.Context) ([]contracts.SduiSection, int64, error) {
	return s.layouts.Home(ctx)
}

// LayoutFor reads one scope: the district override when one is published, otherwise the global
// document. The source owns the fallback, so an unknown district is never an error.
func (s *Service) LayoutFor(ctx context.Context, district string) ([]contracts.SduiSection, int64, error) {
	return s.layoutSections(ctx, district)
}

// layoutSections reads the district override when one is published, otherwise the global document.
// Both the admin editor and the compiled feed go through it, so a district publish reaches
// GET /sdui/home on the next recompile.
//
// The fallback is enforced here as well, not only inside the source: a scoped read that answers
// "not found" (or an empty document) must still serve the shipped layout. Otherwise one district
// without an override document turns GET /sdui/home into a blanket 503 for the shoppers in it, which
// is exactly what "no district layout row" used to do to the Food and Home feeds. A genuine read
// failure — a broken sidecar — still returns the error so the endpoint can log it.
func (s *Service) layoutSections(ctx context.Context, district string) ([]contracts.SduiSection, int64, error) {
	district = contracts.CanonicalDistrict(district)
	if district == "" {
		return s.layouts.Home(ctx)
	}
	src, ok := s.layouts.(contracts.DistrictLayoutSource)
	if !ok {
		// A wiring gap, not a DB answer: say so instead of pretending the district has no override.
		slog.WarnContext(ctx, "sdui: layout source has no district support, serving the global document",
			"district", district)
		return s.layouts.Home(ctx)
	}
	sections, version, err := src.HomeFor(ctx, district)
	if err == nil && len(sections) > 0 {
		return sections, version, nil
	}
	// A real database failure is never converted into "the district has no override": it reaches the
	// caller, which answers 503. Only the store's own not-found/reset answers fall through.
	if err != nil && !errors.Is(err, contracts.ErrLayoutNotFound) {
		return nil, 0, err
	}
	slog.WarnContext(ctx, "sdui: no district override, serving the global document",
		"district", district, "err", err)
	return s.layouts.Home(ctx)
}

// SaveHome persists a new Home layout (admin publish) and purges the compiled-feed caches so the
// next GET /sdui/home (and /sdui/mart / /sdui/food) recompiles with the new sections and a bumped
// ETag.
func (s *Service) SaveHome(ctx context.Context, sections []contracts.SduiSection) (int64, error) {
	return s.SaveHomeFor(ctx, "", sections)
}

// SaveHomeFor publishes one scope (empty district = the global layout) and purges every compiled
// projection, because each district keeps its own cached feed.
func (s *Service) SaveHomeFor(ctx context.Context, district string, sections []contracts.SduiSection) (int64, error) {
	district = contracts.CanonicalDistrict(district)
	var (
		version int64
		err     error
	)
	if district != "" {
		if w, ok := s.writer.(contracts.DistrictLayoutWriter); ok {
			version, err = w.SaveHomeFor(ctx, district, sections)
		} else {
			version, err = s.writer.SaveHome(ctx, sections)
		}
	} else {
		version, err = s.writer.SaveHome(ctx, sections)
	}
	if err != nil {
		return 0, err
	}
	// Every district caches its own compiled projection now, so a publish clears the whole subtree
	// rather than the four "en" keys — otherwise a Trichy shopper would keep a stale rail until TTL.
	s.cache.DelPrefix(ctx, cache.SduiPrefix)
	s.cache.DelPrefix(ctx, cache.HomeCampaignsPrefix())
	// The Home section list is the same document the widget plane resolves for banner composition, and
	// the Mart/Food/Pharma feeds compile their rails from it too — so every compiled layout for every
	// screen must go, not just Home's, or GET /sdui/layout keeps serving the pre-publish header until
	// its TTL and the app shows a header the admin already replaced.
	s.cache.DelPrefix(ctx, controlLayoutAllPrefix)
	return version, nil
}

// martSectionIDs is the Mart feed's section allowlist: the three Mart rails live in the same Home
// layout doc but are served on their own endpoint (`GET /sdui/mart`) so the Mart screen never
// downloads or couples to the full Home feed (independent payload + ETag).
var martSectionIDs = map[string]struct{}{
	"martHero":       {},
	"martDeals":      {},
	"martEssentials": {},
}

// foodSectionIDs is the Food feed's allowlist: the house hero banners, the curated "Today's
// Special" dish order, and the curated dining-venue rail (`mostRatedVenues`, `directory.dining_venues`
// ids — distinct from Home's store-based `mostRatedDining`), served on their own endpoint
// (`GET /sdui/food`) so Food gets independent curation and an independent payload/ETag from Home
// and Mart.
var foodSectionIDs = map[string]struct{}{
	"foodHero":        {},
	"foodSpecials":    {},
	"mostRatedVenues": {},
}

// pharmaSectionIDs is the Pharma feed's allowlist: the house hero banners, the curated OTC
// "Popular Medicines" order, and the "Health Essentials" product rail, served on their own endpoint
// (`GET /sdui/pharma`) so Pharma gets independent curation and an independent payload/ETag from Home.
// Rx-gated categories are never referenced here.
var pharmaSectionIDs = map[string]struct{}{
	"pharmaHero":       {},
	"pharmaPopular":    {},
	"pharmaEssentials": {},
}

// dailyEssentialsLeafIDs is the single canonical definition of "Daily Essentials": the
// taxonomy.categories leaves (migration 0166, the *_v3_* supermarket leaves) a shopper expects on the
// staples rail. dealsOfDay (Main Home) and martEssentials (Mart Home) both fill from this list, so the
// two rails agree on what a staple is instead of each pinning its own demo ids. Nothing else may
// hard-code a second copy of it.
var dailyEssentialsLeafIDs = []string{
	"sub_v3_milk_dairy",
	"sub_v3_sm_dairy_product",
	"sub_v3_sm_vegetables",
	"sub_v3_vegetable",
	"sub_v3_sm_fruits",
	"sub_v3_fruits",
	"sub_v3_sm_oil_and_ghee",
	"sub_v3_sm_grain_and_pulses",
	"sub_v3_sm_sugar_salt",
	"sub_v3_sm_flour",
	"sub_v3_sm_spices_and_masala",
	"sub_v3_sm_bakery_item",
	"sub_v3_sm_breakfast",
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

// railFills maps a rail id to its fill recipe. A rail that is not listed keeps the legacy pinned-only
// behaviour, so adding a new section never changes another section's contents by accident. Every
// listed rail still honours admin pins first (FillMode "pinned_auto"); FillMode "auto" drops them, and
// a recipe flagged replacePins ignores them in either mode — a rail driven by live taxonomy data must
// never fall back to a demo id.
var railFills = map[string]railFill{
	"dealsOfDay":     {app: contracts.AppMart, taxonomy: dailyEssentialsLeafIDs},
	"martEssentials": {app: contracts.AppMart, taxonomy: dailyEssentialsLeafIDs},
	// nearbyOffers carries no fill recipe: the client's district geo read owns that rail, so a
	// server-joined pool would be a second, unrelated source of truth.
	"filterFeed":       {app: contracts.AppMart},
	"martDeals":        {app: contracts.AppMart, discounted: true},
	"pharmaPopular":    {app: contracts.AppPharma},
	"pharmaEssentials": {app: contracts.AppPharma},
	"foodSpecials":     {app: contracts.AppFood, dishes: true},
	"mostRatedVenues":  {app: contracts.AppFood, stores: true, minDishes: 10},
	"mostRatedDining":  {app: contracts.AppFood, stores: true, minDishes: 10},
}

// replacePins lists the rails whose contents come from live data only: their seeded demo ids are
// ignored so a district without those rows shows an honest empty rail instead of a fake card.
var replacePins = map[string]bool{
	"dealsOfDay":      true,
	"martEssentials":  true,
	"nearbyOffers":    true,
	"martDeals":       true,
	"mostRatedVenues": true,
	"mostRatedDining": true,
}

// railFillLimit is how many cards an auto-filled rail carries when the section does not set a limit
// (the admin editor can override it per rail).
const railFillLimit = 12

// fillableKinds are the locked widget presets that resolve their own rows from the catalog. A section
// published with one of these kinds is filled even when it has no id-keyed recipe, so a Studio-created
// rail ("New arrivals", "Fresh picks") behaves exactly like a built-in one.
var fillableKinds = map[string]bool{
	"productRail":  true,
	"audienceGrid": true,
	"chipGrid":     true,
	"storeRail":    true,
}

// sectionApp picks the catalog app a section fills from: the id prefix keeps the legacy rails on their
// own app, and a Studio-created section falls back to the kind (a store rail is Food, everything else
// Mart).
func sectionApp(section contracts.SduiSection) contracts.App {
	switch {
	case strings.HasPrefix(section.ID, "food"):
		return contracts.AppFood
	case strings.HasPrefix(section.ID, "pharma"):
		return contracts.AppPharma
	case section.Kind == "storeRail":
		return contracts.AppFood
	default:
		return contracts.AppMart
	}
}

// sectionFill resolves the fill recipe of a published section. The id-keyed recipe wins when one
// exists; otherwise a section published with a fillable kind, an auto fill mode or an explicit
// taxonomyCategoryIds list gets the generic recipe for its app. A section that authorises taxonomy
// leaves always overrides them from live data, so a seed can never leak a demo card into a live rail.
func sectionFill(section contracts.SduiSection) (railFill, bool) {
	app := sectionApp(section)
	rule, known := railFills[section.ID]
	taxonomyDriven := len(section.TaxonomyCategoryIDs) > 0
	autoMode := dropPins(section.FillMode) || section.FillMode == "pinned_auto"
	if !known {
		if !taxonomyDriven && !autoMode && !fillableKinds[section.Kind] {
			return railFill{}, false
		}
		rule = railFill{app: app}
		// "Auto Discounted" is authored as sort=discount with no id recipe: the pool must come from
		// the discounted feeder, not from newest approved rows merely ranked by markdown.
		rule.discounted = section.Sort == "discount"
		if section.Kind == "storeRail" {
			rule.stores = true
		}
	}
	if rule.app == "" {
		rule.app = app
	}
	if taxonomyDriven {
		rule.taxonomy = section.TaxonomyCategoryIDs
	}
	if rule.stores && rule.minDishes == 0 {
		rule.minDishes = 10
	}
	return rule, true
}

// taxonomyPinsDropped reports whether a section ignores its pinned ids: explicit "auto" mode, a live
// taxonomy list, or an id-keyed recipe that must never fall back to a demo id.
func taxonomyPinsDropped(section contracts.SduiSection) bool {
	if dropPins(section.FillMode) || len(section.TaxonomyCategoryIDs) > 0 {
		return true
	}
	return replacePins[section.ID]
}

// verticalSectionIDs is the union of the Mart, Food and Pharma allowlists. Those rails live in the
// same layout document as the Main Home feed but belong to their own endpoints, so the Home feed must
// never serve them: that is what painted the Mart/Food hero and rails on top of Main Home.
var verticalSectionIDs = func() map[string]struct{} {
	out := make(map[string]struct{}, len(martSectionIDs)+len(foodSectionIDs)+len(pharmaSectionIDs))
	for _, set := range []map[string]struct{}{martSectionIDs, foodSectionIDs, pharmaSectionIDs} {
		for id := range set {
			out[id] = struct{}{}
		}
	}
	return out
}()

// verticalOwned reports whether a section belongs to a vertical feed rather than Main Home. A
// Studio-created section inherits its vertical from the id prefix, exactly as sectionApp decides the
// app it fills from.
func verticalOwned(id string) bool {
	if _, ok := verticalSectionIDs[id]; ok {
		return true
	}
	return strings.HasPrefix(id, "mart") || strings.HasPrefix(id, "food") || strings.HasPrefix(id, "pharma")
}

// homeFeed is the compiled layout minus every vertical-owned section.
func homeFeed(sections []contracts.HomeSection) []contracts.HomeSection {
	out := make([]contracts.HomeSection, 0, len(sections))
	for _, section := range sections {
		if verticalOwned(section.ID) {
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
	sections, version, err := s.compile(ctx, locale, district, cache.SduiHome(localeOrDefault(locale), district), nil)
	if err != nil {
		return nil, 0, err
	}
	return homeFeed(sections), version, nil
}

// Mart returns only the compiled Mart sections (martHero/martDeals/martEssentials) joined to the
// catalog, and the layout version. Cached separately from the Home feed.
func (s *Service) Mart(ctx context.Context, locale, district string) ([]contracts.HomeSection, int64, error) {
	return s.compile(ctx, locale, district, cache.SduiMart(localeOrDefault(locale), district), martSectionIDs)
}

// Food returns only the compiled Food sections (foodHero/foodSpecials/mostRatedVenues) joined to
// the directory/catalog, and the layout version. Cached separately from the Home feed.
func (s *Service) Food(ctx context.Context, locale, district string) ([]contracts.HomeSection, int64, error) {
	return s.compile(ctx, locale, district, cache.SduiFood(localeOrDefault(locale), district), foodSectionIDs)
}

// HomeGeo / MartGeo / FoodGeo are the located variants of Home / Mart / Food: a request that carries
// the shopper's coordinate applies every section's MaxDistanceKm server-side. The cache is still shared
// per locale+district — the coordinate is never part of a cache key.
func (s *Service) HomeGeo(ctx context.Context, locale, district string, geo *GeoPoint) ([]contracts.HomeSection, int64, error) {
	sections, version, err := s.compileWith(ctx, locale, district, cache.SduiHome(localeOrDefault(locale), district), nil, geo)
	if err != nil {
		return nil, 0, err
	}
	return homeFeed(sections), version, nil
}

func (s *Service) MartGeo(ctx context.Context, locale, district string, geo *GeoPoint) ([]contracts.HomeSection, int64, error) {
	return s.compileWith(ctx, locale, district, cache.SduiMart(localeOrDefault(locale), district), martSectionIDs, geo)
}

func (s *Service) FoodGeo(ctx context.Context, locale, district string, geo *GeoPoint) ([]contracts.HomeSection, int64, error) {
	return s.compileWith(ctx, locale, district, cache.SduiFood(localeOrDefault(locale), district), foodSectionIDs, geo)
}

// Pharma returns only the compiled Pharma sections (pharmaHero/pharmaPopular/pharmaEssentials)
// joined to the catalog, and the layout version. Cached separately from the Home feed.
func (s *Service) Pharma(ctx context.Context, locale, district string) ([]contracts.HomeSection, int64, error) {
	return s.compile(ctx, locale, district, cache.SduiPharma(localeOrDefault(locale), district), pharmaSectionIDs)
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
	sections, version, err := s.layouts.Home(ctx)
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
func (s *Service) compile(ctx context.Context, locale, district, cacheKey string, only map[string]struct{}) ([]contracts.HomeSection, int64, error) {
	return s.compileWith(ctx, locale, district, cacheKey, only, nil)
}

// GeoPoint is the shopper's coordinate for distance-bounded rails. Both zero (or nil) means the
// request carries no location, so no MaxDistanceKm is applied and nothing is guessed.
type GeoPoint struct {
	Lat float64
	Lng float64
}

// compileWith is compile plus the optional shopper location. The layout is cached per locale+district
// (a shopper's coordinate must never key the cache), so a located request re-filters the cached feed
// per request: one stores batch read, no catalog join.
func (s *Service) compileWith(ctx context.Context, locale, district, cacheKey string, only map[string]struct{}, geo *GeoPoint) ([]contracts.HomeSection, int64, error) {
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
	sections, version, err := s.layoutSections(ctx, district)
	if err != nil {
		return nil, 0, err
	}
	out, err := s.compileDraftWith(ctx, sections, district, only, geo)
	if err != nil {
		return nil, 0, err
	}
	s.cache.SetJSON(ctx, cacheKey, cachedHome{Version: version, Sections: out}, cache.TTLSdui)
	return out, version, nil
}

// revalidateCached re-applies IST liveness to a cached feed. It filters sections and their banner
// slides only: the join is already done, so this is an in-memory pass.
func revalidateCached(sections []contracts.HomeSection, district string, now time.Time) []contracts.HomeSection {
	out := make([]contracts.HomeSection, 0, len(sections))
	for _, section := range sections {
		if !SectionLive(section.SduiSection, district, now) {
			continue
		}
		if len(section.Banners) > 0 {
			section.Banners = liveBanners(section.Banners, now)
		}
		out = append(out, section)
	}
	return out
}

// applyDistance keeps, on every section that declares MaxDistanceKm, only the products and stores
// whose store is within that straight-line band of the shopper. A row whose store coordinates are
// unknown is dropped: an unverifiable row is not "probably close enough", and a rail that empties
// collapses (HideWhenEmpty) rather than showing rows outside the author's threshold.
func (s *Service) applyDistance(ctx context.Context, sections []contracts.HomeSection, geo GeoPoint) ([]contracts.HomeSection, error) {
	if s.stores == nil {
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
	needed := false
	for _, section := range sections {
		if section.MaxDistanceKm <= 0 {
			continue
		}
		needed = true
		for _, p := range section.Products {
			add(p.StoreID)
		}
		for _, st := range section.Stores {
			add(st.ID)
		}
	}
	if !needed || len(ids) == 0 {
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
		limit := out[i].MaxDistanceKm
		if limit <= 0 {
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
		out[i].Products = products
		out[i].Stores = stores
	}
	return out, nil
}

// applySponsored promotes up to MaxAds paid rail placements (ads placement SECTOR_RAIL) into the
// sections that allow them. Only a product already in the section's own fill pool is promoted, so the
// paid row is in the rail's sector/category by construction, and only when it is purchasable now
// (Stock.Available and inside its IST window). Promoted rows sit at slot 2 and slot 5, flagged
// IsSponsored so the phone renders the "Ad" badge from the server's word, not the card's.
func (s *Service) applySponsored(ctx context.Context, sections []contracts.HomeSection, district string) ([]contracts.HomeSection, error) {
	if s.sponsored == nil {
		return sections, nil
	}
	wanted := false
	for _, section := range sections {
		if section.AllowSponsored && section.MaxAds > 0 {
			wanted = true
			break
		}
	}
	if !wanted {
		return sections, nil
	}
	ads, err := s.sponsored.Live(ctx, "SECTOR_RAIL", district)
	if err != nil {
		return nil, err
	}
	if len(ads) == 0 {
		return sections, nil
	}
	out := make([]contracts.HomeSection, len(sections))
	copy(out, sections)
	for i := range out {
		section := &out[i]
		if !section.AllowSponsored || section.MaxAds <= 0 || len(section.Products) == 0 {
			continue
		}
		slots := section.MaxAds
		if slots > 2 {
			slots = 2
		}
		chosen := make([]contracts.Product, 0, slots)
		for _, ad := range ads {
			if len(chosen) >= slots {
				break
			}
			if containsProduct(chosen, ad.ProductID) {
				continue
			}
			for _, p := range section.Products {
				if p.ID != ad.ProductID {
					continue
				}
				if !p.IsAvailableNow || p.Stock == nil || !p.Stock.Available {
					continue
				}
				chosen = append(chosen, p)
				break
			}
		}
		if len(chosen) == 0 {
			continue
		}
		section.Products = promoteSponsored(section.Products, chosen)
	}
	return out, nil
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

// promoteSponsored interleaves the chosen paid rows into slot 2 (index 1) and slot 5 (index 4) of the
// organic order, keeping every organic row and its relative order. A rail shorter than the slot is
// clamped to its own length.
func promoteSponsored(rows, chosen []contracts.Product) []contracts.Product {
	promoted := make(map[string]struct{}, len(chosen))
	for _, p := range chosen {
		promoted[p.ID] = struct{}{}
	}
	organic := make([]contracts.Product, 0, len(rows))
	for _, p := range rows {
		if _, ok := promoted[p.ID]; ok {
			continue
		}
		organic = append(organic, p)
	}
	out := make([]contracts.Product, 0, len(rows))
	organicAt, chosenAt := 0, 0
	for len(out) < len(rows) {
		if chosenAt < len(chosen) {
			slot := 1
			if chosenAt == 1 {
				slot = 4
			}
			if slot > len(rows)-1 {
				slot = len(out)
			}
			if len(out) == slot {
				ad := chosen[chosenAt]
				ad.IsSponsored = true
				out = append(out, ad)
				chosenAt++
				continue
			}
		}
		if organicAt < len(organic) {
			out = append(out, organic[organicAt])
			organicAt++
			continue
		}
		if chosenAt < len(chosen) {
			ad := chosen[chosenAt]
			ad.IsSponsored = true
			out = append(out, ad)
			chosenAt++
		}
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
func (s *Service) compileDraft(ctx context.Context, sections []contracts.SduiSection, district string, only map[string]struct{}) ([]contracts.HomeSection, error) {
	return s.compileDraftWith(ctx, sections, district, only, nil)
}

// compileDraftWith is compileDraft plus the optional shopper location (distance thresholds).
func (s *Service) compileDraftWith(ctx context.Context, sections []contracts.SduiSection, district string, only map[string]struct{}, geo *GeoPoint) ([]contracts.HomeSection, error) {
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
		if !SectionLive(section, district, now) {
			continue
		}
		section.Banners = liveBanners(section.Banners, now)
		live = append(live, section)
	}
	sections = live
	if only != nil {
		kept := make([]contracts.SduiSection, 0, len(only))
		for _, section := range sections {
			if _, ok := only[section.ID]; ok {
				kept = append(kept, section)
			}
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
		// A rail whose contents come from live data only never renders a seeded demo card: its pins
		// are dropped in both modes, so an empty district shows an empty rail, not a fake one.
		if !taxonomyPinsDropped(section) {
			for _, id := range section.ProductIDs {
				if p, ok := byID[id]; ok {
					products = append(products, p)
				}
			}
		}
		rendered := contracts.HomeSection{SduiSection: section}
		limit := section.Limit
		if limit <= 0 {
			limit = railFillLimit
		}
		if filled {
			products = append(products, fills.top(rule, section.ID, section.Sort, limit)...)
			if rule.dishes {
				rendered.Dishes = fills.dishes(section.ID)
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
		if !(filled && rule.stores) {
			for _, id := range section.StoreIDs {
				if st, ok := storesByID[id]; ok {
					stores = append(stores, st)
				}
			}
		}
		if filled && rule.stores {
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
func (s *Service) PreviewDraft(ctx context.Context, district string, sections []contracts.SduiSection) ([]contracts.HomeSection, error) {
	return s.compileDraft(ctx, sections, district, nil)
}

// restampAvailability re-evaluates every card's IST selling window at serve time. The compiled feed
// is cached for TTLSdui, but "open right now" is a property of the clock, not of the catalog: the
// stored flags are correct only at cache-write time. The store window and the item slots travel with
// each card, so the current answer is one pure call away.
func restampAvailability(sections []contracts.HomeSection, now time.Time) {
	for i := range sections {
		restampProducts(sections[i].Products, now)
		for j := range sections[i].Dishes {
			d := &sections[i].Dishes[j]
			d.IsAvailableNow, d.NextAvailableAt = storehours.IsItemAvailable(
				d.OpenTime, d.CloseTime, d.AvailabilitySlots, now)
		}
	}
}

// restampProducts is restampAvailability for a bare product list (campaign carousels).
func restampProducts(products []contracts.Product, now time.Time) {
	for i := range products {
		p := &products[i]
		p.IsAvailableNow, p.NextAvailableAt = storehours.IsItemAvailable(
			p.OpenTime, p.CloseTime, p.AvailabilitySlots, now)
	}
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
	foodRail := false
	hasStores := false
	for _, section := range sections {
		rule, ok := sectionFill(section)
		if !ok {
			continue
		}
		if rule.dishes {
			foodRail = true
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
			var rows []contracts.Product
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
	if foodRail && s.dishes != nil {
		dishes, err := s.dishes.NewestDishes(ctx, district, nil, limit)
		if err != nil {
			return src, err
		}
		cuisines, err := s.dishes.CuisinePills(ctx, district, limit)
		if err != nil {
			return src, err
		}
		src.dishesByRail["foodSpecials"] = dishes
		src.cuisinesByRail["foodSpecials"] = cuisines
	}
	if hasStores && rater != nil {
		for _, section := range sections {
			rule, ok := sectionFill(section)
			if !ok || !rule.stores {
				continue
			}
			stores, err := rater.TopRatedStores(ctx, string(rule.app), district, rule.minDishes, limit)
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
