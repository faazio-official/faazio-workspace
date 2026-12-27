// Seller-created store offers (0225): a seller's own customer-facing discount, scoped to one of their
// stores through promo.coupons.store_id with created_by_role='SELLER'. Super Admin can list, edit and
// disable any seller offer; the seller can only touch their own.
package promo

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

// ErrNotFound is returned when a store offer id matches nothing the caller may touch.
var ErrNotFound = errors.New("promo: not found")

// StoreOffer is one seller store offer as the console sees it.
type StoreOffer struct {
	CouponID         string `json:"couponId"`
	Code             string `json:"code"`
	Title            string `json:"title"`
	StoreID          string `json:"storeId"`
	SellerID         string `json:"sellerId"`
	ValuePercent     int    `json:"valuePercent"`
	MaxDiscountPaisa int64  `json:"maxDiscountPaisa"`
	MinOrderPaisa    int64  `json:"minOrderPaisa"`
	ValidTill        string `json:"validTill"`
	Active           bool   `json:"active"`
	CurrentUses      int    `json:"currentUses"`
	MaxTotalUses     int    `json:"maxTotalUses"`
	SellerShareBps   int    `json:"sellerShareBps"`
	PlatformShareBps int    `json:"platformShareBps"`
	StackingPolicy   string `json:"stackingPolicy"`
	BudgetCapPaisa   int64  `json:"budgetCapPaisa"`
	SpentPaisa       int64  `json:"spentPaisa"`
	ApprovalStatus   string `json:"approvalStatus"`
	FestivalID       string `json:"festivalId,omitempty"`
}

type storeOfferBody struct {
	Title             string `json:"title"`
	Code              string `json:"code"`
	StoreID           string `json:"storeId"`
	ValuePercent      int    `json:"valuePercent"`
	MaxDiscountRupees int64  `json:"maxDiscountRupees"`
	MinOrderRupees    int64  `json:"minOrderRupees"`
	ValidTill         string `json:"validTill"`
	Active            *bool  `json:"active"`
	MaxTotalUses      int    `json:"maxTotalUses"`
}

func (b storeOfferBody) validate() error {
	switch {
	case strings.TrimSpace(b.Title) == "":
		return fmt.Errorf("title is required")
	case b.ValuePercent < 1 || b.ValuePercent > 90:
		return fmt.Errorf("valuePercent must be between 1 and 90")
	case b.MaxDiscountRupees < 0 || b.MinOrderRupees < 0:
		return fmt.Errorf("amounts cannot be negative")
	}
	return nil
}

// StoreOffers lists a seller's offers (sellerID empty = every seller, Super Admin board).
func (r *Repo) StoreOffers(ctx context.Context, sellerID string, limit int) ([]StoreOffer, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("promo: database not configured")
	}
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	rows, err := r.pool.Query(ctx, `
		select c.coupon_id, c.code, c.title, c.store_id, coalesce(s.seller_id, ''),
		       c.value_percent, c.max_discount_paisa, c.min_order_paisa,
		       c.valid_till::text, c.active, c.current_uses, coalesce(c.max_total_uses, 0),
		       c.seller_share_bps, c.platform_share_bps, c.stacking_policy,
		       coalesce(c.budget_cap_paisa, 0), c.spent_paisa, coalesce(c.approval_status, 'ACTIVE'),
		       coalesce(c.festival_id, '')
		  from promo.coupons c
		  left join directory.stores s on s.id = c.store_id
		 where c.created_by_role = 'SELLER'
		   and ($1 = '' or s.seller_id = $1)
		 order by c.valid_till desc limit $2`, sellerID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []StoreOffer{}
	for rows.Next() {
		var o StoreOffer
		if err := rows.Scan(&o.CouponID, &o.Code, &o.Title, &o.StoreID, &o.SellerID,
			&o.ValuePercent, &o.MaxDiscountPaisa, &o.MinOrderPaisa,
			&o.ValidTill, &o.Active, &o.CurrentUses, &o.MaxTotalUses,
			&o.SellerShareBps, &o.PlatformShareBps, &o.StackingPolicy,
			&o.BudgetCapPaisa, &o.SpentPaisa, &o.ApprovalStatus, &o.FestivalID); err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// StoreOwned reports whether storeID belongs to sellerID.
func (r *Repo) StoreOwned(ctx context.Context, sellerID, storeID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("promo: database not configured")
	}
	var ok bool
	err := r.pool.QueryRow(ctx, `
		select exists (select 1 from directory.stores where id = $1 and seller_id = $2)`,
		storeID, sellerID).Scan(&ok)
	return ok, err
}

// CreateStoreOffer inserts a seller coupon. The code is minted from the title when the seller does
// not supply one, and is unique across every coupon.
func (r *Repo) CreateStoreOffer(ctx context.Context, sellerID, storeID string, b storeOfferBody) (StoreOffer, error) {
	if r.pool == nil {
		return StoreOffer{}, fmt.Errorf("promo: database not configured")
	}
	if err := b.validate(); err != nil {
		return StoreOffer{}, err
	}
	till, err := parseTill(b.ValidTill)
	if err != nil {
		return StoreOffer{}, err
	}
	code := strings.ToUpper(strings.TrimSpace(b.Code))
	if code == "" {
		code = "SO-" + shortID()
	}
	var out StoreOffer
	err = r.pool.QueryRow(ctx, `
		insert into promo.coupons
		  (coupon_id, code, title, scope, state_code, sector, value_percent, max_discount_paisa,
		   min_order_paisa, free_delivery, valid_till, active, store_id, created_by_role, max_total_uses,
		   seller_share_bps, platform_share_bps, stacking_policy, approval_status)
		values ('cpn-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12), $1, $2, 'STORE'::campaign_scope,
		        null, null, $3, $4, $5, false, $6::timestamptz, coalesce($7, true), $8, 'SELLER', nullif($9, 0),
		        10000, 0, 'EXCLUSIVE', 'PENDING_REVIEW')
		returning coupon_id, code, title, store_id, $10, value_percent, max_discount_paisa, min_order_paisa,
		          valid_till::text, active, current_uses, coalesce(max_total_uses, 0),
		          seller_share_bps, platform_share_bps, stacking_policy, coalesce(budget_cap_paisa, 0),
		          spent_paisa, coalesce(approval_status, 'ACTIVE'), coalesce(festival_id, '')`,
		code, strings.TrimSpace(b.Title), b.ValuePercent, b.MaxDiscountRupees*100, b.MinOrderRupees*100,
		till, b.Active, storeID, b.MaxTotalUses, sellerID).
		Scan(&out.CouponID, &out.Code, &out.Title, &out.StoreID, &out.SellerID, &out.ValuePercent,
			&out.MaxDiscountPaisa, &out.MinOrderPaisa, &out.ValidTill, &out.Active, &out.CurrentUses, &out.MaxTotalUses,
			&out.SellerShareBps, &out.PlatformShareBps, &out.StackingPolicy,
			&out.BudgetCapPaisa, &out.SpentPaisa, &out.ApprovalStatus, &out.FestivalID)
	if err != nil {
		return StoreOffer{}, err
	}
	return out, nil
}

// UpdateStoreOffer edits an offer. sellerID "" means Super Admin (no ownership filter); otherwise the
// row must belong to one of the seller's stores.
func (r *Repo) UpdateStoreOffer(ctx context.Context, sellerID, couponID string, b storeOfferBody) (StoreOffer, error) {
	if r.pool == nil {
		return StoreOffer{}, fmt.Errorf("promo: database not configured")
	}
	if err := b.validate(); err != nil {
		return StoreOffer{}, err
	}
	till, err := parseTill(b.ValidTill)
	if err != nil {
		return StoreOffer{}, err
	}
	var out StoreOffer
	err = r.pool.QueryRow(ctx, `
		update promo.coupons c
		   set title = $2, value_percent = $3, max_discount_paisa = $4, min_order_paisa = $5,
		       valid_till = $6::timestamptz, active = coalesce($7, c.active), max_total_uses = nullif($8, 0)
		 where c.coupon_id = $1 and c.created_by_role = 'SELLER'
		   and ($9 = '' or exists (select 1 from directory.stores s
		                            where s.id = c.store_id and s.seller_id = $9))
		returning c.coupon_id, c.code, c.title, c.store_id,
		          (select coalesce(seller_id, '') from directory.stores where id = c.store_id),
		          c.value_percent, c.max_discount_paisa, c.min_order_paisa,
		          c.valid_till::text, c.active, c.current_uses, coalesce(c.max_total_uses, 0),
		          c.seller_share_bps, c.platform_share_bps, c.stacking_policy,
		          coalesce(c.budget_cap_paisa, 0), c.spent_paisa, coalesce(c.approval_status, 'ACTIVE'),
		          coalesce(c.festival_id, '')`,
		couponID, strings.TrimSpace(b.Title), b.ValuePercent, b.MaxDiscountRupees*100,
		b.MinOrderRupees*100, till, b.Active, b.MaxTotalUses, sellerID).
		Scan(&out.CouponID, &out.Code, &out.Title, &out.StoreID, &out.SellerID, &out.ValuePercent,
			&out.MaxDiscountPaisa, &out.MinOrderPaisa, &out.ValidTill, &out.Active, &out.CurrentUses, &out.MaxTotalUses,
			&out.SellerShareBps, &out.PlatformShareBps, &out.StackingPolicy,
			&out.BudgetCapPaisa, &out.SpentPaisa, &out.ApprovalStatus, &out.FestivalID)
	if errors.Is(err, pgx.ErrNoRows) {
		return StoreOffer{}, ErrNotFound
	}
	if err != nil {
		return StoreOffer{}, err
	}
	return out, nil
}

// DeleteStoreOffer removes a seller offer. Deletes rather than disables: the seller asked for it gone.
func (r *Repo) DeleteStoreOffer(ctx context.Context, sellerID, couponID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("promo: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		delete from promo.coupons c
		 where c.coupon_id = $1 and c.created_by_role = 'SELLER'
		   and ($2 = '' or exists (select 1 from directory.stores s
		                            where s.id = c.store_id and s.seller_id = $2))`, couponID, sellerID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

func parseTill(s string) (time.Time, error) {
	if strings.TrimSpace(s) == "" {
		return time.Now().AddDate(0, 0, 30), nil
	}
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return time.Time{}, fmt.Errorf("validTill must be RFC3339")
	}
	if !t.After(time.Now()) {
		return time.Time{}, fmt.Errorf("validTill must be in the future")
	}
	return t, nil
}

// ---- handlers ----

func (h *Handler) listSellerOffers(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" && auth.Role(r.Context()) != auth.RoleSuperAdmin {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	items, err := h.repo.StoreOffers(r.Context(), sellerID, 100)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "promo_unavailable", "promo unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) createStoreOffer(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	var b storeOfferBody
	if err := httpx.Decode(r, &b); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	ok, err := h.repo.StoreOwned(r.Context(), sellerID, b.StoreID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "promo_unavailable", "promo unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "that store is not yours")
		return
	}
	out, err := h.repo.CreateStoreOffer(r.Context(), sellerID, b.StoreID, b)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	httpx.JSON(w, http.StatusCreated, out)
}

func (h *Handler) updateStoreOffer(w http.ResponseWriter, r *http.Request) {
	var b storeOfferBody
	if err := httpx.Decode(r, &b); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	sellerID := auth.SellerID(r.Context())
	if auth.Role(r.Context()) == auth.RoleSuperAdmin {
		sellerID = ""
	}
	out, err := h.repo.UpdateStoreOffer(r.Context(), sellerID, chi.URLParam(r, "id"), b)
	if errors.Is(err, ErrNotFound) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no such offer")
		return
	}
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (h *Handler) deleteStoreOffer(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if auth.Role(r.Context()) == auth.RoleSuperAdmin {
		sellerID = ""
	}
	ok, err := h.repo.DeleteStoreOffer(r.Context(), sellerID, chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "promo_unavailable", "promo unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no such offer")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) adminStoreOffers(w http.ResponseWriter, r *http.Request) {
	items, err := h.repo.StoreOffers(r.Context(), strings.TrimSpace(r.URL.Query().Get("sellerId")), 200)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "promo_unavailable", "promo unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

var _ = math.Round
