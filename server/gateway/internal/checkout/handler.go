package checkout

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/faazio/server/gateway/internal/platform/r2"
	"github.com/faazio/server/gateway/internal/platform/razorpaypay"
	"github.com/faazio/server/gateway/internal/platform/taxmath"
	"github.com/go-chi/chi/v5"
)

// BlobDeleter removes private prescription objects from the active storage backend.
type BlobDeleter interface {
	DeleteObject(ctx context.Context, key string) error
}

// alertKindStaleAutoDispatch is the admins.order_alerts kind written when auto-dispatch errors.
const alertKindStaleAutoDispatch = "STALE_AUTO_DISPATCH"

// AutoDispatchAlertWriter records/resolves the STALE_AUTO_DISPATCH alert when background
// auto-dispatch fails or recovers. Implemented by alerts.Repo; nil disables alerting.
// StockReserver manages the FEFO reservation lifecycle written at order placement.
type StockReserver interface {
	// CommitStockForOrder marks RESERVED reservations COMMITTED when the seller packs the order.
	CommitStockForOrder(ctx context.Context, orderID string) error
	// ReleaseStockForOrder restores unit + batch counts for a cancelled order (idempotent).
	ReleaseStockForOrder(ctx context.Context, orderID string) error
}

type AutoDispatchAlertWriter interface {
	Upsert(ctx context.Context, customerOrderID, kind, district, detail string) error
	Resolve(ctx context.Context, customerOrderID, kind string) error
}

// Handler serves orders + account endpoints.
type Handler struct {
	repo     *Repo
	service  *Service
	cache    *cache.Cache
	// stockReserver releases/commits FEFO stock reservations; nil disables bookkeeping.
	stockReserver StockReserver
	audit    contracts.AuditWriter
	notifier contracts.Notifier
	coupons  contracts.CouponValidator
	stores   contracts.StoreReader
	delivery contracts.DeliveryDispatcher
	signer   *r2.Signer
	rxBlobs  BlobDeleter
	// pay is the customer Razorpay rail (order creation + webhook). nil disables the customer
	// payment endpoints (unit tests / unconfigured deployments).
	pay razorpaypay.Gateway
	// rxQuotes resolves an owner-scoped prescription quote so the customer can accept it as a real
	// checkout order (0086). nil disables POST /prescriptions/{id}/checkout.
	rxQuotes contracts.PrescriptionQuoteReader
	// pickup mints (or re-shows) the seller pickup OTP for an active delivery job. nil disables
	// GET /seller/orders/{orderID}/pickup-otp (0194, OTP-only).
	pickup contracts.PickupHandoverIssuer
	// jobs follows an order cancellation into the delivery context (0194): before pickup the job is
	// cancelled, after pickup it becomes a Return-to-Origin. nil leaves the job untouched.
	jobs contracts.DeliveryCanceller
	// sellerPurge completes a queued seller deletion the moment its last live order reaches a
	// terminal state. nil leaves completion to the background drainer.
	sellerPurge contracts.SellerDeletionDrainer
	// dispatchAlerts raises/resolves STALE_AUTO_DISPATCH when background auto-dispatch fails.
	dispatchAlerts AutoDispatchAlertWriter
	// refunder calls Razorpay's refund API for the durable refund outbox. nil leaves refunds
	// pending (never marks money refunded without the real call).
	refunder razorpaypay.Refunder
	// autoCancelAfter cancels seller-ignored NEW orders older than this (0 disables).
	autoCancelAfter time.Duration
}

// WithDispatchAlerts wires the durable STALE_AUTO_DISPATCH alert writer. nil disables it.
// WithStockReserver wires cartstock's FEFO reservation lifecycle (release on cancel, commit on
// pack). nil disables reservation bookkeeping.
// notifyLowStock pings the owning store's portal when a reserved SKU crosses its low-stock mark.
func (h *Handler) notifyLowStock(ctx context.Context, orderID string) {
	if h.notifier == nil || h.stockReserver == nil {
		return
	}
	ls, ok := h.stockReserver.(interface {
		LowStockForOrder(context.Context, string) ([]contracts.LowStockAlert, error)
	})
	if !ok {
		return
	}
	alerts, err := ls.LowStockForOrder(ctx, orderID)
	if err != nil || len(alerts) == 0 {
		return
	}
	stores := make([]string, 0, len(alerts))
	seen := map[string]bool{}
	names := make([]string, 0, len(alerts))
	for _, a := range alerts {
		if !seen[a.StoreID] {
			seen[a.StoreID] = true
			stores = append(stores, a.StoreID)
		}
		names = append(names, a.Name)
	}
	if err := h.notifier.EnqueueSeller(ctx, stores, "SELLER_LOW_STOCK", "Low stock alert",
		strings.Join(names, ", ")+" reached the low-stock threshold",
		map[string]any{"orderId": orderID, "products": names}); err != nil {
		slog.Warn("checkout: low stock notification failed", "order_id", orderID, "err", err)
	}
}

func (h *Handler) WithStockReserver(reserver StockReserver) *Handler {
	h.stockReserver = reserver
	return h
}

func (h *Handler) WithDispatchAlerts(w AutoDispatchAlertWriter) *Handler {
	h.dispatchAlerts = w
	return h
}

// NewHandler builds the checkout handler. notifier/coupons/stores/delivery/signer may be nil
// (dispatch, notifications and presigned invoice downloads are then disabled, e.g. in unit tests).
func NewHandler(repo *Repo, service *Service, c *cache.Cache, audit contracts.AuditWriter, notifier contracts.Notifier, coupons contracts.CouponValidator, stores contracts.StoreReader, delivery contracts.DeliveryDispatcher, signer *r2.Signer) *Handler {
	return &Handler{repo: repo, service: service, cache: c, audit: audit, notifier: notifier, coupons: coupons, stores: stores, delivery: delivery, signer: signer}
}

// WithRxBlobDeleter enables prescription-blob cleanup for the configured storage backend.
func (h *Handler) WithRxBlobDeleter(deleter BlobDeleter) *Handler {
	h.rxBlobs = deleter
	return h
}

// WithPaymentGateway enables the customer Razorpay rail (create order + webhook + status).
func (h *Handler) WithPaymentGateway(gw razorpaypay.Gateway) *Handler {
	h.pay = gw
	return h
}

// WithRxQuotes enables accepting a quoted prescription as a checkout order (0086), reusing the
// payment rail. nil leaves POST /prescriptions/{id}/checkout returning 503.
func (h *Handler) WithRxQuotes(reader contracts.PrescriptionQuoteReader) *Handler {
	h.rxQuotes = reader
	return h
}

// WithPickupHandover enables the seller pickup OTP endpoint (0194). nil leaves it returning 503.
func (h *Handler) WithPickupHandover(issuer contracts.PickupHandoverIssuer) *Handler {
	h.pickup = issuer
	return h
}

// WithDeliveryCanceller wires the delivery-context cancellation/RTO hook (0194). Without it a status
// change to CANCELLED leaves the rider's job running.
func (h *Handler) WithDeliveryCanceller(canceller contracts.DeliveryCanceller) *Handler {
	h.jobs = canceller
	return h
}

// WithSellerDeletionDrainer completes a queued seller purge after a terminal status transition
// (0193). nil leaves completion to the background drainer.
func (h *Handler) WithSellerDeletionDrainer(drainer contracts.SellerDeletionDrainer) *Handler {
	h.sellerPurge = drainer
	return h
}

// NavRow is one entry under an account-nav group (the accounts.nav row payload).
type NavRow struct {
	Key      string `json:"key"`
	Icon     string `json:"icon,omitempty"`
	Title    string `json:"title"`
	Subtitle string `json:"subtitle,omitempty"`
}

// NavGroup is one titled account section served to the app. Default row membership is universal
// chrome held in `accounts.nav_defaults`; a per-user `accounts.nav` row may override a group when it
// carries at least one known destination. Groups whose effective rows are empty are omitted rather
// than served as placeholder sections.
type NavGroup struct {
	Key   string   `json:"key"`
	Title string   `json:"title,omitempty"`
	Rows  []NavRow `json:"rows"`
}

// NavDefault is one `accounts.nav_defaults` row: the universal, non-PII menu chrome (group title +
// fixed app destinations). Kept in Postgres so a fresh user never needs a client fixture or a
// per-user provisioning write.
type NavDefault struct {
	Key       string          `json:"key"`
	Title     string          `json:"title"`
	SortOrder int             `json:"sortOrder"`
	Rows      json.RawMessage `json:"rows"`
}

// projectAccountNav merges the universal defaults with the caller's overrides. An override only
// wins when it contains at least one key the default group already exposes, so legacy/unknown rows
// (`payments`, `support`, `recently-viewed`) can never become dead menu entries. A group with no
// effective rows is omitted. Malformed default JSON is a server-data fault, not an empty menu.
func projectAccountNav(defaults []NavDefault, overrides []Nav) ([]NavGroup, error) {
	overrideByKey := make(map[string]json.RawMessage, len(overrides))
	for _, o := range overrides {
		overrideByKey[o.Key] = o.Rows
	}

	out := make([]NavGroup, 0, len(defaults))
	for _, d := range defaults {
		var base []NavRow
		if err := json.Unmarshal(d.Rows, &base); err != nil {
			return nil, fmt.Errorf("checkout: account-nav default %q: %w", d.Key, err)
		}
		if len(base) == 0 {
			continue
		}

		rows := base
		if raw, ok := overrideByKey[d.Key]; ok && len(raw) > 0 {
			var ns []NavRow
			if json.Unmarshal(raw, &ns) == nil && len(ns) > 0 {
				allowed := make(map[string]struct{}, len(base))
				for _, r := range base {
					allowed[r.Key] = struct{}{}
				}
				filtered := make([]NavRow, 0, len(ns))
				for _, r := range ns {
					if _, known := allowed[r.Key]; known {
						filtered = append(filtered, r)
					}
				}
				if len(filtered) > 0 {
					rows = filtered
				}
			}
		}
		out = append(out, NavGroup{Key: d.Key, Title: d.Title, Rows: rows})
	}
	return out, nil
}

// Register mounts auth-scoped order + account endpoints.
func (h *Handler) Register(r chi.Router) {
	r.Group(func(g chi.Router) {
		g.Use(auth.Require)
		g.Get("/orders", h.getOrders)
		g.Post("/orders", h.placeOrder)
		g.Post("/checkout/validate-coupon", h.validateCoupon)
		g.Get("/checkout/delivery-fee", h.deliveryFee)
		g.Get("/orders/tracking/{orderID}", h.trackOrder)
		g.Get("/orders/{orderID}", h.getOrder)
		g.Get("/orders/{orderID}/invoice", h.getInvoice)
		g.Get("/orders/{orderID}/invoices", h.getInvoices)
		g.Post("/orders/{orderID}/cancel", h.cancelOrder)
		g.Post("/orders/{orderID}/payments", h.payOrder)
		g.Get("/orders/{orderID}/payment-status", h.paymentStatus)
		g.Post("/prescriptions/{id}/checkout", h.checkoutPrescription)
		g.Post("/razorpay/customer/orders", h.createRazorpayOrder)
		g.Get("/payments", h.getPayments)
		g.Get("/profile", h.getProfile)
		g.Put("/profile", h.putProfileName)
		g.Put("/profile/location", h.putProfileLocation)
		g.Get("/profile/addresses", h.getAddresses)
		g.Put("/profile/addresses", h.putAddress)
		g.Delete("/profile/addresses/{addressID}", h.deleteAddress)
		g.Get("/profile/details", h.getDetails)
		g.Delete("/users/me", h.deleteAccount)
		g.Post("/users/me/data-deletion", h.deleteUserData)
		g.Get("/membership", h.getMembership)
		g.Get("/order-status", h.getOrderStatus)
		g.Get("/account-nav", h.getAccountNav)
	})
	// Seller console orders: SELLER only. District and super admins have their own role-isolated
	// boards below, so a seller token can never read an admin surface and vice versa.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSeller))
		g.Get("/seller/orders", h.sellerOrders)
		g.Get("/seller/orders/{orderID}", h.sellerOrderDetail)
		g.Get("/seller/orders/{orderID}/pickup-otp", h.sellerPickupOtp)
		g.Put("/seller/orders/{orderID}/accept", h.acceptSellerOrder)
		// JIT prep time bump (+5 min quick preset) while no rider is assigned yet (0258).
		g.Put("/seller/orders/{orderID}/prep-time", h.updateSellerPrepTime)
		g.Put("/seller/orders/{orderID}/pack", h.packSellerOrder)
		g.Put("/seller/orders/{orderID}/items/{itemID}/out-of-stock", h.sellerOrderItemOOS)
		g.Put("/seller/orders/{orderID}/reject", h.rejectSellerOrder)
		g.Put("/orders/{orderID}/status", h.setOrderStatus)
	})
	// Super admin: every order across every district/state (no scope filter), real customer identity,
	// plus a status override for the "customer called" support flow.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSuperAdmin))
		g.Get("/admin/orders", h.adminOrders)
		g.Get("/admin/orders/{orderID}", h.adminOrderDetail)
		g.Put("/admin/orders/{orderID}/status", h.setOrderStatus)
	})
	// District admin: orders scoped to the caller's own district (SQL-enforced, never a query param).
	// No cross-district reach and no path to the super board.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleDistrictAdmin))
		g.Get("/admin/district/orders", h.districtAdminOrders)
		g.Post("/admin/district/orders/{orderID}/escalate", h.escalateDistrictOrder)
		g.Post("/admin/district/pricing-audit/contact", h.contactPricingSeller)
	})
	// Public (no auth): Razorpay signs the body with X-Razorpay-Signature (HMAC), not a session.
	r.Post("/webhooks/razorpay/payments", h.razorpayPaymentWebhook)
}

// itemUnavailableMessage is copy the shopper can act on: which line closed and when it reopens.
func itemUnavailableMessage(err error) string {
	var closed *ItemUnavailableError
	if !errors.As(err, &closed) || closed.Name == "" {
		return "an item in this cart is not available right now"
	}
	if closed.NextAt == "" {
		return closed.Name + " is not available right now — remove it to place the order"
	}
	return closed.Name + " is not available right now — it reopens " + closed.NextAt
}

// itemUnavailableDetails is the same information in machine form so the app can localise the copy.
func itemUnavailableDetails(err error) map[string]string {
	var closed *ItemUnavailableError
	if !errors.As(err, &closed) {
		return nil
	}
	out := map[string]string{"productId": closed.ProductID}
	if closed.Name != "" {
		out["itemName"] = closed.Name
	}
	if closed.NextAt != "" {
		out["nextAvailableAt"] = closed.NextAt
	}
	return out
}

func (h *Handler) getOrders(w http.ResponseWriter, r *http.Request) {
	userID := auth.UserID(r.Context())
	var cached []Order
	if h.cache.GetJSON(r.Context(), cache.Orders(userID), &cached) {
		for i := range cached {
			cached[i].Status = mobileStatus(cached[i].Status)
		}
		httpx.JSON(w, http.StatusOK, cached)
		return
	}
	orders, err := h.repo.OrdersByUser(r.Context(), userID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	if orders == nil {
		orders = []Order{}
	}
	h.cache.SetJSON(r.Context(), cache.Orders(userID), orders, cache.TTLOrders)
	h.projectMobileStatus(orders)
	httpx.JSON(w, http.StatusOK, orders)
}

func (h *Handler) getOrder(w http.ResponseWriter, r *http.Request) {
	orderID := chi.URLParam(r, "orderID")
	order, ok, err := h.repo.OrderDetail(r.Context(), orderID, auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
		return
	}
	order.Status = mobileStatus(order.Status)
	if order.InvoiceID != "" {
		if inv, ok, err := h.repo.InvoiceForUser(r.Context(), orderID, auth.UserID(r.Context())); err == nil && ok {
			order.InvoiceNumber = inv.InvoiceNumber
			order.InvoiceURL = h.invoiceURL(r, inv)
		}
	}
	httpx.JSON(w, http.StatusOK, order)
}

// invoiceView is the customer-facing tax invoice projection (cents/paisa, never raw DB columns).
type invoiceView struct {
	InvoiceID           string `json:"invoiceId"`
	InvoiceNumber       string `json:"invoiceNumber"`
	OrderID             string `json:"orderId"`
	OrderNumber         string `json:"orderNumber"`
	SellerName          string `json:"sellerName"`
	SellerGSTIN         string `json:"sellerGstin"`
	TaxRatePct          int    `json:"taxRatePct"`
	TaxableValuePaisa   int64  `json:"taxableValuePaisa"`
	ProductTaxPaisa     int64  `json:"productTaxPaisa"`
	PlatformFeePaisa    int64  `json:"platformFeePaisa"`
	PlatformGSTPaisa    int64  `json:"platformGstPaisa"`
	DeliveryFeePaisa    int64  `json:"deliveryFeePaisa"`
	TCSPaisa            int64  `json:"tcsPaisa"`
	TDSPaisa            int64  `json:"tdsPaisa"`
	CouponDiscountPaisa int64  `json:"couponDiscountPaisa"`
	TotalPaisa          int64  `json:"totalPaisa"`
	SellerNetPaisa      int64  `json:"sellerNetPaisa"`
	DownloadURL         string `json:"downloadUrl,omitempty"`
}

// getInvoice returns the immutable invoice for one of the caller's own orders. The download URL is a
// short-lived presigned R2 GET when a rendered PDF exists; otherwise the app renders the JSON natively.
func (h *Handler) getInvoice(w http.ResponseWriter, r *http.Request) {
	inv, ok, err := h.repo.InvoiceForUser(r.Context(), chi.URLParam(r, "orderID"), auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "invoice_unavailable", "invoice unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "invoice not found")
		return
	}
	httpx.JSON(w, http.StatusOK, invoiceView{
		InvoiceID: inv.InvoiceID, InvoiceNumber: inv.InvoiceNumber, OrderID: inv.OrderID,
		OrderNumber: inv.OrderNumber, SellerName: inv.SellerName, SellerGSTIN: inv.SellerGSTIN,
		TaxRatePct: inv.TaxRatePct, TaxableValuePaisa: inv.TaxableValuePaisa,
		ProductTaxPaisa: inv.ProductTaxPaisa, PlatformFeePaisa: inv.PlatformFeePaisa,
		PlatformGSTPaisa: inv.PlatformGSTPaisa, DeliveryFeePaisa: inv.DeliveryFeePaisa,
		TCSPaisa: inv.TCSPaisa, TDSPaisa: inv.TDSPaisa,
		CouponDiscountPaisa: inv.CouponDiscountPaisa, TotalPaisa: inv.TotalPaisa,
		SellerNetPaisa: inv.SellerNetPaisa, DownloadURL: h.invoiceURL(r, inv),
	})
}

// getInvoices returns all per-seller split invoices for one of the caller's own orders (Wave 3).
func (h *Handler) getInvoices(w http.ResponseWriter, r *http.Request) {
	invs, err := h.repo.InvoicesForUser(r.Context(), chi.URLParam(r, "orderID"), auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "invoice_unavailable", "invoice unavailable")
		return
	}
	if len(invs) == 0 {
		httpx.Fail(w, http.StatusNotFound, "not_found", "invoice not found")
		return
	}
	out := make([]invoiceView, 0, len(invs))
	for _, inv := range invs {
		out = append(out, h.invoiceViewFor(r, inv))
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (h *Handler) invoiceViewFor(r *http.Request, inv taxmath.Invoice) invoiceView {
	return invoiceView{
		InvoiceID: inv.InvoiceID, InvoiceNumber: inv.InvoiceNumber, OrderID: inv.OrderID,
		OrderNumber: inv.OrderNumber, SellerName: inv.SellerName, SellerGSTIN: inv.SellerGSTIN,
		TaxRatePct: inv.TaxRatePct, TaxableValuePaisa: inv.TaxableValuePaisa,
		ProductTaxPaisa: inv.ProductTaxPaisa, PlatformFeePaisa: inv.PlatformFeePaisa,
		PlatformGSTPaisa: inv.PlatformGSTPaisa, DeliveryFeePaisa: inv.DeliveryFeePaisa,
		TCSPaisa: inv.TCSPaisa, TDSPaisa: inv.TDSPaisa,
		CouponDiscountPaisa: inv.CouponDiscountPaisa, TotalPaisa: inv.TotalPaisa,
		SellerNetPaisa: inv.SellerNetPaisa, DownloadURL: h.invoiceURL(r, inv),
	}
}

// invoiceURL presigns the private invoice PDF when one has been stored.
func (h *Handler) invoiceURL(r *http.Request, inv taxmath.Invoice) string {
	if inv.PDFKey == "" || h.signer == nil || !h.signer.Enabled() {
		return ""
	}
	url, err := h.signer.PresignGet(r.Context(), h.signer.PrivateBucket(), inv.PDFKey, 10*time.Minute)
	if err != nil {
		return ""
	}
	return url
}

// trackOrder returns a lightweight status projection for one of the caller's own orders — the
// monitoring poll surface (no line items / addresses / payments). 404 for another user's order.
func (h *Handler) trackOrder(w http.ResponseWriter, r *http.Request) {
	t, ok, err := h.repo.OrderTrackingForUser(r.Context(), chi.URLParam(r, "orderID"), auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
		return
	}
	httpx.JSON(w, http.StatusOK, t)
}

func (h *Handler) getAddresses(w http.ResponseWriter, r *http.Request) {
	items, err := h.repo.AddressesByUser(r.Context(), auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "addresses_unavailable", "addresses unavailable")
		return
	}
	if items == nil {
		items = []Address{}
	}
	httpx.JSON(w, http.StatusOK, items)
}

func (h *Handler) putAddress(w http.ResponseWriter, r *http.Request) {
	var body Address
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	addr, ok, err := h.repo.UpsertAddress(r.Context(), auth.UserID(r.Context()), body)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_address", "could not save address")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "address not found")
		return
	}
	httpx.JSON(w, http.StatusOK, addr)
}

// deleteAddress removes one of the caller's saved addresses. A missing address or a cross-user id
// returns 404 (never leaks ownership); success is an idempotent `{"ok":true}`.
func (h *Handler) deleteAddress(w http.ResponseWriter, r *http.Request) {
	addressID := chi.URLParam(r, "addressID")
	ok, err := h.repo.DeleteAddress(r.Context(), auth.UserID(r.Context()), addressID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "addresses_unavailable", "could not delete address")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "address not found")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true})
}

func auditActorRole(ctx context.Context) string {
	if role := auth.Role(ctx); role != "" {
		return role
	}
	return auth.RoleSeller
}

// deleteAccount permanently erases the caller's PII and unlinks the auth identity. Financial
// records (orders/payments/invoices) are retained for legal reasons, so this is an anonymising
// soft delete rather than a row delete. Idempotent: a second call still returns `{"ok":true}`.
func (h *Handler) deleteAccount(w http.ResponseWriter, r *http.Request) {
	userID := auth.UserID(r.Context())
	if userID == "" {
		httpx.Fail(w, http.StatusUnauthorized, "unauthorized", "authentication required")
		return
	}
	imagePaths, _ := h.repo.PrescriptionImagePaths(r.Context(), userID)
	vendorIDs, _ := h.repo.ReviewedVendorIDs(r.Context(), userID)
	productIDs, _ := h.repo.ReviewedProductIDs(r.Context(), userID)
	authUID, ok, err := h.repo.DeleteAccount(r.Context(), userID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "account_delete_failed", "could not delete account")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "account not found")
		return
	}
	h.deleteStoredObjects(r.Context(), imagePaths)
	h.purgeUserCache(r, userID, authUID, vendorIDs, productIDs)
	if h.audit != nil {
		raw, _ := json.Marshal(map[string]string{"action": "account_deleted"})
		_ = h.audit.Audit(r.Context(), contracts.AuditEntry{
			ActorID: userID, ActorRole: auditActorRole(r.Context()), Action: "ACCOUNT_DELETE",
			Entity: "checkout.users", EntityID: userID, After: raw,
		})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true})
}

// dataDeletionRequest is the partial-erasure payload. Only categories the server owns are
// accepted; recent-search history is device-local and cleared by the client.
type dataDeletionRequest struct {
	Categories []string `json:"categories"`
}

var deletableUserDataCategories = map[string]bool{
	"addresses":     true,
	"favourites":    true,
	"prescriptions": true,
}

// deleteUserData erases selected personal-data categories without deleting the account.
func (h *Handler) deleteUserData(w http.ResponseWriter, r *http.Request) {
	var req dataDeletionRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	if len(req.Categories) == 0 {
		httpx.Fail(w, http.StatusBadRequest, "invalid_category", "select at least one data category")
		return
	}
	for _, category := range req.Categories {
		if !deletableUserDataCategories[category] {
			httpx.Fail(w, http.StatusBadRequest, "invalid_category", "unsupported data category")
			return
		}
	}
	userID := auth.UserID(r.Context())
	imagePaths, _ := h.repo.PrescriptionImagePaths(r.Context(), userID)
	deleted, err := h.repo.DeleteUserData(r.Context(), userID, req.Categories)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "data_delete_failed", "could not delete data")
		return
	}
	if slices.Contains(deleted, "prescriptions") {
		h.deleteStoredObjects(r.Context(), imagePaths)
	}
	if h.cache != nil {
		h.cache.Del(r.Context(), cache.Favourites(userID), cache.Prescriptions(userID))
	}
	if h.audit != nil {
		raw, _ := json.Marshal(map[string]any{"categories": deleted})
		_ = h.audit.Audit(r.Context(), contracts.AuditEntry{
			ActorID: userID, ActorRole: auditActorRole(r.Context()), Action: "USER_DATA_DELETE",
			Entity: "checkout.users", EntityID: userID, After: raw,
		})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true, "deleted": deleted})
}

// purgeUserCache drops every per-user cache slice after account deletion, including the
// auth_uid → user_id read-through mapping so a stale token cannot resolve the deleted account.
func (h *Handler) purgeUserCache(r *http.Request, userID, authUID string, vendorIDs, productIDs []string) {
	if h.cache == nil {
		return
	}
	keys := []string{
		cache.Orders(userID),
		cache.Favourites(userID),
		cache.Rewards(userID),
		cache.Notifications(userID),
		cache.Prescriptions(userID),
	}
	if authUID != "" {
		keys = append(keys, cache.AuthUser(authUID))
	}
	for _, vendorID := range vendorIDs {
		keys = append(keys, cache.VendorReviews(vendorID))
	}
	for _, productID := range productIDs {
		keys = append(keys, cache.ProductReviews(productID))
	}
	h.cache.Del(r.Context(), keys...)
	// The order boards name the deleted account, so they move with it.
	h.cache.DelPrefix(r.Context(), cache.SellerOrdersPrefix())
	h.cache.DelPrefix(r.Context(), cache.AdminOrdersPrefix())
}

// deleteStoredObjects best-effort removes the private prescription blobs after their rows are gone.
// It uses the injected backend deleter (R2 or Supabase Storage) and falls back to the R2 signer.
func (h *Handler) deleteStoredObjects(ctx context.Context, paths []string) {
	if len(paths) == 0 {
		return
	}
	if h.rxBlobs != nil {
		for _, path := range paths {
			key := strings.TrimLeft(path, "/")
			if key == "" {
				continue
			}
			_ = h.rxBlobs.DeleteObject(ctx, key)
		}
		return
	}
	if h.signer == nil || !h.signer.Enabled() {
		return
	}
	bucket := h.signer.PrivateBucket()
	for _, path := range paths {
		key := strings.TrimLeft(path, "/")
		if key == "" {
			continue
		}
		_ = h.signer.DeleteObject(ctx, bucket, key)
	}
}

func (h *Handler) placeOrder(w http.ResponseWriter, r *http.Request) {
	var req PlaceOrderRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	order, err := h.service.CreateOrder(r.Context(), auth.UserID(r.Context()), req)
	switch {
	case errors.Is(err, cache.ErrLockHeld):
		httpx.Fail(w, http.StatusConflict, "duplicate", "order already being placed")
	case errors.Is(err, ErrEmptyItems):
		httpx.Fail(w, http.StatusBadRequest, "empty_items", "order has no items")
	case errors.Is(err, ErrInsufficientStock):
		httpx.Fail(w, http.StatusConflict, "out_of_stock", "one or more items are out of stock")
	case errors.Is(err, ErrOutOfStock):
		httpx.Fail(w, http.StatusConflict, "out_of_stock", "one or more items are out of stock")
	case errors.Is(err, ErrMixedVerticals):
		var vm *VerticalMixError
		var apps []string
		if errors.As(err, &vm) {
			apps = vm.Apps
		}
		httpx.FailDetails(w, http.StatusConflict, "vertical_mix",
			"items from different verticals cannot be ordered together", map[string]string{"apps": strings.Join(apps, ",")})
	case errors.Is(err, ErrRxRequired):
		httpx.Fail(w, http.StatusConflict, "rx_required", "prescription is required for a scheduled medicine")
	case errors.Is(err, ErrRxOnlineOnly):
		httpx.Fail(w, http.StatusBadRequest, "rx_online_only", "prescription orders must be paid online")
	case errors.Is(err, ErrItemQtyLimit):
		httpx.Fail(w, http.StatusBadRequest, "item_qty_limit", "item quantity is outside the allowed limits")
	case errors.Is(err, ErrMinOrderValue):
		httpx.Fail(w, http.StatusBadRequest, "min_order_value", "order is below the store minimum order value")
	case errors.Is(err, ErrAddressNotOwned):
		httpx.Fail(w, http.StatusBadRequest, "invalid_address", "address does not belong to you")
	case errors.Is(err, ErrInsufficientCoins):
		httpx.Fail(w, http.StatusBadRequest, "insufficient_coins", "not enough coins for this redemption")
	case errors.Is(err, ErrCoinsNotRedeemable):
		httpx.Fail(w, http.StatusBadRequest, "coins_not_redeemable", "coins can only be redeemed on food orders")
	case errors.Is(err, ErrInvalidCoupon):
		httpx.Fail(w, http.StatusBadRequest, "invalid_coupon", "coupon is not valid for this order")
	case errors.Is(err, ErrInvalidDiscountCard):
		httpx.Fail(w, http.StatusBadRequest, "invalid_discount_card", "discount card is not valid for this order")
	case errors.Is(err, ErrStoreClosed):
		httpx.Fail(w, http.StatusConflict, "store_closed", "this store is closed right now")
	case errors.Is(err, ErrItemUnavailable):
		httpx.FailDetails(w, http.StatusConflict, "item_unavailable",
			itemUnavailableMessage(err), itemUnavailableDetails(err))
	case errors.Is(err, ErrUnserviceableDistrict):
		httpx.Fail(w, http.StatusConflict, "unserviceable_district", "this address is outside the delivery area for these stores")
	case errors.Is(err, contracts.ErrSellerDeleting):
		httpx.Fail(w, http.StatusConflict, "seller_removed", "a store in this order is being removed; remove its items to continue")
	case err != nil:
		// The client gets a generic message; the cause goes to the server log (never the response).
		slog.Error("place order failed", "err", err)
		httpx.Fail(w, http.StatusInternalServerError, "order_failed", "could not place order")
	default:
		// A new order must be on both boards on the very next read: the seller's poll would
		// otherwise show it up to one TTL later.
		h.purgeOrderBoards(r.Context(), order.UserID)
		h.notifySellerNewOrder(r, order)
		h.renderInvoicePDFs(r.Context(), order.ID)
		h.notifyLowStock(r.Context(), order.ID)
		httpx.JSON(w, http.StatusCreated, order)
	}
}

// notifySellerNewOrder pings every active seller login that owns a store in the order. Best-effort:
// the order is already committed and the seller portal still shows it on open/poll.
func (h *Handler) notifySellerNewOrder(r *http.Request, order Order) {
	if h.notifier == nil || len(order.VendorStoreIDs) == 0 {
		return
	}
	if err := h.notifier.EnqueueSeller(r.Context(), order.VendorStoreIDs, "SELLER_ORDER_NEW",
		"New order", "Order "+order.OrderNumber+" is waiting for your decision.",
		map[string]any{
			"orderId": order.ID,
			"kind":    "SELLER_ORDER_NEW",
			"url":     "/seller/orders/" + order.ID,
		}); err != nil {
		slog.Error("enqueue seller new-order notification failed", "order_id", order.ID, "err", err)
	}
}

// validateCoupon is the authoritative coupon preview: it rules a code valid/invalid for the given
// app/sector, state and cart subtotal (rupees on the wire) and returns the server-computed discount.
// Checkout settles the same ruling again at order placement, so the client's figure is display-only.
func (h *Handler) validateCoupon(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Code     string `json:"code"`
		App      string `json:"app"`
		State    string `json:"state"`
		Subtotal int64  `json:"subtotal"` // whole rupees
	}
	if err := httpx.Decode(r, &body); err != nil || strings.TrimSpace(body.Code) == "" || body.Subtotal < 0 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "code and subtotal required")
		return
	}
	if h.coupons == nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "promo_unavailable", "promo unavailable")
		return
	}
	v, err := h.coupons.ValidateCoupon(r.Context(), body.Code,
		strings.ToUpper(strings.TrimSpace(body.App)), strings.ToUpper(strings.TrimSpace(body.State)), body.Subtotal*100)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "promo_unavailable", "promo unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"valid":        v.Valid,
		"reason":       v.Reason,
		"code":         v.Code,
		"valuePercent": v.ValuePercent,
		"maxDiscount":  v.MaxDiscountPaisa / 100,
		"minOrder":     v.MinOrderPaisa / 100,
		"discount":     v.DiscountPaisa / 100,
		"freeDelivery": v.FreeDelivery,
	})
}

// deliveryFee is the server-authoritative delivery-fee quote for a store → customer fix
// (params: storeId + lat + lng + optional stage=preview|checkout). Stage 1 (preview, the
// default for store cards and cart browsing) uses the free local H3 road estimate with no
// Google call. Stage 2 (checkout) resolves the 15-minute quote lock (Google Routes Essentials
// with the H3 fallback) and feeds that exact km into the tax.delivery_fee_settings rate card.
// The same road distance re-runs at settlement (CreateOrder).
func (h *Handler) deliveryFee(w http.ResponseWriter, r *http.Request) {
	storeID := strings.TrimSpace(r.URL.Query().Get("storeId"))
	lat, errLat := strconv.ParseFloat(r.URL.Query().Get("lat"), 64)
	lng, errLng := strconv.ParseFloat(r.URL.Query().Get("lng"), 64)
	if storeID == "" || errLat != nil || errLng != nil || !validLatitude(lat) || !validLongitude(lng) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "storeId, lat and lng are required")
		return
	}
	stage := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("stage")))
	var (
		quote DeliveryFeeQuoteView
		err   error
	)
	switch stage {
	case "", "preview":
		quote, err = h.service.PreviewDeliveryFeeForStore(r.Context(), storeID, lat, lng)
	case "checkout":
		quote, err = h.service.DeliveryFeeForStore(r.Context(), storeID, lat, lng)
	default:
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "stage must be preview or checkout")
		return
	}
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "delivery_fee_unavailable", "delivery fee unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, quote)
}

// checkoutPrescription materialises an owner-scoped, seller-quoted prescription into a real
// checkout order (order_id = Rx id) so the customer can pay it through the existing rail. Idempotent:
// re-accepting the same Rx returns the order materialised the first time. Only a QUOTED or READY Rx
// with a positive total can be accepted.
func (h *Handler) checkoutPrescription(w http.ResponseWriter, r *http.Request) {
	if h.rxQuotes == nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "prescriptions_unavailable", "prescription checkout not configured")
		return
	}
	id := chi.URLParam(r, "id")
	q, ok, err := h.rxQuotes.QuoteForCheckout(r.Context(), id, auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "prescription_unavailable", "could not read prescription")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "prescription not found")
		return
	}
	order, err := h.service.CreateOrderFromRx(r.Context(), q)
	switch {
	case errors.Is(err, ErrRxNotPayable):
		httpx.Fail(w, http.StatusConflict, "not_payable", "this prescription is not ready to pay")
		return
	case err != nil:
		httpx.Fail(w, http.StatusInternalServerError, "checkout_failed", "could not start prescription checkout")
		return
	}
	order.Status = mobileStatus(order.Status)
	httpx.JSON(w, http.StatusCreated, order)
}

// payOrder records a payment for an order the caller owns. The amount is derived server-side from
// the stored order total minus coins redeemed (1 coin = 1 paisa); the client never sets the amount.
func (h *Handler) payOrder(w http.ResponseWriter, r *http.Request) {
	userID := auth.UserID(r.Context())
	orderID := chi.URLParam(r, "orderID")
	var body struct {
		Method        string `json:"method"`
		CoinsRedeemed int64  `json:"coinsRedeemed"`
	}
	// An empty body is a valid switch-to-COD (the method defaults below); a malformed one is a
	// 400, not a silent COINS payment of the full total (DEF-004).
	if err := httpx.Decode(r, &body); err != nil && !errors.Is(err, io.EOF) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid payment body")
		return
	}

	totalPaisa, ok, err := h.repo.OrderTotalForUser(r.Context(), orderID, userID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "payment_failed", "could not record payment")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
		return
	}
	coins := body.CoinsRedeemed
	if coins < 0 {
		coins = 0
	}
	if coins > 0 {
		// Same vertical gate as PlaceOrder: coins spend on the redeem_app only (FOOD by default).
		orderApp, okApp, err := h.repo.OrderAppForUser(r.Context(), orderID, userID)
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "payment_failed", "could not record payment")
			return
		}
		if !okApp {
			httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
			return
		}
		if redeemApp := h.service.RedeemableApp(r.Context()); redeemApp != "" && !strings.EqualFold(orderApp, redeemApp) {
			httpx.Fail(w, http.StatusBadRequest, "coins_not_redeemable", "coins can only be redeemed on food orders")
			return
		}
	}
	if err := h.service.ValidateCoins(r.Context(), userID, coins); err != nil {
		if errors.Is(err, ErrInsufficientCoins) {
			httpx.Fail(w, http.StatusBadRequest, "insufficient_coins", "not enough coins for this redemption")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "payment_failed", "could not record payment")
		return
	}
	paidPaisa := totalPaisa - coins
	if paidPaisa < 0 {
		paidPaisa = 0
	}
	// Idempotency: a retry of the SAME method (double-tap, re-sent request) returns the receipt
	// that already exists instead of inserting a second PAID ledger row. The lookup is keyed by
	// (order, method): PlaceOrder already writes a PAID UPI row at placement, so a switch-to-COD
	// afterwards is a new method and must record its own row. The check runs AFTER the coin
	// validation so a replay answers the same errors the first call would, and BEFORE the insert
	// so a sequential retry never races itself; a concurrent pair is caught by the
	// payments_one_paid_per_method_uidx index (0252) and the 23505 fallback below.
	amount := paidPaisa / coinsPerRupee
	method := body.Method
	if method == "" {
		method = "COINS"
	}
	if method != "UPI" && method != "CARD" && method != "NETBANKING" && method != "ONLINE" && method != "RAZORPAY" {
		requiresOnline, err := h.repo.RxOrderRequiresOnline(r.Context(), orderID)
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "payment_failed", "could not record payment")
			return
		}
		if requiresOnline {
			httpx.Fail(w, http.StatusBadRequest, "rx_online_only", "prescription orders must be paid online")
			return
		}
	}
	if existing, found, err := h.repo.PaidPaymentForOrder(r.Context(), orderID, userID, method); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "payment_failed", "could not record payment")
		return
	} else if found {
		if err := h.repo.SetOrderPaymentStatus(r.Context(), orderID, "PAID"); err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "payment_failed", "could not record payment")
			return
		}
		h.cache.Del(r.Context(), cache.Orders(userID))
		httpx.JSON(w, http.StatusCreated, existing)
		return
	}
	payment := Payment{
		ID:            newPaymentID(),
		OrderID:       orderID,
		UserID:        userID,
		Method:        method,
		Amount:        amount,
		AmountPaisa:   paidPaisa,
		CoinsRedeemed: coins,
		Status:        "PAID",
	}
	// A recorded payment (e.g. switch-to-COD) confirms the order: the receipt and the UPI gate
	// commit together, so a paid order can never be left reading PENDING_PAYMENT.
	if err := h.repo.InsertPaymentPaid(r.Context(), payment); err != nil {
		// A concurrent retry won the race: payments_one_paid_per_method_uidx (0252) rejected the
		// second receipt for this (order, method), so answer with the row that committed.
		if isUniqueViolation(err) {
			if existing, found, rerr := h.repo.PaidPaymentForOrder(r.Context(), orderID, userID, method); rerr == nil && found {
				h.cache.Del(r.Context(), cache.Orders(userID))
				httpx.JSON(w, http.StatusCreated, existing)
				return
			}
		}
		httpx.Fail(w, http.StatusInternalServerError, "payment_failed", "could not record payment")
		return
	}
	h.cache.Del(r.Context(), cache.Orders(userID))
	httpx.JSON(w, http.StatusCreated, payment)
}

// createRazorpayOrder creates the Razorpay order that the customer UPI intent (`tr`) and the
// payment webhook reconcile on. The amount is derived server-side from the stored order total
// minus coins redeemed. Real Razorpay credentials are required: without them the endpoint returns
// 503 and never fabricates a locally-paid order.
func (h *Handler) createRazorpayOrder(w http.ResponseWriter, r *http.Request) {
	if h.pay == nil || !h.pay.Enabled() {
		httpx.Fail(w, http.StatusServiceUnavailable, "payments_disabled", "customer payments are not configured")
		return
	}
	userID := auth.UserID(r.Context())
	var body struct {
		OrderID string `json:"orderId"`
	}
	if err := httpx.Decode(r, &body); err != nil || strings.TrimSpace(body.OrderID) == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "orderId is required")
		return
	}
	orderID := strings.TrimSpace(body.OrderID)

	// Idempotent: never spawn a second Razorpay order for the same checkout order. Only rows on the
	// Razorpay rail (razorpay_order_id set) count — the placeholder row written with the order is
	// ignored so the rail can take it over. If PAID, report that; if a payment is in flight, reuse
	// the existing Razorpay order so a retry cannot double-charge or orphan the webhook.
	if st, found, err := h.repo.PaymentStatusForOrder(r.Context(), orderID, userID); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "payment_failed", "could not start payment")
		return
	} else if found && st.RazorpayOrderID != "" && st.Status == "PAID" {
		httpx.JSON(w, http.StatusOK, map[string]any{
			"razorpayOrderId": st.RazorpayOrderID,
			"amountPaisa":     st.AmountPaisa,
			"currency":        "INR",
			"keyId":           h.pay.KeyID(),
			"status":          "PAID",
		})
		return
	} else if found && st.RazorpayOrderID != "" && st.Status == "PENDING" {
		httpx.JSON(w, http.StatusOK, map[string]any{
			"razorpayOrderId": st.RazorpayOrderID,
			"amountPaisa":     st.AmountPaisa,
			"currency":        "INR",
			"keyId":           h.pay.KeyID(),
			"status":          "PENDING",
		})
		return
	}

	totalPaisa, coins, ok, err := h.repo.OrderPaymentContext(r.Context(), orderID, userID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "payment_failed", "could not start payment")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
		return
	}
	payablePaisa := totalPaisa - coins
	if payablePaisa < 0 {
		payablePaisa = 0
	}
	if payablePaisa == 0 {
		httpx.Fail(w, http.StatusBadRequest, "nothing_to_pay", "order has no payable amount")
		return
	}

	rzp, err := h.pay.CreateOrder(r.Context(), razorpaypay.OrderInput{
		AmountPaisa: payablePaisa,
		Receipt:     orderID,
		Notes:       map[string]string{"orderId": orderID, "userId": userID},
	})
	if err != nil {
		httpx.Fail(w, http.StatusBadGateway, "payment_gateway_error", "could not reach the payment gateway")
		return
	}
	amountPaisa := rzp.AmountPaisa
	if amountPaisa <= 0 {
		amountPaisa = payablePaisa
	}
	if err := h.repo.AttachRazorpayOrder(r.Context(), orderID, userID, "UPI", amountPaisa, coins, rzp.ID); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "payment_failed", "could not start payment")
		return
	}

	// The real gateway reports PENDING when the order is freshly created. Razorpay can also report
	// the order already `paid` (rare, e.g. an auto-captured retry) — record that authoritatively.
	// Every other UPI payment starts PENDING and is confirmed by the HMAC-verified webhook.
	status := "PENDING"
	if strings.EqualFold(rzp.Status, "paid") {
		status = "PAID"
		if _, _, err := h.repo.SetPaymentStatusByRazorpayOrder(r.Context(), rzp.ID, "PAID", ""); err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "payment_failed", "could not record payment")
			return
		}
		h.cache.Del(r.Context(), cache.Orders(userID))
	}
	httpx.JSON(w, http.StatusCreated, map[string]any{
		"razorpayOrderId": rzp.ID,
		"amountPaisa":     amountPaisa,
		"currency":        "INR",
		"keyId":           h.pay.KeyID(),
		"status":          status,
	})
}

// paymentStatus returns the caller's order payment state for the client to poll (foreground only).
func (h *Handler) paymentStatus(w http.ResponseWriter, r *http.Request) {
	userID := auth.UserID(r.Context())
	orderID := chi.URLParam(r, "orderID")
	st, ok, err := h.repo.PaymentStatusForOrder(r.Context(), orderID, userID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "payment_failed", "could not read payment status")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
		return
	}
	httpx.JSON(w, http.StatusOK, st)
}

// razorpayPaymentWebhook is the server-to-server source of truth for customer UPI payments. It is
// public but HMAC-verified (X-Razorpay-Signature). payment.captured/authorized → PAID,
// payment.failed → FAILED; every other event is acknowledged and ignored.
func (h *Handler) razorpayPaymentWebhook(w http.ResponseWriter, r *http.Request) {
	if h.pay == nil || !h.pay.Enabled() {
		httpx.Fail(w, http.StatusServiceUnavailable, "payments_disabled", "customer payments are not configured")
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "unreadable body")
		return
	}
	if !h.pay.VerifyWebhook(body, r.Header.Get("X-Razorpay-Signature")) {
		httpx.Fail(w, http.StatusUnauthorized, "invalid_signature", "invalid webhook signature")
		return
	}
	var evt struct {
		Event   string `json:"event"`
		Payload struct {
			Payment struct {
				Entity struct {
					ID      string `json:"id"`
					OrderID string `json:"order_id"`
					Status  string `json:"status"`
				} `json:"entity"`
			} `json:"payment"`
			Refund struct {
				Entity struct {
					ID        string `json:"id"`
					PaymentID string `json:"payment_id"`
					Status    string `json:"status"`
				} `json:"entity"`
			} `json:"refund"`
		} `json:"payload"`
	}
	if err := json.Unmarshal(body, &evt); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid payload")
		return
	}
	if evt.Event == "refund.processed" || evt.Event == "refund.failed" {
		rf := evt.Payload.Refund.Entity
		if rf.ID == "" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "missing razorpay refund id")
			return
		}
		userID, matched, err := h.repo.ReconcileRefundWebhook(r.Context(), rf.ID, rf.PaymentID, evt.Event)
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "refund_failed", "could not reconcile refund")
			return
		}
		if !matched {
			httpx.JSON(w, http.StatusOK, map[string]string{"status": "ignored"})
			return
		}
		if userID != "" && h.cache != nil {
			h.cache.Del(r.Context(), cache.Orders(userID))
		}
		httpx.JSON(w, http.StatusOK, map[string]string{"status": "ok"})
		return
	}
	entity := evt.Payload.Payment.Entity
	if entity.OrderID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "missing razorpay order id")
		return
	}
	var status string
	switch evt.Event {
	case "payment.captured", "payment.authorized":
		status = "PAID"
	case "payment.failed":
		status = "FAILED"
	default:
		httpx.JSON(w, http.StatusOK, map[string]string{"status": "ignored"})
		return
	}
	userID, ok, err := h.repo.SetPaymentStatusByRazorpayOrder(r.Context(), entity.OrderID, status, entity.ID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "payment_failed", "could not update payment")
		return
	}
	if ok && userID != "" {
		h.cache.Del(r.Context(), cache.Orders(userID))
	}
	// Confirmation releases the order for dispatch: if the seller already packed while the UPI
	// payment was still pending, push it to a rider now that the money is confirmed (0078).
	if status == "PAID" && h.repo != nil {
		if id, ordStatus, _, found, err := h.repo.OrderMetaByRazorpayOrderID(r.Context(), entity.OrderID); err == nil && found && ordStatus == "PACKED" {
			h.autoDispatch(r.Context(), id)
		}
	}
	httpx.JSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *Handler) getPayments(w http.ResponseWriter, r *http.Request) {
	payments, err := h.repo.PaymentsByUser(r.Context(), auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "payments_unavailable", "payments unavailable")
		return
	}
	if payments == nil {
		payments = []Payment{}
	}
	httpx.JSON(w, http.StatusOK, payments)
}

func (h *Handler) getProfile(w http.ResponseWriter, r *http.Request) {
	p, ok, err := h.repo.ProfileByUser(r.Context(), auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "profile_unavailable", "profile unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "profile not found")
		return
	}
	httpx.JSON(w, http.StatusOK, p)
}

// profileNameRequest is the PUT /profile body. Only the display name is writable here: the phone is
// the verified Firebase identity claim and email is never customer-editable on this screen.
type profileNameRequest struct {
	Name string `json:"name"`
}

// putProfileName persists the name captured at sign-in so the account screen shows the customer's
// own choice instead of Firebase's phone-derived fallback. An empty/over-long name is a 400; a
// caller with no user row is a 404 (never a silent no-op).
func (h *Handler) putProfileName(w http.ResponseWriter, r *http.Request) {
	var body profileNameRequest
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	p, ok, err := h.repo.UpdateProfileName(r.Context(), auth.UserID(r.Context()), body.Name)
	if err != nil {
		if errors.Is(err, ErrInvalidProfileName) {
			httpx.Fail(w, http.StatusBadRequest, "invalid_name", "enter a name")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "profile_unavailable", "could not save profile")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "profile not found")
		return
	}
	httpx.JSON(w, http.StatusOK, p)
}

// profileLocationRequest is the PUT /profile/location body. The app reports the state, district and
// pincode it reverse-geocoded for a covered origin. The server validates the district against the
// master and derives the state from it, so a client can never store a mismatched pair.
type profileLocationRequest struct {
	StateCode    string `json:"stateCode"`
	DistrictCode string `json:"districtCode"`
	Pincode      string `json:"pincode"`
}

// putProfileLocation persists the customer's serviceable location and mints the stable customer_code
// once a pincode and the account phone are both known. A caller with no user row is a 404; an
// invalid pincode or unknown district is a 400, never a silent no-op.
func (h *Handler) putProfileLocation(w http.ResponseWriter, r *http.Request) {
	var body profileLocationRequest
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	loc, ok, err := h.repo.UpdateCustomerLocation(
		r.Context(), auth.UserID(r.Context()), body.StateCode, body.DistrictCode, body.Pincode)
	if err != nil {
		switch {
		case errors.Is(err, ErrInvalidPincode):
			httpx.Fail(w, http.StatusBadRequest, "invalid_pincode", "enter a 6-digit pincode")
		case errors.Is(err, ErrUnknownDistrict):
			httpx.Fail(w, http.StatusBadRequest, "unknown_district", "unknown district")
		default:
			httpx.Fail(w, http.StatusInternalServerError, "location_unavailable", "could not save location")
		}
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "profile not found")
		return
	}
	httpx.JSON(w, http.StatusOK, loc)
}

func (h *Handler) getDetails(w http.ResponseWriter, r *http.Request) {
	d, ok, err := h.repo.DetailsByUser(r.Context(), auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "profile_unavailable", "profile unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "details not found")
		return
	}
	httpx.JSON(w, http.StatusOK, d)
}

func (h *Handler) getMembership(w http.ResponseWriter, r *http.Request) {
	m, ok, err := h.repo.MembershipByUser(r.Context(), auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "profile_unavailable", "profile unavailable")
		return
	}
	if !ok {
		httpx.JSON(w, http.StatusOK, nil)
		return
	}
	httpx.JSON(w, http.StatusOK, m)
}

func (h *Handler) getOrderStatus(w http.ResponseWriter, r *http.Request) {
	rows, err := h.repo.OrderStatusByUser(r.Context(), auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "profile_unavailable", "profile unavailable")
		return
	}
	if rows == nil {
		rows = []OrderStatus{}
	}
	httpx.JSON(w, http.StatusOK, rows)
}

func (h *Handler) getAccountNav(w http.ResponseWriter, r *http.Request) {
	defaults, err := h.repo.NavDefaults(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "profile_unavailable", "profile unavailable")
		return
	}
	overrides, err := h.repo.NavByUser(r.Context(), auth.UserID(r.Context()))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "profile_unavailable", "profile unavailable")
		return
	}
	out, err := projectAccountNav(defaults, overrides)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "profile_unavailable", "profile unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (h *Handler) sellerOrders(w http.ResponseWriter, r *http.Request) {
	scope := sellerScope(r)
	if auth.Role(r.Context()) == auth.RoleSeller && scope.SellerID == "" {
		// A SELLER claim without a seller_id would otherwise match the admin "all sellers" path.
		httpx.Fail(w, http.StatusForbidden, "forbidden", "seller scope missing")
		return
	}
	filterSellerID := strings.TrimSpace(r.URL.Query().Get("sellerId"))
	status := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("status")))
	// The board is read through Valkey and revalidated by ETag: a seller console polls it every 12 s
	// and an unchanged board then costs one Valkey GET plus a bodyless 304, not a query per poll.
	// `dbStatus` is the stored label the SQL filters on. The NEW board is the portal projection of
	// the legacy Processing rows as well, so it deliberately reads every status and filters below —
	// mapping it to the stored label first would hide those rows from the board.
	dbStatus := canonicalOrderStatus(status)
	if status == "NEW" {
		dbStatus = ""
	}
	var orders []Order
	key := cache.SellerOrders(orderScopeKey(scope), cache.QueryKey(r.URL.Query().Encode()))
	if err := httpx.CachedValue(r.Context(), h.cache, key, cache.TTLSellerOrders,
		func(ctx context.Context) (any, error) {
			rows, err := h.repo.SellerOrders(ctx, scope, dbStatus, filterSellerID)
			if err != nil {
				return nil, err
			}
			if rows == nil {
				rows = []Order{}
			}
			return rows, nil
		}, &orders); err != nil {
		httpx.FailServer(w, r, "orders_unavailable", "orders unavailable", err)
		return
	}
	if orders == nil {
		orders = []Order{}
	}
	// The cached rows keep their stored status labels so the same list serves every status filter;
	// the rows are a per-request copy (decoded from JSON), so projecting here is safe.
	filtered := orders[:0]
	for i := range orders {
		if status == "NEW" && portalStatus(orders[i].Status) != "NEW" {
			continue
		}
		orders[i].Status = portalStatus(orders[i].Status)
		if orders[i].Status == "NEW" && h.autoCancelAfter > 0 {
			if placed, err := time.Parse(time.RFC3339, orders[i].PlacedAt); err == nil {
				orders[i].AcceptExpiresAt = placed.Add(h.autoCancelAfter).UTC().Format(time.RFC3339)
			}
		}
		filtered = append(filtered, orders[i])
	}
	httpx.ConditionalJSON(w, r, http.StatusOK, filtered)
}

// sellerScope resolves the caller's order-visibility scope. A SELLER is limited to their stores; a
// DISTRICT_ADMIN to their district (legacy state-only admins fall back to the state); a SUPER_ADMIN
// sees everything. An unscoped caller matches nothing.
func sellerScope(r *http.Request) SellerScope {
	return SellerScope{
		SellerID:     auth.SellerID(r.Context()),
		StateCode:    auth.StateCode(r.Context()),
		DistrictCode: auth.DistrictCode(r.Context()),
		SuperAdmin:   auth.Role(r.Context()) == auth.RoleSuperAdmin,
	}
}

// orderScopeKey is the cache-key segment for one caller's order visibility: a super admin sees every
// order, a district admin their district (or the legacy state), a seller only their own. The claims
// are hashed so no raw seller/district id is ever used as a key segment.
func orderScopeKey(s SellerScope) string {
	return cache.QueryKey(strconv.FormatBool(s.SuperAdmin), s.SellerID, s.DistrictCode, s.StateCode)
}

// purgeOrderBoards drops every cached order board after an order write, so a placed order or a moved
// status is on the next read instead of on the next TTL. The customer board is an exact key; the
// seller and admin boards are per-scope/per-query keys and are purged by prefix, because a write is
// user-initiated and rare while a poll is not.
func (h *Handler) purgeOrderBoards(ctx context.Context, userID string) {
	if h.cache == nil || !h.cache.Enabled() {
		return
	}
	if userID != "" {
		h.cache.Del(ctx, cache.Orders(userID))
	}
	h.cache.DelPrefix(ctx, cache.SellerOrdersPrefix())
	h.cache.DelPrefix(ctx, cache.AdminOrdersPrefix())
}

// adminOrders serves the SUPER_ADMIN "All orders" board: every order across all districts/states,
// newest first, with the real customer name/phone. Optional narrowing (status, seller, store,
// state, district, q, from/to) is applied but never restricts below "all".
func (h *Handler) adminOrders(w http.ResponseWriter, r *http.Request) {
	f := parseAdminOrderFilter(r)
	// Read through Valkey per query shape and revalidated by ETag: the admin board polls, and a
	// filter that has not moved then answers 304 without a query.
	var orders []AdminOrderRow
	key := cache.AdminOrders(cache.QueryKey("all", r.URL.Query().Encode()))
	if err := httpx.CachedValue(r.Context(), h.cache, key, cache.TTLAdminOrders,
		func(ctx context.Context) (any, error) {
			rows, err := h.repo.AllOrders(ctx, f)
			if err != nil {
				return nil, err
			}
			if rows == nil {
				rows = []AdminOrderRow{}
			}
			return rows, nil
		}, &orders); err != nil {
		httpx.FailServer(w, r, "orders_unavailable", "orders unavailable", err)
		return
	}
	if orders == nil {
		orders = []AdminOrderRow{}
	}
	httpx.ConditionalJSON(w, r, http.StatusOK, orders)
}

// districtAdminOrders serves the DISTRICT_ADMIN board. The district/state come from the caller's
// verified claims and are SQL-enforced; the state/district query params are ignored so a district
// admin can never widen their view.
func (h *Handler) districtAdminOrders(w http.ResponseWriter, r *http.Request) {
	f := parseAdminOrderFilter(r)
	f.StateCode = ""
	f.DistrictCode = ""
	district, state := auth.DistrictCode(r.Context()), auth.StateCode(r.Context())
	// The key carries the caller's own scope, so two districts never share a cached page. The
	// vertical projection below stays per request (it is claims-derived, not row-derived).
	var orders []AdminOrderRow
	key := cache.AdminOrders(cache.QueryKey("district", district, state, r.URL.Query().Encode()))
	if err := httpx.CachedValue(r.Context(), h.cache, key, cache.TTLAdminOrders,
		func(ctx context.Context) (any, error) {
			rows, err := h.repo.DistrictOrders(ctx, district, state, f)
			if err != nil {
				return nil, err
			}
			if rows == nil {
				rows = []AdminOrderRow{}
			}
			return rows, nil
		}, &orders); err != nil {
		httpx.FailServer(w, r, "orders_unavailable", "orders unavailable", err)
		return
	}
	// Vertical scope (0130): a district admin only sees orders from the verticals they manage.
	if allowed := auth.AllowedVerticals(r.Context()); allowed != nil {
		filtered := orders[:0]
		for _, o := range orders {
			if auth.CanAccessVertical(r.Context(), o.Sector) {
				filtered = append(filtered, o)
			}
		}
		orders = filtered
	}
	if orders == nil {
		orders = []AdminOrderRow{}
	}
	httpx.ConditionalJSON(w, r, http.StatusOK, orders)
}

// adminOrderDetail is the SUPER_ADMIN single-order drill-in (line items + latest delivery job).
func (h *Handler) adminOrderDetail(w http.ResponseWriter, r *http.Request) {
	detail, ok, err := h.repo.AdminOrderByID(r.Context(), chi.URLParam(r, "orderID"), SellerScope{SuperAdmin: true})
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
		return
	}
	httpx.JSON(w, http.StatusOK, detail)
}

// parseAdminOrderFilter reads the shared admin-board query params. Unknown/empty values leave the
// corresponding filter unset.
func parseAdminOrderFilter(r *http.Request) AdminOrderFilter {
	q := r.URL.Query()
	return AdminOrderFilter{
		Status:       adminStatusFilter(strings.ToUpper(strings.TrimSpace(q.Get("status")))),
		SellerID:     strings.TrimSpace(q.Get("sellerId")),
		StoreID:      strings.TrimSpace(q.Get("storeId")),
		StateCode:    strings.ToUpper(strings.TrimSpace(q.Get("stateCode"))),
		DistrictCode: strings.ToUpper(strings.TrimSpace(q.Get("districtCode"))),
		JillaCode:    strings.ToUpper(strings.TrimSpace(q.Get("jillaCode"))),
		ZoneCode:     strings.ToUpper(strings.TrimSpace(q.Get("zoneCode"))),
		PaymentMode:  strings.ToUpper(strings.TrimSpace(q.Get("paymentMode"))),
		Query:        strings.TrimSpace(q.Get("q")),
		From:         parseAdminDate(q.Get("from"), false),
		To:           parseAdminDate(q.Get("to"), true),
		Limit:        httpx.LimitParam(r, 100, 200),
	}
}

// adminStatusFilter maps the portal status vocabulary onto the stored order_status labels. Empty /
// ALL means no filter. NEW covers the legacy mobile 'Processing' rows; CANCELLED also covers
// REJECTED (the portal shows a rejection as cancelled).
func adminStatusFilter(status string) []string {
	switch status {
	case "", "ALL":
		return []string{}
	case "NEW":
		return []string{"NEW", "Processing"}
	case "SHIPPED":
		return []string{"SHIPPED", "Shipped"}
	case "DELIVERED":
		return []string{"DELIVERED", "Delivered"}
	case "CANCELLED":
		return []string{"CANCELLED", "Cancelled", "REJECTED"}
	default:
		return []string{status}
	}
}

// adminPortalStatus maps a stored order status onto the admin board vocabulary.
func adminPortalStatus(s string) string {
	if s == "REJECTED" {
		return "CANCELLED"
	}
	return portalStatus(s)
}

// parseAdminDate parses a from/to filter: RFC3339, or a date-only calendar day in IST (the business
// timezone) so a "today" filter does not silently drop the operator's morning.
func parseAdminDate(raw string, endOfDay bool) *time.Time {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return &t
	}
	ist := time.FixedZone("IST", 5*3600+1800)
	t, err := time.ParseInLocation("2006-01-02", raw, ist)
	if err != nil {
		return nil
	}
	if endOfDay {
		t = t.Add(24*time.Hour - time.Nanosecond)
	}
	return &t
}

func (h *Handler) sellerOrderDetail(w http.ResponseWriter, r *http.Request) {
	order, ok, err := h.repo.SellerOrderByID(r.Context(), chi.URLParam(r, "orderID"), sellerScope(r))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
		return
	}
	if order, err = h.repo.SellerOrderContacts(r.Context(), order); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	order.Status = portalStatus(order.Status)
	httpx.JSON(w, http.StatusOK, order)
}

// sellerPickupOtp mints (or re-shows) the 4-digit pickup code the rider types at the store. It reuses
// the seller order scope, so a seller can only display codes for their own orders. The delivery
// context owns the code; checkout never touches the delivery repo.
func (h *Handler) sellerPickupOtp(w http.ResponseWriter, r *http.Request) {
	orderID := chi.URLParam(r, "orderID")
	_, ok, err := h.repo.SellerOrderByID(r.Context(), orderID, sellerScope(r))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
		return
	}
	if h.pickup == nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "pickup_otp_unavailable", "pickup OTP is not available")
		return
	}
	handover, err := h.pickup.IssuePickupHandover(r.Context(), orderID)
	if err != nil {
		httpx.Fail(w, http.StatusConflict, "pickup_otp_unavailable",
			"this order has no active delivery pickup yet")
		return
	}
	httpx.JSON(w, http.StatusOK, handover)
}

// updateSellerPrepTime bumps an accepted order's prep time by delta minutes (+5 min quick
// preset) and pushes dispatch_after_at out by the same amount, but only while no rider has been
// assigned. It never touches the order status.
func (h *Handler) updateSellerPrepTime(w http.ResponseWriter, r *http.Request) {
	scope := sellerScope(r)
	orderID := chi.URLParam(r, "orderID")
	var body struct {
		DeltaMinutes int `json:"deltaMinutes"`
	}
	if err := httpx.Decode(r, &body); err != nil || body.DeltaMinutes < 1 || body.DeltaMinutes > 60 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "deltaMinutes must be between 1 and 60")
		return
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
	if portalStatus(order.Status) != "ACCEPTED" && portalStatus(order.Status) != "PACKED" {
		httpx.Fail(w, http.StatusConflict, "order_not_preparing", "only an accepted or packed order can change prep time")
		return
	}
	updated, err := h.repo.BumpOrderPrepTime(r.Context(), orderID, body.DeltaMinutes)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "order_update_failed", "could not update prep time")
		return
	}
	if !updated {
		httpx.Fail(w, http.StatusConflict, "rider_assigned", "a rider is already assigned to this order")
		return
	}
	fresh, ok, err := h.repo.OrderByID(r.Context(), orderID)
	if err != nil || !ok {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	h.purgeOrderBoards(r.Context(), fresh.UserID)
	h.log(r, "ORDER_PREP_TIME_BUMPED", orderID)
	fresh.Status = portalStatus(fresh.Status)
	httpx.JSON(w, http.StatusOK, fresh)
}

// acceptSellerOrder is the seller's explicit NEW → ACCEPTED decision. Only an unfulfilled NEW
// order can be accepted; anything else is a conflict rather than a silent status overwrite.
func (h *Handler) acceptSellerOrder(w http.ResponseWriter, r *http.Request) {
	scope := sellerScope(r)
	orderID := chi.URLParam(r, "orderID")
	order, ok, err := h.repo.SellerOrderByID(r.Context(), orderID, scope)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
		return
	}
	if portalStatus(order.Status) != "NEW" {
		httpx.Fail(w, http.StatusConflict, "order_not_pending", "order has already been decided")
		return
	}
	// Payment gate (0077/0078): a UPI order may only be packed once the Razorpay webhook has
	// flipped it to PAID. COD orders are PAID at placement and pass through.
	if order.PaymentStatus != "" && order.PaymentStatus != "PAID" {
		httpx.Fail(w, http.StatusConflict, "payment_pending", "UPI payment has not been confirmed yet")
		return
	}
	// JIT dispatch hold (0258): an optional prepTimeMinutes chosen on the accept sheet is
	// persisted with dispatch_after_at = accepted_at + prep − rider approach buffer (clamped
	// to now). Without it the order dispatches exactly as before at pack time.
	var prepBody struct {
		PrepTimeMinutes *int `json:"prepTimeMinutes"`
	}
	_ = httpx.Decode(r, &prepBody)
	prepMins := -1
	if prepBody.PrepTimeMinutes != nil {
		prepMins = *prepBody.PrepTimeMinutes
		if prepMins < 1 || prepMins > MaxPrepTimeMinutes {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "prepTimeMinutes must be between 1 and 180")
			return
		}
	} else if order.EstimatedPrepMins > 0 {
		prepMins = order.EstimatedPrepMins
	}
	changed, err := h.repo.TransitionSellerOrder(r.Context(), orderID, scope, order.Status, "ACCEPTED", "")
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "order_update_failed", "could not update order")
		return
	}
	if !changed {
		httpx.Fail(w, http.StatusConflict, "order_not_pending", "order has already been decided")
		return
	}
	if prepMins >= 0 {
		now := time.Now()
		hold := ComputeDispatchAfter(now, prepMins, RiderApproachBufferSeconds, now)
		if err := h.repo.SetOrderDispatchHold(r.Context(), orderID, prepMins, hold); err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "order_update_failed", "could not save the prep time")
			return
		}
	}
	updated, ok, err := h.repo.OrderByID(r.Context(), orderID)
	if err != nil || !ok {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	h.purgeOrderBoards(r.Context(), updated.UserID)
	updated.Status = portalStatus(updated.Status)
	h.log(r, "ORDER_ACCEPTED", orderID)
	h.notifySellerHandled(r.Context(), updated.VendorStoreIDs, orderID, updated.Splits,
		"You accepted this order.")
	h.notifyStatus(r, updated, "ACCEPTED")
	httpx.JSON(w, http.StatusOK, updated)
}

// packSellerOrder is the seller's ACCEPTED → PACKED step ("Mark packed"). Packing is what makes the
// order dispatchable: auto-dispatch runs here, not on accept, so a store still preparing never
// sends a rider to wait at the counter. The delivery engine owns PACKED → Delivered.
func (h *Handler) packSellerOrder(w http.ResponseWriter, r *http.Request) {
	scope := sellerScope(r)
	orderID := chi.URLParam(r, "orderID")
	order, ok, err := h.repo.SellerOrderByID(r.Context(), orderID, scope)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
		return
	}
	if portalStatus(order.Status) != "ACCEPTED" {
		httpx.Fail(w, http.StatusConflict, "order_not_accepted", "only an accepted order can be packed")
		return
	}
	changed, err := h.repo.TransitionSellerOrder(r.Context(), orderID, scope, order.Status, "PACKED", "")
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "order_update_failed", "could not update order")
		return
	}
	if !changed {
		httpx.Fail(w, http.StatusConflict, "order_not_accepted", "only an accepted order can be packed")
		return
	}
	updated, ok, err := h.repo.OrderByID(r.Context(), orderID)
	if err != nil || !ok {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	h.purgeOrderBoards(r.Context(), updated.UserID)
	if h.stockReserver != nil {
		// Packing consumes the reservation: units were decremented at placement, so this only
		// flips the lifecycle flag. A failure is logged, not fatal to the pack.
		if err := h.stockReserver.CommitStockForOrder(r.Context(), orderID); err != nil {
			slog.Warn("checkout: stock reservation commit failed", "order_id", orderID, "err", err)
		}
	}
	updated.Status = portalStatus(updated.Status)
	h.log(r, "ORDER_PACKED", orderID)
	h.notifyStatus(r, updated, "PACKED")
	h.autoDispatch(r.Context(), orderID)
	httpx.JSON(w, http.StatusOK, updated)
}

// rejectSellerOrder is the seller's NEW → REJECTED decision. The order transition and the payment
// refund are one transaction, so a failure can never leave the order rejected without a refund (or
// vice versa). Every captured payment row is marked REFUNDED and the customer is notified. A missing
// payment row (cash on delivery) refunds nothing but still rejects cleanly.
func (h *Handler) rejectSellerOrder(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Reason string `json:"reason"`
	}
	_ = httpx.Decode(r, &body)
	reason := strings.TrimSpace(body.Reason)
	if len(reason) > 500 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "reason is too long")
		return
	}
	scope := sellerScope(r)
	orderID := chi.URLParam(r, "orderID")
	order, ok, err := h.repo.SellerOrderByID(r.Context(), orderID, scope)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
		return
	}
	if portalStatus(order.Status) != "NEW" {
		httpx.Fail(w, http.StatusConflict, "order_not_pending", "order has already been decided")
		return
	}
	refunded, changed, err := h.repo.RejectSellerOrder(r.Context(), orderID, scope, order.Status, reason)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "order_update_failed", "could not reject order")
		return
	}
	if !changed {
		httpx.Fail(w, http.StatusConflict, "order_not_pending", "order has already been decided")
		return
	}
	updated, ok, err := h.repo.OrderByID(r.Context(), orderID)
	if err != nil || !ok {
		httpx.Fail(w, http.StatusInternalServerError, "orders_unavailable", "orders unavailable")
		return
	}
	updated.RefundedPaisa = refunded
	h.purgeOrderBoards(r.Context(), updated.UserID)
	if h.stockReserver != nil {
		if err := h.stockReserver.ReleaseStockForOrder(r.Context(), orderID); err != nil {
			slog.Warn("checkout: stock reservation release failed", "order_id", orderID, "err", err)
		}
	}
	updated.Status = portalStatus(updated.Status)
	h.log(r, "ORDER_REJECTED", orderID)
	h.triggerRefunds(r.Context())
	h.notifySellerHandled(r.Context(), updated.VendorStoreIDs, orderID, updated.Splits,
		"You rejected this order.")
	h.notifyStatus(r, updated, "REJECTED")
	// A rejected order can already hold a dispatched rider job: close it (0194).
	if err := h.closeDelivery(r.Context(), orderID, reason); err != nil {
		h.log(r, "ORDER_REJECT_DELIVERY_FAILED", orderID)
		httpx.Fail(w, http.StatusInternalServerError, "delivery_cancel_failed",
			"the order was rejected but the rider's job could not be closed; retry this action")
		return
	}
	httpx.JSON(w, http.StatusOK, updated)
}

// closeDelivery runs the delivery-context cancellation hook (0194). A nil canceller (unit tests,
// unconfigured deployments) leaves the delivery job alone.
func (h *Handler) closeDelivery(ctx context.Context, orderID, reason string) error {
	if h.jobs == nil {
		return nil
	}
	return h.jobs.CancelForCustomerOrder(ctx, orderID, reason)
}

func (h *Handler) setOrderStatus(w http.ResponseWriter, r *http.Request) {
	orderID := chi.URLParam(r, "orderID")
	var body struct {
		Status string `json:"status"`
		Note   string `json:"note"`
		Reason string `json:"reason"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	status := strings.ToUpper(strings.TrimSpace(body.Status))
	if !allowedOrderStatus(status) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid order status")
		return
	}
	before, beforeOK, err := h.repo.SellerOrderByID(r.Context(), orderID, sellerScope(r))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "order_update_failed", "could not update order")
		return
	}
	// Delivered COD cancel guard: cancelling an already Delivered order rewrites history, so only a
	// Super Admin may do it, with a recorded reason, and a collected COD payment is reversed through
	// an immutable ledger entry (never by editing the captured payment row).
	codCancel := false
	if status == "CANCELLED" && beforeOK && portalStatus(before.Status) == "DELIVERED" {
		if auth.Role(r.Context()) != auth.RoleSuperAdmin {
			httpx.Fail(w, http.StatusForbidden, "forbidden",
				"only a Super Admin can cancel a delivered order")
			return
		}
		reason := strings.TrimSpace(body.Reason)
		if reason == "" {
			reason = strings.TrimSpace(body.Note)
		}
		if reason == "" {
			httpx.Fail(w, http.StatusBadRequest, "reason_required",
				"cancelling a delivered order requires a non-empty reason")
			return
		}
		method, found, err := h.repo.OrderPaymentMethodByID(r.Context(), orderID)
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "order_update_failed", "could not update order")
			return
		}
		if found && strings.EqualFold(method, "COD") {
			codCancel = true
		}
	}
	// Delivered COD guard: cash on delivery has no Razorpay rail to reconcile against, so an
	// override to Delivered must carry the cash-collection reference note and posts an immutable
	// COD_REVERSAL adjustment instead of erasing the original payment row.
	codDelivered := false
	if status == "DELIVERED" {
		method, found, err := h.repo.OrderPaymentMethodByID(r.Context(), orderID)
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "order_update_failed", "could not update order")
			return
		}
		if found && strings.EqualFold(method, "COD") {
			if strings.TrimSpace(body.Note) == "" {
				httpx.Fail(w, http.StatusBadRequest, "note_required",
					"marking a COD order delivered requires a cash-collection reference note")
				return
			}
			codDelivered = true
		}
	}
	// Payment gate (0078): a superadmin/operator can force a PACKED status, but never for an order
	// whose UPI payment has not been confirmed — a rider must not be handed an unpaid order.
	if status == "PACKED" {
		current, ok, err := h.repo.SellerOrderByID(r.Context(), orderID, sellerScope(r))
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "order_update_failed", "could not update order")
			return
		}
		if !ok {
			httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
			return
		}
		if current.PaymentStatus != "" && current.PaymentStatus != "PAID" {
			httpx.Fail(w, http.StatusConflict, "payment_pending", "UPI payment has not been confirmed yet")
			return
		}
	}
	// A manual "Shipped" is only legal while no rider job exists. Once a platform rider is assigned,
	// the delivery engine owns OUT_FOR_DELIVERY (pickup scan) and Delivered (drop), so a seller
	// override would desync checkout.orders from the rider's route.
	if status == "SHIPPED" {
		assigned, err := h.repo.HasAssignedDelivery(r.Context(), orderID)
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "order_update_failed", "could not update order")
			return
		}
		if assigned {
			httpx.Fail(w, http.StatusConflict, "rider_assigned",
				"a platform rider is handling this order; its status updates automatically")
			return
		}
	}
	order, ok, err := h.repo.SetOrderStatus(r.Context(), orderID, sellerScope(r), canonicalOrderStatus(status))
	if err != nil {
		if errors.Is(err, ErrOrderStatusConflict) {
			// Repeating a cancellation is a no-op status-wise, but the idempotent delivery hook still
			// runs so a rider job stranded by an earlier hook failure can be closed by retrying.
			if status == "CANCELLED" || status == "REJECTED" {
				if current, ok, getErr := h.repo.SellerOrderByID(r.Context(), orderID, sellerScope(r)); getErr == nil && ok &&
					canonicalOrderStatus(current.Status) == canonicalOrderStatus(status) {
					if hookErr := h.closeDelivery(r.Context(), orderID, status); hookErr != nil {
						h.log(r, "ORDER_CANCEL_DELIVERY_FAILED", orderID)
						httpx.Fail(w, http.StatusInternalServerError, "delivery_cancel_failed",
							"the rider's job could not be closed; retry this action")
						return
					}
					current.Status = portalStatus(current.Status)
					httpx.JSON(w, http.StatusOK, current)
					return
				}
			}
			httpx.Fail(w, http.StatusConflict, "invalid_transition", "that status change is not allowed")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "order_update_failed", "could not update order")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "order not found")
		return
	}
	h.purgeOrderBoards(r.Context(), order.UserID)
	order.Status = portalStatus(order.Status)
	h.log(r, "ORDER_"+status, orderID)
	if beforeOK && portalStatus(before.Status) == "NEW" && status != "NEW" {
		h.notifySellerHandled(r.Context(), order.VendorStoreIDs, orderID, order.Splits,
			"This order was handled: "+status+".")
	}
	h.notifyStatus(r, order, status)
	// Cancellation hook (0194): the rider's job follows the order — cancelled before pickup, or a
	// Return-to-Origin once the goods are already on the bike.
	if status == "CANCELLED" || status == "REJECTED" {
		if err := h.closeDelivery(r.Context(), orderID, status); err != nil {
			h.log(r, "ORDER_CANCEL_DELIVERY_FAILED", orderID)
			httpx.Fail(w, http.StatusInternalServerError, "delivery_cancel_failed",
				"the order was updated but the rider's job could not be closed; retry this action")
			return
		}
	}
	if status == "PACKED" {
		h.autoDispatch(r.Context(), orderID)
	}
	if codDelivered || codCancel {
		actorID := auth.UserID(r.Context())
		role := auth.Role(r.Context())
		ref := strings.TrimSpace(body.Note)
		if codCancel {
			ref = strings.TrimSpace(body.Reason)
			if ref == "" {
				ref = strings.TrimSpace(body.Note)
			}
		}
		if _, err := h.repo.ReverseCODPayment(r.Context(), orderID, actorID, role, ref); err != nil {
			h.log(r, "ORDER_COD_REVERSAL_FAILED", orderID)
			httpx.Fail(w, http.StatusInternalServerError, "cod_reversal_failed",
				"the order status changed but the COD ledger reversal could not be recorded; retry this action")
			return
		}
	}
	h.drainSellerDeletions(r.Context(), status)
	httpx.JSON(w, http.StatusOK, order)
}

// drainSellerDeletions runs the queued seller purge right after a terminal transition. The database
// trigger only queues a PENDING_DELETION seller once their last live order is terminal, so a drain
// here is a no-op unless this order was the final one. Runs in the background so the seller's status
// action returns immediately.
func (h *Handler) drainSellerDeletions(ctx context.Context, status string) {
	if h.sellerPurge == nil {
		return
	}
	switch canonicalOrderStatus(status) {
	case "Delivered", "Cancelled", "RETURNED", "REJECTED":
	default:
		return
	}
	base := context.WithoutCancel(ctx)
	go func() {
		ctx, cancel := context.WithTimeout(base, 30*time.Second)
		defer cancel()
		if _, err := h.sellerPurge.DrainPurgeQueue(ctx); err != nil {
			slog.Warn("seller purge drain failed", "err", err)
		}
	}()
}

// OrderAlertStaleAutoDispatch is the admins.order_alerts kind an order-ready auto-dispatch
// failure opens (0255). The order stays PACKED — the seller's "Mark packed" already answered
// 200 — and the delivery retry sweeper (delivery/handler.go, RetryAwaitingDispatch) picks it up
// on its 30 s tick; the alert resolves once the order has a delivery job.
const OrderAlertStaleAutoDispatch = "STALE_AUTO_DISPATCH"

// autoDispatch queues the ready order for rider assignment. Best-effort: the order is already
// PACKED, and a failed/unavailable dispatch is left for the retry sweeper or an admin. Runs in
// the background so a slow Routes API call never delays the seller's status action.
func (h *Handler) autoDispatch(ctx context.Context, orderID string) {
	if h.stores == nil || h.delivery == nil {
		return
	}
	base := context.WithoutCancel(ctx)
	go func() {
		ctx, cancel := context.WithTimeout(base, 20*time.Second)
		defer cancel()
		// The failure is already logged and alerted inside dispatchPackedOrder, so the
		// goroutine has nothing to return it to. The order stays PACKED for the sweeper.
		_ = h.dispatchPackedOrder(ctx, orderID)
	}()
}

// RetryOrderDispatch re-runs the order-ready auto-dispatch for one PACKED order the delivery
// retry sweeper picked back up (0255). Synchronous, so the sweeper logs the returned error with
// the order id; the order itself is never moved here and stays PACKED for the next tick.
// Implemented for contracts.DeliveryReadyRetry.
func (h *Handler) RetryOrderDispatch(ctx context.Context, customerOrderID string) error {
	if h.repo == nil || h.stores == nil || h.delivery == nil {
		return errors.New("checkout: auto-dispatch retry is not configured")
	}
	return h.dispatchPackedOrder(ctx, customerOrderID)
}

// dispatchPackedOrder runs the order-ready auto-dispatch for one PACKED order: the delivery
// context, the confirmed-payment gate, the handover-OTP rail and one dispatch per store split
// (0221). A dispatch failure is logged and alerted (autoDispatchFailed) and returned, so a
// Routes outage or a database error is never lost; a nil error means every split was handled
// (a rider may still be unavailable, which is STALE_NO_RIDER's job, not a failure here).
func (h *Handler) dispatchPackedOrder(ctx context.Context, orderID string) error {
	dc, ok, err := h.repo.DeliveryContextForOrder(ctx, orderID)
	if err != nil {
		return h.autoDispatchFailed(ctx, orderID, err)
	}
	if !ok || (dc.Fulfillment != "" && dc.Fulfillment != "DELIVERY") ||
		len(dc.StoreIDs) == 0 || dc.Latitude == nil || dc.Longitude == nil {
		return nil
	}
	// Payment gate (0078): only a confirmed (PAID) order is dispatchable. A PENDING_PAYMENT UPI
	// order is never handed to a rider here — the webhook releases it once payment is captured.
	ps, paidOK, err := h.repo.OrderPaymentStatusByID(ctx, dc.OrderID)
	if err != nil {
		return h.autoDispatchFailed(ctx, orderID, err)
	}
	if !paidOK || ps != "PAID" {
		return nil
	}
	// Handover OTP is mandatory for the cash/UPI rails (COD includes pay-by-QR at the door;
	// UPI is the in-app rail). The delivery context generates and delivers it to the customer.
	method, _, _ := h.repo.OrderPaymentMethodByID(ctx, dc.OrderID)
	requireOTP := strings.EqualFold(method, "COD") || strings.EqualFold(method, "UPI")
	// Multi-seller split (0221): one customer order with N vendor stores yields N independent
	// rider pickup jobs. Each store's split job is dispatched and tracked on its own, so a
	// 5-item order across 3 sellers creates 3 pickups — never just the first store.
	var dispatchErr error
	assigned := false
	for _, storeID := range dc.StoreIDs {
		storeID = strings.TrimSpace(storeID)
		if storeID == "" {
			continue
		}
		store, ok, err := h.stores.ByID(ctx, storeID)
		if err != nil {
			dispatchErr = h.autoDispatchFailed(ctx, orderID, err)
			continue
		}
		if !ok || store.Latitude == nil || store.Longitude == nil ||
			strings.TrimSpace(store.StateCode) == "" {
			continue
		}
		got, err := h.delivery.DispatchOrder(ctx, contracts.DeliveryDispatchRequest{
			CustomerOrderID: dc.OrderID,
			CustomerUserID:  dc.UserID,
			StoreID:         store.ID,
			StoreName:       store.Name,
			StoreAddress:    store.Address,
			StoreLatitude:   *store.Latitude,
			StoreLongitude:  *store.Longitude,
			StateCode:       store.StateCode,
			CustomerName:    dc.CustomerName,
			CustomerPhone:   dc.CustomerPhone,
			CustomerAddress: dc.CustomerAddr,
			DropLatitude:    *dc.Latitude,
			DropLongitude:   *dc.Longitude,
			RequireOTP:      requireOTP,
		})
		if err != nil {
			// A Routes outage, a database error or the "rider at capacity" conflict: the
			// order stays PACKED and the dispatch itself was the failure — record it.
			dispatchErr = h.autoDispatchFailed(ctx, orderID, err)
			continue
		}
		if got {
			assigned = true
		}
	}
	// The order now has a rider: the auto-dispatch failure (if any earlier tick opened one) is
	// over, so the bell's STALE_AUTO_DISPATCH row resolves instead of lingering.
	if assigned && dispatchErr == nil {
		h.resolveAutoDispatchAlert(ctx, orderID)
	}
	return dispatchErr
}

// autoDispatchFailed records one order-ready auto-dispatch failure: a structured warning with
// the order id, and an open STALE_AUTO_DISPATCH alert so the Super Admin bell sees the order
// instead of the failure vanishing (the audit's §2.5 silent-discard bug). The alert write is
// best-effort — a database outage must not mask the original error — but never silent: its own
// failure is logged with the same order id. The cause is returned unchanged.
func (h *Handler) autoDispatchFailed(ctx context.Context, orderID string, cause error) error {
	slog.Warn("checkout: order-ready auto-dispatch failed",
		"customer_order_id", orderID, "err", cause)
	alertCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := h.repo.UpsertOrderAlert(alertCtx, orderID, OrderAlertStaleAutoDispatch, cause.Error()); err != nil {
		slog.Warn("checkout: auto-dispatch alert write failed",
			"customer_order_id", orderID, "err", err)
	}
	return cause
}

// resolveAutoDispatchAlert closes the open STALE_AUTO_DISPATCH alert once the order has a
// delivery job. Best-effort: the job is already created, so a failed resolve is logged and the
// next successful dispatch resolves it.
func (h *Handler) resolveAutoDispatchAlert(ctx context.Context, orderID string) {
	alertCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := h.repo.ResolveOrderAlert(alertCtx, orderID, OrderAlertStaleAutoDispatch); err != nil {
		slog.Warn("checkout: auto-dispatch alert resolve failed",
			"customer_order_id", orderID, "err", err)
	}
}

// notifyStatus enqueues a customer notification for customer-facing status changes. Best-effort:
// the status is already committed, so a delivery hiccup must not fail the seller's action.
func (h *Handler) notifyStatus(r *http.Request, order Order, status string) {
	if h.notifier == nil || order.UserID == "" {
		return
	}
	switch status {
	case "PACKED", "SHIPPED", "DELIVERED", "CANCELLED", "RETURNED", "REJECTED":
	default:
		return
	}
	title := "Order " + order.ID + " updated"
	body := "Your order is now " + strings.ToLower(status) + "."
	if status == "REJECTED" {
		title = "Order " + order.ID + " rejected"
		body = "The seller could not fulfil your order."
		if order.RefundedPaisa > 0 {
			body += " A refund of ₹" + strconv.FormatInt(order.RefundedPaisa/100, 10) + " has been initiated."
		}
	}
	_ = h.notifier.Enqueue(r.Context(), order.UserID, "ORDER_"+status,
		title, body, map[string]any{"orderId": order.ID, "status": status, "refundedPaisa": order.RefundedPaisa})
}

// portalStatus maps the legacy mobile status onto the portal lifecycle (Processing -> NEW).
func portalStatus(s string) string {
	switch s {
	case "Processing":
		return "NEW"
	case "Shipped":
		return "SHIPPED"
	case "Delivered":
		return "DELIVERED"
	case "Cancelled":
		return "CANCELLED"
	default:
		return s
	}
}

// canonicalOrderStatus maps the portal's upper-case lifecycle onto the legacy TitleCase labels that
// 0001 created for the terminal states. NEW/PACKED/RETURNED/REJECTED are already upper-case in the
// enum; writing SHIPPED/DELIVERED/CANCELLED verbatim would fail the enum cast.
func canonicalOrderStatus(s string) string {
	switch s {
	case "SHIPPED":
		return "Shipped"
	case "DELIVERED":
		return "Delivered"
	case "CANCELLED":
		return "Cancelled"
	default:
		return s
	}
}

// mobileStatus collapses the portal lifecycle back to the mobile vocabulary. The customer app models
// a single "Processing" phase, so NEW/ACCEPTED/PACKED all read as Processing; OUT_FOR_DELIVERY is
// the app's Shipped.
func mobileStatus(s string) string {
	switch s {
	case "NEW", "ACCEPTED", "PACKED":
		return "Processing"
	case "OUT_FOR_DELIVERY":
		return "Shipped"
	case "REJECTED":
		// A seller rejection is terminal and refunded; the customer sees it as Cancelled, matching
		// RETURNED (the app has no separate rejected state).
		return "Cancelled"
	default:
		return s
	}
}

func (h *Handler) projectMobileStatus(orders []Order) {
	for i := range orders {
		orders[i].Status = mobileStatus(orders[i].Status)
	}
}

// allowedOrderStatus is the portal order lifecycle. Mobile's Processing is expressed as NEW/PACKED.
func allowedOrderStatus(s string) bool {
	switch s {
	case "NEW", "PACKED", "SHIPPED", "DELIVERED", "RETURNED", "CANCELLED":
		return true
	default:
		return false
	}
}

func (h *Handler) log(r *http.Request, action, entityID string) {
	if h.audit == nil {
		return
	}
	actorID := auth.UserID(r.Context())
	if actorID == "" {
		actorID = auth.SellerID(r.Context())
	}
	if actorID == "" {
		actorID = "anonymous"
	}
	role := auth.Role(r.Context())
	if role == "" {
		role = auth.RoleSeller
	}
	raw, _ := json.Marshal(map[string]string{"action": action})
	_ = h.audit.Audit(r.Context(), contracts.AuditEntry{
		ActorID: actorID, ActorRole: role, Action: action,
		Entity: "checkout.orders", EntityID: entityID, After: raw,
	})
}
