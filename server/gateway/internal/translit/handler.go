package translit

import (
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// Handler serves GET /transliterate for the seller portal's live name_ta field.
// The result is pure and cheap, but a debounced keystroke stream still hits it
// often, so answers are cached in Valkey by (lang, query).
type Handler struct {
	cache *cache.Cache
}

// NewHandler builds the transliteration handler. A nil cache is allowed (tests,
// cache-disabled deployments) and simply skips read-through.
func NewHandler(c *cache.Cache) *Handler { return &Handler{cache: c} }

// Register mounts the route on the shared chi router.
func (h *Handler) Register(r chi.Router) {
	r.Get("/transliterate", h.transliterate)
}

func (h *Handler) transliterate(w http.ResponseWriter, r *http.Request) {
	lang := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("lang")))
	if lang == "" {
		lang = "ta"
	}
	if lang != "ta" {
		httpx.Fail(w, http.StatusBadRequest, "unsupported_language", "only Tamil (lang=ta) is supported")
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if utf8.RuneCountInString(q) > MaxQueryRunes {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "q is too long (max 200 characters)")
		return
	}
	if q == "" {
		httpx.JSON(w, http.StatusOK, Result{Text: "", Candidates: []string{}, Words: []Word{}})
		return
	}

	var cached Result
	key := cache.Transliteration(lang, q)
	if h.cache != nil && h.cache.GetJSON(r.Context(), key, &cached) {
		httpx.JSON(w, http.StatusOK, cached)
		return
	}
	res := Transliterate(q)
	if h.cache != nil {
		h.cache.SetJSON(r.Context(), key, res, cache.TTLTransliteration)
	}
	httpx.JSON(w, http.StatusOK, res)
}
