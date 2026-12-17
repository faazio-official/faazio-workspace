package directory

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/faazio/server/gateway/internal/platform/locale"
	"github.com/faazio/server/gateway/internal/platform/storehours"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

const (
	defaultStoreLimit = 100
	maxStoreLimit     = 200
	// minDiscoveryLimit is the floor for the two discovery lists only (/stores, /stores/nearby):
	// the app renders a rail from them, so a small `limit` must not leave it near-empty.
	minDiscoveryLimit = 10
	// maxPickupStoreIDs caps the `?storeIds=` set so the derived cache key stays bounded.
	maxPickupStoreIDs = 50
)

// pickupCacheKey normalises a caller-supplied store-id set into a stable, de-duplicated, sorted key
// fragment. Reordering the same ids must reuse one cached entry, not mint a new 24 h key.
func pickupCacheKey(ids []string) string {
	seen := make(map[string]struct{}, len(ids))
	unique := make([]string, 0, len(ids))
	for _, id := range ids {
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		unique = append(unique, id)
	}
	sort.Strings(unique)
	return strings.Join(unique, ",")
}

// Handler serves store directory endpoints.
type Handler struct {
	repo  *Repo
	cache *cache.Cache
	audit contracts.AuditWriter
	media contracts.MediaReader
	// notifier tells the seller portal about a dish moderation decision and puts a submission in
	// the Super Admin's review inbox. Optional: a nil notifier leaves every write untouched.
	notifier contracts.Notifier
	// readiness computes the seller's "Set up your shop" state (0232). When set, a seller whose shop
	// is not set up cannot create or edit a dish.
	readiness contracts.SellerReadinessReader
}

// NewHandler builds the directory handler. media (optional) resolves a linked image asset id to its
// registry row so store/menu edits can store the object key without importing the media context.
func NewHandler(repo *Repo, c *cache.Cache, audit contracts.AuditWriter, media contracts.MediaReader) *Handler {
	return &Handler{repo: repo, cache: c, audit: audit, media: media}
}

// WithNotifier wires the notifications repo the dish review loop fans out to: a submission lands in
// every active Super Admin's inbox, and an admin decision tells the owning seller why.
func (h *Handler) WithNotifier(n contracts.Notifier) *Handler {
	h.notifier = n
	return h
}

// WithReadiness wires the seller setup-readiness reader the menu write gate consults.
func (h *Handler) WithReadiness(r contracts.SellerReadinessReader) *Handler {
	h.readiness = r
	return h
}

// requireSetupComplete refuses a seller's dish write until the phone is verified and the legal
// agreements are signed (0232), answering 403 setup_incomplete with the readiness payload. A missing
// field, licence or document is a reminder on the seller's Notifications page, never a block.
// Admins moderating a seller's menu are never gated. It returns false when the handler must stop.
func (h *Handler) requireSetupComplete(w http.ResponseWriter, r *http.Request, sellerID string) bool {
	if h.readiness == nil || sellerID == "" || auth.Role(r.Context()) != auth.RoleSeller {
		return true
	}
	readiness, err := h.readiness.Readiness(r.Context(), sellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return false
	}
	if readiness.CreationReady {
		return true
	}
	const message = "verify your phone and sign the legal agreements before adding dishes"
	httpx.JSON(w, http.StatusForbidden, map[string]any{
		"error":     map[string]string{"code": "setup_incomplete", "message": message},
		"code":      "setup_incomplete",
		"message":   message,
		"readiness": readiness,
	})
	return false
}

// Register mounts directory endpoints onto the shared router.
func (h *Handler) Register(r chi.Router) {
	r.Get("/stores", h.list)
	r.Get("/stores/nearby", h.nearby)
	r.Get("/store/{id}", h.get)
	r.Get("/pickup-points", h.pickupPoints)
	// A Food restaurant's dishes. `directory.menus.venue_id` is a `directory.stores` id, so the
	// store-shaped path is the canonical one and `/venues/{id}/menu` stays as an alias for the
	// clients that still ask for the legacy vendor-shaped path.
	r.Get("/stores/{id}/menu", h.menu)
	r.Get("/venues/{id}/menu", h.menu)
	r.Get("/stores/{id}/menu/{dishId}/options", h.dishOptions)
	r.Get("/venues/{id}/menu/{dishId}/options", h.dishOptions)
	// Public pause projection (0199): a shopper's cart/PDP asks whether the shop in front of them is
	// still taking orders, without downloading a store row or a catalogue. Conditional on its ETag, so
	// a screen polling it every 20s pays a bodyless 304 while nothing moves.
	r.Get("/stores/{id}/status", h.storeStatus)
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSeller, auth.RoleDistrictAdmin, auth.RoleSuperAdmin))
		g.Get("/seller/stores", h.sellerStores)
		g.Put("/admin/seller-stores/{id}/customer-visibility", h.setCustomerVisibility)
		// Vendor (shop) creation + edits. Commercial fields (fee/category/FSSAI) are per vendor.
		g.Post("/seller/stores", h.createStore)
		g.Put("/seller/stores/{id}", h.updateStore)
		g.Put("/seller/stores/{id}/fee", h.setStoreFee)
		g.Put("/seller/stores/{id}/live", h.setStoreLive)
		// Seller-controlled manual open/close + rush window (0199). Closing here closes the shop
		// everywhere: directory cards, cart and checkout all read the same flag.
		g.Put("/seller/stores/{id}/availability", h.setStoreAvailability)
		g.Put("/seller/stores/{id}/cover", h.setStoreCover)
		g.Get("/seller/menus", h.sellerMenus)
		g.Post("/seller/menus", h.upsertMenu)
		g.Put("/seller/menus/{venueId}/{dishId}", h.upsertMenu)
		g.Put("/seller/menus/{venueId}/{dishId}/status", h.setMenuStatus)
		g.Delete("/seller/menus/{venueId}/{dishId}", h.deleteMenu)
		g.Group(func(a chi.Router) {
			a.Use(auth.RequireRole(auth.RoleSuperAdmin))
			a.Patch("/admin/items/menu/{venueId}/{dishId}/override", h.adminMenuOverride)
		})
		// The Food dish review queue (0240). A dish cannot go live without a Super Admin decision,
		// so this is the read the moderator's queue opens on; a district admin is scoped to their own
		// sellers, a super admin sees every store.
		g.Group(func(a chi.Router) {
			a.Use(auth.RequireRole(auth.RoleDistrictAdmin, auth.RoleSuperAdmin))
			a.Get("/admin/menus/queue", h.adminMenuQueue)
		})
		g.Get("/seller/menu-sections", h.storeSections)
		g.Post("/seller/menu-sections", h.saveStoreSection)
		g.Put("/seller/menu-sections/{sectionId}", h.saveStoreSection)
		g.Delete("/seller/menu-sections/{sectionId}", h.deleteStoreSection)
		g.Get("/seller/menu-presets", h.menuPresets)
	})
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	app := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("app")))
	limit := httpx.LimitParamAtLeast(r, defaultStoreLimit, maxStoreLimit, minDiscoveryLimit)

	var (
		cursorRating float64
		cursorID     string
		hasCursor    bool
	)
	if parts, ok := httpx.DecodeCursor(r.URL.Query().Get("cursor"), 2); ok {
		if rating, err := strconv.ParseFloat(parts[0], 64); err == nil {
			cursorRating, cursorID, hasCursor = rating, parts[1], true
		}
	}

	// ByAppPage reads the PII-free list projection, so no redaction is needed here.
	district := httpx.DistrictParam(r)
	stores, err := h.repo.ByAppPage(r.Context(), app, district, limit+1, cursorRating, cursorID, hasCursor)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if len(stores) > limit {
		stores = stores[:limit]
		last := stores[len(stores)-1]
		// The cursor carries the unrounded column value (RatingRaw): `rating` is `real`, so the
		// scanned float64 is e.g. 4.900000095367432 and must round-trip exactly for the keyset
		// tie check `rating = $3` to match. The JSON `rating` field is rounded separately.
		httpx.SetNextCursor(w, httpx.EncodeCursor(strconv.FormatFloat(last.RatingRaw, 'f', -1, 64), last.ID))
	}
	if stores == nil {
		stores = []contracts.Store{}
	}
	httpx.JSON(w, http.StatusOK, stores)
}

// nearby serves live stores ordered by straight-line distance from the caller's foreground fix.
// Public business data only (PII-free projection). Coordinates are validated, rounded to 3
// decimals for the cache key, and never logged. The cache is stale-while-revalidate: a lapsed
// TTL serves the previous list and refreshes in the background instead of blanking the screen.
func (h *Handler) nearby(w http.ResponseWriter, r *http.Request) {
	lat, lng, ok := parseLatLng(r)
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "lat and lng are required")
		return
	}
	app := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("app")))
	radius := 25.0
	if raw := strings.TrimSpace(r.URL.Query().Get("radius")); raw != "" {
		if v, err := strconv.ParseFloat(raw, 64); err == nil && v > 0 && v <= 100 {
			radius = v
		}
	}
	limit := httpx.LimitParamAtLeast(r, defaultStoreLimit, maxStoreLimit, minDiscoveryLimit)
	district := httpx.DistrictParam(r)
	latKey := strconv.FormatFloat(lat, 'f', 3, 64)
	lngKey := strconv.FormatFloat(lng, 'f', 3, 64)
	key := cache.NearbyStores(latKey, lngKey, int(math.Ceil(radius)), app, district)
	var stores []contracts.Store
	err := h.cache.ReadStale(r.Context(), key, &stores, cache.TTLNearby, cache.TTLNearbyStale,
		func(ctx context.Context) (any, error) {
			// Cache one canonical size (the max) so a tile key serves every `limit` variant — the
			// first requester's limit never poisons the shared list. The response is sliced to the
			// caller's limit below (order is nearest-first, so the head is correct).
			s, err := h.repo.Nearby(ctx, app, district, lat, lng, radius, maxStoreLimit)
			if err != nil {
				return nil, err
			}
			if s == nil {
				s = []contracts.Store{}
			}
			return s, nil
		})
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if len(stores) > limit {
		stores = stores[:limit]
	}
	httpx.JSON(w, http.StatusOK, stores)
}

// parseLatLng reads and validates the public lat/lng query pair (India-sized sanity bounds).
func parseLatLng(r *http.Request) (float64, float64, bool) {
	lat, err1 := strconv.ParseFloat(strings.TrimSpace(r.URL.Query().Get("lat")), 64)
	lng, err2 := strconv.ParseFloat(strings.TrimSpace(r.URL.Query().Get("lng")), 64)
	if err1 != nil || err2 != nil || math.IsNaN(lat) || math.IsNaN(lng) ||
		math.IsInf(lat, 0) || math.IsInf(lng, 0) ||
		lat < -90 || lat > 90 || lng < -180 || lng > 180 {
		return 0, 0, false
	}
	return lat, lng, true
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	authed := auth.UserID(r.Context()) != ""

	// Only the redacted (PII-free) projection is ever cached; authed reads bypass the
	// cache so phone/address are never persisted in Valkey (caching doc §6).
	if !authed {
		var cached contracts.Store
		if h.cache.GetJSON(r.Context(), cache.Store(id), &cached) {
			httpx.JSON(w, http.StatusOK, cached)
			return
		}
	}

	store, ok, err := h.repo.ByID(r.Context(), id)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	// An offline shop is not a public page: hide it exactly like an unknown id, so a deactivated
	// vendor never gets a plausible storefront (or a 24 h cache entry) for shoppers.
	if !ok || !store.IsLive {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	// ByID also serves the internal dispatch path, which needs the real pickup identity, so the
	// customer-visibility rule is applied here rather than in the repo.
	applyCustomerStoreView(&store)
	if !authed {
		redactStore(&store)
		h.cache.SetJSON(r.Context(), cache.Store(id), store, cache.TTLStore)
	}
	httpx.JSON(w, http.StatusOK, store)
}

// redactStore strips PII columns from a public (unauthenticated) store projection.
func redactStore(s *contracts.Store) {
	s.Address = ""
	s.Phone = ""
}

// pickupPoints serves durable self-pickup locations. When `storeIds` (comma-separated) is supplied,
// only those stores plus the neutral hub are returned; all active otherwise. Public business info.
func (h *Handler) pickupPoints(w http.ResponseWriter, r *http.Request) {
	raw := strings.TrimSpace(r.URL.Query().Get("storeIds"))
	var storeIDs []string
	if raw != "" {
		for _, id := range strings.Split(raw, ",") {
			if id = strings.TrimSpace(id); id != "" {
				storeIDs = append(storeIDs, id)
			}
			// Cap the id set so the cache key below cannot be driven to arbitrary length. A cart
			// realistically touches a handful of stores; anything larger falls back to "all".
			if len(storeIDs) > maxPickupStoreIDs {
				storeIDs = nil
				break
			}
		}
	}
	// The key is built from caller input, so normalise it: sorted and de-duplicated (b,a ≡ a,b)
	// so reordered ids reuse one entry instead of minting a new 24 h key each time.
	cacheKey := "all"
	if len(storeIDs) > 0 {
		cacheKey = pickupCacheKey(storeIDs)
	}
	var cached []contracts.PickupPoint
	if h.cache.GetJSON(r.Context(), cache.PickupPoints(cacheKey), &cached) {
		httpx.JSON(w, http.StatusOK, cached)
		return
	}
	points, err := h.repo.PickupPoints(r.Context(), storeIDs)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if points == nil {
		points = []contracts.PickupPoint{}
	}
	h.cache.SetJSON(r.Context(), cache.PickupPoints(cacheKey), points, cache.TTLStore)
	httpx.JSON(w, http.StatusOK, points)
}

// menu serves a Food restaurant's dishes (public catalog data, cached 24 h).
func (h *Handler) menu(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var cached []contracts.MenuDish
	if h.cache.GetJSON(r.Context(), cache.Menu(id), &cached) {
		httpx.JSON(w, http.StatusOK, cached)
		return
	}
	dishes, err := h.repo.Menu(r.Context(), id)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if dishes == nil {
		dishes = []contracts.MenuDish{}
	}
	h.cache.SetJSON(r.Context(), cache.Menu(id), dishes, cache.TTLStore)
	httpx.JSON(w, http.StatusOK, dishes)
}

func (h *Handler) setCustomerVisibility(w http.ResponseWriter, r *http.Request) {
	if auth.Role(r.Context()) != auth.RoleSuperAdmin {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "super admin access required")
		return
	}
	var body struct {
		ShowSellerName *bool `json:"showSellerName"`
		ShowAddress    *bool `json:"showAddress"`
	}
	if err := httpx.Decode(r, &body); err != nil || body.ShowSellerName == nil || body.ShowAddress == nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "both customer visibility settings are required")
		return
	}
	id := chi.URLParam(r, "id")
	store, ok, err := h.repo.SetCustomerVisibility(r.Context(), id, *body.ShowSellerName, *body.ShowAddress)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "vendor not found")
		return
	}
	h.cache.Del(r.Context(), cache.Store(id), cache.StoreProducts(id), cache.Menu(id))
	h.cache.DelPrefix(r.Context(), "faazio:v1:gateway:sdui:")
	h.cache.DelPrefix(r.Context(), "faazio:v1:search:")
	// The name/address are embedded in cached geo reads and product detail rows too; a rare admin
	// toggle may purge broadly rather than leave a stale seller name up for a full TTL.
	h.cache.DelPrefix(r.Context(), "faazio:v1:geo:nearby:stores:")
	h.cache.DelPrefix(r.Context(), "faazio:v1:geo:nearby:products:")
	h.cache.DelPrefix(r.Context(), "faazio:v1:catalog:product:")
	h.log(r, "directory.stores", "STORE_CUSTOMER_VISIBILITY_UPDATE", id)
	httpx.JSON(w, http.StatusOK, store)
}

// storeStatus serves the public pause projection for one shop: `isLive`, `manualClosed` and the
// server-evaluated `isOpen`. It exists so an open cart or product page can verify the shop is still
// orderable on a cheap conditional GET, instead of reloading a whole screen. The body is tiny and
// carries no PII, and its ETag is a hash of the four flags — so a poll that finds nothing changed
// answers 304.
// storeStatusEntry carries the "not found" verdict through the cache, so a hit answers 404 exactly
// like the miss does — an unknown shop id must never become a stale 200 or a 500.
type storeStatusEntry struct {
	Found  bool        `json:"found"`
	Status StoreStatus `json:"status"`
}

func (h *Handler) storeStatus(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	// Cached before the ETag is computed. That is the whole point of this endpoint: a screen polls
	// it every 20 s per visible shop, so a cached four-flag body is one Valkey GET and an
	// unchanged answer is a bodyless 304 — never a Postgres read per poll.
	var entry storeStatusEntry
	if err := httpx.CachedValue(r.Context(), h.cache, cache.StoreStatus(id), cache.TTLStoreStatus,
		func(ctx context.Context) (any, error) {
			status, ok, err := h.repo.StoreStatus(ctx, id)
			if err != nil {
				return nil, err
			}
			return storeStatusEntry{Found: ok, Status: status}, nil
		}, &entry); err != nil {
		httpx.FailServer(w, r, "directory_unavailable", "directory unavailable", err)
		return
	}
	if !entry.Found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	// A status read is only useful fresh: it is the one endpoint whose whole point is to notice a
	// pause the moment it happens, so no shared cache may answer it from a stored body.
	httpx.ConditionalJSON(w, r, http.StatusOK, entry.Status)
}

func (h *Handler) sellerStores(w http.ResponseWriter, r *http.Request) {
	sellerID, district, ok := managementScope(r)
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no store scope on this account")
		return
	}
	if auth.Role(r.Context()) != auth.RoleSeller {
		sellerID = strings.TrimSpace(r.URL.Query().Get("sellerId"))
	}
	// The console polls this list, so it is read through Valkey and revalidated by ETag: an
	// unchanged shop list is one Valkey GET and a bodyless 304 instead of a full projection per
	// poll. Every store/availability/fee/cover write purges this subtree (see purgeConsoleReads).
	key := cache.SellerStores(cache.QueryKey(sellerID, district))
	httpx.ServeCachedJSONCode(w, r, h.cache, key, cache.TTLSellerStores,
		"directory_unavailable", "directory unavailable",
		func(ctx context.Context) (any, error) {
			items, err := h.repo.SellerStores(ctx, sellerID, district)
			if err != nil {
				return nil, err
			}
			if items == nil {
				items = []SellerStore{}
			}
			return items, nil
		})
}

type vendorRequest struct {
	Name      string  `json:"name"`
	NameTA    *string `json:"nameTa"`
	DescTA    *string `json:"descTa"`
	App       string  `json:"app"`
	StateCode string  `json:"stateCode"`
	SellerID  string  `json:"sellerId"`
	Address   string  `json:"address"`
	Phone     string  `json:"phone"`
	// Hours is accepted for an older portal but ignored: the gateway derives the display string from
	// openTime/closeTime (0155) so the copy can never disagree with the enforced window.
	Hours              string   `json:"hours"`
	Latitude           *float64 `json:"latitude"`
	Longitude          *float64 `json:"longitude"`
	PlatformFeePct     int      `json:"platformFeePct"`
	SellerCategoryID   string   `json:"sellerCategoryId"`
	// 0211: the shop may bind several leaves of one root. Every id must be an active child of
	// sellerCategoryId; the first one also becomes seller_subcategory_id for the older reads.
	SellerSubCategoryIDs []string `json:"sellerSubCategoryIds"`
	// DietaryMode is the Food shop's diet (VEG / NON_VEG / BOTH). Omitted keeps the stored value on
	// update and starts a new shop at BOTH; other verticals keep BOTH.
	DietaryMode         string   `json:"dietaryMode"`
	FSSAINumber        string   `json:"fssaiNumber"`
	FSSAIFileKey       string   `json:"fssaiFileKey"`
	FSSAIAssetID       string   `json:"fssaiAssetId"`
	DrugLicenseNumber  string   `json:"drugLicenseNumber"`
	DrugLicenseFileKey string   `json:"drugLicenseFileKey"`
	DrugLicenseAssetID string   `json:"drugLicenseAssetId"`
	// Pure-vegetarian flag for the shop. Optional: nil keeps the current value on update and
	// defaults to false on create. Without it the portal's "Pure vegetarian" toggle is a 400,
	// because httpx.Decode rejects any field this struct does not declare.
	IsVeg  *bool `json:"isVeg"`
	IsLive *bool `json:"isLive"`
	// AcceptsCOD is the shop's cash-on-delivery switch (0212). Optional: nil keeps the stored value,
	// which the seller can only move through an approved change request.
	AcceptsCOD *bool `json:"acceptsCod"`
	// Active hours (0155). Both clocks travel together or not at all; an unset pair keeps the stored
	// window (create falls back to the 09:00–21:00 schema default). `hours` is now derived server-side.
	OpenTime  *string `json:"openTime"`
	CloseTime *string `json:"closeTime"`
	// Advance-order availability (0142). Omitted keeps the stored value; an empty slots list clears.
	InstantDelivery         *bool    `json:"instantDelivery"`
	AcceptsScheduledOrders  *bool    `json:"acceptsScheduledOrders"`
	ScheduleLeadTimeMinutes *int     `json:"scheduleLeadTimeMinutes"`
	ScheduleSlots           []string `json:"scheduleSlots"`
}

// validScheduleSlots accepts the seller's HH:MM labels (24-hour, 00:00–23:59) and caps the list.
func validScheduleSlots(slots []string) bool {
	if len(slots) > 48 {
		return false
	}
	for _, raw := range slots {
		s := strings.TrimSpace(raw)
		if len(s) != 5 || s[2] != ':' {
			return false
		}
		h, errH := strconv.Atoi(s[:2])
		m, errM := strconv.Atoi(s[3:])
		if errH != nil || errM != nil || h < 0 || h > 23 || m < 0 || m > 59 {
			return false
		}
	}
	return true
}

// scheduleLeadValid keeps the lead time in the DB's 0..1440 range.
func scheduleLeadValid(minutes *int) bool {
	return minutes == nil || (*minutes >= 0 && *minutes <= 1440)
}

// normalizeSubCategoryIDs trims, drops blanks, de-duplicates and caps the leaf set in the order the
// merchant picked it, so the array stored is exactly what the picker showed and never repeats a leaf.
func normalizeSubCategoryIDs(ids []string) []string {
	if len(ids) == 0 {
		return nil
	}
	out := make([]string, 0, len(ids))
	seen := make(map[string]bool, len(ids))
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" || seen[id] || len(out) >= maxShopSubCategories {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// maxShopSubCategories caps the leaf set a shop may bind (the console offers far fewer per root).
const maxShopSubCategories = 50

// validDietaryMode keeps the Food diet to the three stored values; "" means "not sent", which leaves
// the stored diet (create starts at BOTH).
func validDietaryMode(mode string) bool {
	switch strings.ToUpper(strings.TrimSpace(mode)) {
	case "", "VEG", "NON_VEG", "BOTH":
		return true
	}
	return false
}


// validClock reports whether s is a 24-hour HH:MM clock.
func validClock(s string) bool {
	if len(s) != 5 || s[2] != ':' {
		return false
	}
	h, errH := strconv.Atoi(s[:2])
	m, errM := strconv.Atoi(s[3:])
	return errH == nil && errM == nil && h >= 0 && h <= 23 && m >= 0 && m <= 59
}

// activeWindow validates the optional active-hours pair (0155): both clocks together or neither, each
// a 24-hour HH:MM, and never equal — an equal window means "never open", which is what taking the
// store off live is for.
func activeWindow(open, close *string) (*string, *string, bool) {
	if open == nil && close == nil {
		return nil, nil, true
	}
	if open == nil || close == nil {
		return nil, nil, false
	}
	o, c := strings.TrimSpace(*open), strings.TrimSpace(*close)
	if !validClock(o) || !validClock(c) || o == c {
		return nil, nil, false
	}
	return &o, &c, true
}

// createStore creates a vendor owned by the calling seller (or a super admin naming sellerId). The
// vendor's brand/fee/category/FSSAI are set here; the owning account stays brand-agnostic.
func (h *Handler) createStore(w http.ResponseWriter, r *http.Request) {
	var req vendorRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.App = strings.ToUpper(strings.TrimSpace(req.App))
	req.StateCode = strings.ToUpper(strings.TrimSpace(req.StateCode))
	req.FSSAINumber = strings.TrimSpace(req.FSSAINumber)
	req.DrugLicenseNumber = strings.TrimSpace(req.DrugLicenseNumber)
	if strings.TrimSpace(req.Name) == "" || !validVendorApp(req.App) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "name and app are required")
		return
	}
	if req.PlatformFeePct != 0 && !validVendorFee(req.App, req.PlatformFeePct) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "platform fee is outside the allowed range for this app")
		return
	}
	openTime, closeTime, windowOK := activeWindow(req.OpenTime, req.CloseTime)
	if !windowOK {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "active hours need an opening and a closing time (HH:MM)")
		return
	}
	if !scheduleLeadValid(req.ScheduleLeadTimeMinutes) || !validScheduleSlots(req.ScheduleSlots) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "order schedule is invalid")
		return
	}
	if !validTamilOpt(req.NameTA, 160) || !validTamilOpt(req.DescTA, 2000) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "Tamil fields accept Tamil letters only")
		return
	}
	if !validLatLngPtr(req.Latitude, req.Longitude) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "shop location is invalid")
		return
	}
	if req.FSSAINumber != "" || req.FSSAIFileKey != "" || req.FSSAIAssetID != "" {
		if req.FSSAINumber == "" || !isStorageKey(req.FSSAIFileKey) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "fssai number and certificate key are required together")
			return
		}
	}
	if req.DrugLicenseNumber != "" || req.DrugLicenseFileKey != "" || req.DrugLicenseAssetID != "" {
		if req.DrugLicenseNumber == "" || !isStorageKey(req.DrugLicenseFileKey) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "drug licence number and document key are required together")
			return
		}
	}
	req.SellerCategoryID = strings.TrimSpace(req.SellerCategoryID)
	if req.SellerCategoryID != "" {
		ok, err := h.repo.ValidVendorCategory(r.Context(), req.App, req.SellerCategoryID)
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
			return
		}
		if !ok {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "category is not an active category of this app")
			return
		}
	}
	req.SellerSubCategoryIDs = normalizeSubCategoryIDs(req.SellerSubCategoryIDs)
	if !validDietaryMode(req.DietaryMode) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "diet must be VEG, NON_VEG or BOTH")
		return
	}
	if len(req.SellerSubCategoryIDs) > 0 {
		if req.SellerCategoryID == "" {
			httpx.Fail(w, http.StatusBadRequest, "sub_category_required", "pick a sub-category of the chosen category")
			return
		}
		subOK, err := h.repo.ValidVendorSubCategories(r.Context(), req.SellerCategoryID, req.SellerSubCategoryIDs)
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
			return
		}
		if !subOK {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "sub-category is not an active sub-category of the chosen category")
			return
		}
	}

	sellerID := auth.SellerID(r.Context())
	stateCode := auth.StateCode(r.Context())
	if auth.Role(r.Context()) == auth.RoleSuperAdmin {
		if v := strings.TrimSpace(req.SellerID); v != "" {
			sellerID = v
		}
		if v := strings.ToUpper(strings.TrimSpace(req.StateCode)); v != "" {
			stateCode = v
		}
	}
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	store, err := h.repo.CreateStore(r.Context(), sellerID, stateCode, VendorInput{
		Name: req.Name, NameTA: trimOpt(req.NameTA), DescTA: trimOpt(req.DescTA),
		App: req.App, Address: req.Address, Phone: req.Phone,
		Latitude: req.Latitude, Longitude: req.Longitude, PlatformFeePct: req.PlatformFeePct,
		SellerCategoryID: strings.TrimSpace(req.SellerCategoryID), FSSAINumber: req.FSSAINumber,
		SellerSubCategoryIDs: req.SellerSubCategoryIDs,
		DietaryMode:          strings.ToUpper(strings.TrimSpace(req.DietaryMode)),
		FSSAICertKey: strings.TrimSpace(req.FSSAIFileKey), FSSAICertAssetID: strings.TrimSpace(req.FSSAIAssetID),
		DrugLicenseNumber: req.DrugLicenseNumber, DrugLicenseCertKey: strings.TrimSpace(req.DrugLicenseFileKey),
		DrugLicenseCertAssetID:  strings.TrimSpace(req.DrugLicenseAssetID),
		IsVeg:                   req.IsVeg,
		IsLive:                  req.IsLive,
		OpenTime:                openTime,
		CloseTime:               closeTime,
		InstantDelivery:         req.InstantDelivery,
		AcceptsScheduledOrders:  req.AcceptsScheduledOrders,
		ScheduleLeadTimeMinutes: req.ScheduleLeadTimeMinutes,
		ScheduleSlots:           req.ScheduleSlots,
		AcceptsCOD:              req.AcceptsCOD,
	})
	if err != nil {
		if errors.Is(err, ErrVendorExists) {
			httpx.Fail(w, http.StatusConflict, "vendor_exists", "this account already owns a vendor — one account, one vendor")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "vendor_create_failed", "could not create vendor")
		return
	}
	h.log(r, "directory.stores", "STORE_CREATE", store.ID)
	h.cache.Del(r.Context(), cache.Store(store.ID))
	h.flushGeo(r.Context(), store.Latitude, store.Longitude)
	httpx.JSON(w, http.StatusCreated, store)
}

// flushGeo drops the geo:nearby store+product tiles covering a pin, so a shop appearing, moving or
// going offline is reflected immediately for nearby shoppers instead of waiting out TTLNearby.
// A nil pin (never pinned, or cleared) has no tile to flush.
func (h *Handler) flushGeo(ctx context.Context, lat, lng *float64) {
	if lat == nil || lng == nil {
		return
	}
	prefixes := append(cache.NearbyStoresTilePrefixes(*lat, *lng),
		cache.NearbyProductsTilePrefixes(*lat, *lng)...)
	for _, p := range prefixes {
		h.cache.DelPrefix(ctx, p)
	}
}

// updateStore edits a vendor's profile/commercial fields, scoped to the owner (or an admin).
func (h *Handler) updateStore(w http.ResponseWriter, r *http.Request) {
	var req vendorRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	if !validLatLngPtr(req.Latitude, req.Longitude) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "shop location is invalid")
		return
	}
	if !validTamilOpt(req.NameTA, 160) || !validTamilOpt(req.DescTA, 2000) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "Tamil fields accept Tamil letters only")
		return
	}
	sellerID, district, scopeOK := managementScope(r)
	if !scopeOK {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no store scope on this account")
		return
	}
	id := chi.URLParam(r, "id")
	app, _, _, found, appErr := h.repo.StoreVendorMeta(r.Context(), id, sellerID, district)
	if appErr != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "vendor not found")
		return
	}
	req.SellerCategoryID = strings.TrimSpace(req.SellerCategoryID)
	req.DrugLicenseNumber = strings.TrimSpace(req.DrugLicenseNumber)
	if req.SellerCategoryID != "" {
		ok, err := h.repo.ValidVendorCategory(r.Context(), app, req.SellerCategoryID)
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
			return
		}
		if !ok {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "category is not an active category of this app")
			return
		}
	}
	req.SellerSubCategoryIDs = normalizeSubCategoryIDs(req.SellerSubCategoryIDs)
	if !validDietaryMode(req.DietaryMode) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "diet must be VEG, NON_VEG or BOTH")
		return
	}
	if len(req.SellerSubCategoryIDs) > 0 {
		if req.SellerCategoryID == "" {
			httpx.Fail(w, http.StatusBadRequest, "sub_category_required", "pick a sub-category of the chosen category")
			return
		}
		subOK, err := h.repo.ValidVendorSubCategories(r.Context(), req.SellerCategoryID, req.SellerSubCategoryIDs)
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
			return
		}
		if !subOK {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "sub-category is not an active sub-category of the chosen category")
			return
		}
	}
	if req.FSSAINumber != "" || req.FSSAIFileKey != "" || req.FSSAIAssetID != "" {
		if req.FSSAINumber == "" || !isStorageKey(req.FSSAIFileKey) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "fssai number and certificate key are required together")
			return
		}
	}
	if req.DrugLicenseNumber != "" || req.DrugLicenseFileKey != "" || req.DrugLicenseAssetID != "" {
		if req.DrugLicenseNumber == "" || !isStorageKey(req.DrugLicenseFileKey) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "drug licence number and document key are required together")
			return
		}
	}
	openTime, closeTime, windowOK := activeWindow(req.OpenTime, req.CloseTime)
	if !windowOK {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "active hours need an opening and a closing time (HH:MM)")
		return
	}
	if !scheduleLeadValid(req.ScheduleLeadTimeMinutes) || !validScheduleSlots(req.ScheduleSlots) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "order schedule is invalid")
		return
	}
	// Licences are optional and may be attached later; if supplied they must be paired (checked above).
	// Sellers cannot edit the fee directly; they file a fee-change request. Admins may set it, but
	// validation is keyed on the store's actual app (never a client-supplied one).
	if req.PlatformFeePct != 0 {
		if auth.Role(r.Context()) == auth.RoleSeller {
			req.PlatformFeePct = 0
		} else if !validVendorFee(app, req.PlatformFeePct) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "platform fee is outside the allowed range for this app")
			return
		}
	}
	// 0201: the edit may not put an unapproved store online. Turning it off stays allowed.
	if req.IsLive != nil && *req.IsLive && !h.storeApproved(w, r, id, sellerID, district) {
		return
	}
	// Capture the current pin before the write so a move flushes the tile the shop is leaving, not
	// only the one it lands in.
	prevLat, prevLng, _, pinErr := h.repo.StorePin(r.Context(), id, sellerID, district)
	if pinErr != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	store, ok, err := h.repo.UpdateStore(r.Context(), id, sellerID, district, VendorInput{
		Name: req.Name, NameTA: trimOpt(req.NameTA), DescTA: trimOpt(req.DescTA),
		Address: req.Address, Phone: req.Phone,
		Latitude: req.Latitude, Longitude: req.Longitude, PlatformFeePct: req.PlatformFeePct,
		SellerCategoryID: strings.TrimSpace(req.SellerCategoryID), FSSAINumber: strings.TrimSpace(req.FSSAINumber),
		SellerSubCategoryIDs: req.SellerSubCategoryIDs,
		DietaryMode:          strings.ToUpper(strings.TrimSpace(req.DietaryMode)),
		FSSAICertKey: strings.TrimSpace(req.FSSAIFileKey), FSSAICertAssetID: strings.TrimSpace(req.FSSAIAssetID),
		DrugLicenseNumber: req.DrugLicenseNumber, DrugLicenseCertKey: strings.TrimSpace(req.DrugLicenseFileKey),
		DrugLicenseCertAssetID:  strings.TrimSpace(req.DrugLicenseAssetID),
		IsVeg:                   req.IsVeg,
		IsLive:                  req.IsLive,
		OpenTime:                openTime,
		CloseTime:               closeTime,
		InstantDelivery:         req.InstantDelivery,
		AcceptsScheduledOrders:  req.AcceptsScheduledOrders,
		ScheduleLeadTimeMinutes: req.ScheduleLeadTimeMinutes,
		ScheduleSlots:           req.ScheduleSlots,
		AcceptsCOD:              req.AcceptsCOD,
	})
	if err != nil {
		// 0207: an edit that leaves the shop live on an invalid FSSAI is refused by the check.
		if isFoodFssaiViolation(err) {
			httpx.Fail(w, http.StatusConflict, "fssai_required",
				"a Food shop needs a valid 14-digit FSSAI licence to stay live")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "vendor_update_failed", "could not update vendor")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "vendor not found")
		return
	}
	h.cache.Del(r.Context(), cache.Store(id))
	// A pin set or moved here must be visible to nearby shoppers at once, and the tile it left must
	// stop serving the shop. prevPin was read before the write (the store now holds the new pin).
	h.flushGeo(r.Context(), prevLat, prevLng)
	h.flushGeo(r.Context(), store.Latitude, store.Longitude)
	// This edit can flip `is_live` (the "Vendor live in the app" switch) and the active window, so
	// the same three projections the pause purges are dropped here too — otherwise an unlisted shop
	// keeps serving its catalogue and its compiled rail card for the rest of their TTLs.
	h.cache.Del(r.Context(), cache.StoreProducts(id))
	h.cache.DelPrefix(r.Context(), cache.SduiPrefix)
	h.log(r, "directory.stores", "STORE_UPDATE", id)
	httpx.JSON(w, http.StatusOK, store)
}

// setStoreFee replaces PATCH /sellers/{id}/platform-fee: the fee is a property of the vendor shop.
// Only admins may apply a fee directly; sellers file a platform-fee request instead.
func (h *Handler) setStoreFee(w http.ResponseWriter, r *http.Request) {
	if auth.Role(r.Context()) == auth.RoleSeller {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "sellers must file a platform-fee request")
		return
	}
	var body struct {
		PlatformFeePct int `json:"platformFeePct"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	sellerID, district, scopeOK := managementScope(r)
	if !scopeOK {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no store scope on this account")
		return
	}
	id := chi.URLParam(r, "id")
	// Validate against the store's real app so a FOOD vendor can never be dropped below its floor.
	app, found, appErr := h.repo.StoreApp(r.Context(), id, sellerID, district)
	if appErr != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "vendor not found")
		return
	}
	// Vertical scope (0130): a district admin may only touch vendors in the verticals they manage.
	if !auth.CanAccessVertical(r.Context(), app) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "vendor not found")
		return
	}
	if !validVendorFee(app, body.PlatformFeePct) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "platform fee is outside the allowed range for this app")
		return
	}
	store, ok, err := h.repo.SetStoreFee(r.Context(), id, sellerID, district, body.PlatformFeePct)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "vendor_update_failed", "could not update platform fee")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "vendor not found")
		return
	}
	h.log(r, "directory.stores", "STORE_FEE", id)
	httpx.JSON(w, http.StatusOK, store)
}

func validVendorApp(a string) bool { return a == "MART" || a == "FOOD" || a == "PHARMA" }

// validTamil reports whether a translated field is Tamil-only (blank means "not translated") and
// within its character budget.
func validTamil(value string, maxRunes int) bool {
	return locale.IsValidLocalizedText("ta", value) && len([]rune(value)) <= maxRunes
}

// validTamilOpt is the optional-field form: absent (nil) is always valid, so a partial patch that
// omits the Tamil copy never clears it.
func validTamilOpt(value *string, maxRunes int) bool {
	return value == nil || validTamil(*value, maxRunes)
}

// trimOpt normalizes an optional string: absent stays nil (the DB keeps the current value), while a
// present value is trimmed so an all-space edit reads as an explicit empty string.
func trimOpt(value *string) *string {
	if value == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*value)
	return &trimmed
}

// validVendorFee enforces the product rule: 1–100, floor 5 for FOOD.
func validVendorFee(app string, pct int) bool {
	if pct < 1 || pct > 100 {
		return false
	}
	if app == "FOOD" && pct < 5 {
		return false
	}
	return true
}

func validLatLngPtr(lat, lng *float64) bool {
	if lat == nil && lng == nil {
		return true
	}
	if lat == nil || lng == nil {
		return false
	}
	return *lat >= -90 && *lat <= 90 && *lng >= -180 && *lng <= 180
}

// storeApproved answers true when the store may legally be live, and otherwise writes the response:
// 404 when the store is outside the caller's scope, 403 store_not_approved when its approval status
// is anything but ACTIVE (0201). Callers use it before any write that sets is_live = true.
func (h *Handler) storeApproved(w http.ResponseWriter, r *http.Request, id, sellerID, district string) bool {
	status, found, err := h.repo.StoreApprovalStatus(r.Context(), id, sellerID, district)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return false
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return false
	}
	if status != "ACTIVE" {
		httpx.Fail(w, http.StatusForbidden, "store_not_approved", "Store must be approved before going live")
		return false
	}
	return true
}

// isFoodFssaiViolation reports the 0207 check `stores_live_food_requires_fssai`: a FOOD shop may
// only be live with a valid 14-digit FSSAI number. Every write that can publish a shop hits it at
// once, so the handlers only have to translate it into a readable 409.
func isFoodFssaiViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) &&
		pgErr.Code == "23514" &&
		pgErr.ConstraintName == "stores_live_food_requires_fssai"
}

func (h *Handler) setStoreLive(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body struct {
		Live *bool `json:"live"`
	}
	if err := httpx.Decode(r, &body); err != nil || body.Live == nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "`live` boolean is required")
		return
	}
	sellerID, district, scopeOK := managementScope(r)
	if !scopeOK {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no store scope on this account")
		return
	}
	// Vertical scope (0130) is checked against the stored row before the write.
	if app, found, appErr := h.repo.StoreApp(r.Context(), id, sellerID, district); appErr != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	} else if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return
	} else if !auth.CanAccessVertical(r.Context(), app) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	// 0201: is_live is only legal on an ACTIVE approval. A store waiting for (or denied) admin
	// verification cannot be put online by its seller.
	if *body.Live && !h.storeApproved(w, r, id, sellerID, district) {
		return
	}
	store, ok, err := h.repo.SetStoreLive(r.Context(), id, sellerID, district, *body.Live)
	if err != nil {
		// 0207: a FOOD shop cannot be put online without a valid 14-digit FSSAI.
		if isFoodFssaiViolation(err) {
			httpx.Fail(w, http.StatusConflict, "fssai_required",
				"a Food shop needs a valid 14-digit FSSAI licence to go live")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	// The store projection is cached per id (24 h) for anonymous callers.
	h.cache.Del(r.Context(), cache.Store(id))
	// Flush the geo:nearby tiles around the store so shoppers co-located with it see the
	// online/offline flip immediately; readers farther away stay bounded by TTLNearby + SWR.
	// A store that was never pinned has no tile to flush.
	h.flushGeo(r.Context(), store.Latitude, store.Longitude)
	// An offline store's anon product page must stop serving its catalog right away.
	h.cache.Del(r.Context(), cache.StoreProducts(id))
	// The compiled rails embed this shop (and drop it when it is offline), so they are rebuilt on the
	// next read instead of serving a delisted shop for the rest of TTL.
	h.cache.DelPrefix(r.Context(), cache.SduiPrefix)
	h.log(r, "directory.stores", "STORE_LIVE_"+boolToken(*body.Live), id)
	httpx.JSON(w, http.StatusOK, store)
}

// setStoreAvailability writes the seller's three availability statements (0199/0213). They are separate
// fields on purpose — one overloaded minute count could not say "pause for 30 min" and "stay open 30 min
// more" apart, which is exactly how a MART hours override got read as a Food kitchen rush. It is the
// write behind the portal's Pause / Hours / Rush controls and the app's status pill; every read path
// (directory cards, cart, checkout) honours the same columns.
func (h *Handler) setStoreAvailability(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body struct {
		ManualClosed *bool   `json:"manualClosed"`
		Reason       *string `json:"reason"`
		// pauseMinutes: 0 = until the seller reopens, >0 = auto-resume after that many minutes.
		PauseMinutes *int `json:"pauseMinutes"`
		// overrideMinutes: -1 keep, 0 clear, 1..240 open outside the scheduled hours (MART/FOOD/PHARMA).
		OverrideMinutes *int `json:"overrideMinutes"`
		// rushMinutes: -1 keep, 0 clear, 15..120 Kitchen Rush window (FOOD only).
		RushMinutes *int `json:"rushMinutes"`
		// rushPrepBufferMins: 5..30 extra prep minutes the rush adds (FOOD only).
		RushPrepBufferMins *int `json:"rushPrepBufferMins"`
	}
	if err := httpx.Decode(r, &body); err != nil || body.ManualClosed == nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "`manualClosed` boolean is required")
		return
	}
	in := AvailabilityInput{ManualClosed: *body.ManualClosed, OverrideMinutes: -1, RushMinutes: -1}
	if body.Reason != nil {
		in.Reason = strings.TrimSpace(*body.Reason)
	}
	if len(in.Reason) > 500 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "reason must be 500 characters or fewer")
		return
	}
	if body.PauseMinutes != nil {
		if *body.PauseMinutes < 0 || *body.PauseMinutes > maxPauseMinutes {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "pauseMinutes must be between 0 and 1440")
			return
		}
		in.PauseMinutes = *body.PauseMinutes
	}
	if body.OverrideMinutes != nil {
		if *body.OverrideMinutes < -1 || *body.OverrideMinutes > maxOverrideMinutes {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "overrideMinutes must be between -1 and 240")
			return
		}
		in.OverrideMinutes = *body.OverrideMinutes
	}
	rushStart := false
	if body.RushMinutes != nil {
		v := *body.RushMinutes
		if v < -1 || v > maxRushMinutes || (v > 0 && v < minRushMinutes) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request",
				"rushMinutes must be -1, 0, or between 15 and 120")
			return
		}
		in.RushMinutes = v
		rushStart = v > 0
	}
	// A rush with no buffer would promise nothing, so a start without one takes the default surge.
	in.RushPrepBufferMins = defaultRushPrepBufferMins
	if body.RushPrepBufferMins != nil {
		if *body.RushPrepBufferMins < minRushPrepBufferMins || *body.RushPrepBufferMins > maxRushPrepBufferMins {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "rushPrepBufferMins must be between 5 and 30")
			return
		}
		in.RushPrepBufferMins = *body.RushPrepBufferMins
	}
	sellerID, district, scopeOK := managementScope(r)
	if !scopeOK {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no store scope on this account")
		return
	}
	// Vertical scope (0130) is checked against the stored row before the write, together with the one
	// open rule: Kitchen Rush Mode is a FOOD-only statement about a kitchen that is open right now, so a
	// MART/PHARMA shop, and a closed kitchen, can never enter it.
	state, found, stateErr := h.repo.StoreOpenState(r.Context(), id, sellerID, district)
	if stateErr != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	} else if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return
	} else if !auth.CanAccessVertical(r.Context(), state.App) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	if rushStart {
		if !strings.EqualFold(state.App, "FOOD") {
			httpx.Fail(w, http.StatusBadRequest, "bad_request",
				"Kitchen Rush Mode is available to Food shops only")
			return
		}
		// The shop must be open when the rush starts, and it must stay open: a request that pauses
		// and rushes in one breath would leave a closed kitchen promising extra prep time.
		if in.ManualClosed || !state.OpenNow(time.Now()) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request",
				"Kitchen Rush Mode needs a shop that is open and accepting orders")
			return
		}
	}
	store, ok, err := h.repo.SetStoreAvailability(r.Context(), id, sellerID, district, in)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	// Same invalidation as the live switch: the per-id projection, the geo tiles around the store
	// and the anon product page all render open/closed state.
	h.cache.Del(r.Context(), cache.Store(id))
	h.flushGeo(r.Context(), store.Latitude, store.Longitude)
	h.cache.Del(r.Context(), cache.StoreProducts(id))
	h.cache.Del(r.Context(), cache.StoreStatus(id))
	// The compiled Home/Mart/Food/Pharma feeds embed this shop and its window for five minutes. A
	// pause, an hours override or a rush has to land now, not after TTL, so every district/locale
	// projection is dropped write-around; it recompiles on the next read.
	h.cache.DelPrefix(r.Context(), cache.SduiPrefix)
	action := "STORE_OPENED"
	if store.ManualClosed {
		action = "STORE_CLOSED"
	}
	h.log(r, "directory.stores", action, id)
	if in.OverrideMinutes != 0 {
		h.log(r, "directory.stores", "STORE_HOURS_OVERRIDE", id)
	}
	if in.RushMinutes != 0 {
		h.log(r, "directory.stores", "STORE_KITCHEN_RUSH", id)
	}
	httpx.JSON(w, http.StatusOK, store)
}

// The seller-stated bounds of the three availability statements (0213): a pause may last a day, an
// hours override a working day, and a kitchen rush is a peak, never a shift.
const (
	maxPauseMinutes           = 24 * 60
	maxOverrideMinutes        = 240
	minRushMinutes            = 15
	maxRushMinutes            = 120
	minRushPrepBufferMins     = 5
	maxRushPrepBufferMins     = 30
	defaultRushPrepBufferMins = 10
)

// setStoreCover links a confirmed PUBLIC media asset (by id or object key) as the store cover, or
// clears it when neither is supplied, scoped to the owning seller unless admin.
func (h *Handler) setStoreCover(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body struct {
		ImageAssetID *string `json:"imageAssetId"`
		ImageKey     *string `json:"imageKey"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	sellerID, district, scopeOK := managementScope(r)
	if !scopeOK {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no store scope on this account")
		return
	}
	assetID, imageKey := "", ""
	if body.ImageAssetID != nil {
		assetID = strings.TrimSpace(*body.ImageAssetID)
	}
	if body.ImageKey != nil {
		imageKey = strings.TrimSpace(*body.ImageKey)
	}
	// Vertical scope (0130) is checked against the stored store before the cover is linked.
	if app, found, appErr := h.repo.StoreApp(r.Context(), id, sellerID, district); appErr != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	} else if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return
	} else if !auth.CanAccessVertical(r.Context(), app) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	key, linkedID, ok := h.resolveImageLink(w, r, assetID, imageKey, auth.IsAdmin(r.Context()))
	if !ok {
		return
	}
	store, found, err := h.repo.SetStoreCover(r.Context(), id, sellerID, district, key, linkedID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	h.cache.Del(r.Context(), cache.Store(id))
	h.log(r, "directory.stores", "STORE_COVER", id)
	httpx.JSON(w, http.StatusOK, store)
}

// resolveImageLink turns an (assetId, imageKey) pair into (key, assetID). Both empty → no change
// ("" key/id). Otherwise the asset must exist by id (preferred) or key, be an ACTIVE PUBLIC asset and
// be created by the caller (or the caller is an admin). On failure it writes the HTTP error and
// returns ok=false.
func (h *Handler) resolveImageLink(w http.ResponseWriter, r *http.Request, assetID, imageKey string, admin bool) (string, string, bool) {
	assetID = strings.TrimSpace(assetID)
	imageKey = strings.TrimPrefix(strings.TrimSpace(imageKey), "r2:")
	if assetID == "" && imageKey == "" {
		return "", "", true
	}
	if h.media == nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "media_unavailable", "media registry not configured")
		return "", "", false
	}
	var (
		asset contracts.MediaAsset
		found bool
		err   error
	)
	if assetID != "" {
		asset, found, err = h.media.ByID(r.Context(), assetID)
	} else {
		asset, found, err = h.media.ByKey(r.Context(), imageKey)
	}
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "media_unavailable", "media unavailable")
		return "", "", false
	}
	actor := auth.UserID(r.Context())
	if actor == "" {
		actor = auth.SellerID(r.Context())
	}
	if !found || asset.Kind != "PUBLIC" || asset.Status != "ACTIVE" || (!admin && asset.CreatedBy != actor) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid or unowned image asset")
		return "", "", false
	}
	return asset.Key, asset.ID, true
}

func boolToken(b bool) string {
	if b {
		return "ON"
	}
	return "OFF"
}

func (h *Handler) sellerMenus(w http.ResponseWriter, r *http.Request) {
	sellerID, district, ok := managementScope(r)
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no menu scope on this account")
		return
	}
	if auth.Role(r.Context()) != auth.RoleSeller {
		sellerID = strings.TrimSpace(r.URL.Query().Get("sellerId"))
	}
	venueID := strings.TrimSpace(r.URL.Query().Get("venueId"))
	// Same read-through as the shop list: the dish list is the heavily joined one (two taxonomy
	// joins plus a per-dish attribute aggregate), so caching it is worth more than caching
	// /seller/stores. A menu write purges this subtree.
	key := cache.SellerMenus(cache.QueryKey(sellerID, district, venueID))
	httpx.ServeCachedJSONCode(w, r, h.cache, key, cache.TTLSellerMenus,
		"directory_unavailable", "directory unavailable",
		func(ctx context.Context) (any, error) {
			items, err := h.repo.SellerMenus(ctx, sellerID, district, venueID)
			if err != nil {
				return nil, err
			}
			if items == nil {
				items = []SellerMenu{}
			}
			return items, nil
		})
}

type menuRequest struct {
	VenueID       string   `json:"venueId"`
	DishID        string   `json:"dishId"`
	Name          string   `json:"name"`
	NameTA        string   `json:"nameTa"`
	DescTA        string   `json:"descriptionTa"`
	Description   string   `json:"description"`
	SectionID     string   `json:"sectionId"`
	SubCategoryID string   `json:"subCategoryId"`
	// StoreSectionID places the dish under the shop's own storefront section. Empty clears it.
	StoreSectionID string `json:"storeSectionId"`
	// VariantGroups / ModifierGroups replace the dish's groups when present; null leaves them alone.
	VariantGroups  *[]contracts.DishOptionGroup `json:"variantGroups"`
	ModifierGroups *[]contracts.DishOptionGroup `json:"modifierGroups"`
	DietaryType   string   `json:"dietaryType"`
	Price         int64    `json:"price"`
	MRP           *int64   `json:"mrp"`
	IsVeg         *bool    `json:"isVeg"`
	Cuisine       string   `json:"cuisine"`
	Rating        *float64 `json:"rating"`
	Image         string   `json:"image"`
	ImageAssetID  string   `json:"imageAssetId"`
	ImageKey      string   `json:"imageKey"`
	// AttributeOptionIDs are the optional facet tags applied to the dish. Nil leaves an existing
	// dish's tags unchanged; an explicit list (including []) replaces them.
	AttributeOptionIDs []string `json:"attributeOptionIds"`
	InStock            *bool    `json:"inStock"`
	// AvailabilitySlots are the dish's IST selling windows (0195). Nil leaves them unchanged; an
	// empty list inherits the venue's open/close window. Never resets the dish's review status.
	AvailabilitySlots *[]storehours.TimeSlot `json:"availabilitySlots"`
	// Translations are the same name/description in Tamil, Kannada, Hindi and Malayalam, keyed by
	// language. The seller form fills all four by default and every box stays editable; nil leaves
	// the row's own translations alone, and the write path fills any blank language (0214).
	Translations map[string]map[string]string `json:"translations"`
}

// menuTranslations bounds the four authored languages of a dish: a shipped language only, each in its
// own script, inside the dish's own name/description budgets. A blank entry is dropped rather than
// stored, so "not authored yet" keeps the row's own spelling and the English fallback.
func menuTranslations(in map[string]map[string]string) (map[string]map[string]string, bool) {
	if len(in) == 0 {
		return nil, true
	}
	out := make(map[string]map[string]string, len(in))
	for lang, copy := range in {
		lang = strings.ToLower(strings.TrimSpace(lang))
		if !locale.IsTranslated(lang) {
			return nil, false
		}
		name := strings.TrimSpace(copy["name"])
		desc := strings.TrimSpace(copy["desc"])
		if len([]rune(name)) > 200 || len([]rune(desc)) > 2000 {
			return nil, false
		}
		if !locale.IsValidLocalizedText(lang, name) || !locale.IsValidLocalizedText(lang, desc) {
			return nil, false
		}
		if name == "" && desc == "" {
			continue
		}
		entry := map[string]string{}
		if name != "" {
			entry["name"] = name
		}
		if desc != "" {
			entry["desc"] = desc
		}
		out[lang] = entry
	}
	if len(out) == 0 {
		return nil, true
	}
	return out, true
}

// slotsValue flattens a validated optional slot list for the repo: nil keeps the stored windows.
func slotsValue(slots *[]storehours.TimeSlot) []storehours.TimeSlot {
	if slots == nil {
		return nil
	}
	return *slots
}

func (h *Handler) upsertMenu(w http.ResponseWriter, r *http.Request) {
	var req menuRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	if v := chi.URLParam(r, "venueId"); v != "" {
		req.VenueID = v
	}
	if d := chi.URLParam(r, "dishId"); d != "" {
		req.DishID = d
	}
	req.VenueID = strings.TrimSpace(req.VenueID)
	req.DishID = strings.TrimSpace(req.DishID)
	req.Name = strings.TrimSpace(req.Name)
	req.SectionID = strings.TrimSpace(req.SectionID)
	req.SubCategoryID = strings.TrimSpace(req.SubCategoryID)
	req.DietaryType = strings.ToUpper(strings.TrimSpace(req.DietaryType))
	if req.Name == "" || req.Price < 0 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "name and a non-negative price are required")
		return
	}
	// MRP is the list price (strike). It may equal, but never fall below, the selling price — the
	// discount predicate is `mrp > price` and the DB check `menus_mrp_gte_price` (migration 0022)
	// guards the same invariant. A negative list price is nonsense.
	if req.MRP != nil && (*req.MRP < req.Price || *req.MRP < 0) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "mrp must be present, non-negative and not below the selling price")
		return
	}
	if !validTamil(req.NameTA, 200) || !validTamilOpt(&req.DescTA, 2000) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "Tamil fields accept Tamil letters only")
		return
	}
	if req.VariantGroups != nil && !validOptionGroups(*req.VariantGroups, "variant") {
		httpx.Fail(w, http.StatusBadRequest, "invalid_dish_options", "variant groups need a name and options; min must not exceed max")
		return
	}
	if req.ModifierGroups != nil && !validOptionGroups(*req.ModifierGroups, "modifier") {
		httpx.Fail(w, http.StatusBadRequest, "invalid_dish_options", "modifier groups need a name and options; min must not exceed max")
		return
	}
	if req.DietaryType != "" && req.DietaryType != "VEG" && req.DietaryType != "NON_VEG" && req.DietaryType != "EGG" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "dietaryType must be VEG, NON_VEG or EGG")
		return
	}
	// A dish belongs to a leaf sub-category only (never a parent/section header). The superadmin
	// taxonomy is the single source of truth: the picked id must be an active FOOD-app category that
	// has a parent (a leaf). This is the API-boundary half of the rule; UpsertMenu also guards it in SQL.
	if req.SubCategoryID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "subCategoryId is required — pick a leaf sub-category")
		return
	}
	leaf, err := h.repo.TaxonomyLeafCategory(r.Context(), req.SubCategoryID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !leaf {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "subCategoryId must be a leaf sub-category (a parent category is a section header, not selectable)")
		return
	}
	slots, slotsErr := storehours.NormalizeSlots(req.AvailabilitySlots)
	if slotsErr != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "availabilitySlots: "+slotsErr.Error())
		return
	}
	// The seller never types a venue id: it is the shop they are currently scoped to. Admins may
	// still pass one explicitly (moderation of another seller's menu).
	if auth.Role(r.Context()) == auth.RoleSeller {
		if scoped := strings.TrimSpace(auth.SellerID(r.Context())); scoped != "" {
			own, err := h.repo.SellerOwnsVenue(r.Context(), scoped, req.VenueID)
			if err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
				return
			}
			if !own {
				httpx.Fail(w, http.StatusForbidden, "forbidden", "venue does not belong to this seller")
				return
			}
		}
	}
	if req.VenueID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "venueId is required — no active shop on this session")
		return
	}
	// The seller never types a dish id either: derive a stable, readable slug plus a short hash so two
	// dishes with the same name in one venue never collide.
	if req.DishID == "" {
		req.DishID = slugDishID(req.Name)
	}
	sellerID, all, ok, err := h.menuOwner(r, req.VenueID, "")
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no menu scope on this account")
		return
	}
	// 0232: hard gate — a seller whose phone is unverified or whose agreements are unsigned cannot
	// add or edit a dish. A missing licence or document is only a reminder on Notifications.
	if !h.requireSetupComplete(w, r, sellerID) {
		return
	}
	imageKey, imageAssetID := "", ""
	if strings.TrimSpace(req.ImageAssetID) != "" || strings.TrimSpace(req.ImageKey) != "" {
		var imageOK bool
		imageKey, imageAssetID, imageOK = h.resolveImageLink(w, r, req.ImageAssetID, req.ImageKey, auth.IsAdmin(r.Context()))
		if !imageOK {
			return
		}
	}
	translations, ok := menuTranslations(req.Translations)
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "bad_request",
			"translations must name a shipped language and hold that language's own script")
		return
	}
	m, found, err := h.repo.UpsertMenu(r.Context(), SellerMenu{
		VenueID: req.VenueID, DishID: req.DishID, Name: req.Name,
		NameTA: strings.TrimSpace(req.NameTA), DescriptionTA: strings.TrimSpace(req.DescTA),
		Description:  strings.TrimSpace(req.Description),
		Translations: translations,
		SectionID:   req.SectionID, SubCategoryID: req.SubCategoryID, DietaryType: req.DietaryType,
		Price: req.Price, MRP: req.MRP,
		IsVeg: req.IsVeg, Cuisine: req.Cuisine, Rating: req.Rating, Image: req.Image,
		ImageKey: imageKey, ImageAssetID: imageAssetID,
		AttributeOptionIDs: req.AttributeOptionIDs,
		AvailabilitySlots:  slotsValue(slots),
		StoreSectionID:     strings.TrimSpace(req.StoreSectionID),
		VariantGroups:      optionGroupsValue(req.VariantGroups),
		ModifierGroups:     optionGroupsValue(req.ModifierGroups),
	}, sellerID, all, req.InStock)
	if err != nil {
		if errors.Is(err, ErrInvalidMenuAttribute) {
			httpx.Fail(w, http.StatusBadRequest, "invalid_attribute",
				"one or more attribute tags do not belong to this dish's sub-category")
			return
		}
		if errors.Is(err, ErrInvalidDishOption) {
			httpx.Fail(w, http.StatusBadRequest, "invalid_dish_options", "invalid variant or modifier group")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "dish belongs to another seller")
		return
	}
	h.cache.Del(r.Context(), cache.Menu(req.VenueID))
	h.log(r, "directory.menus", "MENU_UPSERT", req.VenueID+":"+req.DishID)
	httpx.JSON(w, http.StatusOK, m)
}

func optionGroupsValue(groups *[]contracts.DishOptionGroup) []contracts.DishOptionGroup {
	if groups == nil {
		return nil
	}
	return *groups
}

// validOptionGroups enforces the group contract at the API boundary: trimmed names/labels within
// 80 bytes, at least one option, min ≤ max ≤ option count, and variants requiring min ≥ 1.
func validOptionGroups(groups []contracts.DishOptionGroup, kind string) bool {
	for _, g := range groups {
		name := strings.TrimSpace(g.Name)
		if len([]byte(name)) < 1 || len([]byte(name)) > 80 || len(g.Options) == 0 {
			return false
		}
		minSel, maxSel := g.MinSelect, g.MaxSelect
		if kind == "variant" && minSel < 1 {
			minSel = 1
		}
		if kind == "modifier" && minSel < 0 {
			minSel = 0
		}
		if maxSel < minSel || minSel > len(g.Options) {
			return false
		}
		for _, o := range g.Options {
			label := strings.TrimSpace(o.Label)
			if len([]byte(label)) < 1 || len([]byte(label)) > 80 {
				return false
			}
			if len([]byte(strings.TrimSpace(o.LabelTa))) > 80 {
				return false
			}
		}
	}
	return true
}

type storeSectionRequest struct {
	SectionID string `json:"sectionId"`
	StoreID   string `json:"storeId"`
	Name      string `json:"name"`
	NameTa    string `json:"nameTa"`
	SortOrder int    `json:"sortOrder"`
	IsActive  *bool  `json:"isActive"`
}

func (h *Handler) storeSections(w http.ResponseWriter, r *http.Request) {
	venueID := strings.TrimSpace(r.URL.Query().Get("venueId"))
	if venueID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "venueId is required")
		return
	}
	_, _, ok, err := h.menuOwner(r, venueID, "")
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no menu scope on this account")
		return
	}
	list, err := h.repo.StoreMenuSections(r.Context(), venueID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, list)
}

func (h *Handler) saveStoreSection(w http.ResponseWriter, r *http.Request) {
	var req storeSectionRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	if p := chi.URLParam(r, "sectionId"); p != "" {
		req.SectionID = p
	}
	req.StoreID = strings.TrimSpace(req.StoreID)
	if req.StoreID == "" {
		req.StoreID = strings.TrimSpace(r.URL.Query().Get("venueId"))
	}
	if req.StoreID == "" || strings.TrimSpace(req.Name) == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "storeId and name are required")
		return
	}
	if len([]byte(strings.TrimSpace(req.Name))) > 80 || len([]byte(strings.TrimSpace(req.NameTa))) > 80 || !validTamilOpt(&req.NameTa, 80) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "section name is invalid")
		return
	}
	sellerID, all, ok, err := h.menuOwner(r, req.StoreID, "")
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no menu scope on this account")
		return
	}
	if !h.requireSetupComplete(w, r, sellerID) {
		return
	}
	_ = all
	if req.IsActive == nil {
		t := true
		req.IsActive = &t
	}
	saved, err := h.repo.UpsertStoreMenuSection(r.Context(), contracts.StoreMenuSection{
		SectionID: strings.TrimSpace(req.SectionID), StoreID: req.StoreID, Name: req.Name,
		NameTa: req.NameTa, SortOrder: req.SortOrder, IsActive: *req.IsActive,
	})
	if err != nil {
		if errors.Is(err, ErrInvalidStoreSection) {
			httpx.Fail(w, http.StatusBadRequest, "invalid_section", "section name is invalid or belongs to another store")
			return
		}
		if pgErr, ok := err.(*pgconn.PgError); ok && pgErr.Code == "23505" {
			httpx.Fail(w, http.StatusConflict, "duplicate_section", "a section with that name already exists")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	h.cache.Del(r.Context(), cache.Menu(req.StoreID))
	httpx.JSON(w, http.StatusOK, saved)
}

func (h *Handler) deleteStoreSection(w http.ResponseWriter, r *http.Request) {
	venueID := strings.TrimSpace(r.URL.Query().Get("venueId"))
	sectionID := chi.URLParam(r, "sectionId")
	if venueID == "" || sectionID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "venueId and sectionId are required")
		return
	}
	_, _, ok, err := h.menuOwner(r, venueID, "")
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no menu scope on this account")
		return
	}
	deleted, err := h.repo.DeleteStoreMenuSection(r.Context(), venueID, sectionID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !deleted {
		httpx.Fail(w, http.StatusNotFound, "not_found", "section not found")
		return
	}
	h.cache.Del(r.Context(), cache.Menu(venueID))
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) menuPresets(w http.ResponseWriter, r *http.Request) {
	sub := strings.TrimSpace(r.URL.Query().Get("subCategoryId"))
	if sub == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "subCategoryId is required")
		return
	}
	presets, err := h.repo.MenuPresets(r.Context(), sub)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, presets)
}

func (h *Handler) dishOptions(w http.ResponseWriter, r *http.Request) {
	venueID := chi.URLParam(r, "id")
	dishID := chi.URLParam(r, "dishId")
	if venueID == "" || dishID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "store and dish are required")
		return
	}
	variants, modifiers, found, err := h.repo.DishOptions(r.Context(), venueID, dishID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "dish not found")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"variantGroups": variants, "modifierGroups": modifiers})
}

// slugDishID derives a readable, URL-safe dish id from the dish name, suffixed with a short hash so
// two same-named dishes in one venue never collide. The seller never types this.
func slugDishID(name string) string {
	var b strings.Builder
	lastDash := false
	for _, r := range strings.ToLower(strings.TrimSpace(name)) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
			lastDash = false
		case r == ' ' || r == '-' || r == '_' || r == '/':
			if !lastDash && b.Len() > 0 {
				b.WriteByte('-')
				lastDash = true
			}
		}
	}
	slug := strings.Trim(b.String(), "-")
	if slug == "" {
		slug = "dish"
	}
	if len(slug) > 40 {
		slug = strings.Trim(slug[:40], "-")
	}
	sum := sha1.Sum([]byte(strings.TrimSpace(name)))
	return slug + "-" + hex.EncodeToString(sum[:])[:6]
}

func (h *Handler) setMenuStatus(w http.ResponseWriter, r *http.Request) {
	status := ""
	var body struct {
		Status  string `json:"status"`
		Reason  string `json:"reason"`
		InStock *bool  `json:"inStock"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	status = strings.ToUpper(strings.TrimSpace(body.Status))
	if status != "" && !allowedMenuStatus(status, auth.IsAdmin(r.Context())) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "status not permitted for this role")
		return
	}
	if status == "" && body.InStock == nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "status or inStock is required")
		return
	}
	// A refusal, a pull or a change request is only actionable if the seller is told what to fix,
	// so the note is part of the decision (the same rule catalog.products applies).
	reason := strings.TrimSpace(body.Reason)
	if needsReviewReason(status) {
		if reason == "" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "a reason is required for this status")
			return
		}
		if len([]rune(reason)) > 500 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "reason must be at most 500 characters")
			return
		}
	}
	venueID := chi.URLParam(r, "venueId")
	sellerID, all, ok, err := h.menuOwner(r, venueID, chi.URLParam(r, "dishId"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no menu scope on this account")
		return
	}
	m, found, err := h.repo.SetMenuStatus(r.Context(), venueID, chi.URLParam(r, "dishId"), sellerID, status, reason, all, body.InStock)
	if err != nil {
		// A dish can only be published on a live, approved FOOD shop (0201/0205): the portal shows the
		// shop's state instead of retrying a transition the gateway will keep refusing.
		if errors.Is(err, ErrMenuNotPublishable) {
			httpx.Fail(w, http.StatusConflict, "store_not_live",
				"the shop is not live yet — approve and open it before publishing a dish")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "dish not found")
		return
	}
	h.cache.Del(r.Context(), cache.Menu(venueID))
	if status != "" {
		h.log(r, "directory.menus", "MENU_"+status, venueID+":"+m.DishID)
		if status == "PENDING_REVIEW" {
			// A seller's own submission queues for a Super Admin decision.
			h.notifyDishSubmitted(r, m)
		} else {
			h.notifyDishModeration(r, m, status, reason)
		}
	} else if body.InStock != nil {
		action := "MENU_IN_STOCK_ON"
		if !*body.InStock {
			action = "MENU_IN_STOCK_OFF"
		}
		h.log(r, "directory.menus", action, venueID+":"+m.DishID)
	}
	httpx.JSON(w, http.StatusOK, m)
}

// adminMenuQueue serves GET /admin/menus/queue?status=&storeId=&q=: the Food dish review queue,
// newest submission first. status "" (or ALL) reads every status; storeId narrows to one shop and q
// is a dish name / store name / dish id substring. A Super Admin sees every store, a district admin
// only their own district — the scope is resolved server-side, never from the query string.
func (h *Handler) adminMenuQueue(w http.ResponseWriter, r *http.Request) {
	status := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("status")))
	if status == "ALL" {
		status = ""
	}
	if status != "" && !allowedMenuStatus(status, true) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "unknown status")
		return
	}
	if !auth.IsAdmin(r.Context()) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no menu scope on this account")
		return
	}
	_, district, ok := managementScope(r)
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no menu scope on this account")
		return
	}
	storeID := strings.TrimSpace(r.URL.Query().Get("storeId"))
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	limit := httpx.LimitParamAtLeast(r, 100, 200, 1)
	items, err := h.repo.AdminMenuQueue(r.Context(), status, storeID, query, district, limit)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if items == nil {
		items = []SellerMenu{}
	}
	httpx.JSON(w, http.StatusOK, items)
}

func (h *Handler) deleteMenu(w http.ResponseWriter, r *http.Request) {
	venueID := chi.URLParam(r, "venueId")
	sellerID, all, ok, err := h.menuOwner(r, venueID, chi.URLParam(r, "dishId"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no menu scope on this account")
		return
	}
	deleted, err := h.repo.DeleteMenu(r.Context(), venueID, chi.URLParam(r, "dishId"), sellerID, all)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !deleted {
		httpx.Fail(w, http.StatusNotFound, "not_found", "dish not found")
		return
	}
	h.cache.Del(r.Context(), cache.Menu(venueID))
	h.log(r, "directory.menus", "MENU_DELETE", venueID)
	httpx.JSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// managementScope resolves the row filter for store/menu management. A seller is scoped to their
// own seller_id; a district admin to their district (strict — no state fallback); a super admin
// sees all.
func managementScope(r *http.Request) (sellerID, district string, ok bool) {
	if auth.Role(r.Context()) == auth.RoleSeller {
		sellerID = auth.SellerID(r.Context())
		return sellerID, "", sellerID != ""
	}
	district, super, ok := auth.AdminScope(r.Context())
	if !ok || super {
		return "", "", ok
	}
	return "", district, true
}

// menuOwner resolves the seller that owns a menu row or, for a new dish, its venue. A seller may
// only write their own dishes; a district admin may only manage dishes/venues owned by a seller in
// their district. A menu whose venue id has no store owner is SUPER_ADMIN-only. all=true is the
// super-admin bypass.
func (h *Handler) menuOwner(r *http.Request, venueID, dishID string) (sellerID string, all, ok bool, err error) {
	scopedSeller, district, scoped := managementScope(r)
	if !scoped {
		return "", false, false, nil
	}
	owner, found, err := h.repo.MenuOrVenueSeller(r.Context(), venueID, dishID)
	if err != nil {
		return "", false, false, err
	}
	if auth.Role(r.Context()) == auth.RoleSuperAdmin {
		if found {
			return owner, true, true, nil
		}
		return "", true, true, nil
	}
	if !found {
		return "", false, false, nil
	}
	if district != "" {
		inDistrict, err := h.repo.SellerInDistrict(r.Context(), owner, district)
		if err != nil {
			return "", false, false, err
		}
		return owner, false, inDistrict, nil
	}
	return owner, false, owner == scopedSeller, nil
}

// allowedMenuStatus gates who may write which dish status. A dish follows the same rule as a
// catalog.products listing: it cannot go live without a Super Admin decision. A seller may park a
// dish as DRAFT, send it into the queue (PENDING_REVIEW) or pull their own dish off the menu
// (DELISTED) — never ACTIVE. Admins keep every moderation transition plus the pull.
func allowedMenuStatus(status string, admin bool) bool {
	if admin {
		// The admin queue reads every status a dish can carry — including the seller's own
		// pending submission and draft. The seller branch below never accepts ACTIVE or the
		// moderation-only transitions.
		switch status {
		case "DRAFT", "PENDING_REVIEW", "ACTIVE", "REJECTED", "CHANGES_REQUESTED", "DELISTED":
			return true
		}
		return false
	}
	switch status {
	case "DRAFT", "PENDING_REVIEW", "DELISTED":
		return true
	}
	return false
}

// needsReviewReason reports whether a decision must carry the admin's note. A seller is told why
// their dish was refused, pulled or asked to change, so the reason is part of the decision and not
// an optional comment.
func needsReviewReason(status string) bool {
	switch status {
	case "REJECTED", "CHANGES_REQUESTED", "DELISTED":
		return true
	}
	return false
}

// adminAudience is the slice of the notifications repo the directory handler needs to fan a dish
// submission out to every active Super Admin. It is asserted off the injected Notifier so the
// handler keeps working with a test double that only implements the base interface.
type adminAudience interface {
	ActiveSuperAdminIDs(ctx context.Context) ([]string, error)
}

// notifyDishSubmitted puts one PENDING inbox row per active Super Admin when a seller submits a
// dish for review. Best effort: a failure here must never fail the seller's write, and the deep
// link opens the dish in the Super Admin Food queue.
func (h *Handler) notifyDishSubmitted(r *http.Request, m SellerMenu) {
	if h.notifier == nil {
		return
	}
	aud, ok := h.notifier.(adminAudience)
	if !ok {
		return
	}
	ids, err := aud.ActiveSuperAdminIDs(r.Context())
	if err != nil || len(ids) == 0 {
		return
	}
	_ = h.notifier.EnqueueManyInbox(r.Context(), ids, "DISH_SUBMITTED",
		"New dish submitted: "+m.Name,
		"Open the Food dish queue to approve it or request changes.",
		map[string]any{
			"dishId":   m.DishID,
			"venueId":  m.VenueID,
			"storeId":  m.VenueID,
			"status":   m.Status,
			"deepLink": "/admin/super/menus?dishId=" + m.DishID,
			"url":      "/admin/super/menus?dishId=" + m.DishID,
		})
}

// notifyDishModeration tells the owning seller about an admin decision on their dish. It is
// best-effort: a notification failure must never fail the status write that already persisted.
// Only admin moderation transitions notify — the seller's own draft, submit and pull do not.
func (h *Handler) notifyDishModeration(r *http.Request, m SellerMenu, status, reason string) {
	if h.notifier == nil || m.VenueID == "" {
		return
	}
	var kind, title, body string
	switch status {
	case "ACTIVE":
		kind = "DISH_APPROVED"
		title = "Dish approved"
		body = m.Name + " is now live on your menu."
	case "REJECTED":
		kind = "DISH_REJECTED"
		title = "Dish rejected"
		body = m.Name + " was rejected: " + reason
	case "CHANGES_REQUESTED":
		kind = "DISH_CHANGES_REQUESTED"
		title = "Changes requested on " + m.Name
		body = m.Name + " needs changes: " + reason
	case "DELISTED":
		kind = "DISH_DELISTED"
		title = "Dish delisted"
		body = m.Name + " was taken off the menu: " + reason
	default:
		return
	}
	if err := h.notifier.EnqueueSeller(r.Context(), []string{m.VenueID}, kind, title, body,
		map[string]any{
			"dishId":   m.DishID,
			"venueId":  m.VenueID,
			"status":   status,
			"deepLink": "/seller/menus",
			"url":      "/seller/menus",
		}); err != nil {
		// The status write already persisted, so this stays a warning — but a silent failure here
		// means the seller never learns about the review decision.
		slog.WarnContext(r.Context(), "directory: seller dish moderation notification failed",
			"dishId", m.DishID, "venueId", m.VenueID, "kind", kind, "error", err)
	}
}

func (h *Handler) log(r *http.Request, entity, action, entityID string) {
	if h.audit == nil {
		return
	}
	actorID := auth.UserID(r.Context())
	if actorID == "" {
		actorID = auth.SellerID(r.Context())
	}
	if actorID == "" {
		actorID = "anonymous"
	}
	role := auth.Role(r.Context())
	if role == "" {
		role = auth.RoleSeller
	}
	raw, _ := json.Marshal(map[string]string{"action": action})
	_ = h.audit.Audit(r.Context(), contracts.AuditEntry{
		ActorID: actorID, ActorRole: role, Action: action,
		Entity: entity, EntityID: entityID, After: raw,
	})
}

// isStorageKey rejects URLs and inline data — vendor certificates live in R2 as object keys.
func isStorageKey(k string) bool {
	k = strings.TrimSpace(k)
	if k == "" || len(k) > 512 {
		return false
	}
	lower := strings.ToLower(k)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") ||
		strings.HasPrefix(lower, "data:") || strings.HasPrefix(lower, "mock://") {
		return false
	}
	return true
}

// adminMenuOverride handles PATCH /admin/items/menu/{venueId}/{dishId}/override: a Super Admin
// locks or unlocks a dish platform-wide; the seller can never undo it.
func (h *Handler) adminMenuOverride(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Disabled *bool  `json:"disabled"`
		Reason   string `json:"reason"`
	}
	if err := httpx.Decode(r, &body); err != nil || body.Disabled == nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "disabled (boolean) is required")
		return
	}
	venueID := chi.URLParam(r, "venueId")
	dishID := chi.URLParam(r, "dishId")
	reason := strings.TrimSpace(body.Reason)
	found, err := h.repo.SetMenuAdminOverride(r.Context(), venueID, dishID, *body.Disabled, reason)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "directory_unavailable", "directory unavailable")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "dish not found")
		return
	}
	h.cache.Del(r.Context(), cache.Menu(venueID))
	h.log(r, "directory.menus", "MENU_OVERRIDE", venueID+":"+dishID)
	httpx.JSON(w, http.StatusOK, map[string]any{
		"venueId": venueID, "dishId": dishID,
		"disabled": *body.Disabled, "reason": reason,
	})
}
