package ads

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// Handler serves the three seller-buyable product rails (HOME_TOP, SPONSORED_SHOWCASE, SECTOR_RAIL)
// plus the prepaid wallet / CPC campaign engine. Banner heroes are not served here: they are authored
// in the SDUI control plane and read from `GET /sdui/layout`. Every mutation is audited.
type Handler struct {
	repo  *Repo
	cache *cache.Cache
	audit contracts.AuditWriter
}

// NewHandler builds the ads handler.
func NewHandler(repo *Repo, c *cache.Cache, audit contracts.AuditWriter) *Handler {
	return &Handler{repo: repo, cache: c, audit: audit}
}

// Register mounts the ads routes.
func (h *Handler) Register(r chi.Router) {
	// Public: the anon-visible LIVE product-rail projection the app reads (no auth, cached), and the
	// measurement endpoint (signed-in user or anonymous device — see subjectKey).
	r.Get("/ads/live", h.live)
	r.Post("/ads/events", h.recordEvent)

	// Signed-in users can merge their device's same-day view/click keys onto their account.
	r.Group(func(g chi.Router) {
		g.Use(auth.Require)
		g.Post("/ads/events/claim", h.claim)
	})

	// Seller + admins: legacy rail rows, the prepaid wallet, campaigns and the rate card read.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSeller, auth.RoleStateAdmin, auth.RoleSuperAdmin))
		g.Get("/ads/slots", h.list)
		g.Get("/ads/slots/{id}", h.get)
		g.Post("/ads/slots", h.request)
		g.Get("/ads/wallet", h.wallet)
		g.Post("/ads/wallet/topup", h.topup)
		g.Get("/ads/orders", h.orders)
		g.Post("/ads/orders", h.createOrder)
		g.Put("/ads/orders/{id}", h.setOrderStatus)
		g.Get("/ads/rate-card", h.rateCard)
	})

	// Moderation / platform control: legacy takedown, rate writes and the all-seller board.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleStateAdmin, auth.RoleSuperAdmin))
		g.Put("/ads/slots/{id}", h.setStatus)
		g.Put("/ads/rate-card", h.setRate)
		g.Get("/ads/admin/overview", h.adminOverview)
	})
}

// districtParam reads the shopper's district code (`?district=`) from a public read. Unknown
// location stays "" so untargeted campaigns still serve.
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

// recordEvent measures an impression/click for a user or device. Impressions are free; a unique
// valid click debits the seller wallet. Best-effort: an unknown slot is a no-op, never a 500.
func (h *Handler) recordEvent(w http.ResponseWriter, r *http.Request) {
	var body struct {
		SlotID   string `json:"slotId"`
		Event    string `json:"event"`
		DeviceID string `json:"deviceId"`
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
	httpx.JSON(w, http.StatusAccepted, map[string]any{
		"ok": true, "recorded": res.Recorded, "billed": res.Billed, "costPaisa": res.CostPaisa,
	})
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

// live serves the anon-visible LIVE ad projection for a placement, read-through cached. The DB
// query already drops closed/out-of-stock items so a sold-out seller never renders (or bills).
func (h *Handler) live(w http.ResponseWriter, r *http.Request) {
	placement := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("slot")))
	if placement != "" && !validPlacement(placement) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid slot")
		return
	}
	district := districtParam(r)
	key := cache.AdsLive(placement, district)
	var cached []LiveAd
	if h.cache.GetJSON(r.Context(), key, &cached) {
		httpx.JSON(w, http.StatusOK, cached)
		return
	}
	ads, err := h.repo.Live(r.Context(), placement, district)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "ads unavailable")
		return
	}
	h.cache.SetJSON(r.Context(), key, ads, cache.TTLPublicPromo)
	httpx.JSON(w, http.StatusOK, ads)
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	sellerID := strings.TrimSpace(r.URL.Query().Get("sellerId"))
	stateCode := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("state")))
	switch auth.Role(r.Context()) {
	case auth.RoleSeller:
		sellerID = auth.SellerID(r.Context())
		stateCode = ""
	case auth.RoleStateAdmin:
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
	if auth.Role(r.Context()) == auth.RoleStateAdmin {
		stateCode = auth.StateCode(r.Context())
	}
	if sellerID == "" || productID == "" || len(productID) > 64 || !validPlacement(placement) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid ad slot request")
		return
	}
	owned, err := h.repo.ProductOwnedBy(r.Context(), productID, sellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "ads unavailable")
		return
	}
	if !owned {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "product does not belong to this seller")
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
	if auth.Role(r.Context()) != auth.RoleSeller && !auth.CanActForSellerDistrict(r.Context(), sellerID, district, sellerState) {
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
	if !ok || (auth.Role(r.Context()) == auth.RoleStateAdmin && before.StateCode != auth.StateCode(r.Context())) {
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
	h.cache.Del(r.Context(), cache.AdSlot(id), cache.AdsLive(after.Placement, ""))
	h.log(r, "AD_"+req.Status, "ads.sponsored_slots", id,
		map[string]string{"status": before.Status}, map[string]string{"status": after.Status})
	httpx.JSON(w, http.StatusOK, after)
}

// ---------------------------------------------------------------- wallet + campaigns

// scopeSeller resolves the seller a wallet/campaign call acts for. A seller is pinned to their own
// id; an admin must name one and is district-checked.
func (h *Handler) scopeSeller(w http.ResponseWriter, r *http.Request, requested string) (string, bool) {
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

func (h *Handler) wallet(w http.ResponseWriter, r *http.Request) {
	sellerID, ok := h.scopeSeller(w, r, r.URL.Query().Get("sellerId"))
	if !ok {
		return
	}
	wl, err := h.repo.Wallet(r.Context(), sellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "wallet unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, wl)
}

func (h *Handler) topup(w http.ResponseWriter, r *http.Request) {
	if auth.Role(r.Context()) != auth.RoleSeller {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "only the seller can top up the ad wallet")
		return
	}
	var body struct {
		AmountPaisa int64  `json:"amountPaisa"`
		Note        string `json:"note"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	sellerID := auth.SellerID(r.Context())
	wl, err := h.repo.Topup(r.Context(), sellerID, body.AmountPaisa, body.Note)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "topup_failed", err.Error())
		return
	}
	h.log(r, "AD_WALLET_TOPUP", "ads.wallets", sellerID, nil,
		map[string]any{"amountPaisa": body.AmountPaisa, "balancePaisa": wl.BalancePaisa})
	httpx.JSON(w, http.StatusOK, wl)
}

func (h *Handler) orders(w http.ResponseWriter, r *http.Request) {
	role := auth.Role(r.Context())
	sellerID := ""
	if role == auth.RoleSeller {
		sellerID = auth.SellerID(r.Context())
	} else {
		sellerID = strings.TrimSpace(r.URL.Query().Get("sellerId"))
	}
	list, err := h.repo.ListOrders(r.Context(), sellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "campaigns unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, list)
}

func (h *Handler) createOrder(w http.ResponseWriter, r *http.Request) {
	if auth.Role(r.Context()) != auth.RoleSeller {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "only the seller can launch a campaign")
		return
	}
	var body struct {
		BudgetPaisa   int64     `json:"budgetPaisa"`
		DistrictCodes []string  `json:"districtCodes"`
		Items         []NewItem `json:"items"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	for i := range body.Items {
		body.Items[i].Placement = strings.ToUpper(strings.TrimSpace(body.Items[i].Placement))
	}
	order, err := h.repo.CreateOrder(r.Context(), auth.SellerID(r.Context()), body.BudgetPaisa, body.DistrictCodes, body.Items)
	if err != nil {
		switch {
		case errors.Is(err, ErrWalletEmpty):
			httpx.Fail(w, http.StatusPaymentRequired, "wallet_low", "top up the ad wallet to cover this budget")
		case errors.Is(err, ErrProductNotOwned):
			httpx.Fail(w, http.StatusForbidden, "forbidden", "a selected product is not yours")
		case errors.Is(err, ErrDistrictNotAllowed):
			httpx.Fail(w, http.StatusForbidden, "forbidden", "you can only target your own district")
		default:
			httpx.Fail(w, http.StatusBadRequest, "ad_order_failed", err.Error())
		}
		return
	}
	h.log(r, "AD_ORDER_CREATE", "ads.ad_orders", order.OrderID, nil, order)
	httpx.JSON(w, http.StatusCreated, order)
}

func (h *Handler) setOrderStatus(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	before, err := h.repo.OrderByID(r.Context(), id)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "campaign not found")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "campaign unavailable")
		return
	}
	if auth.Role(r.Context()) == auth.RoleSeller && before.SellerID != auth.SellerID(r.Context()) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "campaign not found")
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
	case "ACTIVE", "PAUSED", "ENDED":
	default:
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid campaign status")
		return
	}
	after, err := h.repo.SetOrderStatus(r.Context(), id, status)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "campaign not found")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "campaign unavailable")
		return
	}
	// Invalidate every placement × district permutation a shopper may have cached.
	h.cache.DelPrefix(r.Context(), "faazio:v1:ads:live:")
	h.log(r, "AD_ORDER_"+status, "ads.ad_orders", id,
		map[string]string{"status": before.Status}, map[string]string{"status": after.Status})
	httpx.JSON(w, http.StatusOK, after)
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
	h.log(r, "AD_RATE_UPDATE", "ads.rate_card", placement+"/"+sector, nil, rate)
	httpx.JSON(w, http.StatusOK, rate)
}

func (h *Handler) adminOverview(w http.ResponseWriter, r *http.Request) {
	wallets, err := h.repo.Wallets(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "wallets unavailable")
		return
	}
	orders, err := h.repo.ListOrders(r.Context(), "")
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "campaigns unavailable")
		return
	}
	rates, err := h.repo.Rates(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "ads_unavailable", "rate card unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"wallets": wallets, "orders": orders, "rates": rates,
	})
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
