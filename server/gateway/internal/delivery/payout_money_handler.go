package delivery

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/go-chi/chi/v5"
)

const codProofKeyPrefix = "cod-proof/"

func adminReadScope(ctx context.Context) string {
	switch auth.Role(ctx) {
	case auth.RoleSuperAdmin, auth.RoleSuperSubAdmin:
		return ""
	default:
		if d := strings.TrimSpace(auth.DistrictCode(ctx)); d != "" {
			return d
		}
		return "\x00"
	}
}

// filterCodEligible removes riders whose held cash, accepted in-flight cash, and this order's
// cash total would breach their effective cap. Prepaid orders never reach this filter.
func (h *Handler) filterCodEligible(ctx context.Context, candidates []RiderLocation, amountPaisa int64) ([]RiderLocation, error) {
	if amountPaisa <= 0 || len(candidates) == 0 {
		return candidates, nil
	}
	out := make([]RiderLocation, 0, len(candidates))
	for _, c := range candidates {
		held, pending, limit, err := h.repo.RiderCodExposure(ctx, c.Rider.RiderID)
		if err != nil {
			return nil, err
		}
		if codCapAllows(held, pending, amountPaisa, limit) {
			out = append(out, c)
		}
	}
	return out, nil
}

func (h *Handler) notifyRiderUser(ctx context.Context, riderID, kind, title, body string, data map[string]any) {
	if h.notifier == nil || riderID == "" {
		return
	}
	uid, err := h.repo.riderUserID(ctx, riderID)
	if err != nil || uid == "" {
		return
	}
	_ = h.notifier.Enqueue(ctx, uid, kind, title, body, data)
}

// notifyCodCap pushes one warning when held cash first crosses 80% and one when it reaches 100%.
func (h *Handler) notifyCodCap(ctx context.Context, riderID string) {
	level, held, limit, err := h.repo.ResolveCodCapNotification(ctx, riderID)
	if err != nil || level == 0 {
		return
	}
	kind, title, body := "COD_CAP_WARNING", "Cash limit nearly reached",
		"Deposit your collected COD cash to keep accepting cash orders."
	if level >= 100 {
		kind, title, body = "COD_CAP_REACHED", "Cash limit reached",
			"Cash-on-delivery orders are paused until you deposit your collected cash."
	}
	h.notifyRiderUser(ctx, riderID, kind, title, body, map[string]any{
		"heldPaisa": held, "limitPaisa": limit, "level": level,
	})
}

func (h *Handler) signCodProof(ctx context.Context, rows []CodDeposit) {
	if h.photoSigner == nil || !h.photoSigner.Enabled() {
		return
	}
	for i := range rows {
		key := rows[i].ProofMediaKey
		if key == "" || !strings.HasPrefix(key, codProofKeyPrefix) || strings.Contains(key, "..") {
			continue
		}
		if u, err := h.photoSigner.PresignGet(ctx, h.photoSigner.PrivateBucket(), key, 300*time.Second); err == nil {
			rows[i].ProofURL = u
		}
	}
}

// ---------------------------------------------------------------- rider endpoints

func (h *Handler) riderCodSummary(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	summary, err := h.repo.CodSummary(r.Context(), rider.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, summary)
}

func (h *Handler) riderCodDeposits(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	rows, err := h.repo.ListCodDeposits(r.Context(), rider.RiderID, 50)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.signCodProof(r.Context(), rows)
	httpx.JSON(w, http.StatusOK, map[string]any{"items": rows})
}

type codDepositRequest struct {
	AmountPaisa   int64  `json:"amountPaisa"`
	Method        string `json:"method"`
	UTRRef        string `json:"utrRef"`
	ProofMediaKey string `json:"proofMediaKey"`
	CashHeadID    string `json:"cashHeadId"`
}

func (h *Handler) riderSubmitCodDeposit(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	var req codDepositRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid deposit body")
		return
	}
	deposit, err := h.repo.SubmitCodDeposit(r.Context(), SubmitCodDepositInput{
		RiderID: rider.RiderID, Amount: req.AmountPaisa, Method: req.Method,
		UTRRef: req.UTRRef, ProofKey: req.ProofMediaKey, CashHead: req.CashHeadID,
	})
	if err != nil {
		if errors.Is(err, ErrDuplicateUTR) {
			httpx.Fail(w, http.StatusConflict, "duplicate_utr", "this UTR reference was already recorded")
			return
		}
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "COD_DEPOSIT_SUBMITTED", deposit.DepositID, nil, map[string]any{
		"riderId": rider.RiderID, "amountPaisa": deposit.AmountPaisa,
		"method": deposit.Method, "utrRef": deposit.UTRRef,
	})
	httpx.JSON(w, http.StatusCreated, deposit)
}

func (h *Handler) riderPayoutBatches(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	items, err := h.repo.ListPayoutBatches(r.Context(), "", rider.RiderID, 50)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

// ---------------------------------------------------------------- admin deposits

func (h *Handler) adminCodDeposits(w http.ResponseWriter, r *http.Request) {
	district := adminReadScope(r.Context())
	if q := strings.TrimSpace(r.URL.Query().Get("district")); district == "" && q != "" {
		district = q
	}
	rows, err := h.repo.AdminCodDeposits(r.Context(), district,
		r.URL.Query().Get("status"), httpx.LimitParam(r, 100, 200))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.signCodProof(r.Context(), rows)
	httpx.JSON(w, http.StatusOK, map[string]any{"items": rows})
}

func (h *Handler) adminReviewCodDeposit(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Note string `json:"note"`
	}
	if r.ContentLength > 0 {
		if err := httpx.Decode(r, &req); err != nil {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid review body")
			return
		}
	}
	approve := chi.URLParam(r, "action") == "approve"
	depositID := chi.URLParam(r, "depositId")
	actorID := auth.UserID(r.Context())
	deposit, err := h.repo.ReviewCodDeposit(r.Context(), depositID, approve, req.Note, actorID, adminReadScope(r.Context()))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "COD_DEPOSIT_"+deposit.Status, depositID, nil, map[string]any{
		"note": req.Note, "amountPaisa": deposit.AmountPaisa, "utrRef": deposit.UTRRef,
	})
	kind, title, body := "COD_DEPOSIT_REJECTED", "COD deposit rejected", "Your COD deposit was rejected. Check the note and resubmit."
	if approve {
		kind, title, body = "COD_DEPOSIT_APPROVED", "COD deposit approved", "Your COD cash handover was recorded. Cash limit updated."
	}
	h.notifyRiderUser(r.Context(), deposit.RiderID, kind, title, body, map[string]any{
		"depositId": deposit.DepositID, "amountPaisa": deposit.AmountPaisa, "status": deposit.Status,
	})
	httpx.JSON(w, http.StatusOK, deposit)
}

// ---------------------------------------------------------------- admin payout batches

func (h *Handler) adminPayoutBatches(w http.ResponseWriter, r *http.Request) {
	district := adminReadScope(r.Context())
	if q := strings.TrimSpace(r.URL.Query().Get("district")); district == "" && q != "" {
		district = q
	}
	items, err := h.repo.ListPayoutBatches(r.Context(), district,
		strings.TrimSpace(r.URL.Query().Get("rider")), httpx.LimitParam(r, 100, 200))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) adminCreatePayoutBatch(w http.ResponseWriter, r *http.Request) {
	var req struct {
		RiderID     string `json:"riderId"`
		PeriodStart string `json:"periodStart"`
		PeriodEnd   string `json:"periodEnd"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid payout batch body")
		return
	}
	if strings.TrimSpace(req.RiderID) == "" || strings.TrimSpace(req.PeriodStart) == "" || strings.TrimSpace(req.PeriodEnd) == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "riderId, periodStart and periodEnd are required")
		return
	}
	batch, err := h.repo.CreatePayoutBatch(r.Context(), req.RiderID, req.PeriodStart, req.PeriodEnd,
		auth.UserID(r.Context()), adminReadScope(r.Context()))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "PAYOUT_BATCH_CREATED", batch.BatchID, nil, map[string]any{
		"riderId": batch.RiderID, "periodStart": batch.PeriodStart, "periodEnd": batch.PeriodEnd,
		"grossEarningsPaisa": batch.GrossEarningsPaisa, "bonusPaisa": batch.BonusPaisa,
		"heldCodDeductedPaisa": batch.HeldCodDeductedPaisa, "netPayablePaisa": batch.NetPayablePaisa,
	})
	httpx.JSON(w, http.StatusCreated, batch)
}

func (h *Handler) adminMarkPayoutBatchPaid(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UTRRef string `json:"utrRef"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid mark-paid body")
		return
	}
	batchID := chi.URLParam(r, "batchId")
	batch, err := h.repo.MarkPayoutBatchPaid(r.Context(), batchID, req.UTRRef,
		auth.UserID(r.Context()), adminReadScope(r.Context()))
	if err != nil {
		if errors.Is(err, ErrDuplicateUTR) {
			httpx.Fail(w, http.StatusConflict, "duplicate_utr", "this UTR reference was already recorded")
			return
		}
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "PAYOUT_BATCH_PAID", batchID, nil, map[string]any{
		"riderId": batch.RiderID, "utrRef": batch.UTRRef, "netPayablePaisa": batch.NetPayablePaisa,
		"heldCodDeductedPaisa": batch.HeldCodDeductedPaisa,
	})
	h.notifyRiderUser(r.Context(), batch.RiderID, "PAYOUT_PAID", "Payout sent",
		"Your weekly payout has been marked paid.",
		map[string]any{"batchId": batch.BatchID, "netPayablePaisa": batch.NetPayablePaisa, "utrRef": batch.UTRRef})
	httpx.JSON(w, http.StatusOK, batch)
}

func (h *Handler) adminSetPayoutBatchStatus(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Status string `json:"status"`
		Note   string `json:"note"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid status body")
		return
	}
	batchID := chi.URLParam(r, "batchId")
	batch, err := h.repo.SetPayoutBatchStatus(r.Context(), batchID, req.Status, req.Note,
		auth.UserID(r.Context()), adminReadScope(r.Context()))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "PAYOUT_BATCH_"+batch.Status, batchID, nil, map[string]any{
		"riderId": batch.RiderID, "note": req.Note,
	})
	kind, title, body := "PAYOUT_ON_HOLD", "Payout on hold", "Your payout is on hold. Support will follow up."
	if batch.Status == "FAILED" {
		kind, title, body = "PAYOUT_FAILED", "Payout failed", "Your payout could not be completed. It will be retried."
	}
	h.notifyRiderUser(r.Context(), batch.RiderID, kind, title, body, map[string]any{
		"batchId": batch.BatchID, "status": batch.Status, "note": req.Note,
	})
	httpx.JSON(w, http.StatusOK, batch)
}
