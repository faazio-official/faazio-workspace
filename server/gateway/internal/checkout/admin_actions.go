package checkout

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// EscalateDistrictOrder opens (or refreshes) a DISTRICT_ESCALATION row on the Super Admin alert
// ledger. The order must exist inside the caller's verified district scope; foreign or missing
// orders are not found. Repeat escalations are idempotent on the open-alert unique index.
func (r *Repo) EscalateDistrictOrder(ctx context.Context, orderID, district, state, detail string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("checkout: database not configured")
	}
	district = strings.ToUpper(strings.TrimSpace(district))
	state = strings.ToUpper(strings.TrimSpace(state))
	if district == "" && state == "" {
		return false, nil
	}
	tag, err := r.pool.Exec(ctx, `
		insert into admins.order_alerts (alert_id, customer_order_id, kind, district, detail)
		select 'alert_' || replace(gen_random_uuid()::text, '-', ''), o.order_id, 'DISTRICT_ESCALATION', $2, $3
		  from checkout.orders o
		 where o.order_id = $1
		   and ($4 or ($5 <> '' and exists (
		          select 1 from directory.stores s
		           where s.seller_id = $5 and s.id = any(o.vendor_store_ids)))
		        or ($5 = '' and ($6 <> '' or $7 <> '') and exists (
		          select 1 from directory.stores s
		            join sellers.sellers sl on sl.seller_id = s.seller_id
		           where s.id = any(o.vendor_store_ids)
		             and (($6 <> '' and sl.district_code = $6)
		                  or ((sl.district_code is null or sl.district_code = '' or $6 = '')
		                      and sl.state_code = $7)))))
		on conflict (customer_order_id, kind) where resolved_at is null
		do update set last_seen = now(), detail = excluded.detail`,
		orderID, district, detail, false, "", district, state)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// ProductStoreID resolves a product to its seller store so a district pricing notice is sent to
// the real store, never to a client-supplied seller id.
func (r *Repo) ProductStoreID(ctx context.Context, productID string) (string, bool, error) {
	if r.pool == nil {
		return "", false, fmt.Errorf("checkout: database not configured")
	}
	var storeID string
	err := r.pool.QueryRow(ctx, `
		select coalesce(store_id, '') from catalog.products where id = $1 and deleted_at is null`, productID).Scan(&storeID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	if storeID == "" {
		return "", false, nil
	}
	return storeID, true, nil
}

func (h *Handler) escalateDistrictOrder(w http.ResponseWriter, r *http.Request) {
	orderID := chi.URLParam(r, "orderID")
	var body struct {
		Note string `json:"note"`
	}
	if r.Body != nil {
		if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
			return
		}
	}
	note := strings.TrimSpace(body.Note)
	if len(note) > 300 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "note is too long")
		return
	}
	detail := "Escalated by district admin " + auth.UserID(r.Context())
	if note != "" {
		detail += ": " + note
	}
	ok, err := h.repo.EscalateDistrictOrder(r.Context(), orderID, auth.DistrictCode(r.Context()), auth.StateCode(r.Context()), detail)
	if err != nil {
		httpx.FailServer(w, r, "orders_unavailable", "orders unavailable", err)
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "order not found in your district")
		return
	}
	h.log(r, "ORDER_ESCALATED", orderID)
	httpx.JSON(w, http.StatusOK, map[string]any{"escalated": true, "orderId": orderID})
}

func (h *Handler) contactPricingSeller(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ProductID string `json:"productId"`
		Message   string `json:"message"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	productID := strings.TrimSpace(body.ProductID)
	if productID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "productId is required")
		return
	}
	message := strings.TrimSpace(body.Message)
	if len(message) > 500 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "message is too long")
		return
	}
	if message == "" {
		message = "Your listed price is outside the expected band for this category. Please review the listing."
	}
	storeID, ok, err := h.repo.ProductStoreID(r.Context(), productID)
	if err != nil {
		httpx.FailServer(w, r, "pricing_unavailable", "pricing audit unavailable", err)
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "product not found")
		return
	}
	if h.notifier == nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "notifications_unavailable", "seller notifications are not configured")
		return
	}
	if err := h.notifier.EnqueueSeller(r.Context(), []string{storeID}, "SELLER_PRICING_NOTICE",
		"Pricing review notice", message, map[string]any{"productId": productID}); err != nil {
		slog.Warn("checkout: pricing notice notification failed", "product_id", productID, "store_id", storeID, "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "pricing_notice_failed", "could not send the pricing notice")
		return
	}
	if h.audit != nil {
		after, _ := json.Marshal(map[string]string{"productId": productID, "storeId": storeID, "message": message})
		if err := h.audit.Audit(r.Context(), contracts.AuditEntry{
			ActorID: auth.UserID(r.Context()), ActorRole: auth.Role(r.Context()),
			Action: "PRICING_AUDIT_CONTACT", Entity: "catalog.products", EntityID: productID, After: after,
		}); err != nil {
			slog.Warn("checkout: pricing notice audit failed", "product_id", productID, "err", err)
		}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"sent": true, "storeId": storeID})
}
