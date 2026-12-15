// Package legal serves the versioned legal documents over HTTP: a public read for the landing
// page, the mobile app and the seller setup screen, and a Super Admin view + update surface
// (GET /admin/legal, PUT /admin/legal/{slug}). There is deliberately no create and no delete
// route — the migration seeds the five documents and their slugs never change.
package legal

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// Handler serves the legal document endpoints. Every update is written to the audit trail through
// contracts.AuditWriter, like every other Super Admin mutation.
type Handler struct {
	repo  *Repo
	cache *cache.Cache
	audit contracts.AuditWriter
}

// NewHandler builds the legal handler.
func NewHandler(repo *Repo, c *cache.Cache, audit contracts.AuditWriter) *Handler {
	return &Handler{repo: repo, cache: c, audit: audit}
}

// Register mounts the legal routes.
func (h *Handler) Register(r chi.Router) {
	// Public: the landing page (terms, privacy, seller terms), the mobile app's contract sheet and
	// the seller portal's setup screen all read these — no session is required to read a policy.
	r.Get("/public/legal", h.listPublic)
	r.Get("/public/legal/{slug}", h.getPublic)

	// Super Admin: view and update only. There is no POST create and no DELETE — a document slug
	// that an acceptance points at must never be removable.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSuperAdmin))
		g.Get("/admin/legal", h.listAdmin)
		g.Put("/admin/legal/{slug}", h.update)
	})
}

// listPublic answers every document, or the ones one audience must read (?audience=SELLER adds
// the ALL rows, so the seller setup screen receives SELLER_TERMS, PARTNER_AGREEMENT, IP_LICENSE
// and PRIVACY_POLICY in one read).
func (h *Handler) listPublic(w http.ResponseWriter, r *http.Request) {
	audience := r.URL.Query().Get("audience")
	write := func(ctx context.Context) (any, error) {
		docs, err := h.repo.List(ctx, audience)
		if err != nil {
			return nil, err
		}
		if docs == nil {
			docs = []Document{}
		}
		return docs, nil
	}
	key := cache.LegalDocuments(cache.QueryKey(strings.ToUpper(strings.TrimSpace(audience))))
	httpx.ServeCachedJSONCode(w, r, h.cache, key, cache.TTLLegal,
		"legal_unavailable", "legal documents unavailable", write)
}

// getPublic answers one document by slug, 404 when it does not exist.
func (h *Handler) getPublic(w http.ResponseWriter, r *http.Request) {
	doc, ok, err := h.repo.Get(r.Context(), chi.URLParam(r, "slug"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "legal_unavailable", "legal document unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "legal document not found")
		return
	}
	httpx.JSON(w, http.StatusOK, doc)
}

// listAdmin answers every document for the Super Admin console, newest version first.
func (h *Handler) listAdmin(w http.ResponseWriter, r *http.Request) {
	docs, err := h.repo.List(r.Context(), "")
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "legal_unavailable", "legal documents unavailable")
		return
	}
	if docs == nil {
		docs = []Document{}
	}
	httpx.JSON(w, http.StatusOK, docs)
}

type updateRequest struct {
	Title   string `json:"title"`
	Summary string `json:"summary"`
	BodyMD  string `json:"bodyMd"`
}

// update rewrites one document's title, summary and body and bumps its version. The audience, the
// slug and the row identity are never writable: Super Admin edits the text, nothing else.
func (h *Handler) update(w http.ResponseWriter, r *http.Request) {
	slug := strings.ToUpper(strings.TrimSpace(chi.URLParam(r, "slug")))
	var req updateRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.Title = strings.TrimSpace(req.Title)
	req.Summary = strings.TrimSpace(req.Summary)
	req.BodyMD = strings.TrimSpace(req.BodyMD)
	if req.Title == "" || len([]rune(req.Title)) > 200 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a title of up to 200 characters is required")
		return
	}
	if len([]rune(req.Summary)) > 500 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "the summary must be 500 characters or fewer")
		return
	}
	if req.BodyMD == "" || len([]rune(req.BodyMD)) > 200_000 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "the document body is required")
		return
	}
	before, found, err := h.repo.Get(r.Context(), slug)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "legal_unavailable", "legal document unavailable")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "legal document not found")
		return
	}
	after, ok, err := h.repo.Update(r.Context(), slug, req.Title, req.Summary, req.BodyMD, h.actor(r))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "legal_update_failed", "could not update the legal document")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "legal document not found")
		return
	}
	h.auditLog(r, slug, before, after)
	httpx.JSON(w, http.StatusOK, after)
}

// actor names who made the change: the portal login id, or the email-free role when the token
// carries no subject (never a client-supplied name).
func (h *Handler) actor(r *http.Request) string {
	if id := strings.TrimSpace(auth.UserID(r.Context())); id != "" {
		return id
	}
	return strings.TrimSpace(auth.Role(r.Context()))
}

func (h *Handler) auditLog(r *http.Request, slug string, before, after Document) {
	if h.audit == nil {
		return
	}
	beforeJSON, err := json.Marshal(map[string]any{
		"title": before.Title, "summary": before.Summary, "version": before.Version,
	})
	if err != nil {
		return
	}
	afterJSON, err := json.Marshal(map[string]any{
		"title": after.Title, "summary": after.Summary, "version": after.Version,
	})
	if err != nil {
		return
	}
	_ = h.audit.Audit(r.Context(), contracts.AuditEntry{
		ActorID:   h.actor(r),
		ActorRole: auth.Role(r.Context()),
		Action:    "LEGAL_DOCUMENT_UPDATE",
		Entity:    "admins.legal_documents",
		EntityID:  slug,
		Before:    beforeJSON,
		After:     afterJSON,
	})
}
