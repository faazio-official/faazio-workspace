package tax

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/faazio/server/gateway/internal/pricing"
	"github.com/go-chi/chi/v5"
)

func (h *Handler) listTaxRuleVersions(w http.ResponseWriter, r *http.Request) {
	items, err := h.repo.ListTaxRuleVersions(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "tax_unavailable", "tax rule versions unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, items)
}

func (h *Handler) createTaxRuleVersion(w http.ResponseWriter, r *http.Request) {
	var req TaxRuleVersion
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	if req.Version == 0 {
		req.Version = 1
	}
	saved, err := h.repo.CreateTaxRuleVersion(r.Context(), req, auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "tax_rule_invalid", err.Error())
		return
	}
	httpx.JSON(w, http.StatusCreated, saved)
}

func (h *Handler) updateTaxRuleVersion(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	var req TaxRuleVersion
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	saved, err := h.repo.UpdateTaxRuleVersion(r.Context(), id, req, auth.UserID(r.Context()))
	if err != nil {
		switch {
		case errors.Is(err, ErrRuleNotFound):
			httpx.Fail(w, http.StatusNotFound, "not_found", "tax rule version not found")
		case errors.Is(err, ErrRuleNotDraft), errors.Is(err, ErrRuleImmutable):
			httpx.Fail(w, http.StatusConflict, "rule_immutable", "published tax rule versions are immutable")
		default:
			httpx.Fail(w, http.StatusBadRequest, "tax_rule_invalid", err.Error())
		}
		return
	}
	httpx.JSON(w, http.StatusOK, saved)
}

func (h *Handler) publishTaxRuleVersion(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	var req struct {
		Reason string `json:"reason"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	saved, err := h.repo.PublishTaxRuleVersion(r.Context(), id, auth.UserID(r.Context()), req.Reason)
	if err != nil {
		switch {
		case errors.Is(err, ErrRuleNotFound):
			httpx.Fail(w, http.StatusNotFound, "not_found", "tax rule version not found")
		case errors.Is(err, ErrRuleNotDraft), errors.Is(err, ErrRuleImmutable):
			httpx.Fail(w, http.StatusConflict, "rule_immutable", err.Error())
		default:
			httpx.Fail(w, http.StatusBadRequest, "tax_rule_invalid", err.Error())
		}
		return
	}
	httpx.JSON(w, http.StatusOK, saved)
}

type simulateRequest struct {
	Input     *pricing.SimulateInput `json:"input,omitempty"`
	Baseline  *pricing.SimulateInput `json:"baseline,omitempty"`
	Candidate *pricing.SimulateInput `json:"candidate,omitempty"`
}

func mergeSimulate(base pricing.SimulateInput, override *pricing.SimulateInput) pricing.SimulateInput {
	if override == nil {
		return base
	}
	out := base
	if override.Vertical != "" {
		out.Vertical = override.Vertical
	}
	if override.SellerID != "" {
		out.SellerID = override.SellerID
	}
	if override.FulfilmentMode != "" {
		out.FulfilmentMode = override.FulfilmentMode
	}
	if override.ItemGrossPaisa > 0 {
		out.ItemGrossPaisa = override.ItemGrossPaisa
	}
	if override.DeliveryFeePaisa > 0 {
		out.DeliveryFeePaisa = override.DeliveryFeePaisa
	}
	if override.PlatformFeePaisa > 0 {
		out.PlatformFeePaisa = override.PlatformFeePaisa
	}
	if override.DistanceKm > 0 {
		out.DistanceKm = override.DistanceKm
	}
	out.NoPAN = override.NoPAN
	if override.Offer != nil {
		out.Offer = override.Offer
	}
	if len(override.Offers) > 0 {
		out.Offers = override.Offers
	}
	if override.MaxCombinedDiscountPct > 0 {
		out.MaxCombinedDiscountPct = override.MaxCombinedDiscountPct
	}
	if override.Weather != nil {
		out.Weather = override.Weather
	}
	if override.Festival != nil {
		out.Festival = override.Festival
	}
	if override.Contract != nil {
		out.Contract = override.Contract
	}
	if len(override.TaxRules) > 0 {
		out.TaxRules = override.TaxRules
	}
	if override.LegacyRainSurgePaisa > 0 {
		out.LegacyRainSurgePaisa = override.LegacyRainSurgePaisa
	}
	if override.LegacyGoodsGSTBps > 0 {
		out.LegacyGoodsGSTBps = override.LegacyGoodsGSTBps
	}
	if override.LegacyDeliveryGSTBps > 0 {
		out.LegacyDeliveryGSTBps = override.LegacyDeliveryGSTBps
	}
	if override.LegacyPlatformGSTBps > 0 {
		out.LegacyPlatformGSTBps = override.LegacyPlatformGSTBps
	}
	if override.LegacyTCSBps > 0 {
		out.LegacyTCSBps = override.LegacyTCSBps
	}
	if override.LegacyTDSBps > 0 {
		out.LegacyTDSBps = override.LegacyTDSBps
	}
	if override.LegacyNoPanTDSBps > 0 {
		out.LegacyNoPanTDSBps = override.LegacyNoPanTDSBps
	}
	if override.LegacyDefaultCommissionBps > 0 {
		out.LegacyDefaultCommissionBps = override.LegacyDefaultCommissionBps
	}
	if override.LegacyMenuMarkupPct > 0 {
		out.LegacyMenuMarkupPct = override.LegacyMenuMarkupPct
	}
	if override.LegacyChargePct > 0 {
		out.LegacyChargePct = override.LegacyChargePct
	}
	if override.LegacyFestivalDiscountPct > 0 {
		out.LegacyFestivalDiscountPct = override.LegacyFestivalDiscountPct
	}
	if override.LegacyBaseDistanceKm > 0 {
		out.LegacyBaseDistanceKm = override.LegacyBaseDistanceKm
	}
	if override.LegacyBaseFeePaisa > 0 {
		out.LegacyBaseFeePaisa = override.LegacyBaseFeePaisa
	}
	if override.LegacyPerExtraKmPaisa > 0 {
		out.LegacyPerExtraKmPaisa = override.LegacyPerExtraKmPaisa
	}
	return out
}

func (h *Handler) simulateMethodNotAllowed(w http.ResponseWriter, r *http.Request) {
	httpx.Fail(w, http.StatusMethodNotAllowed, "method_not_allowed", "simulate requires POST")
}

func (h *Handler) simulate(w http.ResponseWriter, r *http.Request) {
	var req simulateRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	in := pricing.SimulateInput{Vertical: "FOOD", ItemGrossPaisa: 50000, PlatformFeePaisa: 0}
	if req.Input != nil {
		in = mergeSimulate(in, req.Input)
	}
	if req.Candidate != nil && req.Input == nil {
		in = mergeSimulate(in, req.Candidate)
	}
	now := time.Now().UTC()
	base := h.repo.SimulationBase(r.Context(), in, now)
	base.Now = now
	baseInput := mergeSimulate(base, req.Baseline)
	if req.Candidate != nil {
		candidateInput := mergeSimulate(base, req.Candidate)
		candidateInput.Now = now
		diff := pricing.SimulateWithDiff(baseInput, candidateInput)
		diff.Baseline = pricing.Simulate(baseInput)
		diff.Candidate = pricing.Simulate(candidateInput)
		httpx.JSON(w, http.StatusOK, diff)
		return
	}
	result := pricing.Simulate(baseInput)
	httpx.JSON(w, http.StatusOK, pricing.SimulateDiff{
		Baseline: result, Candidate: result,
		Delta: map[string]int64{},
	})
}
