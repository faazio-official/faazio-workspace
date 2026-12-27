package weather

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

func (h *Handler) overridesStore() OverrideStore {
	if h == nil || h.checker == nil {
		return nil
	}
	store, _ := h.checker.usage.(OverrideStore)
	return store
}

func (h *Handler) listOverrides(w http.ResponseWriter, r *http.Request) {
	store := h.overridesStore()
	if store == nil {
		httpx.JSON(w, http.StatusOK, []Override{})
		return
	}
	items, err := store.ListOverrides(r.Context(), r.URL.Query().Get("active") == "true")
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "weather_unavailable", "weather overrides unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, items)
}

func (h *Handler) createOverride(w http.ResponseWriter, r *http.Request) {
	store := h.overridesStore()
	if store == nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "weather_unavailable", "weather override store unavailable")
		return
	}
	var req Override
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.ActorID = userID(r)
	saved, err := store.CreateOverride(r.Context(), req)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "weather_override_invalid", err.Error())
		return
	}
	if h.audit != nil {
		after, _ := json.Marshal(saved)
		_ = h.audit.Audit(r.Context(), contracts.AuditEntry{
			ActorID: req.ActorID, Action: "WEATHER_OVERRIDE_CREATE",
			Entity: "ops.weather_overrides", EntityID: saved.ID, After: after,
		})
	}
	httpx.JSON(w, http.StatusCreated, saved)
}

func (h *Handler) revertOverride(w http.ResponseWriter, r *http.Request) {
	store := h.overridesStore()
	if store == nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "weather_unavailable", "weather override store unavailable")
		return
	}
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	if err := store.RevertOverride(r.Context(), id, userID(r)); err != nil {
		if errors.Is(err, ErrOverrideNotFound) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "weather override not found")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "weather_unavailable", "could not revert override")
		return
	}
	h.checker.ClearOverrideCache(r.Context(), id)
	if h.audit != nil {
		_ = h.audit.Audit(r.Context(), contracts.AuditEntry{
			ActorID: userID(r), Action: "WEATHER_OVERRIDE_REVERT",
			Entity: "ops.weather_overrides", EntityID: id,
		})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"id": id, "reverted": true})
}
