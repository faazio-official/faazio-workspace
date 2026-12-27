package sellers

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

type AdminContractTier struct {
	TierCode               string `json:"tierCode"`
	Name                   string `json:"name"`
	Description            string `json:"description"`
	CommissionPct          int    `json:"commissionPct"`
	SettlementDays         int    `json:"settlementDays"`
	SettlementTerms        string `json:"settlementTerms"`
	RateCardVersion        string `json:"rateCardVersion"`
	Vertical               string `json:"vertical"`
	CommissionBps          int    `json:"commissionBps"`
	ZeroCommBelowPaisa     int64  `json:"zeroCommBelowPaisa"`
	ClosingFeeFixedPaisa   int64  `json:"closingFeeFixedPaisa"`
	PGFeeBps               int    `json:"pgFeeBps"`
	ExclusivityDiscountBps int    `json:"exclusivityDiscountBps"`
	PayoutCycleDays        int    `json:"payoutCycleDays"`
	IsActive               bool   `json:"isActive"`
	Notes                  string `json:"notes"`
}

type ContractAssignment struct {
	ID                    string `json:"id"`
	SellerID              string `json:"sellerId"`
	TierID                string `json:"tierId"`
	CustomCommissionBps   *int   `json:"customCommissionBps,omitempty"`
	CustomClosingFeePaisa *int64 `json:"customClosingFeePaisa,omitempty"`
	CustomPayoutCycleDays *int   `json:"customPayoutCycleDays,omitempty"`
	EffectiveFrom         string `json:"effectiveFrom"`
	ExpiresAt             string `json:"expiresAt,omitempty"`
	Reason                string `json:"reason"`
	ActorID               string `json:"actorId,omitempty"`
	CreatedAt             string `json:"createdAt,omitempty"`
	Active                bool   `json:"active"`
	AutoRevertsToBase     bool   `json:"autoRevertsToBase"`
}

func validateAdminTier(t AdminContractTier) error {
	if strings.TrimSpace(t.TierCode) == "" || strings.TrimSpace(t.Name) == "" {
		return fmt.Errorf("tierCode and name are required")
	}
	if t.CommissionBps < 0 || t.CommissionBps > 10000 || t.PGFeeBps < 0 || t.PGFeeBps > 10000 ||
		t.ExclusivityDiscountBps < 0 || t.ExclusivityDiscountBps > 10000 {
		return fmt.Errorf("bps values must be between 0 and 10000")
	}
	if t.ZeroCommBelowPaisa < 0 || t.ClosingFeeFixedPaisa < 0 || t.PayoutCycleDays < 0 || t.PayoutCycleDays > 30 {
		return fmt.Errorf("commercial bounds are invalid")
	}
	if t.Vertical == "" {
		t.Vertical = "ALL"
	}
	return nil
}

func (r *Repo) AdminContractTiers(ctx context.Context) ([]AdminContractTier, error) {
	if r == nil || r.pool == nil {
		return []AdminContractTier{}, nil
	}
	rows, err := r.pool.Query(ctx, `
		select tier_code, name, description, commission_pct, settlement_days,
		       settlement_terms, rate_card_version, vertical, commission_bps,
		       zero_comm_below_paisa, closing_fee_fixed_paisa, pg_fee_bps,
		       exclusivity_discount_bps, coalesce(payout_cycle_days, settlement_days),
		       is_active, notes
		  from sellers.contract_tiers
		 order by tier_code`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AdminContractTier{}
	for rows.Next() {
		var t AdminContractTier
		if err := rows.Scan(&t.TierCode, &t.Name, &t.Description, &t.CommissionPct, &t.SettlementDays,
			&t.SettlementTerms, &t.RateCardVersion, &t.Vertical, &t.CommissionBps,
			&t.ZeroCommBelowPaisa, &t.ClosingFeeFixedPaisa, &t.PGFeeBps,
			&t.ExclusivityDiscountBps, &t.PayoutCycleDays, &t.IsActive, &t.Notes); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (r *Repo) SaveAdminContractTier(ctx context.Context, t AdminContractTier, create bool) (AdminContractTier, error) {
	if r == nil || r.pool == nil {
		return AdminContractTier{}, fmt.Errorf("sellers: database not configured")
	}
	t.TierCode = strings.ToUpper(strings.TrimSpace(t.TierCode))
	t.Vertical = strings.ToUpper(strings.TrimSpace(t.Vertical))
	if err := validateAdminTier(t); err != nil {
		return AdminContractTier{}, err
	}
	if t.CommissionPct == 0 && t.CommissionBps > 0 {
		t.CommissionPct = t.CommissionBps / 100
	}
	if t.CommissionBps == 0 && t.CommissionPct > 0 {
		t.CommissionBps = t.CommissionPct * 100
	}
	if t.PayoutCycleDays == 0 {
		t.PayoutCycleDays = t.SettlementDays
	}
	if t.SettlementDays == 0 {
		t.SettlementDays = t.PayoutCycleDays
	}
	if create {
		_, err := r.pool.Exec(ctx, `
			insert into sellers.contract_tiers
			  (tier_code, name, description, commission_pct, settlement_days, settlement_terms,
			   rate_card_version, vertical, commission_bps, zero_comm_below_paisa,
			   closing_fee_fixed_paisa, pg_fee_bps, exclusivity_discount_bps,
			   payout_cycle_days, is_active, notes)
			values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
			t.TierCode, t.Name, t.Description, t.CommissionPct, t.SettlementDays,
			t.SettlementTerms, t.RateCardVersion, t.Vertical, t.CommissionBps,
			t.ZeroCommBelowPaisa, t.ClosingFeeFixedPaisa, t.PGFeeBps,
			t.ExclusivityDiscountBps, t.PayoutCycleDays, t.IsActive, t.Notes)
		if err != nil {
			return AdminContractTier{}, err
		}
	} else {
		tag, err := r.pool.Exec(ctx, `
			update sellers.contract_tiers
			   set name = $2, description = $3, commission_pct = $4, settlement_days = $5,
			       settlement_terms = $6, rate_card_version = $7, vertical = $8,
			       commission_bps = $9, zero_comm_below_paisa = $10,
			       closing_fee_fixed_paisa = $11, pg_fee_bps = $12,
			       exclusivity_discount_bps = $13, payout_cycle_days = $14,
			       is_active = $15, notes = $16
			 where tier_code = $1`,
			t.TierCode, t.Name, t.Description, t.CommissionPct, t.SettlementDays,
			t.SettlementTerms, t.RateCardVersion, t.Vertical, t.CommissionBps,
			t.ZeroCommBelowPaisa, t.ClosingFeeFixedPaisa, t.PGFeeBps,
			t.ExclusivityDiscountBps, t.PayoutCycleDays, t.IsActive, t.Notes)
		if err != nil {
			return AdminContractTier{}, err
		}
		if tag.RowsAffected() == 0 {
			return AdminContractTier{}, fmt.Errorf("contract tier not found")
		}
	}
	all, err := r.AdminContractTiers(ctx)
	if err != nil {
		return AdminContractTier{}, err
	}
	for _, x := range all {
		if x.TierCode == t.TierCode {
			return x, nil
		}
	}
	return t, nil
}

func (r *Repo) ContractAssignments(ctx context.Context) ([]ContractAssignment, error) {
	if r == nil || r.pool == nil {
		return []ContractAssignment{}, nil
	}
	rows, err := r.pool.Query(ctx, assignmentSelect+` order by effective_from desc, created_at desc limit 200`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ContractAssignment{}
	for rows.Next() {
		a, err := scanAssignment(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

const assignmentSelect = `
	select id, seller_id, tier_id, custom_commission_bps, custom_closing_fee_paisa,
	       custom_payout_cycle_days,
	       to_char(effective_from at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
	       coalesce(to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''),
	       reason, actor_id,
	       to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
	  from sellers.contract_assignments`

func scanAssignment(row interface{ Scan(...any) error }) (ContractAssignment, error) {
	var a ContractAssignment
	var effRaw string
	var exp time.Time
	var expRaw string
	err := row.Scan(&a.ID, &a.SellerID, &a.TierID, &a.CustomCommissionBps,
		&a.CustomClosingFeePaisa, &a.CustomPayoutCycleDays, &effRaw, &expRaw,
		&a.Reason, &a.ActorID, &a.CreatedAt)
	if err != nil {
		return a, err
	}
	eff, err := time.Parse(time.RFC3339, effRaw)
	if err != nil {
		return a, fmt.Errorf("sellers: contract assignment %s effective_from: %w", a.ID, err)
	}
	a.EffectiveFrom = eff.UTC().Format(time.RFC3339)
	if expRaw != "" {
		if t, err := time.Parse(time.RFC3339, expRaw); err == nil {
			exp = t
		}
	}
	now := time.Now().UTC()
	a.Active = !now.Before(eff) && (expRaw == "" || now.Before(exp))
	if expRaw != "" {
		a.ExpiresAt = expRaw
		a.AutoRevertsToBase = true
	}
	return a, nil
}

func (r *Repo) CreateContractAssignment(ctx context.Context, a ContractAssignment) (ContractAssignment, error) {
	if r == nil || r.pool == nil {
		return ContractAssignment{}, fmt.Errorf("sellers: database not configured")
	}
	if strings.TrimSpace(a.SellerID) == "" || strings.TrimSpace(a.TierID) == "" {
		return ContractAssignment{}, fmt.Errorf("sellerId and tierId are required")
	}
	if strings.TrimSpace(a.Reason) == "" {
		return ContractAssignment{}, fmt.Errorf("reason is required")
	}
	if strings.TrimSpace(a.ID) == "" {
		a.ID = "ca-" + strings.ToLower(strings.ReplaceAll(time.Now().UTC().Format("20060102150405.000000000"), ".", ""))
	}
	eff := time.Now().UTC()
	if a.EffectiveFrom != "" {
		t, err := time.Parse(time.RFC3339, a.EffectiveFrom)
		if err != nil {
			return ContractAssignment{}, fmt.Errorf("effectiveFrom must be RFC3339")
		}
		eff = t
	}
	var exp *time.Time
	if a.ExpiresAt != "" {
		t, err := time.Parse(time.RFC3339, a.ExpiresAt)
		if err != nil || !t.After(eff) {
			return ContractAssignment{}, fmt.Errorf("expiresAt must be a future RFC3339 timestamp after effectiveFrom")
		}
		exp = &t
	}
	if a.CustomCommissionBps != nil && (*a.CustomCommissionBps < 0 || *a.CustomCommissionBps > 10000) {
		return ContractAssignment{}, fmt.Errorf("customCommissionBps must be between 0 and 10000")
	}
	_, err := r.pool.Exec(ctx, `
		insert into sellers.contract_assignments
		  (id, seller_id, tier_id, custom_commission_bps, custom_closing_fee_paisa,
		   custom_payout_cycle_days, effective_from, expires_at, reason, actor_id)
		values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
		a.ID, a.SellerID, strings.ToUpper(a.TierID), a.CustomCommissionBps,
		a.CustomClosingFeePaisa, a.CustomPayoutCycleDays, eff, exp, a.Reason, a.ActorID)
	if err != nil {
		return ContractAssignment{}, err
	}
	all, err := r.ContractAssignments(ctx)
	if err != nil {
		return a, err
	}
	for _, x := range all {
		if x.ID == a.ID {
			return x, nil
		}
	}
	return a, nil
}

func (r *Repo) UpdateContractAssignment(ctx context.Context, id string, a ContractAssignment) (ContractAssignment, error) {
	if r == nil || r.pool == nil {
		return ContractAssignment{}, fmt.Errorf("sellers: database not configured")
	}
	var exp *time.Time
	if a.ExpiresAt != "" {
		t, err := time.Parse(time.RFC3339, a.ExpiresAt)
		if err != nil {
			return ContractAssignment{}, fmt.Errorf("expiresAt must be RFC3339")
		}
		exp = &t
	}
	tag, err := r.pool.Exec(ctx, `
		update sellers.contract_assignments
		   set custom_commission_bps = $2, custom_closing_fee_paisa = $3,
		       custom_payout_cycle_days = $4, expires_at = $5,
		       reason = case when $6 = '' then reason else $6 end
		 where id = $1`,
		id, a.CustomCommissionBps, a.CustomClosingFeePaisa, a.CustomPayoutCycleDays, exp, a.Reason)
	if err != nil {
		return ContractAssignment{}, err
	}
	if tag.RowsAffected() == 0 {
		return ContractAssignment{}, fmt.Errorf("contract assignment not found")
	}
	all, err := r.ContractAssignments(ctx)
	if err != nil {
		return a, err
	}
	for _, x := range all {
		if x.ID == id {
			return x, nil
		}
	}
	return a, errors.New("contract assignment not found")
}

func (h *Handler) registerContractAdmin(r chi.Router) {
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Get("/admin/sellers/contract-tiers", h.adminListContractTiers)
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Post("/admin/sellers/contract-tiers", h.adminCreateContractTier)
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Put("/admin/sellers/contract-tiers/{code}", h.adminUpdateContractTier)
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Get("/admin/sellers/contract-assignments", h.adminListAssignments)
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Post("/admin/sellers/contract-assignments", h.adminCreateAssignment)
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Put("/admin/sellers/contract-assignments/{id}", h.adminUpdateAssignment)
}

func (h *Handler) adminListContractTiers(w http.ResponseWriter, r *http.Request) {
	items, err := h.repo.AdminContractTiers(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_unavailable", "contract tiers unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, items)
}

func (h *Handler) adminCreateContractTier(w http.ResponseWriter, r *http.Request) {
	var req AdminContractTier
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	saved, err := h.repo.SaveAdminContractTier(r.Context(), req, true)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "contract_tier_invalid", err.Error())
		return
	}
	httpx.JSON(w, http.StatusCreated, saved)
}

func (h *Handler) adminUpdateContractTier(w http.ResponseWriter, r *http.Request) {
	var req AdminContractTier
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.TierCode = chi.URLParam(r, "code")
	saved, err := h.repo.SaveAdminContractTier(r.Context(), req, false)
	if err != nil {
		if strings.Contains(err.Error(), "not found") {
			httpx.Fail(w, http.StatusNotFound, "not_found", "contract tier not found")
			return
		}
		httpx.Fail(w, http.StatusBadRequest, "contract_tier_invalid", err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, saved)
}

func (h *Handler) adminListAssignments(w http.ResponseWriter, r *http.Request) {
	items, err := h.repo.ContractAssignments(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_unavailable", "contract assignments unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, items)
}

func (h *Handler) adminCreateAssignment(w http.ResponseWriter, r *http.Request) {
	var req ContractAssignment
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.ActorID = auth.UserID(r.Context())
	saved, err := h.repo.CreateContractAssignment(r.Context(), req)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "contract_assignment_invalid", err.Error())
		return
	}
	httpx.JSON(w, http.StatusCreated, saved)
}

func (h *Handler) adminUpdateAssignment(w http.ResponseWriter, r *http.Request) {
	var req ContractAssignment
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	saved, err := h.repo.UpdateContractAssignment(r.Context(), chi.URLParam(r, "id"), req)
	if err != nil {
		if strings.Contains(err.Error(), "not found") {
			httpx.Fail(w, http.StatusNotFound, "not_found", "contract assignment not found")
			return
		}
		httpx.Fail(w, http.StatusBadRequest, "contract_assignment_invalid", err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, saved)
}
