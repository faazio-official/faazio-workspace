package translit

import (
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// Handler serves GET /transliterate for the seller portal's live name fields and the super-admin
// SDUI editors. The result is pure and cheap, but a debounced keystroke stream still hits it often,
// so answers are cached in Valkey by (lang, query).
//
// lang=all is the strict auto-fill path: one call returns the Tamil, Kannada, Hindi and Malayalam
// spellings of the same English name, so a form's four regional inputs populate from one keystroke
// instead of four round-trips.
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
	if lang != "all" && lang != "ta" && lang != "kn" && lang != "hi" && lang != "ml" {
		httpx.Fail(w, http.StatusBadRequest, "unsupported_language",
			"lang must be one of ta, kn, hi, ml or all")
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if utf8.RuneCountInString(q) > MaxQueryRunes {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "q is too long (max 200 characters)")
		return
	}
	key := cache.Transliteration(lang, q)
	if q == "" {
		if lang == "all" {
			empty := AllResult{}
			for _, l := range []string{"ta", "kn", "hi", "ml"} {
				empty[l] = Result{Text: "", Candidates: []string{}, Words: []Word{}}
			}
			httpx.JSON(w, http.StatusOK, empty)
			return
		}
		httpx.JSON(w, http.StatusOK, Result{Text: "", Candidates: []string{}, Words: []Word{}})
		return
	}

	if lang == "all" {
		var cached AllResult
		if h.cache != nil && h.cache.GetJSON(r.Context(), key, &cached) {
			httpx.JSON(w, http.StatusOK, cached)
			return
		}
		res := TransliterateAll(q)
		if h.cache != nil {
			h.cache.SetJSON(r.Context(), key, res, cache.TTLTransliteration)
		}
		httpx.JSON(w, http.StatusOK, res)
		return
	}

	var cached Result
	if h.cache != nil && h.cache.GetJSON(r.Context(), key, &cached) {
		httpx.JSON(w, http.StatusOK, cached)
		return
	}
	res := TransliterateLang(lang, q)
	if h.cache != nil {
		h.cache.SetJSON(r.Context(), key, res, cache.TTLTransliteration)
	}
	httpx.JSON(w, http.StatusOK, res)
}
