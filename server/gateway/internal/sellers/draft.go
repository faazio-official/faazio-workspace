package sellers

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// In-progress "Sell with us" drafts (migration 0163). The customer app autosaves the onboarding form
// on the device on every keystroke; this mirrors the identity part of that draft to the server so the
// superadmin console can see how many sellers started and stopped, and follow up by name + phone.
//
// Deliberately narrow: only owner name, contact phone and shop name leave the device. KYC numbers,
// documents, PAN/GSTIN, bank details, addresses and captured photos stay local until the merchant
// submits the real application (POST /sellers).

const (
	draftNameMax  = 160
	draftPhoneMax = 20
	draftStepMax  = 9
)

// Draft is one sellers.drafts row as the superadmin console reads it.
type Draft struct {
	UserID       string `json:"userId"`
	OwnerName    string `json:"ownerName"`
	ContactPhone string `json:"contactPhone"`
	ShopName     string `json:"shopName"`
	Step         int    `json:"step"`
	UpdatedAt    string `json:"updatedAt"`
}

type draftRequest struct {
	OwnerName    string `json:"ownerName"`
	ContactPhone string `json:"contactPhone"`
	ShopName     string `json:"shopName"`
	Step         int    `json:"step"`
}

func (h *Handler) saveDraft(w http.ResponseWriter, r *http.Request) {
	userID := auth.UserID(r.Context())
	if userID == "" {
		httpx.Fail(w, http.StatusUnauthorized, "unauthorized", "sign in to save this draft")
		return
	}
	var req draftRequest
	if err := httpx.Decode(r, &req); err != nil {
		return
	}
	owner := clampText(req.OwnerName, draftNameMax)
	phone := clampText(req.ContactPhone, draftPhoneMax)
	shop := clampText(req.ShopName, draftNameMax)
	if owner == "" && phone == "" && shop == "" {
		// Nothing worth a support row yet — the device draft still exists locally.
		httpx.JSON(w, http.StatusOK, map[string]bool{"saved": false})
		return
	}
	step := req.Step
	if step < 1 {
		step = 1
	}
	if step > draftStepMax {
		step = draftStepMax
	}
	if err := h.repo.SaveDraft(r.Context(), userID, owner, phone, shop, step); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "draft_unavailable", "draft unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]bool{"saved": true})
}

func (h *Handler) clearDraft(w http.ResponseWriter, r *http.Request) {
	userID := auth.UserID(r.Context())
	if userID == "" {
		httpx.Fail(w, http.StatusUnauthorized, "unauthorized", "sign in to clear this draft")
		return
	}
	if err := h.repo.DeleteDraft(r.Context(), userID); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "draft_unavailable", "draft unavailable")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) listDrafts(w http.ResponseWriter, r *http.Request) {
	items, err := h.repo.ListDrafts(r.Context(), 200)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "draft_unavailable", "drafts unavailable")
		return
	}
	// Bare array: the portal reads this as `SellerDraftRecord[]` (useSellerDrafts), unlike the
	// paginated `{items, nextCursor}` reads it uses for cursor lists.
	httpx.JSON(w, http.StatusOK, items)
}

// dismissDraft clears another account's draft from the superadmin console (a dead lead the applicant
// will not return to). Scoped to the superadmin group; never exposes the applicant's data back.
func (h *Handler) dismissDraft(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(chi.URLParam(r, "userId"))
	if userID == "" {
		httpx.Fail(w, http.StatusBadRequest, "invalid_request", "a draft account id is required")
		return
	}
	removed, err := h.repo.DeleteDraftForUser(r.Context(), userID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "draft_unavailable", "draft unavailable")
		return
	}
	if !removed {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no draft for that account")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// clampText trims and bounds a free-text draft field (single line, no control noise).
func clampText(v string, max int) string {
	v = strings.TrimSpace(v)
	v = strings.Join(strings.Fields(v), " ")
	if len(v) > max {
		v = v[:max]
	}
	return v
}

// SaveDraft upserts the caller's single in-progress draft row.
func (r *Repo) SaveDraft(ctx context.Context, userID, ownerName, contactPhone, shopName string, step int) error {
	if r.pool == nil {
		return fmt.Errorf("sellers: database not configured")
	}
	_, err := r.pool.Exec(ctx, `
		insert into sellers.drafts (user_id, owner_name, contact_phone, shop_name, step, updated_at)
		values ($1, $2, $3, $4, $5, now())
		on conflict (user_id) do update
		   set owner_name    = excluded.owner_name,
		       contact_phone = excluded.contact_phone,
		       shop_name     = excluded.shop_name,
		       step          = excluded.step,
		       updated_at    = now()`,
		userID, ownerName, contactPhone, shopName, step)
	return err
}

// DeleteDraft removes the caller's draft (successful submission or an emptied form).
func (r *Repo) DeleteDraft(ctx context.Context, userID string) error {
	if r.pool == nil {
		return fmt.Errorf("sellers: database not configured")
	}
	_, err := r.pool.Exec(ctx, `delete from sellers.drafts where user_id = $1`, userID)
	return err
}

// DeleteDraftForUser removes any account's draft. Superadmin dismiss of a dead lead: the applicant
// never signed back in, so nobody else can clear the row.
func (r *Repo) DeleteDraftForUser(ctx context.Context, userID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `delete from sellers.drafts where user_id = $1`, userID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// ListDrafts returns in-progress drafts, newest first (superadmin console). Drafts whose account has
// already submitted an application are excluded: the submit path clears the row, but a clear that
// failed (offline, transient) would otherwise leave a submitted applicant on the drop-off board
// forever. REJECTED applicants are kept — the form reopens for them, so their draft is live again.
func (r *Repo) ListDrafts(ctx context.Context, limit int) ([]Draft, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	if limit <= 0 || limit > 500 {
		limit = 200
	}
	rows, err := r.pool.Query(ctx, `
		select d.user_id, d.owner_name, d.contact_phone, d.shop_name, d.step, d.updated_at
		  from sellers.drafts d
		 where not exists (
		         select 1
		           from sellers.sellers s
		          where s.user_id = d.user_id
		            and s.status <> 'REJECTED'
		       )
		 order by d.updated_at desc
		 limit $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Draft{}
	for rows.Next() {
		var (
			d  Draft
			at time.Time
		)
		if err := rows.Scan(&d.UserID, &d.OwnerName, &d.ContactPhone, &d.ShopName, &d.Step, &at); err != nil {
			return nil, err
		}
		d.UpdatedAt = at.UTC().Format(time.RFC3339)
		out = append(out, d)
	}
	return out, rows.Err()
}
