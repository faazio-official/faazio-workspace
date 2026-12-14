package rewards

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// Handler serves the auth-scoped rewards view. Writes to balances/ledger happen inside checkout's
// order transaction (the server-authoritative earn path), never as a public endpoint — so a client
// cannot forge coins. Admins may read the ledger and tune the (non-history) earn rates.
type Handler struct {
	repo  *Repo
	cache *cache.Cache
	audit contracts.AuditWriter
}

// NewHandler builds the rewards handler.
func NewHandler(repo *Repo, c *cache.Cache, audit contracts.AuditWriter) *Handler {
	return &Handler{repo: repo, cache: c, audit: audit}
}

// Register mounts rewards onto the shared router (auth-scoped).
func (h *Handler) Register(r chi.Router) {
	r.Group(func(g chi.Router) {
		g.Use(auth.Require)
		g.Get("/rewards", h.get)
		g.Get("/rewards/referrals/me", h.myReferrals)
		g.Post("/rewards/referrals/apply", h.applyReferral)
	})
	// Admin console: read any ledger + tune the program rates.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleDistrictAdmin, auth.RoleSuperAdmin))
		g.Get("/rewards/ledger", h.ledger)
		g.Get("/rewards/rates", h.getRates)
		g.Get("/rewards/achievers", h.achievers)
	})
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSuperAdmin))
		g.Put("/rewards/rates", h.setRates)
		g.Get("/admin/referrals", h.adminReferrals)
	})
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	userID := auth.UserID(r.Context())
	// Milestones and earn rates are superadmin-editable and prove freshness matters, so they are
	// served live from the single rates row while only the per-user balance + ledger (the heavy,
	// per-user part) ride the long-TTL cache. A rate edit therefore applies on the next read.
	rs := h.repo.Rates(r.Context())
	if changed, err := h.repo.resetExpiredStreak(r.Context(), userID); err == nil && changed {
		h.cache.Del(r.Context(), cache.Rewards(userID))
	}
	var cached View
	if h.cache.GetJSON(r.Context(), cache.Rewards(userID), &cached) {
		h.applyRates(&cached, rs)
		httpx.JSON(w, http.StatusOK, cached)
		return
	}
	view, err := h.repo.View(r.Context(), userID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "rewards_unavailable", "rewards unavailable")
		return
	}
	if view.Ledger == nil {
		view.Ledger = []LedgerEntry{}
	}
	h.applyRates(&view, rs)
	h.cache.SetJSON(r.Context(), cache.Rewards(userID), view, cache.TTLRewards)
	httpx.JSON(w, http.StatusOK, view)
}

// applyRates fills the live (non-cached) program fields of a rewards view.
func (h *Handler) applyRates(v *View, rs RateSet) {
	v.Streak = liveStreak(v.Streak, v.LastOrderDay, time.Now().In(ist).Format("2006-01-02"), rs.StreakTargetDays)
	v.Milestones = Milestones{
		Day6Percent: rs.Milestone6Percent,
		Day7Percent: rs.DiscountCardPercent,
		TargetDays:  rs.StreakTargetDays,
	}
	v.EarnRates = EarnRates{
		Mart:      rs.EarnMartRate,
		Food:      rs.EarnFoodRate,
		Pharma:    rs.EarnPharmaRate,
		RedeemApp: rs.RedeemApp,
	}
}

func (h *Handler) ledger(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(r.URL.Query().Get("userId"))
	items, err := h.repo.Ledger(r.Context(), userID, httpx.LimitParam(r, 100, 200))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "rewards_unavailable", "rewards unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, items)
}

func (h *Handler) achievers(w http.ResponseWriter, r *http.Request) {
	minDay := int64(milestone6Day)
	if v := strings.TrimSpace(r.URL.Query().Get("milestone")); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			minDay = n
		}
	}
	items, err := h.repo.Achievers(r.Context(), minDay)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "rewards_unavailable", "rewards unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"milestone": minDay, "items": items})
}

func (h *Handler) getRates(w http.ResponseWriter, r *http.Request) {
	httpx.JSON(w, http.StatusOK, h.repo.Rates(r.Context()))
}

func (h *Handler) setRates(w http.ResponseWriter, r *http.Request) {
	var req RateSet
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	if req.RedeemApp == "" {
		req.RedeemApp = redeemAppDefault
	}
	if req.CoinEarnRate < 1 || req.CoinEarnRate > 10000 ||
		req.EarnMartRate < 1 || req.EarnMartRate > 10000 ||
		req.EarnFoodRate < 1 || req.EarnFoodRate > 10000 ||
		req.EarnPharmaRate < 1 || req.EarnPharmaRate > 10000 ||
		req.RedeemApp != "MART" && req.RedeemApp != "FOOD" && req.RedeemApp != "PHARMA" ||
		req.CoinRedeemRate < 1 || req.CoinRedeemRate > 10000 ||
		req.StreakTargetDays < 1 || req.StreakTargetDays > 90 ||
		req.DiscountCardPercent < 0 || req.DiscountCardPercent > 90 ||
		req.CardValidityDays < 1 || req.CardValidityDays > 90 ||
		req.Milestone6Percent < 0 || req.Milestone6Percent > 90 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "rates out of range")
		return
	}
	rs, err := h.repo.SetRates(r.Context(), req)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "rates_update_failed", "could not update rates")
		return
	}
	h.log(r, "REWARDS_RATES_UPDATE")
	httpx.JSON(w, http.StatusOK, rs)
}

// applyReferral binds the caller to a friend's code, once. The friend is paid automatically when
// the caller's first order is delivered (CreditReferralOnDelivery).
func (h *Handler) applyReferral(w http.ResponseWriter, r *http.Request) {
	userID := auth.UserID(r.Context())
	var req struct {
		ReferralCode string `json:"referralCode"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	rf, err := h.repo.ApplyReferral(r.Context(), userID, req.ReferralCode)
	switch {
	case errors.Is(err, ErrReferralSelf):
		httpx.Fail(w, http.StatusBadRequest, "referral_self", "you cannot use your own referral code")
		return
	case errors.Is(err, ErrReferralAlreadyApplied):
		httpx.Fail(w, http.StatusConflict, "referral_already_applied", "a referral code was already applied")
		return
	case err != nil:
		httpx.Fail(w, http.StatusBadRequest, "referral_invalid", "that referral code is not valid")
		return
	}
	httpx.JSON(w, http.StatusCreated, rf)
}

// myReferrals returns the caller's own code plus the friends they referred and their status.
func (h *Handler) myReferrals(w http.ResponseWriter, r *http.Request) {
	userID := auth.UserID(r.Context())
	code, err := h.repo.EnsureReferralCode(r.Context(), userID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "rewards_unavailable", "rewards unavailable")
		return
	}
	items, err := h.repo.ReferralsFor(r.Context(), userID, 50)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "rewards_unavailable", "rewards unavailable")
		return
	}
	earned := 0
	for _, it := range items {
		if it.Status == "REWARDED" {
			earned += it.RewardCoins
		}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"referralCode": code, "rewardCoins": referralRewardCoins,
		"earnedCoins": earned, "items": items,
	})
}

func (h *Handler) adminReferrals(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit := 50
	if n, err := strconv.Atoi(q.Get("limit")); err == nil && n > 0 && n <= 200 {
		limit = n
	}
	offset := 0
	if n, err := strconv.Atoi(q.Get("offset")); err == nil && n > 0 {
		offset = n
	}
	items, total, err := h.repo.ReferralsPage(r.Context(), strings.ToUpper(strings.TrimSpace(q.Get("status"))), limit, offset)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "rewards_unavailable", "rewards unavailable")
		return
	}
	if items == nil {
		items = []Referral{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items, "total": total})
}

func (h *Handler) log(r *http.Request, action string) {	if h.audit == nil {
		return
	}
	actorID := auth.UserID(r.Context())
	if actorID == "" {
		actorID = "admin"
	}
	role := auth.Role(r.Context())
	if role == "" {
		role = auth.RoleSuperAdmin
	}
	raw, _ := json.Marshal(map[string]string{"action": action})
	_ = h.audit.Audit(r.Context(), contracts.AuditEntry{
		ActorID: actorID, ActorRole: role, Action: action,
		Entity: "rewards.rates", EntityID: "default", After: raw,
	})
}
