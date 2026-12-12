package alerts

import (
	"net/http"
	"strings"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// Handler serves the Super Admin alert feed and acknowledgements.
type Handler struct{ repo *Repo }

// NewHandler builds the alerts HTTP surface.
func NewHandler(repo *Repo) *Handler { return &Handler{repo: repo} }

// Register mounts the alert routes behind the admin roles. District admins only see their own
// district — the scope comes from the token claim, never from a query parameter.
func (h *Handler) Register(r chi.Router) {
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleDistrictAdmin, auth.RoleSuperAdmin))
		g.Get("/admin/alerts", h.list)
		g.Post("/admin/alerts/{alertID}/ack", h.ack)
	})
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	district := ""
	if auth.Role(r.Context()) != auth.RoleSuperAdmin {
		district = auth.DistrictCode(r.Context())
	}
	items, err := h.repo.Active(r.Context(), district, httpx.LimitParam(r, 100, 200))
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "alerts_unavailable", "alerts unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, items)
}

func (h *Handler) ack(w http.ResponseWriter, r *http.Request) {
	alertID := strings.TrimSpace(chi.URLParam(r, "alertID"))
	if alertID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "alert id is required")
		return
	}
	ok, err := h.repo.Ack(r.Context(), alertID, auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "alerts_unavailable", "alerts unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "alert not found or already resolved")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"acked": true, "alertId": alertID})
}
