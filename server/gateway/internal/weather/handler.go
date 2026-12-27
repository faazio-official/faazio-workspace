package weather

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// Handler serves the super-admin weather budget + manual rain override endpoints.
type Handler struct {
	checker *Checker
	audit   contracts.AuditWriter
}

// NewHandler builds the weather admin handler.
func NewHandler(checker *Checker, audit contracts.AuditWriter) *Handler {
	return &Handler{checker: checker, audit: audit}
}

// Register mounts the SUPER_ADMIN weather control plane.
func (h *Handler) Register(r chi.Router) {
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Get("/admin/weather/usage", h.usage)
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Put("/admin/weather/override", h.override)
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Get("/admin/weather/overrides", h.listOverrides)
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Post("/admin/weather/overrides", h.createOverride)
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Post("/admin/weather/overrides/{id}/revert", h.revertOverride)
}

func (h *Handler) usage(w http.ResponseWriter, r *http.Request) {
	u, err := h.checker.Usage(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "weather_usage_unavailable", "weather usage unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, u)
}

func userID(r *http.Request) string {
	return auth.UserID(r.Context())
}

func (h *Handler) override(w http.ResponseWriter, r *http.Request) {
	var req struct {
		CellID        string `json:"cellId"`
		Raining       bool   `json:"raining"`
		DistrictCode  string `json:"districtCode"`
		Mode          string `json:"mode"`
		Vertical      string `json:"vertical"`
		TTLMinutes    int    `json:"ttlMinutes"`
		ExpiresAt     string `json:"expiresAt"`
		RainFeePaisa  int64  `json:"rainFeePaisa"`
		RiderShareBps int    `json:"riderShareBps"`
		Reason        string `json:"reason"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	cellID := strings.TrimSpace(req.CellID)
	if cellID == "" && strings.TrimSpace(req.DistrictCode) == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "cellId is required")
		return
	}
	if req.Mode != "" || req.ExpiresAt != "" || req.TTLMinutes > 0 || req.Reason != "" {
		if store := h.overridesStore(); store != nil {
			expiresAt := strings.TrimSpace(req.ExpiresAt)
			if expiresAt == "" && req.TTLMinutes > 0 {
				expiresAt = h.checker.now().Add(time.Duration(req.TTLMinutes) * time.Minute).UTC().Format(time.RFC3339)
			}
			if expiresAt == "" {
				expiresAt = h.checker.now().Add(30 * time.Minute).UTC().Format(time.RFC3339)
			}
			mode := strings.ToUpper(strings.TrimSpace(req.Mode))
			if mode == "" {
				mode = "MANUAL_OVERRIDE"
			}
			reason := strings.TrimSpace(req.Reason)
			if reason == "" {
				reason = "admin weather override"
			}
			saved, err := store.CreateOverride(r.Context(), Override{
				DistrictCode: req.DistrictCode, H3Cell: cellID, Vertical: req.Vertical,
				Mode: mode, RainFeePaisa: req.RainFeePaisa, RiderShareBps: req.RiderShareBps,
				ExpiresAt: expiresAt, Reason: reason, ActorID: userID(r),
			})
			if err != nil {
				httpx.Fail(w, http.StatusBadRequest, "weather_override_invalid", err.Error())
				return
			}
			httpx.JSON(w, http.StatusOK, saved)
			return
		}
	}
	h.checker.SaveLegacyOverride(r.Context(), cellID, req.Raining, userID(r))
	if h.audit != nil {
		after, _ := json.Marshal(map[string]any{"cellId": cellID, "raining": req.Raining})
		_ = h.audit.Audit(r.Context(), contracts.AuditEntry{
			ActorID: auth.UserID(r.Context()), ActorRole: auth.Role(r.Context()),
			Action: "WEATHER_OVERRIDE", Entity: "weather.zone", EntityID: cellID, After: after,
		})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"cellId": cellID, "raining": req.Raining})
}
