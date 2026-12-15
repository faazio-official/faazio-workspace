package sdui

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/edgecache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/faazio/server/gateway/internal/platform/r2"
	"github.com/go-chi/chi/v5"
)

// Handler serves the compiled Home feed plus the super-admin Home-layout editor. Edge purging and
// idempotent writes belong to ControlHandler (a publish is the only layout write).
type Handler struct {
	service *Service
	audit   contracts.AuditWriter
	signer  *r2.Signer
}

// NewHandler builds the sdui handler.
func NewHandler(service *Service, audit contracts.AuditWriter) *Handler {
	return &Handler{service: service, audit: audit}
}

// WithSigner lets the feed rewrite stored legacy /assets banner URLs onto the CDN origin on read, so a
// hero slide saved before the custom domain existed resolves without a republish.
func (h *Handler) WithSigner(s *r2.Signer) *Handler {
	h.signer = s
	return h
}

// Register mounts the public Home/Mart/Food/Pharma feeds, the anon editorial-campaign projection,
// and the super-admin layout editor.
func (h *Handler) Register(r chi.Router) {
	r.Get("/sdui/home", h.home)
	r.Get("/sdui/mart", h.mart)
	r.Get("/sdui/food", h.food)
	r.Get("/sdui/pharma", h.pharma)
	// Anon editorial-campaign projection (Home "Deals of the day" drill-in), distinct from the
	// seller-scoped `GET /ads/campaigns` hero control plane.
	r.Get("/home/campaigns", h.campaigns)
	r.Get("/home/campaigns/{id}", h.campaign)
	r.Group(func(g chi.Router) {
		g.Use(noStoreAdmin)
		g.Use(auth.RequireRole(auth.RoleSuperAdmin))
		// The section plane is no longer a separate document: a screen's header, widgets and sections
		// are published together by POST /admin/sdui/layouts/publish (control_handler.go). The old
		// GET/PUT /admin/sdui/home pair and its reset are gone with the Mongo sdui_layouts sidecar.
		// Read-only compile of an unsaved draft against live data, for the Studio's phone canvas.
		g.Post("/admin/sdui/preview", h.adminPreviewHome)
	})
}

// districtOf resolves the shopper's active district for a feed request. The client sets
// X-District-Code from the saved address; an explicit ?district= wins for debugging and for the
// portal preview. Empty means unresolved and the feed falls back to the nationwide newest set.
func districtOf(r *http.Request) string {
	if d := strings.TrimSpace(r.URL.Query().Get("district")); d != "" {
		return contracts.CanonicalDistrict(d)
	}
	return contracts.CanonicalDistrict(r.Header.Get("X-District-Code"))
}

// geoOf reads the shopper's coordinate from ?lat=&lng=. Both must parse and fall inside the valid
// range; anything else means "no location", so a malformed or half-supplied pair applies no distance
// threshold rather than a wrong one. The pair is rounded to ~1m in the ETag below.
func geoOf(r *http.Request) *GeoPoint {
	rawLat := strings.TrimSpace(r.URL.Query().Get("lat"))
	rawLng := strings.TrimSpace(r.URL.Query().Get("lng"))
	if rawLat == "" || rawLng == "" {
		return nil
	}
	lat, err := strconv.ParseFloat(rawLat, 64)
	if err != nil || lat < -90 || lat > 90 {
		return nil
	}
	lng, err := strconv.ParseFloat(rawLng, 64)
	if err != nil || lng < -180 || lng > 180 {
		return nil
	}
	if math.Abs(lat) < 0.000001 && math.Abs(lng) < 0.000001 {
		// Null Island is the client's "no fix" placeholder, not a shopper in the Gulf of Guinea.
		return nil
	}
	return &GeoPoint{Lat: lat, Lng: lng}
}

// geoTag keys the ETag by the applied coordinate, so a located shopper is never answered with a 304
// carrying the unlocated body (and vice versa). Empty when no location was applied.
func geoTag(geo *GeoPoint) string {
	if geo == nil {
		return ""
	}
	return fmt.Sprintf("-@%.4f,%.4f", geo.Lat, geo.Lng)
}

func (h *Handler) home(w http.ResponseWriter, r *http.Request) {
	locale := r.URL.Query().Get("locale")
	geo := geoOf(r)
	sections, version, err := h.service.HomeGeo(r.Context(), locale, districtOf(r), geo)
	if err != nil {
		slog.ErrorContext(r.Context(), "sdui: home feed compile failed",
			"err", err, "district", districtOf(r), "locale", locale)
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "home feed unavailable")
		return
	}
	h.writeFeed(w, r, "home", locale, sections, version, geo)
}

// mart serves only the sections published under vertical "mart", so the Mart screen gets its own
// payload and ETag instead of downloading the whole Home feed. The sections are whatever the Studio
// authored for that surface (any kind), never a fixed list of rail ids.
func (h *Handler) mart(w http.ResponseWriter, r *http.Request) {
	locale := r.URL.Query().Get("locale")
	geo := geoOf(r)
	sections, version, err := h.service.MartGeo(r.Context(), locale, districtOf(r), geo)
	if err != nil {
		slog.ErrorContext(r.Context(), "sdui: mart feed compile failed",
			"err", err, "district", districtOf(r), "locale", locale)
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "mart feed unavailable")
		return
	}
	h.writeFeed(w, r, "mart", locale, sections, version, geo)
}

// food serves every section published in the Food document, in the Studio's own order (the shipped
// foodHero/foodSpecials/mostRatedVenues layout is only the fallback when nothing is published), so
// the Food screen gets its own payload and ETag instead of downloading the whole Home feed.
func (h *Handler) food(w http.ResponseWriter, r *http.Request) {
	locale := r.URL.Query().Get("locale")
	geo := geoOf(r)
	sections, version, err := h.service.FoodGeo(r.Context(), locale, districtOf(r), geo)
	if err != nil {
		slog.ErrorContext(r.Context(), "sdui: food feed compile failed",
			"err", err, "district", districtOf(r), "locale", locale)
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "food feed unavailable")
		return
	}
	h.writeFeed(w, r, "food", locale, sections, version, geo)
}

// writeFeed emits the compiled feed with the layout version in its ETag (writeJSON) and answers
// If-None-Match with a 304.
//
// The edge copy is bounded to the origin's own TTL (cache.TTLSdui). The body is a snapshot of live
// rows, so the edge must never outlive the Valkey entry it was compiled from; `/sdui/home` used to
// come back from a two-hour Cloudflare copy while `/sdui/mart` was uncached, which is exactly why the
// same product showed a caret in "View all" and none on the rail. A bare DB backfill (an owner or a
// sibling SKU added without a publish) still leaves the version alone, so the bound TTL — not the
// ETag — is what bounds that staleness.
func (h *Handler) writeFeed(w http.ResponseWriter, r *http.Request, tag, locale string, sections []contracts.HomeSection, version int64, geo *GeoPoint) {
	edgecache.Public(w, cache.TTLSdui, 60*time.Second)
	h.writeJSON(w, r, tag+districtTag(districtOf(r))+localeTag(locale)+geoTag(geo), h.cdnSections(sections), version)
}

// localeTag names the applied language in a feed's ETag. The body is resolved for one language, so
// a validator minted for English must never answer a Kannada read with a 304 (and the reverse).
// English is the source language and carries no segment, so every pre-0214 ETag keeps its shape.
func localeTag(lang string) string {
	lang = strings.ToLower(strings.TrimSpace(lang))
	if lang == "" || lang == "en" {
		return ""
	}
	return "-l:" + lang
}

// districtTag names the applied district in a feed's ETag. The body is district-scoped (every rail is
// compiled for one district), so a validator minted for one district must never answer another
// district's read with a 304 — and a client that keeps the last body must not replay it after the
// shopper moved. Empty when the district is unresolved, which is the nationwide fallback.
func districtTag(district string) string {
	if district == "" {
		return ""
	}
	return "-d:" + district
}

// cdnSections rewrites stored legacy gateway /assets banner media onto the CDN origin on read. The
// compile path decodes its cached payload per request, so mutating these slices is request-local; the
// rewrite is deterministic and leaves the ETag unchanged.
func (h *Handler) cdnSections(sections []contracts.HomeSection) []contracts.HomeSection {
	for i := range sections {
		banners := sections[i].Banners
		for j := range banners {
			banners[j].ImageURL = h.signer.NormalizePublicURL(banners[j].ImageURL)
		}
	}
	return sections
}

// writeJSON emits any payload with its version-derived ETag, answering If-None-Match with a 304.
func (h *Handler) writeJSON(w http.ResponseWriter, r *http.Request, tag string, payload any, version int64) {
	etag := fmt.Sprintf(`"%s-v%d"`, tag, version)
	w.Header().Set("ETag", etag)
	if ifNoneMatch(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	httpx.JSON(w, http.StatusOK, payload)
}

// pharma serves only the Pharma rails (pharmaHero/pharmaPopular/pharmaEssentials), so the Pharma
// screen gets a small payload and its own ETag instead of downloading the whole Home feed.
func (h *Handler) pharma(w http.ResponseWriter, r *http.Request) {
	locale := r.URL.Query().Get("locale")
	sections, version, err := h.service.Pharma(r.Context(), locale, districtOf(r))
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "pharma feed unavailable")
		return
	}
	h.writeFeed(w, r, "pharma", locale, sections, version, nil)
}

// campaigns serves the compiled anon editorial-campaign list (display-only projection).
func (h *Handler) campaigns(w http.ResponseWriter, r *http.Request) {
	locale := r.URL.Query().Get("locale")
	list, version, err := h.service.Campaigns(r.Context(), locale)
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "campaigns unavailable")
		return
	}
	h.writeJSON(w, r, "home-campaigns"+localeTag(locale), list, version)
}

// campaign serves one compiled editorial campaign by id (404 when unknown).
func (h *Handler) campaign(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	locale := r.URL.Query().Get("locale")
	campaign, version, found, err := h.service.Campaign(r.Context(), locale, id)
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "campaign unavailable")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "campaign not found")
		return
	}
	h.writeJSON(w, r, "home-campaign"+localeTag(locale), campaign, version)
}

// previewResponse echoes the compile pass the app itself would run for the draft. compiledAt makes
// the "live now" contract explicit: item availability is stamped at request time, not at load time.
type previewResponse struct {
	Locale     string                  `json:"locale"`
	DistrictID string                  `json:"districtId"`
	CompiledAt time.Time               `json:"compiledAt"`
	Sections   []contracts.HomeSection `json:"sections"`
}

// previewRequest is the unsaved draft the Studio compiles against live data. It is read-only: the
// draft never becomes a document, so it carries its own scope instead of the publish envelope.
type previewRequest struct {
	Locale     string                  `json:"locale"`
	DistrictID string                  `json:"districtId,omitempty"`
	Sections   []contracts.SduiSection `json:"sections"`
}

// adminPreviewHome compiles an unsaved draft against the live catalog and store readers. A POST keeps
// the draft body off the URL; the call writes nothing — no layout document, no audit row, no cache
// entry — so a super admin can see the real resolved items of a `fillMode: "auto"` rail (Today's
// Special, Daily Essentials, Discover chips, Nearby Offers, store rails) before publishing.
//
// The draft is held to the publish plane's own rules (validatePreviewSections), so a document that
// would be refused at publish time is refused here with the same field paths — the Studio never
// shows a canvas that cannot ship. An empty draft compiles to nothing: every rail can be deleted.
func (h *Handler) adminPreviewHome(w http.ResponseWriter, r *http.Request) {
	var req previewRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	if verr := validatePreviewSections(req.Sections); verr != nil {
		httpx.JSON(w, http.StatusUnprocessableEntity, map[string]any{
			"error":  "sdui_invalid_payload",
			"errors": verr.Errors,
		})
		return
	}
	locale := strings.TrimSpace(req.Locale)
	if locale == "" {
		locale = "en"
	}
	district := adminDistrict(r, req.DistrictID)
	sections, err := h.service.PreviewDraft(r.Context(), district, locale, req.Sections)
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "preview unavailable")
		return
	}
	if sections == nil {
		sections = []contracts.HomeSection{}
	}
	httpx.JSON(w, http.StatusOK, previewResponse{
		Locale: locale, DistrictID: district, CompiledAt: h.service.clock(), Sections: sections,
	})
}

// adminDistrict resolves the scope of an admin read/write: the query parameter wins, then the
// X-District-Code header, then the body value passed in. It is always canonical uppercase (`TRICHY`)
// — the districts table, the compiled widget plane and the apps' header all use that form, so
// lowercasing here wrote a `home:trichy` document no district read ever matched and the override
// silently fell back to the global layout.
func adminDistrict(r *http.Request, body string) string {
	if q := strings.TrimSpace(r.URL.Query().Get("district")); q != "" {
		return contracts.CanonicalDistrict(q)
	}
	if h := strings.TrimSpace(r.Header.Get("X-District-Code")); h != "" {
		return contracts.CanonicalDistrict(h)
	}
	return contracts.CanonicalDistrict(body)
}

func noStoreAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		edgecache.NoStore(w)
		next.ServeHTTP(w, r)
	})
}

// Bounds mirror the ID-only contract (db-schema §8): every leaf is a bounded id reference, so
// a published layout can never grow the document or the compile pass unbounded.
const (
	maxSections        = 40
	maxSectionIDLen    = 32
	maxTitleLen        = 120
	maxSubtitleLen     = 200
	maxAccentLen       = 16
	maxRefs            = 100
	maxRefLen          = 64
	maxChips           = 20
	maxBanners         = 8
	maxCampaigns       = 20
	maxImageURLLen     = 512
	maxTaxonomyRefs    = 40
	maxPresetBytes     = 2048
	maxPresetKeys      = 16
	maxPresetKeyLen    = 32
	maxPresetDepth     = 1
	maxPresetStringLen = 120
	maxPresetListLen   = 24
	// See-all CTA and scheduling bounds (SDUI feed plane 1.3).
	maxSeeAllLabelLen = 40
	maxRouteLen       = 256
	maxDistrictRefs   = 60
	maxCouponLen      = 32
)

// sectionKinds are the locked native widget presets a section may declare. Empty stays valid so a
// document published before the kind field existed keeps compiling (the client falls back to the id).
var sectionKinds = map[string]bool{
	"heroCarousel": true,
	"adShelves":    true,
	"promoPair":    true,
	"productRail":  true,
	"dishRail":     true,
	"adRail":       true,
	"storeRail":    true,
	"recentRail":   true,
	"geoRail":      true,
	"audienceGrid": true,
	"chipGrid":     true,
}

func validSections(sections []contracts.SduiSection) bool {
	if len(sections) == 0 || len(sections) > maxSections {
		return false
	}
	for _, s := range sections {
		if s.ID == "" || len(s.ID) > maxSectionIDLen || len(s.Title) > maxTitleLen ||
			len(s.Subtitle) > maxSubtitleLen || len(s.Accent) > maxAccentLen {
			return false
		}
		if s.Kind != "" && !sectionKinds[s.Kind] {
			return false
		}
		if len(s.TitleTa) > maxTitleLen || len(s.SeeAllLabel) > maxSeeAllLabelLen ||
			len(s.SeeAllRoute) > maxRouteLen {
			return false
		}
		// The five-language authoring maps (0214) carry the same budgets as the English fields, so
		// a published layout can never grow one language past the width the phone draws.
		if !validI18nValues(s.TitleI18n, maxTitleLen) ||
			!validI18nValues(s.SubtitleI18n, maxSubtitleLen) ||
			!validI18nValues(s.SeeAllLabelI18n, maxSeeAllLabelLen) {
			return false
		}
		if s.Sort != "" && !contains(SortModes, s.Sort) {
			return false
		}
		if !validWindow(s.ActiveFrom, s.ActiveTo) {
			return false
		}
		if len(s.DistrictIDs) > maxDistrictRefs || !validRefs(s.DistrictIDs) {
			return false
		}
		if !validPreset(s.Preset) || !validRefs(s.TaxonomyCategoryIDs) || len(s.TaxonomyCategoryIDs) > maxTaxonomyRefs {
			return false
		}
		if len(s.ActiveWindows) > 8 {
			return false
		}
		for _, w := range s.ActiveWindows {
			if !validWindow(w.Start, w.End) {
				return false
			}
		}
		if s.MaxDistanceKm < 0 || s.MaxDistanceKm > 100 {
			return false
		}
		if !validRefs(s.ProductIDs) || !validRefs(s.StoreIDs) {
			return false
		}
		if len(s.Chips) > maxChips || len(s.Banners) > maxBanners {
			return false
		}
		for _, c := range s.Chips {
			if c.ID == "" || len(c.ID) > maxSectionIDLen || len(c.Label) > maxTitleLen || len(c.Accent) > maxAccentLen {
				return false
			}
			if !validI18nValues(c.LabelI18n, maxTitleLen) {
				return false
			}
			if !validRefs(c.ProductIDs) {
				return false
			}
		}
		for _, b := range s.Banners {
			if b.ID == "" || len(b.ID) > maxSectionIDLen || len(b.Title) > maxTitleLen ||
				len(b.Subtitle) > maxSubtitleLen || len(b.Accent) > maxAccentLen || len(b.ImageURL) > maxImageURLLen {
				return false
			}
			if !validI18nValues(b.TitleI18n, maxTitleLen) || !validI18nValues(b.SubtitleI18n, maxSubtitleLen) {
				return false
			}
			if len(b.Route) > maxRouteLen || len(b.CouponCode) > maxCouponLen ||
				!validWindow(b.ActiveFrom, b.ActiveTo) {
				return false
			}
		}
		if len(s.Campaigns) > maxCampaigns {
			return false
		}
		for _, c := range s.Campaigns {
			if c.ID == "" || len(c.ID) > maxSectionIDLen || c.StoreID == "" || len(c.StoreID) > maxRefLen {
				return false
			}
			if c.Carousel != 1 && c.Carousel != 2 {
				return false
			}
			if !validRefs(c.ProductIDs) {
				return false
			}
		}
	}
	return true
}

// validWindow accepts an empty bound or a 24h "HH:MM" clock (IST dayparting).
func validWindow(from, to string) bool {
	if from != "" {
		if _, ok := parseClock(from); !ok {
			return false
		}
	}
	if to != "" {
		if _, ok := parseClock(to); !ok {
			return false
		}
	}
	return true
}

func validRefs(ids []string) bool {
	if len(ids) > maxRefs {
		return false
	}
	for _, id := range ids {
		if id == "" || len(id) > maxRefLen {
			return false
		}
	}
	return true
}

// logFor writes the publish audit row for one scope (the district suffix keeps overrides distinguishable).
func (h *Handler) logFor(r *http.Request, version int64, district string) {
	if h.audit == nil {
		return
	}
	actorID := auth.UserID(r.Context())
	if actorID == "" {
		actorID = "anonymous"
	}
	entityID := "home"
	if district != "" {
		entityID = "home:" + district
	}
	raw, _ := json.Marshal(map[string]int64{"version": version})
	_ = h.audit.Audit(r.Context(), contracts.AuditEntry{
		ActorID: actorID, ActorRole: auth.Role(r.Context()),
		Action: "SDUI_PUBLISH", Entity: "sdui_layout_versions", EntityID: entityID, After: raw,
	})
}

// ifNoneMatch reports whether an If-None-Match header (possibly a comma list, possibly `*`)
// matches the current ETag.
func ifNoneMatch(header, etag string) bool {
	if header == "" {
		return false
	}
	for _, candidate := range strings.Split(header, ",") {
		candidate = strings.TrimSpace(candidate)
		if candidate == etag || candidate == "*" || strings.TrimPrefix(candidate, "W/") == etag {
			return true
		}
	}
	return false
}
