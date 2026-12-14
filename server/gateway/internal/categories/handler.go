package categories

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/faazio/server/gateway/internal/platform/locale"
	"github.com/go-chi/chi/v5"
)

// Handler serves the superadmin category taxonomy. Reads (drill-in tree + home rail) are available to
// any signed-in account; every mutation is SUPER_ADMIN only.
type Handler struct {
	repo *Repo
	// cache is the Valkey read-through cache for the taxonomy list reads. Optional (nil in the
	// unit tests): a disabled cache just costs the query, which is the documented degradation.
	cache *cache.Cache
}

// NewHandler builds the categories handler.
func NewHandler(repo *Repo) *Handler { return &Handler{repo: repo} }

// WithCache attaches the shared Valkey cache. The taxonomy list is read by the customer filter
// drawer and the seller form on every open, so it is cached per filter until a category write
// purges the subtree.
func (h *Handler) WithCache(c *cache.Cache) *Handler {
	h.cache = c
	return h
}

// Register mounts the category routes.
func (h *Handler) Register(r chi.Router) {
	// Public catalog reads (guest browsing): the customer app paints the Mart category grid and the
	// curated rail before a session exists, so these three reads must answer 200 without a token.
	// The auth middleware still attaches an identity when a valid one is present; an expired or
	// malformed Bearer header is ignored rather than rejected on these routes.
	r.Get("/categories", h.list)
	r.Get("/public/categories", h.list)
	r.Get("/categories/rail", h.rail)
	// The rail's shape (rows, tile size, tiles shown) is a per-app setting (0167).
	r.Get("/categories/rail-layout", h.getRailLayout)
	r.Group(func(g chi.Router) {
		g.Use(auth.Require)
		// Facet read: the seller form and the customer filter drawer read the same definition.
		g.Get("/categories/{id}/attribute-groups", h.listAttributeGroups)
	})
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSuperAdmin))
		g.Get("/admin/categories", h.adminList)
		g.Put("/admin/categories/rail-layout", h.setRailLayout)
		g.Get("/admin/categories/trash", h.adminTrash)
		g.Get("/admin/food-master", h.foodMaster)
		g.Get("/admin/categories/{id}/attribute-groups", h.listAttributeGroups)
		g.Put("/admin/categories/{id}/attribute-groups", h.replaceAttributeGroups)
		g.Post("/categories", h.create)
		g.Put("/categories/{id}", h.update)
		g.Patch("/categories/{id}/toggle", h.toggle)
		g.Delete("/categories/{id}", h.remove)
		g.Post("/categories/{id}/restore", h.restore)
		g.Delete("/categories/{id}/permanent", h.permanentRemove)
	})
}

// validApp reports whether s is a known app brand. MAIN_APP_HEADER is the standalone header-only pool
// (a category that belongs to no vendor sub-app and drills into its own sub-categories).
func validApp(s string) bool {
	switch s {
	case "MART", "FOOD", "PHARMA", HeaderMainApp:
		return true
	}
	return false
}

// readListFilters applies the shared `?app=`, `?parent_id=`, `?top_level=`, `?header=` and
// `?locale=` query filters, writing a 400 and returning false when one is malformed. `locale` never
// filters: it is the language the response resolves LocalizedName in, and a segment of the cache key.
func readListFilters(w http.ResponseWriter, r *http.Request) (ListOptions, bool) {
	q := r.URL.Query()
	opts := ListOptions{
		App:    strings.ToUpper(strings.TrimSpace(q.Get("app"))),
		Header: strings.ToUpper(strings.TrimSpace(q.Get("header"))),
		Locale: httpx.LocaleParam(r),
	}
	if opts.App != "" && !validApp(opts.App) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "unknown app")
		return opts, false
	}
	if opts.Header != "" && !ValidHeader(opts.Header) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "unknown header")
		return opts, false
	}
	if q.Has("parent_id") {
		if pid := strings.TrimSpace(q.Get("parent_id")); pid != "" {
			opts.ParentID = &pid
		}
	}
	if q.Get("top_level") == "true" {
		opts.TopLevel = true
	}
	return opts, true
}

// list returns active categories, optionally filtered by app, header label and/or parent.
func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	opts, ok := readListFilters(w, r)
	if !ok {
		return
	}
	opts.ActiveOnly = true
	h.respond(w, r, opts)
}

// rail returns the curated categories for the shared main app header. Any tree level is eligible:
// the customer drill-in resolves the tapped id and walks its subtree, so a child chip is a valid
// entry point. FOOD never reaches here (rail writes reject it), so no app scope is applied.
func (h *Handler) rail(w http.ResponseWriter, r *http.Request) {
	opts, ok := readListFilters(w, r)
	if !ok {
		return
	}
	opts.ActiveOnly = true
	opts.HomeRailOnly = true
	h.respond(w, r, opts)
}

// adminList returns every category for the portal. `?trash=true` returns the soft-deleted ones
// instead (the Deleted tab); a live list never includes a trashed row.
func (h *Handler) adminList(w http.ResponseWriter, r *http.Request) {
	opts, ok := readListFilters(w, r)
	if !ok {
		return
	}
	opts.Trash = r.URL.Query().Get("trash") == "true"
	h.respond(w, r, opts)
}

// adminTrash lists the soft-deleted categories still inside the 7-day undo window. It runs the
// expiry purge first so an expired row never appears as restorable.
func (h *Handler) adminTrash(w http.ResponseWriter, r *http.Request) {
	opts, ok := readListFilters(w, r)
	if !ok {
		return
	}
	opts.Trash = true
	// A GET must not run a DELETE sweep on every page load: one pass an hour keeps the Deleted tab
	// honest, and the 7-day undo window means a row swept late is harmless. The lock is the mutex
	// (SET NX EX); a held lock means another request already swept, so this one just lists.
	if err := h.cache.AcquireLock(r.Context(), cache.CategoriesPurgeCooldown(), cache.TTLPurgeCooldown); !errors.Is(err, cache.ErrLockHeld) {
		_, _ = h.repo.PurgeDeleted(r.Context(), CategoryTrashWindow)
	}
	h.respond(w, r, opts)
}

func (h *Handler) respond(w http.ResponseWriter, r *http.Request, opts ListOptions) {
	parentID := ""
	if opts.ParentID != nil {
		parentID = *opts.ParentID
	}
	// The taxonomy list is a wide scan (a parent join plus two header EXISTS sub-queries) that the
	// customer filter drawer and the seller form re-read on every open, so it is cached per filter
	// shape *and* per language — the body carries the resolved localizedName — and revalidated by
	// ETag. Any category write purges the subtree (see purgeOnWrite).
	key := cache.TaxonomyCategories(cache.QueryKey(
		opts.App, parentID, opts.Locale,
		strconv.FormatBool(opts.TopLevel), strconv.FormatBool(opts.ActiveOnly),
		opts.Header, strconv.FormatBool(opts.HomeRailOnly), strconv.FormatBool(opts.Trash)))
	httpx.ServeCachedJSONCode(w, r, h.cache, key, cache.TTLTaxonomyList,
		"categories_unavailable", "categories unavailable",
		func(ctx context.Context) (any, error) {
			items, err := h.repo.List(ctx, opts)
			if err != nil {
				return nil, err
			}
			if items, err = h.repo.Localize(ctx, items, opts.Locale); err != nil {
				return nil, err
			}
			if items == nil {
				items = []Category{}
			}
			return items, nil
		})
}

// validTamil reports whether a translated field is Tamil-only (blank means "not translated") and
// within its character budget.
func validTamil(value string, maxRunes int) bool {
	return locale.IsValidLocalizedText("ta", value) && len([]rune(value)) <= maxRunes
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	var req Input
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.App = strings.ToUpper(strings.TrimSpace(req.App))
	req.Name = strings.TrimSpace(req.Name)
	req.ID = strings.TrimSpace(req.ID)
	req.NameTA = strings.TrimSpace(req.NameTA)
	req.NameKn = strings.TrimSpace(req.NameKn)
	req.NameHi = strings.TrimSpace(req.NameHi)
	req.NameMl = strings.TrimSpace(req.NameMl)
	req.ParentID = readParentID(req.ParentID)
	req.HeaderLabels = normalizeHeaderLabels(req.HeaderLabels)
	if !validApp(req.App) || req.Name == "" || len(req.Name) > 120 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "app and name are required")
		return
	}
	if msg := translatedNamesError(req.NameTA, req.NameKn, req.NameHi, req.NameMl); msg != "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	if req.ID != "" && !validID(req.ID) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "id must be a short slug")
		return
	}
	if msg := headerLabelError(req.App, req.HeaderLabels); msg != "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	if msg := homeRailError(req.App, req.ShowOnHomeRail); msg != "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	if msg := imageURLError("railImageUrl", req.RailImageURL); msg != "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	if msg := imageURLError("iconUrl", req.IconURL); msg != "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	// Strict two-level taxonomy: a top-level row is a container (identity + children only) and a
	// sub-category is the only leaf level that may carry a GST slab, pack vocabulary and products.
	if req.ParentID == nil {
		if msg := topLevelError(&req, true); msg != "" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
			return
		}
	} else {
		if msg := h.parentError(r.Context(), req.App, req.ParentID); msg != "" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
			return
		}
		if msg := subLevelError(&req, true); msg != "" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
			return
		}
	}
	if msg := subCategoryError(req.App, req.SubCategories); msg != "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	if msg := cleanPackInput(&req); msg != "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	item, err := h.repo.Create(r.Context(), req, auth.UserID(r.Context()))
	if err != nil {
		if errors.Is(err, ErrDuplicate) {
			httpx.Fail(w, http.StatusConflict, "conflict", "a category with this id already exists")
			return
		}
		if writeError(w, err) {
			return
		}
		httpx.FailServer(w, r, "categories_write_failed", "could not save category", err)
		return
	}
	httpx.JSON(w, http.StatusOK, item)
}

func (h *Handler) update(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var req Input
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.App = strings.ToUpper(strings.TrimSpace(req.App))
	req.Name = strings.TrimSpace(req.Name)
	req.NameTA = strings.TrimSpace(req.NameTA)
	req.NameKn = strings.TrimSpace(req.NameKn)
	req.NameHi = strings.TrimSpace(req.NameHi)
	req.NameMl = strings.TrimSpace(req.NameMl)
	req.ParentID = readParentID(req.ParentID)
	req.HeaderLabels = normalizeHeaderLabels(req.HeaderLabels)
	if !validApp(req.App) || req.Name == "" || len(req.Name) > 120 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "app and name are required")
		return
	}
	if msg := translatedNamesError(req.NameTA, req.NameKn, req.NameHi, req.NameMl); msg != "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	if req.ParentID != nil && *req.ParentID == id {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a category cannot be its own parent")
		return
	}
	if msg := headerLabelError(req.App, req.HeaderLabels); msg != "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	if msg := homeRailError(req.App, req.ShowOnHomeRail); msg != "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	if msg := imageURLError("railImageUrl", req.RailImageURL); msg != "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	if msg := imageURLError("iconUrl", req.IconURL); msg != "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	// The tree level decides which fields are legal. A nil parentId means "unchanged", so the stored
	// row supplies the level for an edit that only touches name/GST.
	existing, err := h.repo.Get(r.Context(), id)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "category not found")
			return
		}
		httpx.FailServer(w, r, "categories_unavailable", "categories unavailable", err)
		return
	}
	parentID := req.ParentID
	if parentID == nil {
		parentID = existing.ParentID
	}
	if parentID == nil {
		if msg := topLevelError(&req, false); msg != "" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
			return
		}
	} else {
		if msg := h.parentError(r.Context(), req.App, req.ParentID); msg != "" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
			return
		}
		// On update a blank GST pick means "unchanged" (the repo keeps the existing link); a present
		// pick must nevertheless be a real slab, which the repo enforces.
		if msg := subLevelError(&req, false); msg != "" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
			return
		}
	}
	if msg := subCategoryError(req.App, req.SubCategories); msg != "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	if msg := cleanPackInput(&req); msg != "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	item, err := h.repo.Update(r.Context(), id, req, auth.UserID(r.Context()))
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "category not found")
			return
		}
		if writeError(w, err) {
			return
		}
		httpx.FailServer(w, r, "categories_write_failed", "could not save category", err)
		return
	}
	httpx.JSON(w, http.StatusOK, item)
}

// toggle flips the plain Active/Inactive flag (PATCH /categories/{id}/toggle) — a hide, not a delete.
// The row keeps its place in the admin list and existing references keep resolving.
func (h *Handler) toggle(w http.ResponseWriter, r *http.Request) {
	var req struct {
		IsActive *bool `json:"isActive"`
	}
	if err := httpx.Decode(r, &req); err != nil || req.IsActive == nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "isActive is required")
		return
	}
	item, err := h.repo.SetActive(r.Context(), chi.URLParam(r, "id"), *req.IsActive, auth.UserID(r.Context()))
	if err != nil {
		if errors.Is(err, ErrCategoryNotFound) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "category not found")
			return
		}
		httpx.FailServer(w, r, "categories_write_failed", "could not update category", err)
		return
	}
	httpx.JSON(w, http.StatusOK, item)
}

// remove moves a category and its subtree to the trash (DELETE /categories/{id}?moveTo=&reason=).
// Listings inside the subtree are never dropped: the caller must name `?moveTo=<category id>` (a live
// sibling-level category) and they are re-linked to that destination's drill-in leaf. A delete that
// would orphan listings and names no destination fails with 409 `move_required` so the portal can
// prompt for one. The row is restorable for 7 days, then the purger removes it for good.
func (h *Handler) remove(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	q := r.URL.Query()
	moveTo := strings.TrimSpace(q.Get("moveTo"))
	reason := strings.TrimSpace(q.Get("reason"))
	if len(reason) > 500 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "delete reason is too long")
		return
	}
	res, err := h.repo.Delete(r.Context(), id, moveTo, reason, auth.UserID(r.Context()))
	switch {
	case errors.Is(err, ErrCategoryNotFound):
		httpx.Fail(w, http.StatusNotFound, "not_found", "category not found")
		return
	case errors.Is(err, ErrCategoryHasProducts):
		// The counts travel with the refusal so the portal can say what has to move ("3 listings and
		// 12 dishes"), instead of a bare "in use" the operator cannot act on.
		httpx.FailDetails(w, http.StatusConflict, "move_required",
			"move the listings and dishes to another category before deleting this one",
			map[string]string{
				"productCount": strconv.FormatInt(res.ProductCount, 10),
				"dishCount":    strconv.FormatInt(res.DishCount, 10),
			})
		return
	case errors.Is(err, ErrInvalidMoveTarget):
		httpx.Fail(w, http.StatusBadRequest, "invalid_move_target",
			"pick another category at the same level in this app")
		return
	case err != nil:
		httpx.FailServer(w, r, "categories_write_failed", "could not delete category", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"id":            res.ID,
		"trashed":       res.Trashed,
		"productCount":  res.ProductCount,
		"dishCount":     res.DishCount,
		"movedProducts": res.MovedProducts,
		"movedDishes":   res.MovedDishes,
		"targetId":      res.TargetID,
		"targetName":    res.TargetName,
	})
}

// restore brings a trashed category and its subtree back (POST /categories/{id}/restore). The subtree
// returns deactivated so the operator re-enables it deliberately. A row past the window is purged and
// reported as 410 `trash_expired`.
func (h *Handler) restore(w http.ResponseWriter, r *http.Request) {
	item, err := h.repo.Restore(r.Context(), chi.URLParam(r, "id"), auth.UserID(r.Context()))
	switch {
	case errors.Is(err, ErrCategoryNotFound):
		httpx.Fail(w, http.StatusNotFound, "not_found", "category not found in trash")
		return
	case errors.Is(err, ErrTrashExpired):
		httpx.Fail(w, http.StatusGone, "trash_expired",
			"the restore window has closed; this category was permanently deleted")
		return
	case err != nil:
		httpx.FailServer(w, r, "categories_write_failed", "could not restore category", err)
		return
	}
	httpx.JSON(w, http.StatusOK, item)
}

// permanentRemove hard-deletes one trashed, unreferenced subtree now (DELETE
// /categories/{id}/permanent). A row still referenced by a listing, store or menu is refused.
func (h *Handler) permanentRemove(w http.ResponseWriter, r *http.Request) {
	res, err := h.repo.PurgeOne(r.Context(), chi.URLParam(r, "id"))
	switch {
	case errors.Is(err, ErrCategoryNotFound):
		httpx.Fail(w, http.StatusNotFound, "not_found", "category not found in trash")
		return
	case errors.Is(err, ErrStillReferenced):
		httpx.Fail(w, http.StatusConflict, "category_in_use",
			"listings, stores or menus still point at this category — it cannot be permanently deleted")
		return
	case err != nil:
		httpx.FailServer(w, r, "categories_write_failed", "could not delete category", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"ok":     true,
		"id":     res.ID,
		"purged": res.Purged,
	})
}

// listAttributeGroups returns the superadmin-authored facet groups + options for one sub-category.
// It is available to any signed-in account (the seller dish form and customer filter drawer read it).
func (h *Handler) listAttributeGroups(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	if id == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "category id is required")
		return
	}
	groups, err := h.repo.ListAttributeGroups(r.Context(), id)
	if err != nil {
		httpx.FailServer(w, r, "categories_unavailable", "attributes unavailable", err)
		return
	}
	httpx.JSON(w, http.StatusOK, groups)
}

// replaceAttributeGroups rewrites a sub-category's facet groups (superadmin only). Group/option ids
// supplied by the portal are preserved so existing dish tags survive a reorder; omitted ids are
// deleted. Everything is optional for the seller — a dish may publish with no facet tags.
func (h *Handler) replaceAttributeGroups(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	if id == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "category id is required")
		return
	}
	var req struct {
		Groups []AttributeGroupInput `json:"groups"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	if len(req.Groups) > 40 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "too many attribute groups (max 40)")
		return
	}
	total := 0
	for _, g := range req.Groups {
		total += len(g.Options)
	}
	if total > 1000 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "too many attribute options (max 1000)")
		return
	}
	groups, err := h.repo.ReplaceAttributeGroups(r.Context(), id, req.Groups, auth.UserID(r.Context()))
	switch {
	case errors.Is(err, ErrNotFound):
		httpx.Fail(w, http.StatusNotFound, "not_found", "category not found")
		return
	case errors.Is(err, ErrDuplicate):
		httpx.Fail(w, http.StatusConflict, "conflict",
			"a group slug or option label is duplicated within this sub-category")
		return
	case errors.Is(err, ErrNotSubCategory):
		httpx.Fail(w, http.StatusBadRequest, "not_a_subcategory",
			"filter tags belong to a sub-category, not a top-level category")
		return
	case errors.Is(err, ErrInvalidAttribute):
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid attribute group or option")
		return
	case err != nil:
		httpx.FailServer(w, r, "categories_write_failed", "could not save attributes", err)
		return
	}
	httpx.JSON(w, http.StatusOK, groups)
}

// normalizeHeaderLabels upper-cases, trims and de-duplicates an explicit header label list so the repo
// can persist it verbatim. nil stays nil ("unchanged"); an empty array means "clear the extra labels".
func normalizeHeaderLabels(in *[]string) *[]string {
	if in == nil {
		return nil
	}
	seen := map[string]bool{}
	out := []string{}
	for _, raw := range *in {
		h := strings.ToUpper(strings.TrimSpace(raw))
		if h == "" || seen[h] {
			continue
		}
		seen[h] = true
		out = append(out, h)
	}
	return &out
}

// headerLabelError validates the curated header labels on create/update. Every value must be a known
// label, a vendor-sub-app row can only belong to its own app's list, and FOOD can never be shared into
// the main app header (it has no consumer vendor pool). A header-only row (app = MAIN_APP_HEADER)
// therefore cannot take a vendor label either — the per-label rule below already rejects it.
func headerLabelError(app string, labels *[]string) string {
	if labels == nil {
		return ""
	}
	for _, h := range *labels {
		if !ValidHeader(h) {
			return "unknown header label: " + h
		}
		switch h {
		case HeaderMart, HeaderFood, HeaderPharma:
			if h != app {
				return "a category can only be listed under its own app: " + h
			}
		}
	}
	if app == HeaderFood {
		for _, h := range *labels {
			if h == HeaderMainApp {
				return "FOOD categories cannot be tagged MAIN_APP_HEADER"
			}
		}
	}
	return ""
}

// imageURLError validates an authored category image (rail art or icon). The gateway stores the value
// verbatim and the phone renders it in <Image>, so it must be empty or an absolute https URL — the R2
// public asset host — never javascript:, a bare relative path, or a payload. 512 chars is the ceiling
// a signed R2 object URL needs; anything longer is a mistake, not a longer path.
func imageURLError(label, raw string) string {
	value := strings.TrimSpace(raw)
	if value == "" {
		return ""
	}
	if len(value) > 512 {
		return label + " must be at most 512 characters"
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
		return label + " must be an https URL"
	}
	if parsed.Host == "" || strings.ContainsAny(value, " \t\r\n") {
		return label + " must be a single https URL"
	}
	return ""
}

// homeRailError rejects rail selections the customer app cannot render: FOOD has no consumer vendor
// pool. A header-only row (MAIN_APP_HEADER) is a header chip by definition and a MART/PHARMA row at any
// tree level is a valid chip — the drill-in resolves the tapped id and walks its subtree. The rail
// itself is unbounded — the app scrolls horizontally — so there is no slot cap to enforce here.
func homeRailError(app string, show *bool) string {
	if show == nil || !*show {
		return ""
	}
	if app == "FOOD" {
		return "FOOD categories cannot appear on the home rail"
	}
	return ""
}

// gstError validates the mandatory GST pick on create/update. A header-only or vendor-sub-app category
// needs a real slab; FOOD is exempt because the gateway pins every FOOD row to the 5% food slab.
func gstError(app, rateCategoryID string) string {
	if app == "FOOD" {
		return ""
	}
	if strings.TrimSpace(rateCategoryID) == "" {
		return "a GST rate category is required"
	}
	return ""
}

// subCategoryError validates the inline child rows: each needs a name, a Tamil name and (outside
// FOOD) its own GST rate pick — Option B, every sub-category carries its own mandatory rate. Tamil
// copy is mandatory because every child is a customer-facing drill-in label.
func subCategoryError(app string, subs *[]SubCategoryInput) string {
	if subs == nil {
		return ""
	}
	seen := make(map[string]bool, len(*subs))
	for _, sub := range *subs {
		if strings.TrimSpace(sub.Name) == "" {
			return "every sub-category needs a name"
		}
		key := strings.ToLower(strings.TrimSpace(sub.Name))
		if seen[key] {
			return "two sub-categories of this category share the same name"
		}
		seen[key] = true
		if strings.TrimSpace(sub.NameTA) == "" {
			return "every sub-category needs a Tamil name"
		}
		if msg := translatedNamesError(sub.NameTA, sub.NameKn, sub.NameHi, sub.NameMl); msg != "" {
			return "sub-category " + msg
		}
		childApp := strings.ToUpper(strings.TrimSpace(sub.App))
		if childApp == "" {
			childApp = app
		}
		if childApp == "FOOD" {
			continue
		}
		if strings.TrimSpace(sub.GSTRateCategoryID) == "" {
			return "every sub-category needs a GST rate category"
		}
	}
	return ""
}

// readParentID normalises a payload parent reference: "" and nil both mean "top-level category".
func readParentID(p *string) *string {
	if p == nil {
		return nil
	}
	v := strings.TrimSpace(*p)
	if v == "" {
		return nil
	}
	return &v
}

// tamilNameError enforces the mandatory Tamil display name. Every category is a customer-facing
// label, so English-only copy is refused at the write boundary.
func tamilNameError(value string) string {
	if strings.TrimSpace(value) == "" {
		return "a Tamil name is required"
	}
	if !validTamil(value, 120) {
		return "Tamil name accepts Tamil letters only"
	}
	return ""
}

// translatedNamesError validates the four translated names of one category. Tamil is mandatory;
// Kannada, Hindi and Malayalam may be blank — the write spells those from the English name — but a
// spelling that is present must be in its own script, so a Tamil label posted as `nameKn` is refused
// rather than stored and shown to a Kannada shopper.
func translatedNamesError(nameTA, nameKn, nameHi, nameMl string) string {
	if msg := tamilNameError(nameTA); msg != "" {
		return msg
	}
	for _, check := range []struct{ lang, value string }{
		{lang: "kn", value: nameKn},
		{lang: "hi", value: nameHi},
		{lang: "ml", value: nameMl},
	} {
		if strings.TrimSpace(check.value) == "" {
			continue
		}
		if !locale.IsValidLocalizedText(check.lang, check.value) || len([]rune(check.value)) > 120 {
			name := languageLabel(check.lang)
			return name + " name accepts " + name + " letters only"
		}
	}
	return ""
}

// languageLabel is one translated language's own name, so an error message reads "Kannada name…"
// rather than naming a two-letter code the operator has to look up.
func languageLabel(lang string) string {
	switch lang {
	case "ta":
		return "Tamil"
	case "kn":
		return "Kannada"
	case "hi":
		return "Hindi"
	case "ml":
		return "Malayalam"
	default:
		return "Translated"
	}
}

// topLevelError validates a top-level payload. A root is a CONTAINER: it holds identity (app, name,
// Tamil name, icon, rail art, order, visibility) and its sub-categories — never a leaf's GST slab,
// pack vocabulary or vendor search query, and never seller products. A root that supplies a child set
// must supply at least one child so no product-less root is stranded without a leaf.
func topLevelError(req *Input, requireChildren bool) string {
	if strings.TrimSpace(req.SearchQuery) != "" {
		return "a top-level category cannot carry a vendor search query"
	}
	if strings.TrimSpace(req.GSTRateCategoryID) != "" {
		return "a top-level category cannot carry a GST rate"
	}
	if len(derefList(req.AllowedUnits)) > 0 || len(derefList(req.PackSizeSpecs)) > 0 {
		return "a top-level category cannot carry pack units or sizes"
	}
	if req.SubCategories == nil {
		if requireChildren {
			return "a top-level category needs at least one sub-category"
		}
		return ""
	}
	if len(*req.SubCategories) == 0 {
		return "a top-level category needs at least one sub-category"
	}
	return ""
}

// subLevelError validates a sub-category payload. The leaf level is the only one that carries a GST
// slab and pack vocabulary, so it may never nest another level; on create the GST pick is mandatory
// (FOOD is exempt because the gateway pins every FOOD row to the 5% slab).
func subLevelError(req *Input, requireGST bool) string {
	if req.SubCategories != nil {
		return "a sub-category cannot contain sub-categories"
	}
	if requireGST {
		return gstError(req.App, req.GSTRateCategoryID)
	}
	return ""
}

func derefList(list *[]string) []string {
	if list == nil {
		return nil
	}
	return *list
}

// parentError accepts an empty parent, or a live, active, top-level root of the same app. The
// taxonomy is a strict two-level tree: a sub-category can never become the parent of another one,
// and a hidden or trashed parent may not grow new children.
func (h *Handler) parentError(ctx context.Context, app string, parentID *string) string {
	if parentID == nil || strings.TrimSpace(*parentID) == "" {
		return ""
	}
	parent, err := h.repo.Get(ctx, strings.TrimSpace(*parentID))
	if err != nil || parent.App != app {
		return "parent category is invalid"
	}
	if parent.DeletedAt != "" {
		return "the parent category is in the trash"
	}
	if !parent.IsActive {
		return "the parent category is inactive"
	}
	if parent.ParentID != nil {
		return "a sub-category cannot be the parent of another sub-category"
	}
	return ""
}

// validID keeps superadmin-supplied ids to a URL-safe slug (letters, digits, dash, underscore).
func validID(s string) bool {
	if len(s) > 80 {
		return false
	}
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_':
		default:
			return false
		}
	}
	return true
}

// getRailLayout returns the sub-app category rail shape. An app with no saved row gets the 3-row
// default, so the app always has a layout to draw.
func (h *Handler) getRailLayout(w http.ResponseWriter, r *http.Request) {
	app := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("app")))
	if !validApp(app) {
		app = "MART"
	}
	layout, err := h.repo.GetRailLayout(r.Context(), app)
	if err != nil {
		httpx.FailServer(w, r, "rail_layout_unavailable", "rail layout unavailable", err)
		return
	}
	httpx.JSON(w, http.StatusOK, layout)
}

// setRailLayout upserts the rail shape. Out-of-range values are clamped to the column's check
// bounds rather than refused, so a slider can never be saved into an undrawable grid.
func (h *Handler) setRailLayout(w http.ResponseWriter, r *http.Request) {
	var req RailLayout
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.App = strings.ToUpper(strings.TrimSpace(req.App))
	if !validApp(req.App) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "app is required")
		return
	}
	switch req.TileSize {
	case "sm", "md", "lg":
	default:
		req.TileSize = "md"
	}
	req.Rows = clampInt(req.Rows, 1, 6, 3)
	req.MaxItems = clampInt(req.MaxItems, 1, 60, 24)
	layout, err := h.repo.SetRailLayout(r.Context(), req.App, req, auth.UserID(r.Context()))
	if err != nil {
		httpx.FailServer(w, r, "rail_layout_write_failed", "could not save rail layout", err)
		return
	}
	httpx.JSON(w, http.StatusOK, layout)
}

func clampInt(v, lo, hi, fallback int) int {
	if v == 0 {
		return fallback
	}
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// cleanPackInput tidies the leaf pack vocabulary of the category itself and of every inline child
// (0186). Create and update both run it, so the same caps hold on either path.
func cleanPackInput(req *Input) string {
	var msg string
	if req.AllowedUnits, msg = cleanPackVocab(req.AllowedUnits, 12); msg != "" {
		return msg
	}
	if req.PackSizeSpecs, msg = cleanPackVocab(req.PackSizeSpecs, 24); msg != "" {
		return msg
	}
	if req.SubCategories == nil {
		return ""
	}
	for i := range *req.SubCategories {
		child := &(*req.SubCategories)[i]
		if child.AllowedUnits, msg = cleanPackVocab(child.AllowedUnits, 12); msg != "" {
			return msg
		}
		if child.PackSizeSpecs, msg = cleanPackVocab(child.PackSizeSpecs, 24); msg != "" {
			return msg
		}
	}
	return ""
}

// writeError maps the repo's integrity sentinels onto the status the portal expects, and reports
// whether it answered. Anything else falls through to the caller's generic 500.
func writeError(w http.ResponseWriter, err error) bool {
	switch {
	case errors.Is(err, ErrSiblingNameTaken):
		httpx.Fail(w, http.StatusConflict, "duplicate_name", "a sibling category already uses this name")
	case errors.Is(err, ErrChildInUse):
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a sub-category id belongs to another category")
	case errors.Is(err, ErrGSTRateSector):
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "the GST rate category does not match the app sector")
	default:
		return false
	}
	return true
}

// cleanPackVocab trims, drops blanks and de-duplicates a leaf's pack vocabulary (0186). A nil input
// stays nil so the repo leaves that column unchanged; the cleaned slice replaces the column.
func cleanPackVocab(in *[]string, max int) (*[]string, string) {
	if in == nil {
		return nil, ""
	}
	out := make([]string, 0, len(*in))
	seen := make(map[string]bool, len(*in))
	for _, raw := range *in {
		v := strings.TrimSpace(raw)
		if v == "" {
			continue
		}
		if len(v) > 24 {
			return nil, "a pack unit or size is longer than 24 characters"
		}
		key := strings.ToLower(v)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, v)
	}
	if len(out) > max {
		return nil, "too many pack units or sizes for one category"
	}
	return &out, ""
}
