package delivery

import (
	"net/http"

	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// riderIncentiveProgress handles GET /delivery/incentives/progress: the rider's active
// zone-scoped incentive rules with live IST-window progress and accrued totals.
func (h *Handler) riderIncentiveProgress(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	status, err := h.repo.RiderIncentiveStatus(r.Context(), rider.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, status)
}
