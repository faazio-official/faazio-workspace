package ads

import (
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// Handler serves the inline sponsored-ad plane: the seller's scheduled campaigns (budget-capped, billed
// per valid click and deducted from the seller's sales payout), the anon serve projection the customer
// app reads, the measurement endpoint, and the Super Admin's per-seller controls. Banners are not served
// here: they are SDUI layout widgets.
type Handler struct {
	repo   *Repo
	cache  *cache.Cache
	audit  contracts.AuditWriter
	signer *TokenSigner
	// balance reads the seller's payouts-side net sales balance for the Super Admin's per-seller view.
	// Nil leaves that line out rather than guessing a number.
	balance SalesBalance
	// limiter is the per-IP ceiling on measured events (a forged deviceId spray must not bill sellers).
	limiter *clickLimiter
	now     func() time.Time
}

// NewHandler builds the ads handler.
func NewHandler(repo *Repo, c *cache.Cache, audit contracts.AuditWriter) *Handler {
	return &Handler{
		repo: repo, cache: c, audit: audit, signer: repo.Signer(),
		limiter: newClickLimiter(clickBurstPerMinute), now: time.Now,
	}
}

// WithSigner overrides the impression-token signer (the repo's own when unset).
func (h *Handler) WithSigner(s *TokenSigner) *Handler {
	h.signer = s
	return h
}

// WithSalesBalance attaches the payouts reader the Super Admin's per-seller view shows.
func (h *Handler) WithSalesBalance(b SalesBalance) *Handler {
	h.balance = b
	return h
}

// Register mounts the ads routes.
func (h *Handler) Register(r chi.Router) {
	// Public: the anon-visible serve projection (no auth, cached) and the measurement endpoint
	// (signed-in user or anonymous device — see subjectKey).
	r.Get("/ads/live", h.live)
	r.Post("/ads/events", h.recordEvent)

	// Signed-in users can merge their device's same-day view/click keys onto their account.
	r.Group(func(g chi.Router) {
		g.Use(auth.Require)
		g.Post("/ads/events/claim", h.claim)
	})

	// Seller + admins: their own campaigns, the rate card read, and the spend summary.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSeller, auth.RoleDistrictAdmin, auth.RoleSuperAdmin))
		g.Get("/ads/slots", h.list)
		g.Get("/ads/slots/{id}", h.get)
		g.Post("/ads/slots", h.request)
		g.Get("/ads/orders", h.orders)
		g.Post("/ads/orders", h.createOrder)
		g.Patch("/ads/orders/{id}", h.updateOrder)
		g.Put("/ads/orders/{id}", h.setOrderStatus)
		g.Get("/ads/rate-card", h.rateCard)
		g.Get("/ads/summary", h.summary)
	})

	// Moderation / platform control: legacy takedown and the Super Admin's rate writes.
	r.Group(func(g chi.Router) {
		g.Use(auth.Require)
		g.Put("/ads/slots/{id}", h.setStatus)
		g.Put("/ads/rate-card", h.setRate)
	})

	// Super Admin per-seller ad management: search a seller, then run their campaigns.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSuperAdmin))
		g.Get("/ads/admin/sellers", h.adminSellers)
		g.Get("/ads/admin/sellers/{sellerId}", h.adminSeller)
		g.Post("/ads/admin/sellers/{sellerId}/orders", h.adminCreateOrder)
	})
}

// districtParam reads the shopper's district code (`?district=`) from a public read. An unknown
// location stays "" and serves no ad: a campaign only serves in the district its store is registered in.
func districtParam(r *http.Request) string {
	return strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("district")))
}

// subjectKey resolves the dedupe identity: an app user wins over a device id. An anonymous caller
// must present a plausible device id, otherwise the event is rejected.
func subjectKey(r *http.Request, deviceID string) string {
	if uid := auth.UserID(r.Context()); uid != "" {
		return "u:" + uid
	}
	deviceID = strings.TrimSpace(deviceID)
	if len(deviceID) < 8 || len(deviceID) > 96 {
		return ""
	}
	for _, ch := range deviceID {
		switch {
		case ch >= 'a' && ch <= 'z', ch >= 'A' && ch <= 'Z', ch >= '0' && ch <= '9', ch == '-', ch == '_':
		default:
			return ""
		}
	}
	return "d:" + deviceID
}

// recordEvent measures an impression/click for a user or device. Impressions are free; a click is
// billed only with a valid impression token for that slot, so a forged POST can never charge a seller.
// Rate-limited per IP. Best-effort: an unknown slot is a no-op, never a 500.
func (h *Handler) recordEvent(w http.ResponseWriter, r *http.Request) {
	var body struct {
		SlotID          string `json:"slotId"`
		Event           string `json:"event"`
		DeviceID        string `json:"deviceId"`
		ImpressionToken string `json:"impressionToken"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	slotID := strings.TrimSpace(body.SlotID)
	event := strings.ToLower(strings.TrimSpace(body.Event))
	if slotID == "" || len(slotID) > 64 || (event != "impression" && event != "click") {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "slotId and a valid event required")
		return
	}
	if !h.limiter.allow(clientIP(r), h.now()) {
		httpx.Fail(w, http.StatusTooManyRequests, "rate_limited", "too many events")
		return
	}
	if event == "click" && !h.signer.Verify(body.ImpressionToken, slotID, h.now()) {
		httpx.Fail(w, http.StatusBadRequest, "invalid_token", "a served impression token is required")
		return
	}
	subject := subjectKey(r, body.DeviceID)
	if subject == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "sign in or supply a deviceId")
		return
	}
	res, err := h.repo.RecordEvent(r.Context(), subject, slotID, event)
	if err != nil && !errors.Is(err, ErrNotFound) {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "could not record event")
		return
	}
	// A billed click moved the campaign's spend: the served projection is now stale.
	if res.Billed {
		h.invalidate(r)
	}
	httpx.JSON(w, http.StatusAccepted, map[string]any{
		"ok": true, "recorded": res.Recorded, "billed": res.Billed, "costPaisa": res.CostPaisa,
	})
}

// clientIP resolves the caller's address for the per-IP event ceiling.
func clientIP(r *http.Request) string {
	if ip := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); ip != "" {
		if first, _, ok := strings.Cut(ip, ","); ok {
			return strings.TrimSpace(first)
		}
		return ip
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return host
	}
	return r.RemoteAddr
}

func (h *Handler) claim(w http.ResponseWriter, r *http.Request) {
	var body struct {
		DeviceID string `json:"deviceId"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	if err := h.repo.Claim(r.Context(), auth.UserID(r.Context()), body.DeviceID); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "could not reconcile device events")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true})
}

// live serves the anon-visible servable-ad projection for a placement/vertical, read-through cached.
// The query already drops a closed store, an out-of-stock item and a district mismatch, so a row that
// cannot be served here is never returned (and so never billed).
func (h *Handler) live(w http.ResponseWriter, r *http.Request) {
	placement := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("slot")))
	if placement != "" && !validPlacement(placement) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid slot")
		return
	}
	vertical := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("app")))
	switch vertical {
	case "", "MART", "FOOD", "PHARMA":
	default:
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid app")
		return
	}
	district := districtParam(r)
	key := cache.AdsLive(placement, vertical, district)
	var cached []LiveAd
	if h.cache.GetJSON(r.Context(), key, &cached) {
		httpx.JSON(w, http.StatusOK, cached)
		return
	}
	ads, err := h.repo.Live(r.Context(), placement, vertical, district)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "ads unavailable")
		return
	}
	h.cache.SetJSON(r.Context(), key, ads, cache.TTLPublicPromo)
	httpx.JSON(w, http.StatusOK, ads)
}

// ---------------------------------------------------------------- legacy sponsored slots

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	sellerID := strings.TrimSpace(r.URL.Query().Get("sellerId"))
	stateCode := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("state")))
	switch auth.Role(r.Context()) {
	case auth.RoleSeller:
		sellerID = auth.SellerID(r.Context())
		stateCode = ""
	case auth.RoleDistrictAdmin:
		stateCode = auth.StateCode(r.Context())
	}
	items, err := h.repo.List(r.Context(), sellerID, stateCode)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "ads unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, items)
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var cached Slot
	if h.cache.GetJSON(r.Context(), cache.AdSlot(id), &cached) {
		if !auth.CanActForSeller(r.Context(), cached.SellerID, cached.StateCode) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "ad slot not found")
			return
		}
		httpx.JSON(w, http.StatusOK, cached)
		return
	}
	s, ok, err := h.repo.ByID(r.Context(), id)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "ads unavailable")
		return
	}
	if !ok || !auth.CanActForSeller(r.Context(), s.SellerID, s.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "ad slot not found")
		return
	}
	h.cache.SetJSON(r.Context(), cache.AdSlot(id), s, cache.TTLAds)
	httpx.JSON(w, http.StatusOK, s)
}

type requestBody struct {
	SellerID  string `json:"sellerId"`
	ProductID string `json:"productId"`
	Placement string `json:"placement"`
	StateCode string `json:"stateCode"`
}

func (h *Handler) request(w http.ResponseWriter, r *http.Request) {
	var req requestBody
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	sellerID := strings.TrimSpace(req.SellerID)
	if auth.Role(r.Context()) == auth.RoleSeller {
		sellerID = auth.SellerID(r.Context())
	}
	productID := strings.TrimSpace(req.ProductID)
	placement := strings.ToUpper(strings.TrimSpace(req.Placement))
	stateCode := strings.ToUpper(strings.TrimSpace(req.StateCode))
	if auth.Role(r.Context()) == auth.RoleDistrictAdmin {
		stateCode = auth.StateCode(r.Context())
	}
	if sellerID == "" || productID == "" || len(productID) > 64 || !validPlacement(placement) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid ad slot request")
		return
	}
	district, sellerState, found, err := h.repo.SellerScope(r.Context(), sellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "ads unavailable")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	if auth.Role(r.Context()) != auth.RoleSeller &&
		!auth.CanActForSellerDistrict(r.Context(), sellerID, district, sellerState) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "seller is outside your scope")
		return
	}
	if sellerState != "" {
		stateCode = sellerState
	}
	s, err := h.repo.Request(r.Context(), Slot{
		SellerID: sellerID, ProductID: productID, Placement: placement, StateCode: stateCode,
	})
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ad_request_failed", "could not request ad slot")
		return
	}
	h.log(r, "AD_REQUEST", "ads.sponsored_slots", s.SlotID, nil, s)
	httpx.JSON(w, http.StatusCreated, s)
}

func (h *Handler) setStatus(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	before, ok, err := h.repo.ByID(r.Context(), id)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "ads unavailable")
		return
	}
	if !ok || (auth.Role(r.Context()) == auth.RoleDistrictAdmin && before.StateCode != auth.StateCode(r.Context())) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "ad slot not found")
		return
	}
	var req struct {
		Status string `json:"status"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.Status = strings.ToUpper(strings.TrimSpace(req.Status))
	if !validStatus(req.Status) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid ad status")
		return
	}
	after, ok, err := h.repo.SetStatus(r.Context(), id, req.Status)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ad_update_failed", "could not update ad slot")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "ad slot not found")
		return
	}
	h.cache.Del(r.Context(), cache.AdSlot(id))
	h.log(r, "AD_"+req.Status, "ads.sponsored_slots", id,
		map[string]string{"status": before.Status}, map[string]string{"status": after.Status})
	httpx.JSON(w, http.StatusOK, after)
}

// ---------------------------------------------------------------- campaigns

// sellerScope resolves the seller a campaign call acts for: a seller is pinned to their own id, an admin
// must name one and is district-checked (the same rule the payouts board applies).
func (h *Handler) sellerScope(w http.ResponseWriter, r *http.Request, requested string) (string, bool) {
	if auth.Role(r.Context()) == auth.RoleSeller {
		return auth.SellerID(r.Context()), true
	}
	sellerID := strings.TrimSpace(requested)
	if sellerID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "sellerId is required")
		return "", false
	}
	district, state, found, err := h.repo.SellerScope(r.Context(), sellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "ads unavailable")
		return "", false
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return "", false
	}
	if !auth.CanActForSellerDistrict(r.Context(), sellerID, district, state) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "seller is outside your scope")
		return "", false
	}
	return sellerID, true
}

// orderBody is the create/update wire shape. Money is paisa; the schedule is RFC3339 ("" starts now
// and runs until the budget is spent).
type orderBody struct {
	SellerID      string   `json:"sellerId"`
	Title         string   `json:"title"`
	BudgetPaisa   int64    `json:"budgetPaisa"`
	DistrictCodes []string `json:"districtCodes"`
	StartsAt      string   `json:"startsAt"`
	EndsAt        string   `json:"endsAt"`
	ItemIDs       []string `json:"itemIds"`
}

func (b orderBody) input() (OrderInput, error) {
	in := OrderInput{
		Title:         strings.TrimSpace(b.Title),
		BudgetPaisa:   b.BudgetPaisa,
		DistrictCodes: b.DistrictCodes,
		ItemIDs:       b.ItemIDs,
	}
	if len(in.ItemIDs) > maxCampaignItems {
		in.ItemIDs = in.ItemIDs[:maxCampaignItems]
	}
	start, err := parseTime(b.StartsAt)
	if err != nil {
		return OrderInput{}, err
	}
	end, err := parseTime(b.EndsAt)
	if err != nil {
		return OrderInput{}, err
	}
	in.StartsAt, in.EndsAt = start, end
	return in, nil
}

// parseTime reads an optional RFC3339 instant; "" is "not set".
func parseTime(v string) (*time.Time, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return nil, nil
	}
	t, err := time.Parse(time.RFC3339, v)
	if err != nil {
		return nil, err
	}
	utc := t.UTC()
	return &utc, nil
}

func (h *Handler) orders(w http.ResponseWriter, r *http.Request) {
	sellerID := strings.TrimSpace(r.URL.Query().Get("sellerId"))
	if auth.Role(r.Context()) == auth.RoleSeller {
		sellerID = auth.SellerID(r.Context())
	}
	list, err := h.repo.ListOrders(r.Context(), sellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "campaigns unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, list)
}

func (h *Handler) createOrder(w http.ResponseWriter, r *http.Request) {
	var body orderBody
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	in, err := body.input()
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid schedule")
		return
	}
	sellerID, ok := h.sellerScope(w, r, body.SellerID)
	if !ok {
		return
	}
	order, err := h.repo.CreateOrder(r.Context(), sellerID, in)
	if err != nil {
		h.failOrder(w, err)
		return
	}
	h.invalidate(r)
	h.log(r, "AD_ORDER_CREATE", "ads.ad_orders", order.OrderID, nil, order)
	httpx.JSON(w, http.StatusCreated, order)
}

// adminCreateOrder launches a campaign for one seller the Super Admin picked (the same three-step
// drawer; billed clicks are deducted from that seller's sales payout, never a wallet).
func (h *Handler) adminCreateOrder(w http.ResponseWriter, r *http.Request) {
	sellerID := strings.TrimSpace(chi.URLParam(r, "sellerId"))
	var body orderBody
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	in, err := body.input()
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid schedule")
		return
	}
	if _, ok := h.sellerScope(w, r, sellerID); !ok {
		return
	}
	order, err := h.repo.CreateOrder(r.Context(), sellerID, in)
	if err != nil {
		h.failOrder(w, err)
		return
	}
	h.invalidate(r)
	h.log(r, "AD_ORDER_CREATE_ADMIN", "ads.ad_orders", order.OrderID, nil, order)
	httpx.JSON(w, http.StatusCreated, order)
}

func (h *Handler) updateOrder(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	before, ok := h.loadOrder(w, r, id)
	if !ok {
		return
	}
	var body orderBody
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	in, err := body.input()
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid schedule")
		return
	}
	after, err := h.repo.UpdateOrder(r.Context(), before.OrderID, in)
	if err != nil {
		h.failOrder(w, err)
		return
	}
	h.invalidate(r)
	h.log(r, "AD_ORDER_EDIT", "ads.ad_orders", id, before, after)
	httpx.JSON(w, http.StatusOK, after)
}

func (h *Handler) setOrderStatus(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	before, ok := h.loadOrder(w, r, id)
	if !ok {
		return
	}
	var body struct {
		Status string `json:"status"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	status := strings.ToUpper(strings.TrimSpace(body.Status))
	switch status {
	case "SCHEDULED", "ACTIVE", "PAUSED", "ENDED":
	default:
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid campaign status")
		return
	}
	after, err := h.repo.SetOrderStatus(r.Context(), id, status)
	if err != nil {
		h.failOrder(w, err)
		return
	}
	h.invalidate(r)
	h.log(r, "AD_ORDER_"+status, "ads.ad_orders", id,
		map[string]string{"status": before.Status}, map[string]string{"status": after.Status})
	httpx.JSON(w, http.StatusOK, after)
}

// loadOrder reads one campaign the caller may act on (seller: own; state admin: own district; super
// admin: any). A campaign outside scope answers 404 rather than confirming it exists.
func (h *Handler) loadOrder(w http.ResponseWriter, r *http.Request, id string) (Order, bool) {
	o, err := h.repo.OrderByID(r.Context(), id)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "campaign not found")
			return Order{}, false
		}
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "campaign unavailable")
		return Order{}, false
	}
	if auth.Role(r.Context()) == auth.RoleSeller && o.SellerID != auth.SellerID(r.Context()) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "campaign not found")
		return Order{}, false
	}
	if auth.Role(r.Context()) == auth.RoleDistrictAdmin {
		district, state, found, err := h.repo.SellerScope(r.Context(), o.SellerID)
		if err != nil || !found || !auth.CanActForSellerDistrict(r.Context(), o.SellerID, district, state) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "campaign not found")
			return Order{}, false
		}
	}
	return o, true
}

// failOrder maps a campaign error to its envelope code (the portal shows the message).
func (h *Handler) failOrder(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		httpx.Fail(w, http.StatusNotFound, "not_found", "campaign not found")
	case errors.Is(err, ErrItemNotOwned):
		httpx.Fail(w, http.StatusForbidden, "forbidden", "a selected item is not yours")
	case errors.Is(err, ErrDistrictNotAllowed):
		httpx.Fail(w, http.StatusForbidden, "forbidden", "you can only target your own district")
	case errors.Is(err, ErrInvalidCampaign), errors.Is(err, ErrInvalidStatus):
		httpx.Fail(w, http.StatusBadRequest, "ad_order_failed", err.Error())
	default:
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "campaign unavailable")
	}
}

// invalidate drops every cached serve projection a campaign change can affect (placement × vertical ×
// district), so a paused/edited/launched campaign is never served from the previous decision.
func (h *Handler) invalidate(r *http.Request) {
	h.cache.DelPrefix(r.Context(), "faazio:v1:ads:live:")
}

// summary returns a seller's sales-deducted spend for a cycle ("" = the current IST cycle).
func (h *Handler) summary(w http.ResponseWriter, r *http.Request) {
	sellerID, ok := h.sellerScope(w, r, r.URL.Query().Get("sellerId"))
	if !ok {
		return
	}
	s, err := h.repo.Summary(r.Context(), sellerID, r.URL.Query().Get("cycle"))
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "summary unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, s)
}

// adminSellers searches the sellers the Super Admin can buy ads for (shop, owner, phone or email).
func (h *Handler) adminSellers(w http.ResponseWriter, r *http.Request) {
	list, err := h.repo.Sellers(r.Context(), r.URL.Query().Get("query"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "sellers unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, list)
}

// adminSeller is the Super Admin's individual view: the shop, its sales-deducted spend for the cycle,
// its payouts-side net balance and every campaign (paused, continued or added here).
func (h *Handler) adminSeller(w http.ResponseWriter, r *http.Request) {
	sellerID := strings.TrimSpace(chi.URLParam(r, "sellerId"))
	if _, ok := h.sellerScope(w, r, sellerID); !ok {
		return
	}
	summary, err := h.repo.Summary(r.Context(), sellerID, r.URL.Query().Get("cycle"))
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "seller unavailable")
		return
	}
	orders, err := h.repo.ListOrders(r.Context(), sellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "campaigns unavailable")
		return
	}
	out := map[string]any{"seller": summary, "orders": orders}
	if h.balance != nil {
		if net, err := h.balance.NetPayable(r.Context(), sellerID); err == nil {
			out["netPayablePaisa"] = net
		}
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (h *Handler) rateCard(w http.ResponseWriter, r *http.Request) {
	rates, err := h.repo.Rates(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "rate card unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, rates)
}

func (h *Handler) setRate(w http.ResponseWriter, r *http.Request) {
	if auth.Role(r.Context()) != auth.RoleSuperAdmin {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "super admin only")
		return
	}
	var body struct {
		Placement     string `json:"placement"`
		Sector        string `json:"sector"`
		CPCPaisa      int64  `json:"cpcPaisa"`
		MinTopupPaisa int64  `json:"minTopupPaisa"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	placement := strings.ToUpper(strings.TrimSpace(body.Placement))
	if !validPlacement(placement) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid placement")
		return
	}
	sector := strings.ToUpper(strings.TrimSpace(body.Sector))
	switch sector {
	case "", "MART", "FOOD", "PHARMA":
	default:
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid sector")
		return
	}
	rate, err := h.repo.UpsertRate(r.Context(), placement, sector, body.CPCPaisa, body.MinTopupPaisa)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "rate_update_failed", err.Error())
		return
	}
	h.invalidate(r)
	h.log(r, "AD_RATE_UPDATE", "ads.rate_card", placement+"/"+sector, nil, rate)
	httpx.JSON(w, http.StatusOK, rate)
}

func (h *Handler) log(r *http.Request, action, entity, entityID string, before, after any) {
	h.logEntity(r, action, entity, entityID, before, after)
}

func (h *Handler) logEntity(r *http.Request, action, entity, entityID string, before, after any) {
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
		role = auth.RoleSuperAdmin
	}
	_ = h.audit.Audit(r.Context(), contracts.AuditEntry{
		ActorID: actorID, ActorRole: role, Action: action,
		Entity: entity, EntityID: entityID,
		Before: marshal(before), After: marshal(after),
	})
}

func marshal(v any) json.RawMessage {
	if v == nil {
		return nil
	}
	b, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	return b
}

func validPlacement(p string) bool {
	switch p {
	case "HOME_TOP", "SPONSORED_SHOWCASE", "SECTOR_RAIL":
		return true
	default:
		return false
	}
}

func validStatus(s string) bool {
	switch s {
	case "REQUESTED", "APPROVED", "REJECTED", "LIVE", "DRAFT":
		return true
	default:
		return false
	}
}
