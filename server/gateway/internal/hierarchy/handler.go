package hierarchy

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// Handler exposes the hierarchy API. Every route additionally passes auth.RequireCapability (the
// router-level map is the gate; the per-rule checks in Repo are the backstop).
type Handler struct {
	repo *Repo
}

// NewHandler builds the API.
func NewHandler(repo *Repo) *Handler { return &Handler{repo: repo} }

// Register mounts /admin/hierarchy. The caller composes auth.Require before this group.
func (h *Handler) Register(r chi.Router) {
	r.Route("/admin/hierarchy", func(r chi.Router) {
		// Auth first: without a verified identity the handlers below must never run. The capability
		// gate is the authz route map enforced inside auth.Require.
		r.Use(auth.Require)
		r.Get("/admins", h.list)
		r.Post("/admins", h.create)
		r.Get("/admins/{id}", h.get)
		r.Patch("/admins/{id}", h.update)
		r.Delete("/admins/{id}", h.delete)
		r.Get("/admins/{id}/history", h.history)
		r.Get("/capabilities", h.capabilities)
		r.Get("/geo", h.geo)
	})
}

func (h *Handler) geo(w http.ResponseWriter, r *http.Request) {
	actor, ok := auth.IdentityFromContext(r.Context())
	if !ok {
		httpx.Fail(w, http.StatusUnauthorized, "unauthenticated", "sign in first")
		return
	}
	// Every admin tier that can manage another needs the picker; a read-only view of the hierarchy
	// is enough for the caller's own scope, so any admin may read it.
	if !auth.IsAdminRole(actor.Role) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "admin role required")
		return
	}
	g, err := h.repo.Geo(r.Context())
	if err != nil {
		h.fail(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, g)
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	actor, ok := auth.IdentityFromContext(r.Context())
	if !ok {
		httpx.Fail(w, http.StatusUnauthorized, "unauthenticated", "sign in first")
		return
	}
	rows, err := h.repo.List(r.Context(), actor)
	if err != nil {
		h.fail(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"admins": rows})
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	actor, ok := auth.IdentityFromContext(r.Context())
	if !ok {
		httpx.Fail(w, http.StatusUnauthorized, "unauthenticated", "sign in first")
		return
	}
	a, err := h.repo.Get(r.Context(), actor, chi.URLParam(r, "id"))
	if err != nil {
		h.fail(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, a)
}

type createBody struct {
	Email        string         `json:"email"`
	DisplayName  string         `json:"displayName"`
	Role         string         `json:"role"`
	DistrictCode string         `json:"districtCode"`
	Districts    []string       `json:"districts"`
	Jillas       []string       `json:"jillas"`
	Zones        []string       `json:"zones"`
	Phone        string         `json:"phone"`
	Capabilities []string       `json:"capabilities"`
	Limits       map[string]any `json:"limits"`
	ExpiresAt    string         `json:"expiresAt"`
	Password     string         `json:"password"`
	InviteMode   string         `json:"inviteMode"`
	MartAccess   *bool          `json:"martAccess"`
	FoodAccess   *bool          `json:"foodAccess"`
	PharmaAccess *bool          `json:"pharmaAccess"`
	Delegation   map[string]bool `json:"delegation"`
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	actor, ok := auth.IdentityFromContext(r.Context())
	if !ok {
		httpx.Fail(w, http.StatusUnauthorized, "unauthenticated", "sign in first")
		return
	}
	var body createBody
	if !decode(w, r, &body) {
		return
	}
	p := CreateParams{
		Email:        body.Email,
		DisplayName:  body.DisplayName,
		Role:         body.Role,
		DistrictCode: body.DistrictCode,
		Districts:    body.Districts,
		Jillas:       body.Jillas,
		Zones:        body.Zones,
		Phone:        body.Phone,
		Capabilities: body.Capabilities,
		Limits:       body.Limits,
		Password:     body.Password,
		InviteMode:   body.InviteMode,
		MartAccess:   body.MartAccess,
		FoodAccess:   body.FoodAccess,
		PharmaAccess: body.PharmaAccess,
		Delegation:   body.Delegation,
	}
	if body.ExpiresAt != "" {
		t, err := parseTime(body.ExpiresAt)
		if err != nil {
			httpx.Fail(w, http.StatusBadRequest, "invalid_expiry", "expiresAt must be an RFC3339 timestamp")
			return
		}
		p.ExpiresAt = &t
	}
	a, err := h.repo.Create(r.Context(), actor, p)
	if err != nil {
		h.fail(w, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, a)
}

type updateBody struct {
	Capabilities *[]string        `json:"capabilities"`
	Districts    *[]string        `json:"districts"`
	Jillas       *[]string        `json:"jillas"`
	Zones        *[]string        `json:"zones"`
	Limits       *map[string]any  `json:"limits"`
	ExpiresAt    *string          `json:"expiresAt"`
	Active       *bool            `json:"active"`
	Delegation   *map[string]bool `json:"delegation"`
	Phone        *string          `json:"phone"`
	MartAccess   *bool            `json:"martAccess"`
	FoodAccess   *bool            `json:"foodAccess"`
	PharmaAccess *bool            `json:"pharmaAccess"`
}

func (h *Handler) update(w http.ResponseWriter, r *http.Request) {
	actor, ok := auth.IdentityFromContext(r.Context())
	if !ok {
		httpx.Fail(w, http.StatusUnauthorized, "unauthenticated", "sign in first")
		return
	}
	var body updateBody
	if !decode(w, r, &body) {
		return
	}
	u := UpdateParams{
		Capabilities: body.Capabilities,
		Districts:    body.Districts,
		Jillas:       body.Jillas,
		Zones:        body.Zones,
		Limits:       body.Limits,
		Active:       body.Active,
		Delegation:   body.Delegation,
		Phone:        body.Phone,
		MartAccess:   body.MartAccess,
		FoodAccess:   body.FoodAccess,
		PharmaAccess: body.PharmaAccess,
	}
	if body.ExpiresAt != nil {
		var t *time.Time
		if *body.ExpiresAt != "" {
			parsed, err := parseTime(*body.ExpiresAt)
			if err != nil {
				httpx.Fail(w, http.StatusBadRequest, "invalid_expiry", "expiresAt must be an RFC3339 timestamp or empty to clear")
				return
			}
			t = &parsed
		}
		u.ExpiresAt = &t
	}
	a, err := h.repo.Update(r.Context(), actor, chi.URLParam(r, "id"), u)
	if err != nil {
		h.fail(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, a)
}

func (h *Handler) delete(w http.ResponseWriter, r *http.Request) {
	actor, ok := auth.IdentityFromContext(r.Context())
	if !ok {
		httpx.Fail(w, http.StatusUnauthorized, "unauthenticated", "sign in first")
		return
	}
	if err := h.repo.Delete(r.Context(), actor, chi.URLParam(r, "id")); err != nil {
		h.fail(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (h *Handler) history(w http.ResponseWriter, r *http.Request) {
	actor, ok := auth.IdentityFromContext(r.Context())
	if !ok {
		httpx.Fail(w, http.StatusUnauthorized, "unauthenticated", "sign in first")
		return
	}
	entries, err := h.repo.History(r.Context(), actor, chi.URLParam(r, "id"))
	if err != nil {
		h.fail(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"history": entries})
}

func (h *Handler) capabilities(w http.ResponseWriter, r *http.Request) {
	keys := auth.KnownCapabilities()
	out := make([]auth.Capability, 0, len(keys))
	for _, k := range keys {
		c, _ := auth.CapabilityByKey(k)
		out = append(out, c)
	}
	roles := map[string][]string{}
	for _, role := range []string{
		auth.RoleSuperAdmin, auth.RoleSuperSubAdmin, auth.RoleSuperZonalAdmin,
		auth.RoleJillaAdmin, auth.RoleJillaSubAdmin,
		auth.RoleDistrictAdmin, auth.RoleDistrictSubAdmin,
		auth.RoleZonalAdmin, auth.RoleZonalSubAdmin,
	} {
		roles[role] = auth.RoleBaseline(role)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"capabilities": out, "baselines": roles})
}

func (h *Handler) fail(w http.ResponseWriter, err error) {
	var ve *ValidationError
	switch {
	case errors.As(err, &ve):
		httpx.Fail(w, http.StatusBadRequest, ve.Code, ve.Message)
	case errors.Is(err, ErrValidation):
		httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
	case errors.Is(err, ErrForbidden):
		httpx.Fail(w, http.StatusForbidden, "forbidden", err.Error())
	case errors.Is(err, ErrConflict):
		httpx.Fail(w, http.StatusConflict, "conflict", err.Error())
	case errors.Is(err, ErrNotFound):
		httpx.Fail(w, http.StatusNotFound, "not_found", "not found")
	default:
		httpx.Fail(w, http.StatusInternalServerError, "server_error", "the hierarchy change could not be saved")
	}
}

func parseTime(v string) (time.Time, error) { return time.Parse(time.RFC3339, v) }

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	dec := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "the request body is not valid JSON for this endpoint")
		return false
	}
	return true
}
