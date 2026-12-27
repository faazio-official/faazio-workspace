package promo

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

type OfferPolicy struct {
	MaxDiscountPct         float64 `json:"maxDiscountPct"`
	MaxCombinedDiscountPct float64 `json:"maxCombinedDiscountPct"`
	UpdatedBy              string  `json:"updatedBy,omitempty"`
	UpdatedAt              string  `json:"updatedAt,omitempty"`
}

func (r *Repo) OfferPolicy(ctx context.Context) (OfferPolicy, error) {
	if r == nil || r.pool == nil {
		return OfferPolicy{MaxDiscountPct: 30, MaxCombinedDiscountPct: 40}, nil
	}
	var p OfferPolicy
	err := r.pool.QueryRow(ctx, `
		select max_discount_pct, max_combined_discount_pct, updated_by,
		       to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
		  from promo.offer_policy where id = 1`).
		Scan(&p.MaxDiscountPct, &p.MaxCombinedDiscountPct, &p.UpdatedBy, &p.UpdatedAt)
	if err != nil {
		return OfferPolicy{MaxDiscountPct: 30, MaxCombinedDiscountPct: 40}, nil
	}
	return p, nil
}

func (r *Repo) SaveOfferPolicy(ctx context.Context, p OfferPolicy, actorID string) (OfferPolicy, error) {
	if r == nil || r.pool == nil {
		return OfferPolicy{}, fmt.Errorf("promo: database not configured")
	}
	if p.MaxDiscountPct <= 0 || p.MaxDiscountPct > 90 || p.MaxCombinedDiscountPct <= 0 ||
		p.MaxCombinedDiscountPct > 90 || p.MaxCombinedDiscountPct < p.MaxDiscountPct {
		return OfferPolicy{}, fmt.Errorf("caps must be between 1 and 90 and combined must be >= single cap")
	}
	_, err := r.pool.Exec(ctx, `
		insert into promo.offer_policy (id, max_discount_pct, max_combined_discount_pct, updated_by, updated_at)
		values (1, $1, $2, $3, now())
		on conflict (id) do update
		  set max_discount_pct = excluded.max_discount_pct,
		      max_combined_discount_pct = excluded.max_combined_discount_pct,
		      updated_by = excluded.updated_by, updated_at = now()`,
		p.MaxDiscountPct, p.MaxCombinedDiscountPct, actorID)
	if err != nil {
		return OfferPolicy{}, err
	}
	return r.OfferPolicy(ctx)
}

// SetOfferApproval changes approval status or the co-funded split. The split is always
// re-balanced so seller_share_bps + platform_share_bps = 10000.
// NormalizeOfferSplit validates and balances a co-funded offer split. The platform takes the
// remainder so the two shares always add up to 10000 bps.
func NormalizeOfferSplit(sellerShareBps *int) (int, int, error) {
	seller := 10000
	if sellerShareBps != nil {
		seller = *sellerShareBps
	}
	if seller < 0 || seller > 10000 {
		return 0, 0, fmt.Errorf("sellerShareBps must be between 0 and 10000")
	}
	return seller, 10000 - seller, nil
}

func (r *Repo) SetOfferApproval(ctx context.Context, couponID, status string, sellerShareBps *int, reason, actorID string) (StoreOffer, error) {
	if r == nil || r.pool == nil {
		return StoreOffer{}, fmt.Errorf("promo: database not configured")
	}
	status = strings.ToUpper(strings.TrimSpace(status))
	switch status {
	case "PENDING_REVIEW", "ACTIVE", "REJECTED", "KILLED":
	default:
		return StoreOffer{}, fmt.Errorf("status must be PENDING_REVIEW, ACTIVE, REJECTED or KILLED")
	}
	var before, after []byte
	_ = r.pool.QueryRow(ctx, `select row_to_json(c)::jsonb from promo.coupons c where coupon_id = $1`, couponID).Scan(&before)
	if sellerShareBps == nil {
		var current int
		_ = r.pool.QueryRow(ctx, `select coalesce(seller_share_bps, 10000) from promo.coupons where coupon_id = $1`, couponID).Scan(&current)
		sellerShareBps = &current
	}
	sellerShare, platformShare, err := NormalizeOfferSplit(sellerShareBps)
	if err != nil {
		return StoreOffer{}, err
	}
	active := status == "ACTIVE"
	tag, err := r.pool.Exec(ctx, `
		update promo.coupons
		   set approval_status = $2, active = $3,
		       seller_share_bps = $4, platform_share_bps = $5
		 where coupon_id = $1 and created_by_role = 'SELLER'`,
		couponID, status, active, sellerShare, platformShare)
	if err != nil {
		return StoreOffer{}, err
	}
	if tag.RowsAffected() == 0 {
		return StoreOffer{}, ErrNotFound
	}
	_ = r.pool.QueryRow(ctx, `select row_to_json(c)::jsonb from promo.coupons c where coupon_id = $1`, couponID).Scan(&after)
	_, _ = r.pool.Exec(ctx, `
		insert into promo.coupon_audit (coupon_id, action, actor_id, reason, before, after)
		values ($1, $2, $3, $4, $5, $6)`, couponID, "OFFER_"+status, actorID, reason, before, after)
	items, err := r.StoreOffers(ctx, "", 200)
	if err != nil {
		return StoreOffer{}, err
	}
	for _, o := range items {
		if o.CouponID == couponID {
			return o, nil
		}
	}
	return StoreOffer{}, ErrNotFound
}

func (h *Handler) registerOfferGovernance(r chi.Router) {
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Get("/admin/store-offers/governance", h.adminStoreOfferGovernance)
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Put("/admin/store-offers/{id}/approval", h.adminStoreOfferApproval)
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Post("/admin/store-offers/{id}/kill", h.adminStoreOfferKill)
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Get("/admin/promo/offer-policy", h.getOfferPolicy)
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Put("/admin/promo/offer-policy", h.putOfferPolicy)
}

func (h *Handler) adminStoreOfferGovernance(w http.ResponseWriter, r *http.Request) {
	items, err := h.repo.StoreOffers(r.Context(), strings.TrimSpace(r.URL.Query().Get("sellerId")), 200)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "promo_unavailable", "offers unavailable")
		return
	}
	policy, _ := h.repo.OfferPolicy(r.Context())
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items, "policy": policy})
}

func (h *Handler) adminStoreOfferApproval(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Status         string `json:"status"`
		SellerShareBps *int   `json:"sellerShareBps"`
		Reason         string `json:"reason"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	out, err := h.repo.SetOfferApproval(r.Context(), chi.URLParam(r, "id"), req.Status,
		req.SellerShareBps, strings.TrimSpace(req.Reason), auth.UserID(r.Context()))
	if err != nil {
		if err == ErrNotFound {
			httpx.Fail(w, http.StatusNotFound, "not_found", "no such offer")
			return
		}
		httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (h *Handler) adminStoreOfferKill(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Reason string `json:"reason"`
	}
	_ = httpx.Decode(r, &req)
	out, err := h.repo.SetOfferApproval(r.Context(), chi.URLParam(r, "id"), "KILLED", nil,
		strings.TrimSpace(req.Reason), auth.UserID(r.Context()))
	if err != nil {
		if err == ErrNotFound {
			httpx.Fail(w, http.StatusNotFound, "not_found", "no such offer")
			return
		}
		httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (h *Handler) getOfferPolicy(w http.ResponseWriter, r *http.Request) {
	p, _ := h.repo.OfferPolicy(r.Context())
	httpx.JSON(w, http.StatusOK, p)
}

func (h *Handler) putOfferPolicy(w http.ResponseWriter, r *http.Request) {
	var req OfferPolicy
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	p, err := h.repo.SaveOfferPolicy(r.Context(), req, auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, p)
}

var _ = json.Marshal
