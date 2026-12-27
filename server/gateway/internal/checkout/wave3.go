package checkout

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// Wave 3 ordering/compliance/stock errors.
var (
	ErrMixedVerticals    = errors.New("cannot mix order verticals in one checkout")
	ErrRxRequired        = errors.New("prescription required for this item")
	ErrRxOnlineOnly      = errors.New("prescription orders require online payment")
	ErrMinOrderValue     = errors.New("order is below the minimum order value")
	ErrItemQtyLimit      = errors.New("item quantity is outside the allowed limits")
	ErrOrderAlreadyPacked = errors.New("order has already been packed")
	ErrOrderItemNotFound = errors.New("order item not found")
	ErrItemAlreadyOOS    = errors.New("order item is already marked out of stock")
)

// VerticalMixError carries the conflicting verticals for a 409 payload.
type VerticalMixError struct {
	Apps []string
}

func (e *VerticalMixError) Error() string {
	return "cannot mix " + strings.Join(e.Apps, ", ") + " items in one cart"
}

func (e *VerticalMixError) Unwrap() error { return ErrMixedVerticals }

// RxRequiredError names the scheduled item that needs the prescription flow.
type RxRequiredError struct {
	ProductID string
	Name      string
	Schedule  string
}

func (e *RxRequiredError) Error() string {
	return "item " + e.Name + " (" + e.Schedule + ") requires a prescription"
}

func (e *RxRequiredError) Unwrap() error { return ErrRxRequired }

// MinOrderValueError carries the configured floor and the actual subtotal.
type MinOrderValueError struct {
	RequiredPaisa int64
	ActualPaisa   int64
}

func (e *MinOrderValueError) Error() string {
	return "order is below the minimum order value"
}

func (e *MinOrderValueError) Unwrap() error { return ErrMinOrderValue }

// ItemQtyLimitError names the SKU bound that the line violated.
type ItemQtyLimitError struct {
	ProductID string
	Qty       int64
	MinQty    int64
	MaxQty    int64
}

func (e *ItemQtyLimitError) Error() string {
	return "item quantity is outside the allowed limits"
}

func (e *ItemQtyLimitError) Unwrap() error { return ErrItemQtyLimit }

// CheckVerticalMix blocks carts that combine Food, Mart and Pharma items in one checkout. Multiple
// stores inside the same vertical remain valid (they become separate seller splits).
func CheckVerticalMix(snapshots map[string]ProductSnapshot, productIDs []string) error {
	seen := map[string]bool{}
	var apps []string
	for _, id := range productIDs {
		snap, ok := snapshots[id]
		if !ok {
			continue
		}
		app := strings.ToUpper(strings.TrimSpace(snap.App))
		if app == "" || seen[app] {
			continue
		}
		seen[app] = true
		apps = append(apps, app)
	}
	if len(apps) > 1 {
		return &VerticalMixError{Apps: apps}
	}
	return nil
}

// CheckDrugSchedules blocks Schedule H/H1/X products from the standard (non-Rx) checkout flow.
func CheckDrugSchedules(snapshots map[string]ProductSnapshot, productIDs []string) error {
	for _, id := range productIDs {
		snap, ok := snapshots[id]
		if !ok {
			continue
		}
		switch strings.ToUpper(strings.TrimSpace(snap.DrugSchedule)) {
		case "H", "H1", "X":
			return &RxRequiredError{ProductID: id, Name: snap.Name, Schedule: strings.ToUpper(snap.DrugSchedule)}
		}
	}
	return nil
}

// CheckItemQty enforces nullable per-SKU min_qty/max_qty limits.
func CheckItemQty(productID string, qty, minQty, maxQty int64) error {
	if minQty > 0 && qty < minQty {
		return &ItemQtyLimitError{ProductID: productID, Qty: qty, MinQty: minQty, MaxQty: maxQty}
	}
	if maxQty > 0 && qty > maxQty {
		return &ItemQtyLimitError{ProductID: productID, Qty: qty, MinQty: minQty, MaxQty: maxQty}
	}
	return nil
}

// CheckMinOrderValue enforces the configured (global or zone) minimum order value in paisa.
func CheckMinOrderValue(subtotalPaisa, minPaisa int64) error {
	if minPaisa > 0 && subtotalPaisa < minPaisa {
		return &MinOrderValueError{RequiredPaisa: minPaisa, ActualPaisa: subtotalPaisa}
	}
	return nil
}

// proportionalShare returns removed's share of a total, rounded to the nearest paisa, clamped to
// [0, total]. Used to recompute split/order tax when a line is removed as out of stock.
func proportionalShare(total, removed, whole int64) int64 {
	if total <= 0 || removed <= 0 || whole <= 0 {
		return 0
	}
	share := (total*removed + whole/2) / whole
	if share > total {
		share = total
	}
	if share < 0 {
		share = 0
	}
	return share
}

// OOSRecompute is the server-side total recalculation for an out-of-stock line. It never touches
// captured payments: it only lowers payable/collectible totals.
type OOSRecompute struct {
	RemovedPaisa        int64
	SplitSubtotalPaisa  int64
	SplitProductTax     int64
	SplitPayoutPaisa    int64
	OrderTaxablePaisa   int64
	OrderProductTax     int64
	OrderTotalPaisa     int64
}

func computeOOSRecompute(splitSubtotal, splitTax, splitPayout, orderTaxable, orderTax, orderTotal, lineGross int64) OOSRecompute {
	splitTaxShare := proportionalShare(splitTax, lineGross, splitSubtotal)
	orderTaxShare := proportionalShare(orderTax, lineGross, orderTaxable)
	r := OOSRecompute{
		RemovedPaisa:       lineGross + orderTaxShare,
		SplitSubtotalPaisa: clampNonNeg(splitSubtotal - lineGross),
		SplitProductTax:    clampNonNeg(splitTax - splitTaxShare),
		SplitPayoutPaisa:   clampNonNeg(splitPayout - lineGross - splitTaxShare),
		OrderTaxablePaisa:  clampNonNeg(orderTaxable - lineGross),
		OrderProductTax:    clampNonNeg(orderTax - orderTaxShare),
		OrderTotalPaisa:    clampNonNeg(orderTotal - lineGross - orderTaxShare),
	}
	return r
}

func clampNonNeg(v int64) int64 {
	if v < 0 {
		return 0
	}
	return v
}

// OOSResult is the outcome of marking one seller order line out of stock.
type OOSResult struct {
	AuditID         string
	OrderID         string
	UserID          string
	OrderNumber     string
	SplitID         string
	StoreID         string
	ProductID       string
	Name            string
	Qty             int64
	RemovedPaisa    int64
	PreviousTotal   int64
	NewTotal        int64
	CatalogToggled  bool
}

// sellerOrderItemOOS lets the owning seller mark a line item out of stock on a NEW/ACCEPTED order.
// It recomputes the split/order payable total on the server, records an immutable audit row and
// emits an ORDER_ITEM_OOS notification to the customer. Captured PAID payment rows are untouched.
func (h *Handler) sellerOrderItemOOS(w http.ResponseWriter, r *http.Request) {
	orderID := chi.URLParam(r, "orderID")
	itemID := chi.URLParam(r, "itemID")
	scope := sellerScope(r)
	var body struct {
		ToggleCatalog *bool `json:"toggleCatalog"`
	}
	_ = httpx.Decode(r, &body)
	toggleCatalog := true
	if body.ToggleCatalog != nil {
		toggleCatalog = *body.ToggleCatalog
	}
	order, ok, err := h.repo.SellerOrderByID(r.Context(), orderID, scope)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
		return
	}
	if st := portalStatus(order.Status); st != "NEW" && st != "ACCEPTED" {
		httpx.Fail(w, http.StatusConflict, "order_already_packed", "items can only be marked out of stock before packing")
		return
	}
	res, err := h.repo.ApplyOrderItemOOS(r.Context(), orderID, itemID, auth.UserID(r.Context()), scope, toggleCatalog)
	switch {
	case errors.Is(err, ErrOrderAlreadyPacked):
		httpx.Fail(w, http.StatusConflict, "order_already_packed", "items can only be marked out of stock before packing")
		return
	case errors.Is(err, ErrItemAlreadyOOS):
		httpx.Fail(w, http.StatusConflict, "item_already_oos", "item is already marked out of stock")
		return
	case errors.Is(err, ErrOrderItemNotFound):
		httpx.Fail(w, http.StatusNotFound, "not_found", "order item not found")
		return
	case err != nil:
		httpx.Fail(w, http.StatusInternalServerError, "order_update_failed", "could not update the order")
		return
	}
	if h.cache != nil {
		keys := []string{}
		if res.StoreID != "" {
			keys = append(keys, cache.Store(res.StoreID), cache.StoreProducts(res.StoreID), cache.Menu(res.StoreID))
		}
		if len(keys) > 0 {
			h.cache.Del(r.Context(), keys...)
		}
	}
	if h.notifier != nil && res.UserID != "" {
		_ = h.notifier.Enqueue(r.Context(), res.UserID, "ORDER_ITEM_OOS",
			"An item is out of stock",
			res.Name+" is no longer available. Your order total has been updated.",
			map[string]any{
				"orderId":      res.OrderID,
				"splitId":      res.SplitID,
				"lineId":       itemID,
				"productId":    res.ProductID,
				"removedPaisa": res.RemovedPaisa,
				"newTotalPaisa": res.NewTotal,
			})
	}
	h.purgeOrderBoards(r.Context(), res.UserID)
	updated, ok, err := h.repo.OrderByID(r.Context(), orderID)
	if err != nil || !ok {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	updated.Status = portalStatus(updated.Status)
	h.log(r, "ORDER_ITEM_OOS", orderID)
	httpx.JSON(w, http.StatusOK, updated)
}

// renderInvoicePDFs renders and uploads the private R2 PDF for every invoice of an order that does
// not yet have one. Rendering is best-effort: a failure marks pdf_status=FAILED (retried later by
// the invoice download path) and never rolls back the completed order.
func (h *Handler) renderInvoicePDFs(ctx context.Context, orderID string) {
	if h.signer == nil || !h.signer.Enabled() {
		return
	}
	invs, err := h.repo.PendingInvoicesForOrder(ctx, orderID)
	if err != nil || len(invs) == 0 {
		return
	}
	for _, inv := range invs {
		if inv.PDFKey != "" {
			continue
		}
		key := "tax-invoices/" + inv.OrderID + "/" + inv.InvoiceID + ".pdf"
		if err := h.signer.PutObject(ctx, h.signer.PrivateBucket(), key, "application/pdf", RenderInvoicePDF(inv)); err != nil {
			_ = h.repo.RecordInvoicePDFResult(ctx, inv.InvoiceID, "", false, err.Error())
			continue
		}
		if err := h.repo.RecordInvoicePDFResult(ctx, inv.InvoiceID, key, true, ""); err != nil {
			// The object exists but the row could not point at it; leave for the retry job.
		}
	}
}

// RetryPendingInvoicePDFs is the retry job entry point for invoices whose PDF rendering failed.
func (h *Handler) RetryPendingInvoicePDFs(ctx context.Context) {
	orders, err := h.repo.OrdersWithPendingInvoicePDFs(ctx, 25)
	if err != nil {
		return
	}
	for _, orderID := range orders {
		h.renderInvoicePDFs(ctx, orderID)
	}
}
