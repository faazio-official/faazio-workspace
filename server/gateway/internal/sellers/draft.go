package sellers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// In-progress "Sell with us" drafts (migrations 0163, 0184). The customer app autosaves the
// onboarding form on the device on every change; this mirrors the same form to the server so the
// superadmin console can follow up on a half-filled application — who they are, what they typed,
// which step they stopped at, and which attachments they already captured.
//
// What crosses the wire is the applicant's own answers (identity, shop, category, licence, payout)
// plus an attachment *status* per captured slot. Draft image/PDF bytes never leave the device: they
// are uploaded only when the merchant submits the real application (POST /sellers).

const (
	draftNameMax    = 160
	draftPhoneMax   = 20
	draftEmailMax   = 160
	draftTextMax    = 240
	// draftAddressMax bounds a street address. It is counted in runes (see clampText), so a Tamil,
	// Kannada, Hindi or Malayalam address gets the same room as an English one.
	draftAddressMax = 600
	draftAccountMax = 34
	draftCodeMax    = 32
	draftStepMax    = 9
)

// DraftPhotos records whether the applicant captured each attachment, never the bytes.
// "captured" or "missing" — anything else is treated as missing.
type DraftPhotos struct {
	Shop     string `json:"shop,omitempty"`
	Licence  string `json:"licence,omitempty"`
	Passbook string `json:"passbook,omitempty"`
}

// DraftDetails is the whole "Sell with us" form as the applicant typed it: every question on both
// steps plus attachment status. The superadmin console renders it in the same section layout the
// applicant sees, so support can read an application back to them instead of guessing.
type DraftDetails struct {
	OwnerName            string      `json:"ownerName,omitempty"`
	OwnerPhone           string      `json:"ownerPhone,omitempty"`
	OwnerPhoneCountry    string      `json:"ownerPhoneCountry,omitempty"`
	ContactEmail         string      `json:"contactEmail,omitempty"`
	PAN                  string      `json:"pan,omitempty"`
	GSTIN                string      `json:"gstin,omitempty"`
	BusinessAddress      string      `json:"businessAddress,omitempty"`
	ShopName             string      `json:"shopName,omitempty"`
	ShopPhone            string      `json:"shopPhone,omitempty"`
	ShopPhoneSameAsOwner bool        `json:"shopPhoneSameAsOwner,omitempty"`
	ShopAddress          string      `json:"shopAddress,omitempty"`
	Category             string      `json:"category,omitempty"`
	CategoryID           string      `json:"categoryId,omitempty"`
	CategoryLabel        string      `json:"categoryLabel,omitempty"`
	CategoryPath         string      `json:"categoryPath,omitempty"`
	StateCode            string      `json:"stateCode,omitempty"`
	DistrictCode         string      `json:"districtCode,omitempty"`
	PinAddress           string      `json:"pinAddress,omitempty"`
	Latitude             float64     `json:"latitude,omitempty"`
	Longitude            float64     `json:"longitude,omitempty"`
	Pinned               bool        `json:"pinned,omitempty"`
	LicenceLabel         string      `json:"licenceLabel,omitempty"`
	LicenceNumber        string      `json:"licenceNumber,omitempty"`
	PlatformFee          string      `json:"platformFee,omitempty"`
	TierCode             string      `json:"tierCode,omitempty"`
	BankBeneficiary      string      `json:"bankBeneficiary,omitempty"`
	BankName             string      `json:"bankName,omitempty"`
	BankAccount          string      `json:"bankAccount,omitempty"`
	BankIFSC             string      `json:"bankIfsc,omitempty"`
	// 0211: the taxonomy leaves the merchant picked under their category (with their display
	// labels, so support reads the same names they saw) and the Food shop's diet.
	SubCategoryIDs    []string `json:"subCategoryIds,omitempty"`
	SubCategoryLabels []string `json:"subCategoryLabels,omitempty"`
	// 0229: the restaurant types a FOOD shop picked (with their display labels, like the leaves), so
	// support reads the same names the merchant saw. Empty for a Mart/Pharma draft, whose CategoryID
	// stays the whole binding.
	CategoryIDs    []string `json:"categoryIds,omitempty"`
	CategoryLabels []string `json:"categoryLabels,omitempty"`
	DietaryMode    string   `json:"dietaryMode,omitempty"`
	Photos         DraftPhotos `json:"photos"`
}

// anyTyped reports whether the applicant has answered anything at all. A draft with no identity
// fields but a typed email or a captured shop photo is still worth a support row.
func (d DraftDetails) anyTyped() bool {
	for _, v := range []string{
		d.OwnerName, d.OwnerPhone, d.ContactEmail, d.PAN, d.GSTIN, d.BusinessAddress,
		d.ShopName, d.ShopPhone, d.ShopAddress, d.Category, d.CategoryPath, d.PinAddress,
		d.LicenceNumber, d.TierCode, d.BankBeneficiary, d.BankName, d.BankAccount, d.BankIFSC,
		d.Photos.Shop, d.Photos.Licence, d.Photos.Passbook, d.DietaryMode,
		// A draft the applicant stopped at right after picking their vertical, category or map pin
		// is still a lead worth keeping (the locator fields alone are a real selection).
		d.CategoryID, d.CategoryLabel, d.StateCode, d.DistrictCode,
		d.LicenceLabel, d.PlatformFee,
	} {
		if v != "" {
			return true
		}
	}
	return len(d.SubCategoryIDs) > 0 || len(d.SubCategoryLabels) > 0 ||
		len(d.CategoryIDs) > 0 || len(d.CategoryLabels) > 0 || d.Pinned
}

// sanitized trims and bounds every mirrored field. The client is our own app, but a draft row is
// readable by the console, so nothing unbounded or multi-line is stored.
func (d DraftDetails) sanitized() DraftDetails {
	out := DraftDetails{
		OwnerName:            clampText(d.OwnerName, draftNameMax),
		OwnerPhone:           clampText(d.OwnerPhone, draftPhoneMax),
		OwnerPhoneCountry:    clampText(d.OwnerPhoneCountry, 6),
		ContactEmail:         clampText(d.ContactEmail, draftEmailMax),
		PAN:                  clampCode(d.PAN, 10),
		GSTIN:                clampCode(d.GSTIN, 15),
		BusinessAddress:      clampAddress(d.BusinessAddress, draftAddressMax),
		ShopName:             clampText(d.ShopName, draftNameMax),
		ShopPhone:            clampText(d.ShopPhone, draftPhoneMax),
		ShopPhoneSameAsOwner: d.ShopPhoneSameAsOwner,
		ShopAddress:          clampAddress(d.ShopAddress, draftAddressMax),
		Category:             clampCode(d.Category, draftCodeMax),
		CategoryID:           clampCode(d.CategoryID, draftCodeMax),
		CategoryLabel:        clampText(d.CategoryLabel, draftCodeMax),
		CategoryPath:         clampText(d.CategoryPath, draftTextMax),
		StateCode:            clampCode(d.StateCode, draftCodeMax),
		DistrictCode:         clampCode(d.DistrictCode, draftCodeMax),
		PinAddress:           clampAddress(d.PinAddress, draftAddressMax),
		LicenceLabel:         clampText(d.LicenceLabel, draftCodeMax),
		LicenceNumber:        clampCode(d.LicenceNumber, 40),
		PlatformFee:          clampCode(d.PlatformFee, 10),
		TierCode:             clampCode(d.TierCode, draftCodeMax),
		BankBeneficiary:      clampText(d.BankBeneficiary, draftNameMax),
		BankName:             clampText(d.BankName, draftNameMax),
		BankAccount:          clampCode(d.BankAccount, draftAccountMax),
		BankIFSC:             clampCode(d.BankIFSC, 11),
		// 0211: the leaf ids and their labels are capped like every other code/detail field, the
		// two lists stay parallel, and the diet collapses to the three stored values.
		SubCategoryIDs:    clampCodeList(d.SubCategoryIDs, draftCodeMax),
		SubCategoryLabels: clampTextList(d.SubCategoryLabels, draftCodeMax),
		// 0229: the restaurant-type ids and labels are capped the same way and stay parallel, so a
		// Food draft keeps every pick the merchant made (or stopped at) visible to support.
		CategoryIDs:    clampCodeList(d.CategoryIDs, draftCodeMax),
		CategoryLabels: clampTextList(d.CategoryLabels, draftCodeMax),
		DietaryMode:       draftDietaryMode(d.DietaryMode),
		Photos: DraftPhotos{
			Shop:     attachmentStatus(d.Photos.Shop),
			Licence:  attachmentStatus(d.Photos.Licence),
			Passbook: attachmentStatus(d.Photos.Passbook),
		},
	}
	if d.Pinned && d.Latitude >= -90 && d.Latitude <= 90 && d.Longitude >= -180 && d.Longitude <= 180 &&
		(d.Latitude != 0 || d.Longitude != 0) {
		out.Pinned = true
		out.Latitude = d.Latitude
		out.Longitude = d.Longitude
	}
	return out
}

// attachmentStatus keeps the two values the console renders and drops anything else.
func attachmentStatus(v string) string {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "captured":
		return "captured"
	case "missing":
		return "missing"
	}
	return ""
}

// clampCode trims and upper-cases a code-ish draft field (PAN, IFSC, category code), no inner spaces.
func clampCode(v string, max int) string {
	v = strings.ToUpper(strings.Join(strings.Fields(v), ""))
	return clampRunes(v, max)
}

// maxDraftSubCategories caps the leaf set one draft mirrors (0211).
const maxDraftSubCategories = 50

// clampCodeList bounds and de-duplicates a list of code ids (the leaves or the restaurant types the
// shop picked — both sets are capped by the same limit).
func clampCodeList(ids []string, max int) []string {
	if len(ids) == 0 {
		return nil
	}
	out := make([]string, 0, len(ids))
	seen := make(map[string]bool, len(ids))
	for _, raw := range ids {
		id := clampCode(raw, max)
		if id == "" || seen[id] || len(out) >= maxDraftSubCategories {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// clampTextList bounds a list of display labels (the leaves' names, as the merchant saw them).
func clampTextList(labels []string, max int) []string {
	if len(labels) == 0 {
		return nil
	}
	out := make([]string, 0, len(labels))
	for _, raw := range labels {
		label := clampText(raw, max)
		if label == "" || len(out) >= maxDraftSubCategories {
			continue
		}
		out = append(out, label)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// draftDietaryMode keeps only the three stored diets; anything else is treated as unset.
func draftDietaryMode(v string) string {
	switch strings.ToUpper(strings.TrimSpace(v)) {
	case "VEG":
		return "VEG"
	case "NON_VEG":
		return "NON_VEG"
	case "BOTH":
		return "BOTH"
	}
	return ""
}

// Draft is one sellers.drafts row as the superadmin console reads it.
type Draft struct {
	UserID       string       `json:"userId"`
	OwnerName    string       `json:"ownerName"`
	ContactPhone string       `json:"contactPhone"`
	ShopName     string       `json:"shopName"`
	Step         int          `json:"step"`
	Details      DraftDetails `json:"details"`
	UpdatedAt    string       `json:"updatedAt"`
}

type draftRequest struct {
	OwnerName    string       `json:"ownerName"`
	ContactPhone string       `json:"contactPhone"`
	ShopName     string       `json:"shopName"`
	Step         int          `json:"step"`
	Details      DraftDetails `json:"details"`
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
	details := req.Details.sanitized()
	// The identity columns mirror the form's own fields when the app does not repeat them.
	owner := clampText(req.OwnerName, draftNameMax)
	if owner == "" {
		owner = details.OwnerName
	}
	phone := clampText(req.ContactPhone, draftPhoneMax)
	if phone == "" {
		phone = details.OwnerPhone
	}
	shop := clampText(req.ShopName, draftNameMax)
	if shop == "" {
		shop = details.ShopName
	}
	if owner == "" && phone == "" && shop == "" && !details.anyTyped() {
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
	if err := h.repo.SaveDraft(r.Context(), userID, owner, phone, shop, step, details); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "draft_unavailable", "draft unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]bool{"saved": true})
}

// getDraft returns the caller's own in-progress draft so the mobile app can restore server-persisted
// progress on another device (or after a reinstall) instead of starting over from an empty form. 204
// means the account has no draft — the device copy, if any, is the only one.
func (h *Handler) getDraft(w http.ResponseWriter, r *http.Request) {
	userID := auth.UserID(r.Context())
	if userID == "" {
		httpx.Fail(w, http.StatusUnauthorized, "unauthorized", "sign in to read this draft")
		return
	}
	draft, found, err := h.repo.GetDraft(r.Context(), userID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "draft_unavailable", "draft unavailable")
		return
	}
	if !found {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	httpx.JSON(w, http.StatusOK, draft)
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
	// The superadmin console polls this list while it is open, and the row carries the applicant's
	// typed answers, so it is cached for half a minute under one fixed key and purged by every draft
	// save/clear/dismiss — a lead that just started typing is on the next read, not a TTL later.
	httpx.ServeCachedJSONCode(w, r, h.cache, cache.SellerDrafts(), cache.TTLSellerDrafts,
		"draft_unavailable", "drafts unavailable",
		func(ctx context.Context) (any, error) {
			items, err := h.repo.ListDrafts(ctx, 200)
			if err != nil {
				return nil, err
			}
			if items == nil {
				items = []Draft{}
			}
			return items, nil
		})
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
//
// The bound is counted in RUNES, never bytes: slicing a UTF-8 string by byte index splits a
// multi-byte character in half, so a Tamil/Kannada/Hindi/Malayalam name or shop came back with a
// replacement glyph wherever the cut landed.
func clampText(v string, max int) string {
	v = strings.TrimSpace(v)
	v = strings.Join(strings.Fields(v), " ")
	return clampRunes(v, max)
}

// clampAddress bounds a street address, keeping the newlines the applicant typed between lines and
// clamping the rune count only after collapsing runs of spaces and blank lines.
func clampAddress(v string, max int) string {
	lines := strings.Split(strings.ReplaceAll(v, "\r\n", "\n"), "\n")
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		line = strings.Join(strings.Fields(line), " ")
		if line != "" || len(out) > 0 && out[len(out)-1] != "" {
			out = append(out, line)
		}
	}
	for len(out) > 0 && out[len(out)-1] == "" {
		out = out[:len(out)-1]
	}
	return clampRunes(strings.Join(out, "\n"), max)
}

// clampRunes cuts s on a rune boundary so a multi-byte script is never split mid-character.
func clampRunes(s string, max int) string {
	if max <= 0 {
		return ""
	}
	r := []rune(s)
	if len(r) > max {
		return strings.TrimSpace(string(r[:max]))
	}
	return s
}

// SaveDraft upserts the caller's single in-progress draft row with the full form snapshot.
func (r *Repo) SaveDraft(ctx context.Context, userID, ownerName, contactPhone, shopName string, step int, details DraftDetails) error {
	if r.pool == nil {
		return fmt.Errorf("sellers: database not configured")
	}
	blob, err := json.Marshal(details)
	if err != nil {
		return err
	}
	_, err = r.pool.Exec(ctx, `
		insert into sellers.drafts (user_id, owner_name, contact_phone, shop_name, step, details, updated_at)
		values ($1, $2, $3, $4, $5, $6::jsonb, now())
		on conflict (user_id) do update
		   set owner_name    = excluded.owner_name,
		       contact_phone = excluded.contact_phone,
		       shop_name     = excluded.shop_name,
		       step          = excluded.step,
		       details       = excluded.details,
		       updated_at    = now()`,
		userID, ownerName, contactPhone, shopName, step, blob)
	return err
}

// GetDraft returns the caller's one in-progress draft. found=false is the normal "no draft yet"
// answer (never an error), so the client can restore across devices and reinstalls without treating a
// missing row as a failure.
func (r *Repo) GetDraft(ctx context.Context, userID string) (Draft, bool, error) {
	if r.pool == nil {
		return Draft{}, false, fmt.Errorf("sellers: database not configured")
	}
	var (
		d   Draft
		raw []byte
		at  time.Time
	)
	err := r.pool.QueryRow(ctx, `
		select user_id, owner_name, contact_phone, shop_name, step, details, updated_at
		  from sellers.drafts
		 where user_id = $1`, userID).
		Scan(&d.UserID, &d.OwnerName, &d.ContactPhone, &d.ShopName, &d.Step, &raw, &at)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Draft{}, false, nil
		}
		return Draft{}, false, err
	}
	if len(raw) > 0 {
		if uerr := json.Unmarshal(raw, &d.Details); uerr != nil {
			// Same rule as the board: a row from an older build must not fail the read.
			d.Details = DraftDetails{}
		}
	}
	d.UpdatedAt = at.UTC().Format(time.RFC3339)
	return d, true, nil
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
		select d.user_id, d.owner_name, d.contact_phone, d.shop_name, d.step, d.details, d.updated_at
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
			d   Draft
			raw []byte
			at  time.Time
		)
		if err := rows.Scan(&d.UserID, &d.OwnerName, &d.ContactPhone, &d.ShopName, &d.Step, &raw, &at); err != nil {
			return nil, err
		}
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &d.Details); err != nil {
				// A row written by an older build (or hand-edited) must not fail the whole board.
				d.Details = DraftDetails{}
			}
		}
		d.UpdatedAt = at.UTC().Format(time.RFC3339)
		out = append(out, d)
	}
	return out, rows.Err()
}
