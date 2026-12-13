// Package search serves the full-text search context. It reads through a
// contracts.ProductReader (delegated to the catalog repo at composition time); the
// Scaling-stage Rust/Tantivy extraction replaces only the injected reader.
// Future service: Rust + Tantivy (monolith-breakdown §1).
package search

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/faazio/server/gateway/internal/voice"
	"github.com/go-chi/chi/v5"
)

const (
	defaultSearchLimit = 40
	maxSearchLimit     = 100
)

// Reader is the product surface search needs: the standard FTS reads plus the
// voice trigram search (implemented by internal/catalog).
type Reader interface {
	contracts.ProductReader
	VoiceSearch(ctx context.Context, candidates []string, app, district string, limit int) ([]contracts.Product, error)
	// BrowseByCategory is the id-based drill-in read (implemented by internal/catalog): the
	// customer app filters by leaf id or root id instead of a free-text `q=` keyword.
	BrowseByCategory(ctx context.Context, app, categoryID, subcategoryID, district string, limit int) ([]contracts.Product, error)
}

// Handler serves search.
type Handler struct {
	reader Reader
	cache  *cache.Cache
	// dishes is the optional directory.menus reader (contracts.DishSearcher). Without it search
	// serves catalogue rows only, so a deployment that does not wire the directory context keeps
	// working exactly as before.
	dishes contracts.DishSearcher
}

// NewHandler builds the search handler.
func NewHandler(reader Reader, c *cache.Cache) *Handler {
	return &Handler{reader: reader, cache: c}
}

// WithDishes attaches the dish search leg. A Food dish is a `directory.menus` row, not a
// `catalog.products` row, so the catalogue FTS can never see the dish a restaurant published
// today; this is the read that makes /seller/menus content findable.
func (h *Handler) WithDishes(dishes contracts.DishSearcher) *Handler {
	h.dishes = dishes
	return h
}

// wantsDishes reports whether a search should also read directory.menus. A FOOD search is dishes
// plus the legacy catalogue rows migrated into the menu; a global search (no app) merchandises every
// vertical, so it reads both. A MART/PHARMA search never reads menus.
func wantsDishes(app string) bool {
	return app == "" || app == contracts.AppFood
}

// mergeDishes appends the dish leg to a product result list, de-duplicated by id so a legacy
// catalogue row and its `directory.menus` twin never render two cards for one dish.
func mergeDishes(products, dishes []contracts.Product) []contracts.Product {
	if len(dishes) == 0 {
		if products == nil {
			return []contracts.Product{}
		}
		return products
	}
	seen := make(map[string]struct{}, len(products))
	for _, p := range products {
		seen[p.ID] = struct{}{}
	}
	out := products
	for _, d := range dishes {
		if _, dup := seen[d.ID]; dup {
			continue
		}
		seen[d.ID] = struct{}{}
		out = append(out, d)
	}
	return out
}

// Register mounts the search endpoints onto the shared router.
func (h *Handler) Register(r chi.Router) {
	r.Get("/search", h.search)
	r.Get("/search/voice", h.voice)
}

func (h *Handler) search(w http.ResponseWriter, r *http.Request) {
	district := httpx.DistrictParam(r)
	lang := httpx.LocaleParam(r)
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	app := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("app")))
	categoryID := strings.TrimSpace(r.URL.Query().Get("category_id"))
	subcategoryID := strings.TrimSpace(r.URL.Query().Get("subcategory_id"))
	limit := httpx.LimitParam(r, defaultSearchLimit, maxSearchLimit)

	// Whitelist the app filter so an arbitrary app::text value can never bypass the app index.
	switch app {
	case contracts.AppMart, contracts.AppFood, contracts.AppPharma:
	default:
		app = ""
	}

	// ID-based category drill-in: no FTS term needed. The leaf id (or a root id matching any of its
	// active children) drives the filter, so the Mart drill-in never depends on a keyword matching
	// the category name. Both ids together are rejected — subcategory_id already implies the leaf.
	if categoryID != "" || subcategoryID != "" {
		if categoryID != "" && subcategoryID != "" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "use category_id or subcategory_id, not both")
			return
		}
		key := cache.CategoryBrowseQuery(app, district, lang, categoryID, subcategoryID, limit)
		var cached []contracts.Product
		if h.cache.GetJSON(r.Context(), key, &cached) {
			httpx.JSON(w, http.StatusOK, cached)
			return
		}
		products, err := h.reader.BrowseByCategory(r.Context(), app, categoryID, subcategoryID, district, limit)
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "search_unavailable", "search unavailable")
			return
		}
		// The id drill-in is the one read a "Biryani" sub-category tap lands on, so a Food
		// drill-in must also list the dishes filed under that leaf (or root).
		if h.dishes != nil && wantsDishes(app) {
			dishes, dishErr := h.dishes.SearchDishes(r.Context(), "", district, categoryID, subcategoryID, limit)
			if dishErr != nil {
				httpx.Fail(w, http.StatusInternalServerError, "search_unavailable", "search unavailable")
				return
			}
			products = mergeDishes(products, dishes)
		}
		if products == nil {
			products = []contracts.Product{}
		}
		h.cache.SetJSON(r.Context(), key, products, cache.TTLSearch)
		httpx.JSON(w, http.StatusOK, products)
		return
	}

	// Empty queries have no FTS term — return empty instead of running an ORDER BY rating full scan.
	if q == "" {
		httpx.JSON(w, http.StatusOK, []contracts.Product{})
		return
	}

	// Cache key: faazio:v1:search:q:{app}:{limit}:{query}. The app and limit are fixed leading
	// segments so neither the query string nor a small-limit request can collide with or poison
	// another variant (see cache.SearchQuery).
	key := cache.SearchQuery(app, district, lang, q, limit)
	var cached []contracts.Product
	if h.cache.GetJSON(r.Context(), key, &cached) {
		httpx.JSON(w, http.StatusOK, cached)
		return
	}

	products, err := h.reader.Search(r.Context(), q, app, district, limit)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "search_unavailable", "search unavailable")
		return
	}
	// Dishes live in directory.menus, so the catalogue FTS above can never return the dish a
	// restaurant published today. Merge that leg for a Food or global search.
	if h.dishes != nil && wantsDishes(app) {
		dishes, dishErr := h.dishes.SearchDishes(r.Context(), q, district, "", "", limit)
		if dishErr != nil {
			httpx.Fail(w, http.StatusInternalServerError, "search_unavailable", "search unavailable")
			return
		}
		products = mergeDishes(products, dishes)
	}
	if products == nil {
		products = []contracts.Product{}
	}
	h.cache.SetJSON(r.Context(), key, products, cache.TTLSearch)
	httpx.JSON(w, http.StatusOK, products)
}

func (h *Handler) voice(w http.ResponseWriter, r *http.Request) {
	qs := r.URL.Query()
	// Up to three STT alternatives. `q` is accepted as a convenience/single-candidate
	// alias so the endpoint also works from a plain text query.
	candidates := voice.Candidates(
		firstNonEmpty(qs.Get("q1"), qs.Get("q")),
		qs.Get("q2"),
		qs.Get("q3"),
	)
	app := strings.ToUpper(strings.TrimSpace(qs.Get("app")))
	switch app {
	case contracts.AppMart, contracts.AppFood, contracts.AppPharma:
	default:
		app = ""
	}
	limit := httpx.LimitParam(r, defaultSearchLimit, maxSearchLimit)

	if len(candidates) == 0 {
		httpx.JSON(w, http.StatusOK, []contracts.Product{})
		return
	}
	// Spoken queries are more expensive than typed ones (three candidates × a
	// trigram scan) and are an easy abuse target. 30/min per IP, a hashed key in
	// Valkey; the cache-disabled deployment stays unlimited (documented).
	if h.voiceRateLimited(r) {
		httpx.Fail(w, http.StatusTooManyRequests, "rate_limited", "too many voice searches — try again in a minute")
		return
	}

	district := httpx.DistrictParam(r)
	lang := httpx.LocaleParam(r)
	// App, locale and limit are part of the key so a scoped request can never read a
	// broader result, mirroring cache.SearchQuery.
	key := cache.VoiceQuery(district, lang, append(candidates, "app="+app, "limit="+strconv.Itoa(limit))...)
	var cached []contracts.Product
	if h.cache.GetJSON(r.Context(), key, &cached) {
		httpx.JSON(w, http.StatusOK, cached)
		return
	}

	products, err := h.reader.VoiceSearch(r.Context(), candidates, app, district, limit)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "search_unavailable", "search unavailable")
		return
	}
	// Same dish leg as the typed read: a spoken "biryani" or "தோசை" matches a dish's name, Tamil
	// name or phonetic alias through the menus trigram index (0161) rather than the catalogue's.
	if h.dishes != nil && wantsDishes(app) {
		dishes, dishErr := h.dishes.VoiceSearchDishes(r.Context(), candidates, district, limit)
		if dishErr != nil {
			httpx.Fail(w, http.StatusInternalServerError, "search_unavailable", "search unavailable")
			return
		}
		products = mergeDishes(products, dishes)
	}
	if products == nil {
		products = []contracts.Product{}
	}
	if len(products) == 0 {
		// Admin-visible miss log, kept entirely in Valkey so an empty spoken query
		// never writes to Postgres.
		recordVoiceMiss(r.Context(), h.cache, candidates[0])
	}
	h.cache.SetJSON(r.Context(), key, products, cache.TTLVoiceSearch)
	httpx.JSON(w, http.StatusOK, products)
}

func firstNonEmpty(a, b string) string {
	if strings.TrimSpace(a) != "" {
		return a
	}
	return b
}

const (
	voiceRequestsPerMinute = 30
	maxVoiceMissTermBytes  = 120
)

// recordVoiceMiss records an empty-result voice query for the admin "top missed
// voice words" report. Best-effort; a disabled cache is a no-op.
func recordVoiceMiss(ctx context.Context, c *cache.Cache, term string) {
	if c == nil {
		return
	}
	term = strings.TrimSpace(term)
	if term == "" {
		return
	}
	r := []rune(term)
	for len(string(r)) > maxVoiceMissTermBytes {
		r = r[:len(r)-1]
	}
	c.HIncrBy(ctx, cache.VoiceMissKey(), string(r), cache.TTLVoiceMiss)
}

// voiceRateLimited increments a per-IP, per-minute Valkey counter. The IP is
// hashed so no address is stored, and the key rolls over every minute.
func (h *Handler) voiceRateLimited(r *http.Request) bool {
	if h.cache == nil || !h.cache.Enabled() {
		return false
	}
	sum := sha256.Sum256([]byte(clientIP(r)))
	key := "faazio:v1:search:voice:rate:" + hex.EncodeToString(sum[:8]) + ":" +
		strconv.FormatInt(time.Now().Unix()/60, 10)
	n, err := h.cache.Incr(r.Context(), key, 60*time.Second)
	if err != nil {
		return false
	}
	return n > voiceRequestsPerMinute
}

// clientIP mirrors the portal/media/client-IP contract: Cloudflare's header
// first, then the first X-Forwarded-For hop, then the socket address.
func clientIP(r *http.Request) string {
	if ip := firstIP(r.Header.Get("CF-Connecting-IP")); ip != "" {
		return ip
	}
	if ip := firstIP(strings.Split(r.Header.Get("X-Forwarded-For"), ",")[0]); ip != "" {
		return ip
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil && host != "" {
		return host
	}
	return r.RemoteAddr
}

func firstIP(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	if ip := net.ParseIP(s); ip != nil {
		return ip.String()
	}
	return ""
}
