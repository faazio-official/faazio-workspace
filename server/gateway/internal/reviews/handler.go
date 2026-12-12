package reviews

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

const (
	defaultReviewLimit = 50
	maxReviewLimit     = 200
)

// Handler serves product + vendor review endpoints.
type Handler struct {
	repo    *Repo
	service *Service
	cache   *cache.Cache
	audit   contracts.AuditWriter
}

// NewHandler builds the reviews handler.
func NewHandler(repo *Repo, service *Service, c *cache.Cache, audit contracts.AuditWriter) *Handler {
	return &Handler{repo: repo, service: service, cache: c, audit: audit}
}

// Register mounts review endpoints onto the shared router.
func (h *Handler) Register(r chi.Router) {
	r.Get("/product/{id}/reviews", h.productReviews)
	r.Get("/product/{id}/reviews/summary", h.productSummary)
	r.Get("/vendors/{id}/reviews", h.vendorReviews)
	r.Get("/vendors/{id}/reviews/summary", h.vendorSummary)
	r.Group(func(g chi.Router) {
		g.Use(auth.Require)
		g.Put("/vendors/{id}/rating", h.rateVendor)
		g.Put("/products/{id}/review", h.rateProduct)
		g.Get("/orders/{orderID}/feedback", h.getOrderFeedback)
		g.Put("/orders/{orderID}/feedback", h.rateOrder)
	})
	r.Group(func(g chi.Router) {
		g.Use(auth.Require)
		g.Put("/reviews/{id}/moderate", h.moderate)
	})
	// Seller console: one seller's own store reviews + their replies (0199). auth.Require supplies
	// the seller scope; a non-seller caller has no stores and gets an empty list.
	r.Group(func(g chi.Router) {
		g.Use(auth.Require)
		g.Get("/seller/reviews", h.sellerReviews)
		g.Put("/seller/reviews/{id}/reply", h.replySellerReview)
	})
}

// sellerReviews lists the reviews of the caller's stores, newest first.
func (h *Handler) sellerReviews(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "seller scope missing")
		return
	}
	limit := httpx.LimitParam(r, defaultReviewLimit, maxReviewLimit)
	out, err := h.repo.SellerReviews(r.Context(), sellerID, limit)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "reviews_unavailable", "reviews unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"reviews": out})
}

// replySellerReview writes (or clears, on an empty reply) the seller's reply to a store review.
func (h *Handler) replySellerReview(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "seller scope missing")
		return
	}
	id := chi.URLParam(r, "id")
	var body struct {
		Reply string `json:"reply"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	reply := strings.TrimSpace(body.Reply)
	if len(reply) > 2000 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "reply must be 2000 characters or fewer")
		return
	}
	ok, err := h.repo.SetSellerReply(r.Context(), id, sellerID, reply)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "reviews_unavailable", "reviews unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "review not found")
		return
	}
	// The v1 public vendor-review projection does not embed replies, so no cache entry changes.
	httpx.JSON(w, http.StatusOK, map[string]any{"id": id, "reply": reply})
}

// moderate hides or restores a vendor review (never a hard DELETE; vendor_summary is trigger-owned).
func (h *Handler) moderate(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body struct {
		Hidden bool `json:"hidden"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	ok, err := h.repo.SetVendorReviewHidden(r.Context(), id, body.Hidden)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "moderate_failed", "could not moderate review")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "review not found")
		return
	}
	h.log(r, "REVIEW_MODERATED", id, map[string]bool{"hidden": body.Hidden})
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (h *Handler) log(r *http.Request, action, entityID string, after any) {
	if h.audit == nil {
		return
	}
	actorID := auth.UserID(r.Context())
	if actorID == "" {
		actorID = "anonymous"
	}
	role := auth.Role(r.Context())
	if role == "" {
		role = auth.RoleDistrictAdmin
	}
	var raw json.RawMessage
	if b, err := json.Marshal(after); err == nil {
		raw = b
	}
	_ = h.audit.Audit(r.Context(), contracts.AuditEntry{
		ActorID: actorID, ActorRole: role, Action: action,
		Entity: "reviews.vendor_reviews", EntityID: entityID, After: raw,
	})
}

func (h *Handler) productReviews(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	limit := httpx.LimitParam(r, defaultReviewLimit, maxReviewLimit)
	cursorRaw := r.URL.Query().Get("cursor")

	// The cache holds only the first page (no cursor); deeper pages hit the origin.
	if cursorRaw == "" {
		var cached []contracts.Review
		if h.cache.GetJSON(r.Context(), cache.ProductReviews(id), &cached) {
			httpx.JSON(w, http.StatusOK, cached)
			return
		}
	}

	var (
		cursorTime time.Time
		cursorID   string
		hasCursor  bool
	)
	if parts, ok := httpx.DecodeCursor(cursorRaw, 2); ok {
		if t, err := time.Parse(time.RFC3339Nano, parts[0]); err == nil {
			cursorTime, cursorID, hasCursor = t, parts[1], true
		}
	}

	rows, lastCreated, lastID, hasMore, err := h.repo.ProductReviewsPage(r.Context(), id, limit, cursorTime, cursorID, hasCursor)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "reviews_unavailable", "reviews unavailable")
		return
	}
	if cursorRaw == "" {
		h.cache.SetJSON(r.Context(), cache.ProductReviews(id), rows, cache.TTLReviews)
	}
	if hasMore {
		httpx.SetNextCursor(w, httpx.EncodeCursor(lastCreated.UTC().Format(time.RFC3339Nano), lastID))
	}
	httpx.JSON(w, http.StatusOK, rows)
}

func (h *Handler) vendorReviews(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	limit := httpx.LimitParam(r, defaultReviewLimit, maxReviewLimit)
	cursorRaw := r.URL.Query().Get("cursor")

	// The cache holds only the first page (no cursor); deeper pages hit the origin.
	if cursorRaw == "" {
		var cached []contracts.VendorReview
		if h.cache.GetJSON(r.Context(), cache.VendorReviews(id), &cached) {
			httpx.JSON(w, http.StatusOK, cached)
			return
		}
	}

	var (
		cursorTime time.Time
		cursorID   string
		hasCursor  bool
	)
	if parts, ok := httpx.DecodeCursor(cursorRaw, 2); ok {
		if t, err := time.Parse(time.RFC3339Nano, parts[0]); err == nil {
			cursorTime, cursorID, hasCursor = t, parts[1], true
		}
	}

	rows, lastCreated, lastID, hasMore, err := h.repo.VendorReviewsPage(r.Context(), id, limit, cursorTime, cursorID, hasCursor)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "reviews_unavailable", "reviews unavailable")
		return
	}
	if cursorRaw == "" {
		h.cache.SetJSON(r.Context(), cache.VendorReviews(id), rows, cache.TTLReviews)
	}
	if hasMore {
		httpx.SetNextCursor(w, httpx.EncodeCursor(lastCreated.UTC().Format(time.RFC3339Nano), lastID))
	}
	httpx.JSON(w, http.StatusOK, rows)
}

// productSummary serves the PDP rating histogram (average/count/5-star buckets). Cached separately
// from the review list; a new review purges both keys in the service layer.
func (h *Handler) productSummary(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var cached ProductSummary
	if h.cache.GetJSON(r.Context(), cache.ProductReviewSummary(id), &cached) {
		httpx.JSON(w, http.StatusOK, cached)
		return
	}
	summary, err := h.repo.ProductSummary(r.Context(), id)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "reviews_unavailable", "reviews unavailable")
		return
	}
	h.cache.SetJSON(r.Context(), cache.ProductReviewSummary(id), summary, cache.TTLReviews)
	httpx.JSON(w, http.StatusOK, summary)
}

func (h *Handler) vendorSummary(w http.ResponseWriter, r *http.Request) {
	summary, err := h.repo.VendorSummary(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "reviews_unavailable", "reviews unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, summary)
}

// rateProduct upserts the signed-in user's review for a product they bought and received.
func (h *Handler) rateProduct(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Rating  int64  `json:"rating"`
		Comment string `json:"comment"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	err := h.service.SubmitProductReview(r.Context(), auth.UserID(r.Context()), chi.URLParam(r, "id"), body.Rating, body.Comment)
	switch {
	case errors.Is(err, ErrNotEligible):
		httpx.Fail(w, http.StatusForbidden, "not_eligible", "you can only review products you have received")
	case errors.Is(err, ErrInvalidRating):
		httpx.Fail(w, http.StatusBadRequest, "invalid_rating", "rating must be between 1 and 5")
	case err != nil:
		httpx.Fail(w, http.StatusInternalServerError, "review_failed", "could not save review")
	default:
		httpx.JSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// getOrderFeedback returns the caller's own feedback for an order, or a zero rating when none.
func (h *Handler) getOrderFeedback(w http.ResponseWriter, r *http.Request) {
	fb, _, err := h.service.OrderFeedback(r.Context(), auth.UserID(r.Context()), chi.URLParam(r, "orderID"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "feedback_unavailable", "feedback unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, fb)
}

// rateOrder upserts the caller's post-delivery feedback for one delivered order.
func (h *Handler) rateOrder(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Rating  int64  `json:"rating"`
		Comment string `json:"comment"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	err := h.service.SubmitOrderFeedback(r.Context(), auth.UserID(r.Context()), chi.URLParam(r, "orderID"), body.Rating, body.Comment)
	switch {
	case errors.Is(err, ErrNotEligible):
		httpx.Fail(w, http.StatusForbidden, "not_eligible", "you can only give feedback on a delivered order")
	case errors.Is(err, ErrInvalidRating):
		httpx.Fail(w, http.StatusBadRequest, "invalid_rating", "rating must be between 1 and 5")
	case err != nil:
		httpx.Fail(w, http.StatusInternalServerError, "feedback_failed", "could not save feedback")
	default:
		httpx.JSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

func (h *Handler) rateVendor(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Rating  int64  `json:"rating"`
		Comment string `json:"comment"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	err := h.service.RateVendor(r.Context(), auth.UserID(r.Context()), chi.URLParam(r, "id"), body.Rating, body.Comment)
	switch {
	case errors.Is(err, ErrNotEligible):
		httpx.Fail(w, http.StatusForbidden, "not_eligible", "you can only rate vendors you have ordered from")
	case errors.Is(err, ErrInvalidRating):
		httpx.Fail(w, http.StatusBadRequest, "invalid_rating", "rating must be between 1 and 5")
	case err != nil:
		httpx.Fail(w, http.StatusInternalServerError, "rating_failed", "could not save rating")
	default:
		httpx.JSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}
