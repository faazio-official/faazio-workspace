// District payout accounts (0222): a District Admin submits the bank/UPI account their district's
// settlements should land in; Super Admin verifies or rejects it. Money movement itself stays outside
// this file — this is the account roster, not a payout run.
package districts

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

// ErrPayoutNotFound is returned when a payout account id matches nothing.
var ErrPayoutNotFound = errors.New("districts: payout account not found")

// PayoutAccount is one admins.district_payout_accounts row.
type PayoutAccount struct {
	AccountID       string `json:"accountId"`
	DistrictCode    string `json:"districtCode"`
	SubmittedBy     string `json:"submittedBy"`
	BeneficiaryName string `json:"beneficiaryName"`
	BankName        string `json:"bankName"`
	AccountNumber   string `json:"accountNumber"`
	IFSCCode        string `json:"ifscCode"`
	UPIID           string `json:"upiId"`
	Status          string `json:"status"`
	ReviewedBy      string `json:"reviewedBy,omitempty"`
	ReviewedAt      string `json:"reviewedAt,omitempty"`
	CreatedAt       string `json:"createdAt"`
}

type payoutBody struct {
	BeneficiaryName string `json:"beneficiaryName"`
	BankName        string `json:"bankName"`
	AccountNumber   string `json:"accountNumber"`
	IFSCCode        string `json:"ifscCode"`
	UPIID           string `json:"upiId"`
	Status          string `json:"status"`
}

// SubmitPayoutAccount records a district's account (always PENDING on submit).
func (r *Repo) SubmitPayoutAccount(ctx context.Context, districtCode, submittedBy string, b payoutBody) (PayoutAccount, error) {
	if r.pool == nil {
		return PayoutAccount{}, fmt.Errorf("districts: database not configured")
	}
	if strings.TrimSpace(b.BeneficiaryName) == "" || strings.TrimSpace(b.AccountNumber) == "" ||
		strings.TrimSpace(b.IFSCCode) == "" {
		return PayoutAccount{}, fmt.Errorf("beneficiary name, account number and IFSC are required")
	}
	var out PayoutAccount
	err := r.pool.QueryRow(ctx, `
		insert into admins.district_payout_accounts
		  (account_id, district_code, submitted_by, beneficiary_name, bank_name,
		   account_number, ifsc_code, upi_id, status)
		values ('dpa-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
		        $1, $2, $3, $4, $5, $6, coalesce(nullif($7, ''), ''), 'PENDING')
		returning account_id, district_code, submitted_by, beneficiary_name, bank_name, account_number,
		          ifsc_code, upi_id, status, coalesce(reviewed_by, ''), coalesce(reviewed_at::text, ''),
		          created_at::text`,
		districtCode, submittedBy, strings.TrimSpace(b.BeneficiaryName), strings.TrimSpace(b.BankName),
		strings.TrimSpace(b.AccountNumber), strings.ToUpper(strings.TrimSpace(b.IFSCCode)), b.UPIID).
		Scan(&out.AccountID, &out.DistrictCode, &out.SubmittedBy, &out.BeneficiaryName, &out.BankName,
			&out.AccountNumber, &out.IFSCCode, &out.UPIID, &out.Status, &out.ReviewedBy, &out.ReviewedAt,
			&out.CreatedAt)
	return out, err
}

// PayoutAccounts lists accounts for the Super Admin queue; status "" means all.
func (r *Repo) PayoutAccounts(ctx context.Context, status string, limit int) ([]PayoutAccount, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("districts: database not configured")
	}
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	rows, err := r.pool.Query(ctx, `
		select account_id, district_code, submitted_by, beneficiary_name, bank_name, account_number,
		       ifsc_code, upi_id, status, coalesce(reviewed_by, ''), coalesce(reviewed_at::text, ''),
		       created_at::text
		  from admins.district_payout_accounts
		 where ($1 = '' or status = $1)
		 order by created_at desc limit $2`, status, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PayoutAccount{}
	for rows.Next() {
		var a PayoutAccount
		if err := rows.Scan(&a.AccountID, &a.DistrictCode, &a.SubmittedBy, &a.BeneficiaryName,
			&a.BankName, &a.AccountNumber, &a.IFSCCode, &a.UPIID, &a.Status,
			&a.ReviewedBy, &a.ReviewedAt, &a.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// ReviewPayoutAccount flips PENDING → VERIFIED/REJECTED once; re-reviewing an already-reviewed row is
// a no-op that reports not-found, so a double click cannot silently overwrite a decision.
func (r *Repo) ReviewPayoutAccount(ctx context.Context, accountID, reviewerID, status string) (PayoutAccount, error) {
	if r.pool == nil {
		return PayoutAccount{}, fmt.Errorf("districts: database not configured")
	}
	status = strings.ToUpper(strings.TrimSpace(status))
	if status != "VERIFIED" && status != "REJECTED" {
		return PayoutAccount{}, fmt.Errorf("status must be VERIFIED or REJECTED")
	}
	var out PayoutAccount
	err := r.pool.QueryRow(ctx, `
		update admins.district_payout_accounts
		   set status = $2, reviewed_by = $3, reviewed_at = now()
		 where account_id = $1 and status = 'PENDING'
		returning account_id, district_code, submitted_by, beneficiary_name, bank_name, account_number,
		          ifsc_code, upi_id, status, coalesce(reviewed_by, ''), coalesce(reviewed_at::text, ''),
		          created_at::text`, accountID, status, reviewerID).
		Scan(&out.AccountID, &out.DistrictCode, &out.SubmittedBy, &out.BeneficiaryName, &out.BankName,
			&out.AccountNumber, &out.IFSCCode, &out.UPIID, &out.Status, &out.ReviewedBy, &out.ReviewedAt,
			&out.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return PayoutAccount{}, ErrPayoutNotFound
	}
	if err != nil {
		return PayoutAccount{}, err
	}
	return out, nil
}

// ---- handlers ----

// submitPayoutAccount serves POST /district/payout-accounts (DISTRICT_ADMIN, own district only).
func (h *Handler) submitPayoutAccount(w http.ResponseWriter, r *http.Request) {
	district := auth.DistrictCode(r.Context())
	if district == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no district scope on this account")
		return
	}
	var b payoutBody
	if err := httpx.Decode(r, &b); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	out, err := h.repo.SubmitPayoutAccount(r.Context(), district, auth.UserID(r.Context()), b)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	httpx.JSON(w, http.StatusCreated, out)
}

// listPayoutAccounts serves GET /admin/district-payout-accounts (SUPER_ADMIN).
func (h *Handler) listPayoutAccounts(w http.ResponseWriter, r *http.Request) {
	items, err := h.repo.PayoutAccounts(r.Context(),
		strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("status"))), 100)
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "districts_unavailable", "districts unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

// reviewPayoutAccount serves PATCH /admin/district-payout-accounts/{id}.
func (h *Handler) reviewPayoutAccount(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Status string `json:"status"`
	}
	if err := httpx.Decode(r, &b); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	out, err := h.repo.ReviewPayoutAccount(r.Context(), chi.URLParam(r, "id"), auth.UserID(r.Context()), b.Status)
	if errors.Is(err, ErrPayoutNotFound) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no pending account with that id")
		return
	}
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}
