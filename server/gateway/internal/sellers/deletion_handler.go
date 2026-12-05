package sellers

import (
	"context"
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// Super Admin seller deletion ("Drain & Purge").
//
//	GET    /sellers/{id}/deletion-preview  — what would be purged, and which orders still block it
//	DELETE /sellers/{id}                   — hide now, queue behind live orders, or purge at once
//	POST   /sellers/{id}/cancel-deletion   — undo a queued deletion before the drain finishes
//
// Only a Super Admin may call them; a seller, district admin or seller sub-user is refused.

// requireSuperAdmin writes 403 and reports whether the request may continue.
func requireSuperAdmin(w http.ResponseWriter, r *http.Request) bool {
	if auth.Role(r.Context()) != auth.RoleSuperAdmin {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "only a super admin can delete a seller")
		return false
	}
	return true
}

// deletionPreview reports the seller's live orders, catalogue counts and unsettled money.
func (h *Handler) deletionPreview(w http.ResponseWriter, r *http.Request) {
	if !requireSuperAdmin(w, r) {
		return
	}
	preview, ok, err := h.repo.DeletionPreview(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	httpx.JSON(w, http.StatusOK, preview)
}

// deleteSeller is the two-phase delete: hide + purge when idle, hide + queue when orders are live.
func (h *Handler) deleteSeller(w http.ResponseWriter, r *http.Request) {
	if !requireSuperAdmin(w, r) {
		return
	}
	id := chi.URLParam(r, "id")
	ctx := r.Context()

	// A terminal order may have finished the drain since the operator opened the dialog.
	if _, err := h.repo.DrainPurgeQueue(ctx); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	preview, ok, err := h.repo.DeletionPreview(ctx, id)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}

	result := DeleteResult{Preview: preview}
	if preview.ActiveOrderCount > 0 || preview.Status == "PENDING_DELETION" {
		if preview.Status != "PENDING_DELETION" {
			if _, err := h.repo.QueueDeletion(ctx, id, auth.UserID(ctx)); err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "deletion_failed", "could not queue the deletion")
				return
			}
			result.Queued = true
		} else {
			// Already queued: make sure the seller is hidden even if a store was re-published.
			if err := h.repo.hideSeller(ctx, id); err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "deletion_failed", "could not hide the seller")
				return
			}
			result.Queued = true
		}
		h.log(r, "seller.delete.queued", preview.SellerID, preview, nil)
		preview, _, err = h.repo.DeletionPreview(ctx, id)
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
			return
		}
		result.Preview = preview
		httpx.JSON(w, http.StatusAccepted, result)
		return
	}

	if err := h.repo.PurgeCompletely(ctx, id); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "deletion_failed", "could not delete the seller")
		return
	}
	result.Purged = true
	h.log(r, "seller.delete.purged", preview.SellerID, preview, nil)
	httpx.JSON(w, http.StatusOK, result)
}

// cancelDeletion restores a queued seller to ACTIVE (or SUSPENDED) before the drain completes.
func (h *Handler) cancelDeletion(w http.ResponseWriter, r *http.Request) {
	if !requireSuperAdmin(w, r) {
		return
	}
	var body struct {
		RestoreTo string `json:"restoreTo"`
	}
	if r.Body != nil && r.ContentLength != 0 {
		if err := httpx.Decode(r, &body); err != nil {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
			return
		}
	}
	id := chi.URLParam(r, "id")
	s, ok, err := h.repo.CancelDeletion(r.Context(), id, body.RestoreTo)
	if errors.Is(err, errNotQueued) {
		httpx.Fail(w, http.StatusConflict, "not_queued", "this seller is not scheduled for deletion")
		return
	}
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	h.log(r, "seller.delete.cancelled", s.SellerID, nil, map[string]string{"status": s.Status})
	httpx.JSON(w, http.StatusOK, s)
}

// hideSeller re-applies the offline state for an already-queued seller without touching its status.
func (r *Repo) hideSeller(ctx context.Context, sellerID string) error {
	if r.pool == nil {
		return nil
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	stores, err := sellerStoreIDs(ctx, tx, sellerID)
	if err != nil {
		return err
	}
	products, err := sellerProductIDs(ctx, tx, stores)
	if err != nil {
		return err
	}
	if err := r.pruneCartsAndHide(ctx, tx, stores, products); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
