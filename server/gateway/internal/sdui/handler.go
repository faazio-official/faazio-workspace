package sdui

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/edgecache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// Handler serves the compiled Home feed plus the super-admin Home-layout editor.
type Handler struct {
	service *Service
	audit   contracts.AuditWriter
}

// NewHandler builds the sdui handler.
func NewHandler(service *Service, audit contracts.AuditWriter) *Handler {
	return &Handler{service: service, audit: audit}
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
		g.Use(auth.RequireRole(auth.RoleSuperAdmin))
		g.Get("/admin/sdui/home", h.adminGetHome)
		g.Put("/admin/sdui/home", h.adminPutHome)
	})
}

// districtOf resolves the shopper's active district for a feed request. The client sets
// X-District-Code from the saved address; an explicit ?district= wins for debugging and for the
// portal preview. Empty means unresolved and the feed falls back to the nationwide newest set.
func districtOf(r *http.Request) string {
	if d := strings.TrimSpace(r.URL.Query().Get("district")); d != "" {
		return strings.ToUpper(d)
	}
	return strings.ToUpper(strings.TrimSpace(r.Header.Get("X-District-Code")))
}

func (h *Handler) home(w http.ResponseWriter, r *http.Request) {
	locale := r.URL.Query().Get("locale")
	sections, version, err := h.service.Home(r.Context(), locale, districtOf(r))
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "home feed unavailable")
		return
	}
	h.writeFeed(w, r, "home", sections, version)
}

// mart serves only the Mart rails (martHero/martDeals/martEssentials), so the Mart screen gets a
// small payload and its own ETag instead of downloading the whole Home feed.
func (h *Handler) mart(w http.ResponseWriter, r *http.Request) {
	locale := r.URL.Query().Get("locale")
	sections, version, err := h.service.Mart(r.Context(), locale, districtOf(r))
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "mart feed unavailable")
		return
	}
	h.writeFeed(w, r, "mart", sections, version)
}

// food serves only the Food rails (foodHero/foodSpecials/mostRatedVenues), so the Food screen gets
// a small payload and its own ETag instead of downloading the whole Home feed.
func (h *Handler) food(w http.ResponseWriter, r *http.Request) {
	locale := r.URL.Query().Get("locale")
	sections, version, err := h.service.Food(r.Context(), locale, districtOf(r))
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "food feed unavailable")
		return
	}
	h.writeFeed(w, r, "food", sections, version)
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
func (h *Handler) writeFeed(w http.ResponseWriter, r *http.Request, tag string, sections []contracts.HomeSection, version int64) {
	edgecache.Public(w, cache.TTLSdui, 60*time.Second)
	h.writeJSON(w, r, tag, sections, version)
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
	h.writeFeed(w, r, "pharma", sections, version)
}

// campaigns serves the compiled anon editorial-campaign list (display-only projection).
func (h *Handler) campaigns(w http.ResponseWriter, r *http.Request) {
	locale := r.URL.Query().Get("locale")
	list, version, err := h.service.Campaigns(r.Context(), locale)
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "campaigns unavailable")
		return
	}
	h.writeJSON(w, r, "home-campaigns", list, version)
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
	h.writeJSON(w, r, "home-campaign", campaign, version)
}

// layoutResponse is the admin editor projection: the raw ID-only sections plus the layout version.
type layoutResponse struct {
	LayoutID string                  `json:"layoutId"`
	Locale   string                  `json:"locale"`
	Version  int64                   `json:"version"`
	Sections []contracts.SduiSection `json:"sections"`
}

// adminGetHome returns the raw (uncompiled) Home layout so the portal editor reads exactly what the
// gateway will compile — never the product/store joined feed.
func (h *Handler) adminGetHome(w http.ResponseWriter, r *http.Request) {
	locale := strings.TrimSpace(r.URL.Query().Get("locale"))
	if locale == "" {
		locale = "en"
	}
	sections, version, err := h.service.Layout(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "home layout unavailable")
		return
	}
	if sections == nil {
		sections = []contracts.SduiSection{}
	}
	httpx.JSON(w, http.StatusOK, layoutResponse{LayoutID: "home", Locale: locale, Version: version, Sections: sections})
}

type saveRequest struct {
	Locale   string                  `json:"locale"`
	Sections []contracts.SduiSection `json:"sections"`
}

// adminPutHome replaces the Home layout and bumps its version. The app recompiles on the next poll
// with no release: the ETag changes and the cached compiled feed is purged.
func (h *Handler) adminPutHome(w http.ResponseWriter, r *http.Request) {
	var req saveRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	if !validSections(req.Sections) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid layout sections")
		return
	}
	locale := strings.TrimSpace(req.Locale)
	if locale == "" {
		locale = "en"
	}
	version, err := h.service.SaveHome(r.Context(), req.Sections)
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sdui_unavailable", "could not publish home layout")
		return
	}
	h.log(r, version)
	httpx.JSON(w, http.StatusOK, layoutResponse{LayoutID: "home", Locale: locale, Version: version, Sections: req.Sections})
}

// Bounds mirror the ID-only Mongo contract (db-schema §8): every leaf is a bounded id reference, so
// a published layout can never grow the document or the compile pass unbounded.
const (
	maxSections     = 40
	maxSectionIDLen = 32
	maxTitleLen     = 120
	maxSubtitleLen  = 200
	maxAccentLen    = 16
	maxRefs         = 100
	maxRefLen       = 64
	maxChips        = 20
	maxBanners      = 8
	maxCampaigns    = 20
	maxImageURLLen  = 512
)

func validSections(sections []contracts.SduiSection) bool {
	if len(sections) == 0 || len(sections) > maxSections {
		return false
	}
	for _, s := range sections {
		if s.ID == "" || len(s.ID) > maxSectionIDLen || len(s.Title) > maxTitleLen ||
			len(s.Subtitle) > maxSubtitleLen || len(s.Accent) > maxAccentLen {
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
			if !validRefs(c.ProductIDs) {
				return false
			}
		}
		for _, b := range s.Banners {
			if b.ID == "" || len(b.ID) > maxSectionIDLen || len(b.Title) > maxTitleLen ||
				len(b.Subtitle) > maxSubtitleLen || len(b.Accent) > maxAccentLen || len(b.ImageURL) > maxImageURLLen {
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

func (h *Handler) log(r *http.Request, version int64) {
	if h.audit == nil {
		return
	}
	actorID := auth.UserID(r.Context())
	if actorID == "" {
		actorID = "anonymous"
	}
	raw, _ := json.Marshal(map[string]int64{"version": version})
	_ = h.audit.Audit(r.Context(), contracts.AuditEntry{
		ActorID: actorID, ActorRole: auth.Role(r.Context()),
		Action: "SDUI_PUBLISH", Entity: "sdui_layouts", EntityID: "home", After: raw,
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
