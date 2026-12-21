package analytics

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

var validScopes = map[string]bool{"global": true, "seller": true, "state": true, "product": true}

// Handler serves the DB-backed portal dashboards.
type Handler struct {
	repo *Repo
}

// NewHandler builds the analytics handler.
func NewHandler(repo *Repo) *Handler { return &Handler{repo: repo} }

// Register mounts GET /analytics/series + GET /analytics/ranks (any signed-in portal account) and
// the SUPER_ADMIN-only seller ledger + marketplace traffic reads.
func (h *Handler) Register(r chi.Router) {
	r.Group(func(g chi.Router) {
		g.Use(auth.Require)
		g.Get("/analytics/series", h.series)
		g.Get("/analytics/ranks", h.ranks)
	})
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSuperAdmin))
		g.Get("/admin/sellers/{id}/ledger", h.sellerLedger)
		g.Get("/admin/product-views", h.traffic)
		g.Get("/admin/analytics/financials", h.financials)
		g.Get("/admin/analytics/velocity", h.velocity)
		g.Get("/analytics/routing", h.routing)
		g.Get("/admin/products/{id}/stats", h.productStats)
		g.Get("/admin/accountings/basis", h.accountingBasis)
		g.Get("/admin/accountings/consistency", h.accountingConsistency)
		g.Get("/admin/accountings/export", h.exportAccounting)
		g.With(auth.RequireCapability("accountings.basis.manage")).Post("/admin/accountings/basis", h.setAccountingBasis)
		g.With(auth.RequireCapability("accountings.basis.manage")).Post("/admin/accountings/orders/{orderId}/reverse", h.reverseOrder)
		g.With(auth.RequireCapability("accountings.basis.manage")).Post("/admin/accountings/orders/{orderId}/downgrade", h.downgradeOrder)
		g.With(auth.RequireCapability("accountings.basis.manage")).Patch("/admin/accountings/orders/{orderId}/status", h.overrideOrderStatus)
		g.With(auth.RequireCapability("accountings.basis.manage")).Post("/admin/accountings/orders/{orderId}/writeoff", h.writeOffOrder)
		g.With(auth.RequireCapability("accountings.basis.manage")).Post("/admin/accountings/bulk-windows", h.createBulkWindow)
		g.With(auth.RequireCapability("accountings.basis.manage")).Post("/admin/accountings/invoice-sequence/resequence", h.resequenceInvoices)
	})
}

// sellerLedger returns one seller's window: identity, payout cycle, store fees, product-level
// views-vs-orders and the daily series (GET /admin/sellers/{id}/ledger?days=).
func (h *Handler) sellerLedger(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	if id == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "seller id is required")
		return
	}
	ledger, err := h.repo.SellerLedger(r.Context(), id, parseDays(r.URL.Query().Get("days")))
	if err != nil {
		if errors.Is(err, ErrSellerNotFound) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
			return
		}
		httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		return
	}
	httpx.ConditionalJSON(w, r, http.StatusOK, ledger)
}

// traffic returns marketplace product visits per IST day and per store with the orders they
// produced (GET /admin/product-views?days=).
func (h *Handler) traffic(w http.ResponseWriter, r *http.Request) {
	overview, err := h.repo.Traffic(r.Context(), parseDays(r.URL.Query().Get("days")))
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		return
	}
	httpx.ConditionalJSON(w, r, http.StatusOK, overview)
}

func parseDays(raw string) int {
	days, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || days <= 0 {
		return 30
	}
	if days > MaxDays {
		return MaxDays
	}
	return days
}

// series returns the daily GMV/orders buckets for a scope (GET /analytics/series?scope=&id=&days=).
func (h *Handler) series(w http.ResponseWriter, r *http.Request) {
	scope := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("scope")))
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if !validScopes[scope] {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "scope must be global | seller | state | product")
		return
	}
	if scope != "global" && scope != "state" && id == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "id is required for this scope")
		return
	}
	points, err := h.repo.Series(r.Context(), scope, id, parseDays(r.URL.Query().Get("days")))
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, points)
}

// ranks returns the seller/state/product totals for a window (GET /analytics/ranks?days=).
func (h *Handler) ranks(w http.ResponseWriter, r *http.Request) {
	ranks, err := h.repo.Ranks(r.Context(), parseDays(r.URL.Query().Get("days")))
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, ranks)
}

// parseWindowDays reads the optional `days` window for the money board. An omitted, zero or
// unparseable value is the all-time slice the Home board has always read (backward compatible);
// a positive value is clamped to MaxDays so a typo can never scan the whole ledger by accident.
func parseWindowDays(raw string) int {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0
	}
	days, err := strconv.Atoi(raw)
	if err != nil || days <= 0 {
		return 0
	}
	if days > MaxDays {
		return MaxDays
	}
	return days
}

// financials serves GET /admin/analytics/financials?days= — the executive money board, with the
// separated platform revenue breakdown. No `days` is the all-time slice.
func (h *Handler) financials(w http.ResponseWriter, r *http.Request) {
	basis, err := h.activeBasis(r)
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		return
	}
	out, err := h.repo.FinancialsFor(r.Context(), geoFilter(r), parseWindowDays(r.URL.Query().Get("days")), basis)
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

// velocity serves GET /admin/analytics/velocity — Mart/Food/Pharma volume and top categories.
func (h *Handler) velocity(w http.ResponseWriter, r *http.Request) {
	out, err := h.repo.Velocity(r.Context(), geoFilter(r))
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"verticals": out})
}

// productStats serves GET /admin/products/{id}/stats?period=day|week|month|year.
func (h *Handler) productStats(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	if id == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "product id is required")
		return
	}
	out, err := h.repo.ProductStats(r.Context(), id, strings.ToLower(r.URL.Query().Get("period")), geoFilter(r))
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

// geoFilter reads the State → Jilla → District → Zone drill-down the console sends.
func geoFilter(r *http.Request) GeoFilter {
	q := r.URL.Query()
	return GeoFilter{
		State:    strings.TrimSpace(q.Get("state")),
		Jilla:    strings.TrimSpace(q.Get("jilla")),
		District: strings.TrimSpace(q.Get("district")),
		Zone:     strings.TrimSpace(q.Get("zone")),
		SellerID: strings.TrimSpace(q.Get("sellerId")),
	}
}
