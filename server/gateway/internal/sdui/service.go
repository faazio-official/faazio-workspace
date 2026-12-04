// Package sdui compiles ID-only Home layouts into rendered sections. It composes the
// catalog + directory + reco contexts through contracts interfaces only.
package sdui

import (
	"context"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/cache"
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

// Layout returns the raw ID-only Home sections + version (no product/store join) for the admin
// editor. It reads the source directly so a just-saved layout is never masked by the feed cache.
func (s *Service) Layout(ctx context.Context) ([]contracts.SduiSection, int64, error) {
	return s.layouts.Home(ctx)
}

// SaveHome persists a new Home layout (admin publish) and purges the compiled-feed caches so the
// next GET /sdui/home (and /sdui/mart / /sdui/food) recompiles with the new sections and a bumped
// ETag.
func (s *Service) SaveHome(ctx context.Context, sections []contracts.SduiSection) (int64, error) {
	version, err := s.writer.SaveHome(ctx, sections)
	if err != nil {
		return 0, err
	}
	// Every district caches its own compiled projection now, so a publish clears the whole subtree
	// rather than the four "en" keys — otherwise a Trichy shopper would keep a stale rail until TTL.
	s.cache.DelPrefix(ctx, cache.SduiPrefix)
	s.cache.DelPrefix(ctx, cache.HomeCampaignsPrefix())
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

// railFill is the auto-fill recipe for one Home/Mart/Food/Pharma rail: which app's newest approved
// rows top it up, whether the discounted subset leads (Deals of the Day), and whether the source is
// directory.menus dishes instead of catalog products (Today's Special).
type railFill struct {
	app        contracts.App
	discounted bool
	dishes     bool
}

// railFills maps a rail id to its fill recipe. A rail that is not listed keeps the legacy pinned-only
// behaviour, so adding a new section never changes another section's contents by accident. Every
// listed rail still honours admin pins first (FillMode "pinned_auto"); FillMode "auto" drops them.
var railFills = map[string]railFill{
	"dealsOfDay":       {app: contracts.AppMart},
	"martEssentials":   {app: contracts.AppMart},
	"nearbyOffers":     {app: contracts.AppMart},
	"filterFeed":       {app: contracts.AppMart},
	"martDeals":        {app: contracts.AppMart, discounted: true},
	"pharmaPopular":    {app: contracts.AppPharma},
	"pharmaEssentials": {app: contracts.AppPharma},
	"foodSpecials":     {app: contracts.AppFood, dishes: true},
}

// railFillLimit is how many cards an auto-filled rail carries when the section does not set a limit
// (the admin editor can override it per rail).
const railFillLimit = 12

// Home returns the compiled Home feed (ID-only sections + joined products) and the layout version.
// district scopes every auto-filled rail to the shopper's active district; empty means nationwide.
func (s *Service) Home(ctx context.Context, locale, district string) ([]contracts.HomeSection, int64, error) {
	return s.compile(ctx, locale, district, cache.SduiHome(localeOrDefault(locale), district), nil)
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
	if locale == "" {
		locale = "en"
	}
	var cached cachedHome
	if s.cache.GetJSON(ctx, cacheKey, &cached) {
		return cached.Sections, cached.Version, nil
	}
	sections, version, err := s.layouts.Home(ctx)
	if err != nil {
		return nil, 0, err
	}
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
		return nil, 0, err
	}
	// Dining rails reference stores instead of products; join them in the same pass.
	storesByID, err := s.storesByID(ctx, sections)
	if err != nil {
		return nil, 0, err
	}
	fills, err := s.railFillSource(ctx, sections, district)
	if err != nil {
		return nil, 0, err
	}

	out := make([]contracts.HomeSection, 0, len(sections))
	for _, section := range sections {
		products := make([]contracts.Product, 0, len(section.ProductIDs))
		if !dropPins(section.FillMode) {
			for _, id := range section.ProductIDs {
				if p, ok := byID[id]; ok {
					products = append(products, p)
				}
			}
		}
		rendered := contracts.HomeSection{SduiSection: section}
		if rule, ok := railFills[section.ID]; ok {
			limit := section.Limit
			if limit <= 0 {
				limit = railFillLimit
			}
			products = append(products, fills.top(rule, section.ID, district, limit)...)
			products = contracts.CollapseVariants(products)
			if len(products) > limit {
				products = products[:limit]
			}
			if rule.dishes {
				rendered.Dishes = fills.dishes(section.ID)
				rendered.Cuisines = fills.cuisines(section.ID)
			}
		}
		stores := make([]contracts.Store, 0, len(section.StoreIDs))
		for _, id := range section.StoreIDs {
			if st, ok := storesByID[id]; ok {
				stores = append(stores, st)
			}
		}
		rendered.Products = products
		rendered.Stores = stores
		out = append(out, rendered)
	}
	s.cache.SetJSON(ctx, cacheKey, cachedHome{Version: version, Sections: out}, cache.TTLSdui)
	return out, version, nil
}

// dropPins reports whether a rail ignores its admin-pinned ids entirely ("auto" mode).
func dropPins(fillMode string) bool { return fillMode == "auto" }

// fillSource is the per-app auto-fill pool computed once per compile pass: the newest approved rows
// of each app (and, for Food, the newest dishes + cuisine pills). Rails slice from it, so twelve
// auto-filled rails cost one query per app instead of twelve.
type fillSource struct {
	byApp          map[contracts.App][]contracts.Product
	discounted     map[contracts.App][]contracts.Product
	dishesByRail   map[string][]contracts.DishCard
	cuisinesByRail map[string][]contracts.CuisinePill
}

func (f fillSource) top(rule railFill, railID, _ string, limit int) []contracts.Product {
	pool := f.byApp[rule.app]
	if rule.discounted {
		pool = f.discounted[rule.app]
	}
	if len(pool) > limit {
		return pool[:limit]
	}
	return pool
}

func (f fillSource) dishes(railID string) []contracts.DishCard { return f.dishesByRail[railID] }

func (f fillSource) cuisines(railID string) []contracts.CuisinePill { return f.cuisinesByRail[railID] }

// railFillSource loads the newest approved catalogue rows each auto-filled rail draws from. Apps
// without a feeder, and a deployment without the optional readers, yield empty pools — the rail
// then shows its pinned ids alone, which is the pre-auto-fill behaviour rather than an error.
func (s *Service) railFillSource(ctx context.Context, sections []contracts.SduiSection, district string) (fillSource, error) {
	src := fillSource{
		byApp:          map[contracts.App][]contracts.Product{},
		discounted:     map[contracts.App][]contracts.Product{},
		dishesByRail:   map[string][]contracts.DishCard{},
		cuisinesByRail: map[string][]contracts.CuisinePill{},
	}
	apps := map[contracts.App]bool{}
	discounted := map[contracts.App]bool{}
	foodRail := false
	for _, section := range sections {
		rule, ok := railFills[section.ID]
		if !ok {
			continue
		}
		apps[rule.app] = true
		if rule.discounted {
			discounted[rule.app] = true
		}
		if rule.dishes {
			foodRail = true
		}
	}
	limit := railFillLimit
	for _, section := range sections {
		if section.Limit > limit {
			limit = section.Limit
		}
	}
	if feeder, ok := s.products.(contracts.ProductFeeder); ok && feeder != nil {
		for app := range apps {
			rows, err := feeder.NewestApproved(ctx, app, district, limit)
			if err != nil {
				return src, err
			}
			src.byApp[app] = rows
		}
		for app := range discounted {
			rows, err := feeder.NewestDiscounted(ctx, app, district, limit)
			if err != nil {
				return src, err
			}
			// Fewer discounted rows than the rail needs: top the discounted pool up with the
			// newest approved items so a thin discount week still fills Deals of the Day.
			if len(rows) < limit {
				seen := make(map[string]struct{}, len(rows))
				for _, p := range rows {
					seen[p.ID] = struct{}{}
				}
				for _, p := range src.byApp[app] {
					if len(rows) >= limit {
						break
					}
					if _, dup := seen[p.ID]; dup {
						continue
					}
					rows = append(rows, p)
				}
			}
			src.discounted[app] = rows
		}
	}
	if foodRail && s.dishes != nil {
		dishes, err := s.dishes.NewestDishes(ctx, district, limit)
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
