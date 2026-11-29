package tax

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/faazio/server/gateway/internal/pricing"
)

// orderPricing is the signed-in read of the customer bill card: the customer app prices its bill
// from the same numbers the superadmin edits, and the portal edit form starts from them.
func (h *Handler) orderPricing(w http.ResponseWriter, r *http.Request) {
	card, err := h.repo.OrderPricing(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "tax_unavailable", "order pricing unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, card)
}

// updateOrderPricing saves the whole card at once (percentages + delivery distance card).
func (h *Handler) updateOrderPricing(w http.ResponseWriter, r *http.Request) {
	var req OrderPricing
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	if !req.Valid() {
		httpx.Fail(w, http.StatusBadRequest, "bad_request",
			"percentages must be 0–100, amounts must not be negative, and base distance must be 0–100 km")
		return
	}
	saved, err := h.repo.UpdateOrderPricing(r.Context(), req, auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "tax_write_failed", "could not save the order pricing")
		return
	}
	httpx.JSON(w, http.StatusOK, saved)
}

// billPreview prices one example order with the stored card so the superadmin page can show the
// customer exactly the bill that card produces, for delivery or self pickup.
func (h *Handler) billPreview(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	menuPaisa, err := strconv.ParseInt(strings.TrimSpace(q.Get("menuPaisa")), 10, 64)
	if err != nil || menuPaisa < 0 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "menuPaisa is required")
		return
	}
	distanceKm := 0.0
	if raw := strings.TrimSpace(q.Get("distanceKm")); raw != "" {
		if distanceKm, err = strconv.ParseFloat(raw, 64); err != nil || distanceKm < 0 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "distanceKm must be a non-negative number")
			return
		}
	}
	couponPaisa := int64(0)
	if raw := strings.TrimSpace(q.Get("couponPaisa")); raw != "" {
		if couponPaisa, err = strconv.ParseInt(raw, 10, 64); err != nil || couponPaisa < 0 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "couponPaisa must be a non-negative amount")
			return
		}
	}
	card, err := h.repo.OrderPricing(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "tax_unavailable", "order pricing unavailable")
		return
	}
	mode := strings.ToUpper(strings.TrimSpace(q.Get("mode")))
	httpx.JSON(w, http.StatusOK, pricing.ComputeBill(menuPaisa, card.Rates(), mode, distanceKm, couponPaisa))
}
