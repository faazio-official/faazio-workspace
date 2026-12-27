package checkout

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/geo"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/storehours"
	"github.com/faazio/server/gateway/internal/platform/taxmath"
	"github.com/faazio/server/gateway/internal/pricing"
	"github.com/jackc/pgx/v5"
)

// coinsPerRupee is the redemption rate (100 coins = ₹1) — mirrors @data/rewards COIN_REDEEM_RATE.
// 1 coin = 1 paisa of value (100 paisa/rupee ÷ 100 coins/rupee).
const coinsPerRupee = 100

// ErrEmptyItems is returned for an order with no line items.
// maxTipPaisa caps the optional delivery tip at ₹1,000 so a bad client payload cannot inflate what
// the rider collects at the door.
const maxTipPaisa int64 = 100000

var ErrEmptyItems = errors.New("order has no items")

// ErrInsufficientStock is returned when an item cannot be reserved.
var ErrInsufficientStock = errors.New("insufficient stock")

// ErrOutOfStock is returned when a `directory.menus` dish is ordered while the seller has it marked
// Out of stock. A dish is made to order and has no inventory.stock row, so its own toggle is the
// only authority; the handler maps this to 409 out_of_stock, the same code the catalogue's stock
// refusal uses, so the phone can grey the line either way.
var ErrOutOfStock = errors.New("item is out of stock")

// ErrStoreClosed is returned when an item's store is outside its active hours (0155). The customer
// app greys the store out, but the window is enforced here so a stale client cannot order anyway.
var ErrStoreClosed = errors.New("store is outside its active hours")

// ErrItemUnavailable is returned when an item carries its own IST selling windows (0195) and the
// order is placed outside all of them. The customer app hides/greys the card; this gate stops a
// stale cart from buying it anyway.
var ErrItemUnavailable = errors.New("item is outside its selling windows")

// ItemUnavailableError names the line that closed and when it reopens, so the 409 can tell the
// shopper which item to remove instead of a bare "an item is unavailable". It unwraps to
// ErrItemUnavailable, so existing errors.Is checks keep working.
type ItemUnavailableError struct {
	ProductID string
	Name      string
	NextAt    string
}

func (e *ItemUnavailableError) Error() string {
	name := e.Name
	if name == "" {
		name = e.ProductID
	}
	if e.NextAt == "" {
		return fmt.Sprintf("checkout: %s is outside its selling windows", name)
	}
	return fmt.Sprintf("checkout: %s is outside its selling windows (opens %s)", name, e.NextAt)
}

func (e *ItemUnavailableError) Unwrap() error { return ErrItemUnavailable }

// ErrUnserviceableDistrict is returned when the delivery address sits in a different district from
// one or more of the cart's stores — the cart cannot be delivered as-is.
var ErrUnserviceableDistrict = errors.New("store is outside the delivery district")

// ErrAddressNotOwned is returned when the supplied addressId does not belong to the caller.
var ErrAddressNotOwned = errors.New("address does not belong to user")

// ErrIdempotencyConflict is returned when a concurrent order already claimed the idempotency key:
// the caller must replay the existing order instead of placing a second one.
var ErrIdempotencyConflict = errors.New("order already placed for this idempotency key")

// ErrInsufficientCoins is returned when a redemption exceeds the caller's server-held balance.
// The payment amount is settled server-side, so the client can never mint free value by asserting
// more coins than it owns.
var ErrInsufficientCoins = errors.New("insufficient coins")

// ErrCoinsNotRedeemable is returned when coins are offered on an order whose app_brand is not the
// one the rewards program allows (rewards.rates.redeem_app, FOOD by default): coins are earned on
// every app but can only be spent on that one.
var ErrCoinsNotRedeemable = errors.New("coins can only be redeemed on food orders")

// ErrInvalidCoupon is returned when a supplied coupon code fails server-side validation at
// settlement (unknown/expired/sector/state/min-order). The client must never apply a discount the
// server did not rule valid.
var ErrInvalidCoupon = errors.New("coupon not valid for this order")

// ErrInvalidDiscountCard is returned when the caller asked to spend a streak discount card but has
// no active card (or combined it with a coupon). The client must never receive a discount it did not
// hold, so this fails the order rather than silently charging the undiscounted total.
var ErrInvalidDiscountCard = errors.New("discount card not valid for this order")

// ErrRxNotPayable is returned when a prescription cannot be turned into a payable order: it has no
// seller quote yet, or it is already fulfilled/cancelled. Paying a prescription is only meaningful
// once the pharmacy has priced it.
var ErrRxNotPayable = errors.New("prescription is not ready to pay")

// ErrInvalidAddon is returned when a selected add-on is not ACTIVE or not linked to the ordered dish.
var ErrInvalidAddon = errors.New("invalid add-on selection")

// PlaceOrderRequest is the POST /orders body.
type PlaceOrderRequest struct {
	Items []struct {
		ProductID string `json:"productId"`
		Qty       int64  `json:"qty"`
		// AddonIDs are the selected add-on ids for this line. The server re-validates that each is
		// ACTIVE and linked to the ordered dish, then re-prices from directory.addons — the client
		// never dictates the add-on price.
		AddonIDs []string `json:"addonIds,omitempty"`
	} `json:"items"`
	AddressID      string          `json:"addressId"`
	Fulfillment    string          `json:"fulfillment"`
	IdempotencyKey string          `json:"idempotencyKey"`
	Pickup         json.RawMessage `json:"pickup,omitempty"`
	Pickups        json.RawMessage `json:"pickups,omitempty"`
	PaymentMethod  string          `json:"paymentMethod,omitempty"`
	CoinsRedeemed  int64           `json:"coinsRedeemed,omitempty"`
	// CouponCode + StateCode are optional. When CouponCode is set the server re-validates it against
	// the order's app (derived from the products) and settles the discount authoritatively — the
	// client's applied discount is display-only.
	CouponCode string `json:"couponCode,omitempty"`
	StateCode  string `json:"stateCode,omitempty"`
	// UseDiscountCard spends the caller's server-held streak discount card. The server reads the
	// percent from rewards.balances, applies it once, and clears the card after the order commits.
	// Mutually exclusive with CouponCode (the client offers one discount at a time).
	UseDiscountCard bool `json:"useDiscountCard,omitempty"`
	// Tip is the optional delivery tip in whole rupees. It is charged to the customer separately
	// from the invoice (no GST, no rewards) and copied to the delivery job as the rider's money.
	Tip int64 `json:"tip,omitempty"`
	// Attribution carries the last-clicked sponsored slot id (closed-loop ads). Best-effort.
	Attribution struct {
		SlotID string `json:"slotId,omitempty"`
	} `json:"attribution,omitempty"`
	// DeliveryLocation is the customer's live fix at placement (delivery fulfillment only). It is
	// persisted for order-ready auto-dispatch; self-pickup orders leave it empty.
	DeliveryLocation *struct {
		Latitude  float64 `json:"latitude"`
		Longitude float64 `json:"longitude"`
	} `json:"deliveryLocation,omitempty"`
}

// Service orchestrates order placement with the idempotency lock + stock decrement.
type Service struct {
	repo    *Repo
	stock   contracts.StockWriter
	rewards contracts.RewardsWriter
	// rewardCoins reads the server-held balance so a redemption can never exceed it. Optional: the
	// rewards repo implements both writer and reader, so it is wired by type assertion below.
	rewardCoins contracts.RewardsReader
	// rewardPolicy tells checkout which app_brand may spend coins (rewards.rates.redeem_app). Optional
	// and wired by type assertion like the readers below.
	rewardPolicy contracts.RewardsPolicy
	// rewardCard reads/consumes the streak discount card. Optional: absent in unit contexts.
	rewardCard         contracts.RewardsCardReader
	rewardCardConsumer contracts.RewardsCardConsumer
	coupons            contracts.CouponValidator
	discounts          contracts.DiscountReader
	ads                contracts.AdAttributor
	surge              contracts.SurgeReader
	weather            contracts.WeatherChecker
	festivals          contracts.FestivalLookup
	cache              *cache.Cache
	logger             *slog.Logger
	// routes resolves the quote-locked checkout road distance (Google Routes Essentials with
	// the H3 fallback). Nil keeps the local H3 road estimate in unit contexts.
	routes RouteProvider
}

// RouteProvider resolves the quote-locked road distance for one store pin → drop fix. It is
// wired in the composition root to geo.RoutesProvider; checkout never calls Google directly.
type RouteProvider interface {
	ResolveShortestDriveDistance(ctx context.Context, originLat, originLng, destLat, destLng float64) (geo.RouteResult, error)
}

// WithRouteProvider wires the road-distance resolver (15-minute quote lock + 68k hard cap).
func (s *Service) WithRouteProvider(routes RouteProvider) *Service {
	s.routes = routes
	return s
}

// resolveRoadLeg returns the checkout road distance for one store → drop leg. With no resolver
// wired it falls back to the free H3 road estimate; a wired resolver already falls back to H3
// on its own missing key / cap / provider failure.
func (s *Service) resolveRoadLeg(ctx context.Context, originLat, originLng, destLat, destLng float64) (distanceKm float64, provider, quoteHash string, err error) {
	if s.routes == nil {
		preview := geo.PreviewRoute(originLat, originLng, destLat, destLng)
		return preview.DistanceKm, preview.Provider, preview.QuoteHash, nil
	}
	result, err := s.routes.ResolveShortestDriveDistance(ctx, originLat, originLng, destLat, destLng)
	if err != nil {
		return 0, "", "", err
	}
	return result.DistanceKm, result.Provider, result.QuoteHash, nil
}

// NewService builds the checkout service. rewards/coupons/discounts/ads/surge/weather/festivals may
// be nil (disabled / unit contexts); pricing then falls back to the base rate card with no surges.
func NewService(repo *Repo, stock contracts.StockWriter, cache *cache.Cache, rewards contracts.RewardsWriter, coupons contracts.CouponValidator, discounts contracts.DiscountReader, ads contracts.AdAttributor, surge contracts.SurgeReader, weather contracts.WeatherChecker, festivals contracts.FestivalLookup) *Service {
	s := &Service{
		repo: repo, stock: stock, cache: cache, rewards: rewards, coupons: coupons, discounts: discounts,
		ads: ads, surge: surge, weather: weather, festivals: festivals,
		logger: slog.Default(),
	}
	if reader, ok := rewards.(contracts.RewardsReader); ok {
		s.rewardCoins = reader
	}
	if policy, ok := rewards.(contracts.RewardsPolicy); ok {
		s.rewardPolicy = policy
	}
	if reader, ok := rewards.(contracts.RewardsCardReader); ok {
		s.rewardCard = reader
	}
	if consumer, ok := rewards.(contracts.RewardsCardConsumer); ok {
		s.rewardCardConsumer = consumer
	}
	return s
}

// ValidateCoins rejects a redemption larger than the caller's server-held balance. A non-positive
// request is always valid. When no rewards reader is wired (unit contexts), validation is skipped.
func (s *Service) ValidateCoins(ctx context.Context, userID string, coins int64) error {
	if coins <= 0 || s.rewardCoins == nil {
		return nil
	}
	balance, err := s.rewardCoins.Coins(ctx, userID)
	if err != nil {
		return err
	}
	if coins > balance {
		return ErrInsufficientCoins
	}
	return nil
}

// RedeemableApp reports the app_brand on which coins may be spent ("" = unrestricted, e.g. when no
// rewards policy is wired in a unit context).
func (s *Service) RedeemableApp(ctx context.Context) string {
	if s.rewardPolicy == nil {
		return ""
	}
	return s.rewardPolicy.RedeemApp(ctx)
}

// derefStr returns the pointed-to string or "" for a nil pointer.
func derefStr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func validLatitude(v float64) bool { return v >= -90 && v <= 90 }

func validLongitude(v float64) bool { return v >= -180 && v <= 180 }

// discountedUnitPaisa applies an active festival discount (percent off) to a catalog price. A
// discount outside (0,100) is ignored, so a malformed value can never raise the price.
func discountedUnitPaisa(pricePaisa int64, discountPercent int) int64 {
	if discountPercent <= 0 || discountPercent >= 100 {
		return pricePaisa
	}
	return pricePaisa * int64(100-discountPercent) / 100
}

// customerDeliveryFeePaisa applies a free-delivery coupon to the customer's delivery line. A
// negative fee is clamped to zero; the rider payout is unaffected (it reuses the stored basis).
func customerDeliveryFeePaisa(feePaisa int64, freeDelivery bool) int64 {
	if freeDelivery || feePaisa < 0 {
		return 0
	}
	return feePaisa
}

// discountCardPaisa mirrors the client's `Math.round(subtotalRupees * percent / 100)` so the
// settled invoice matches the discount the customer saw to the rupee. Discounts are whole rupees.
func discountCardPaisa(subtotalRupees, percent int64) int64 {
	if subtotalRupees <= 0 || percent <= 0 {
		return 0
	}
	return ((subtotalRupees*percent + 50) / 100) * 100
}

// priceAddons re-validates the selected add-ons against the ordered dish and returns the line
// snapshots plus their paisa total (per-unit add-on price × line qty). Unknown, delisted or
// unlinked add-ons fail the whole order — the client price is never trusted.
func (s *Service) priceAddons(ctx context.Context, venueID, dishID string, qty int64, ids []string) ([]OrderLineAddon, int64, error) {
	if len(ids) == 0 {
		return nil, 0, nil
	}
	seen := make(map[string]struct{}, len(ids))
	unique := make([]string, 0, len(ids))
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		unique = append(unique, id)
	}
	if len(unique) == 0 {
		return nil, 0, nil
	}
	if len(unique) > 20 {
		return nil, 0, ErrInvalidAddon
	}
	snaps, err := s.repo.AddonSnapshots(ctx, venueID, dishID, unique)
	if err != nil {
		return nil, 0, err
	}
	out := make([]OrderLineAddon, 0, len(unique))
	var totalPaisa int64
	for _, id := range unique {
		snap, ok := snaps[id]
		if !ok {
			return nil, 0, ErrInvalidAddon
		}
		out = append(out, OrderLineAddon{
			AddonID:   snap.ID,
			Name:      snap.Name,
			UnitPrice: snap.PricePaisa / 100,
			Qty:       qty,
		})
		totalPaisa += snap.PricePaisa * qty
	}
	return out, totalPaisa, nil
}

// CreateOrder places an order: idempotency lock → price → stock decrement → insert.
func (s *Service) CreateOrder(ctx context.Context, userID string, req PlaceOrderRequest) (Order, error) {
	if len(req.Items) == 0 {
		return Order{}, ErrEmptyItems
	}
	// Replay: a completed order for this key returns as-is (no snapshots, no decrements).
	if req.IdempotencyKey != "" {
		if orderID, found, err := s.repo.OrderByIdempotencyKey(ctx, userID, req.IdempotencyKey); err != nil {
			return Order{}, err
		} else if found {
			if existing, ok, err := s.repo.OrderByID(ctx, orderID); err != nil {
				return Order{}, err
			} else if ok {
				return existing, nil
			}
		}
		lockKey := cache.Idempotency(req.IdempotencyKey)
		if err := s.cache.AcquireLock(ctx, lockKey, 300*time.Second); err != nil {
			return Order{}, err
		}
		defer s.cache.ReleaseLock(ctx, lockKey)
	}
	// Server-side address ownership: never let a caller ship to someone else's address.
	if req.AddressID != "" {
		owned, err := s.repo.OwnsAddress(ctx, userID, req.AddressID)
		if err != nil {
			return Order{}, err
		}
		if !owned {
			return Order{}, ErrAddressNotOwned
		}
	}

	ids := make([]string, 0, len(req.Items))
	for _, it := range req.Items {
		ids = append(ids, it.ProductID)
	}
	snapshots, err := s.repo.ProductSnapshots(ctx, ids)
	if err != nil {
		return Order{}, err
	}
	if err := CheckVerticalMix(snapshots, ids); err != nil {
		return Order{}, err
	}
	if err := CheckDrugSchedules(snapshots, ids); err != nil {
		return Order{}, err
	}
	for _, it := range req.Items {
		snap, ok := snapshots[it.ProductID]
		if !ok {
			continue
		}
		if err := CheckItemQty(it.ProductID, it.Qty, snap.StockMinQty, snap.StockMaxQty); err != nil {
			return Order{}, err
		}
	}
	// A seller the Super Admin is removing still shows on old carts, but can never take a new order.
	drainIDs := make([]string, 0, len(snapshots))
	for _, snap := range snapshots {
		if snap.SellerID != "" {
			drainIDs = append(drainIDs, snap.SellerID)
		}
	}
	if deleting, derr := s.repo.DeletingSellerAmong(ctx, drainIDs); derr != nil {
		return Order{}, derr
	} else if deleting {
		return Order{}, contracts.ErrSellerDeleting
	}

	// District red line: a store outside the delivery address's district cannot serve this cart.
	if req.AddressID != "" {
		district, err := s.repo.AddressDistrict(ctx, userID, req.AddressID)
		if err != nil {
			return Order{}, err
		}
		if district != "" {
			for _, it := range req.Items {
				snap, ok := snapshots[it.ProductID]
				if !ok {
					continue
				}
				storeID := snap.VenueID
				if snap.StoreID != nil && *snap.StoreID != "" {
					storeID = *snap.StoreID
				}
				if storeID == "" {
					continue
				}
				out, err := s.repo.StoreOutOfDistrict(ctx, storeID, district)
				if err != nil {
					return Order{}, err
				}
				if out {
					return Order{}, ErrUnserviceableDistrict
				}
			}
		}
	}

	// Festival discounts are part of the price the shopper sees, so the server must honor them at
	// settlement too. A failure here aborts the order rather than silently charging the base price.
	discountByID := map[string]int{}
	if s.discounts != nil {
		active, err := s.discounts.ActiveDiscounts(ctx, ids)
		if err != nil {
			return Order{}, err
		}
		for _, a := range active {
			discountByID[a.ProductID] = a.DiscountPercent
		}
	}

	// Tax config is loaded once per order: the category rates and the singleton platform rate card.
	platformRates, err := s.repo.PlatformRates(ctx)
	if err != nil {
		return Order{}, err
	}
	categoryRates, err := s.repo.TaxRates(ctx)
	if err != nil {
		return Order{}, err
	}

	lines := make([]OrderLineItem, 0, len(req.Items))
	type pricedLine struct {
		grossPaisa int64
		ratePct    int
		productID  string
		name       string
		sellerID   string
		storeID    string
		hsnCode    string
	}
	priced := make([]pricedLine, 0, len(req.Items))
	vendorSet := map[string]struct{}{}
	sellerSet := map[string]struct{}{}
	orderApp := ""
	totalRupees := int64(0)
	for i, it := range req.Items {
		snap, ok := snapshots[it.ProductID]
		if !ok {
			return Order{}, fmt.Errorf("unknown product %s", it.ProductID)
		}
		qty := it.Qty
		if qty <= 0 || qty > 99 {
			return Order{}, errors.New("invalid quantity")
		}
		if orderApp == "" && snap.App != "" {
			orderApp = snap.App
		}
		// Money is computed in paisa (the catalog truth); the line item wire shape stays rupees.
		unitPaisa := discountedUnitPaisa(snap.PricePaisa, discountByID[it.ProductID])
		venueID := snap.VenueID
		if venueID == "" {
			venueID = derefStr(snap.StoreID)
		}
		lineAddons, addonTotalPaisa, err := s.priceAddons(ctx, venueID, it.ProductID, qty, it.AddonIDs)
		if err != nil {
			return Order{}, err
		}
		grossPaisa := qty*unitPaisa + addonTotalPaisa
		unit := unitPaisa / 100
		storeID := derefStr(snap.StoreID)
		lines = append(lines, OrderLineItem{
			LineID:    fmt.Sprintf("%s-l%d", newOrderID(), i+1),
			ProductID: it.ProductID,
			Name:      snap.Name,
			// The option label rides on the line so seller packing and the rider's route show
			// "Ghee · 250 g" for each pack, instead of the same name twice at two prices.
			Variant:   snap.VariantLabel,
			Qty:       qty,
			UnitPrice: unit,
			Addons:    lineAddons,
			// StoreID is persisted on the line (0078) so the payout board can charge this store's
			// own platform_fee_pct on this line's gross instead of guessing from vendor_store_ids[1].
			StoreID: storeID,
		})
		totalRupees += qty*unit + addonTotalPaisa/100
		priced = append(priced, pricedLine{
			grossPaisa: grossPaisa,
			ratePct:    taxRateFor(categoryRates, snap.App, snap.TaxonomyCategoryID),
			productID:  it.ProductID,
			name:       snap.Name,
			sellerID:   snap.SellerID,
			storeID:    storeID,
			hsnCode:    snap.HSNCode,
		})
		if snap.SellerID != "" {
			sellerSet[snap.SellerID] = struct{}{}
		}
		if snap.StoreID != nil && *snap.StoreID != "" {
			vendorSet[*snap.StoreID] = struct{}{}
		}
	}

	sellerIDs := make([]string, 0, len(sellerSet))
	for id := range sellerSet {
		sellerIDs = append(sellerIDs, id)
	}
	profiles, err := s.repo.SellerTaxProfiles(ctx, sellerIDs)
	if err != nil {
		return Order{}, err
	}
	// The platform fee is a property of the vendor shop (0069), not the seller account, so it is
	// resolved per vendor_store_id. seller profiles remain the invoicing identity.
	storeIDs := make([]string, 0, len(vendorSet))
	for id := range vendorSet {
		storeIDs = append(storeIDs, id)
	}
	storeFees, err := s.repo.StoreFeeProfiles(ctx, storeIDs)
	if err != nil {
		return Order{}, err
	}
	itemIDs := make([]string, 0, len(priced))
	for _, p := range priced {
		itemIDs = append(itemIDs, p.productID)
	}
	itemSlots, err := s.repo.ItemSlots(ctx, itemIDs, storeIDs)
	if err != nil {
		return Order{}, err
	}
	itemTimingOnly, err := s.repo.ItemTimingOnly(ctx, itemIDs, storeIDs)
	if err != nil {
		return Order{}, err
	}
	taxLines := make([]taxmath.Line, 0, len(priced))
	for _, p := range priced {
		if p.storeID == "" {
			return Order{}, fmt.Errorf("checkout: product %q has no vendor store", p.productID)
		}
		sf, ok := storeFees[p.storeID]
		if !ok || sf.PlatformFeePct <= 0 {
			return Order{}, fmt.Errorf("checkout: vendor store %q has no platform fee", p.storeID)
		}
		// Active hours gate (0155): MART / FOOD / PHARMA refuse an instant order outside the seller's
		// window. Checkout carries no schedule slot yet, so every placement is an instant one.
		// The seller's manual switch (0199) outranks the window — a paused shop refuses every order,
		// and its 0213 pause expiry lifts it on its own; a running temporary hours override (0213)
		// opens it outside the window. Kitchen Rush Mode is NOT an open reason: it only adds prep time
		// to a kitchen that is already open. The publication gate (0201) is the same red line.
		if !sf.IsLive || sf.ApprovalStatus != "ACTIVE" {
			return Order{}, fmt.Errorf("%w: store %s", ErrStoreClosed, p.storeID)
		}
		if !storehours.IsOpen(sf.ManualClosed, sf.PausedUntil, sf.OpenOverrideUntil, sf.OpenTime, sf.CloseTime, time.Now()) {
			return Order{}, fmt.Errorf("%w: store %s", ErrStoreClosed, p.storeID)
		}
		// Per-item windows (0195): a dish with its own slots is refused outside them even while the
		// store is open. An item that inherits the store window is judged by the same rule with its
		// shop's pause/override inputs, so an hours-override cart line is no longer refused here as
		// `item_unavailable` while the card reads "open".
		if slots, ok := itemSlots[p.storeID+"/"+p.productID]; ok {
			if available, next := storehours.IsItemAvailableTimed(sf.ManualClosed, sf.PausedUntil,
				sf.OpenOverrideUntil, sf.OpenTime, sf.CloseTime, slots,
				itemTimingOnly[p.storeID+"/"+p.productID], time.Now()); !available {
				return Order{}, &ItemUnavailableError{ProductID: p.productID, Name: p.name, NextAt: next}
			}
		} else if slots, ok := itemSlots[p.productID]; ok {
			if available, next := storehours.IsItemAvailableTimed(sf.ManualClosed, sf.PausedUntil,
				sf.OpenOverrideUntil, sf.OpenTime, sf.CloseTime, slots,
				itemTimingOnly[p.productID], time.Now()); !available {
				return Order{}, &ItemUnavailableError{ProductID: p.productID, Name: p.name, NextAt: next}
			}
		}
		taxLines = append(taxLines, taxmath.Line{
			GrossPaisa: p.grossPaisa, GSTRatePct: p.ratePct, PlatformFeePct: sf.PlatformFeePct,
			HSNCode: p.hsnCode,
		})
	}
	// The prep promise (0213): the worst shop's published prep estimate plus its active Food rush
	// buffer, frozen on the order now so a rush that starts (or ends) later never rewrites an order
	// that is already being cooked.
	estimatedPrepMins := 0
	for _, sf := range storeFees {
		if mins := EstimatedPrepMins(sf, time.Now()); mins > estimatedPrepMins {
			estimatedPrepMins = mins
		}
	}

	// Delivery fee is dynamic: PICKUP waives it; DELIVERY distances the order's pinned stores to
	// the customer's live drop fix (the 15-minute quote-locked road distance, H3 fallback),
	// resolves the drop zone and applies the rate card plus the active night/weather/festival
	// surges. The same breakdown is stored on the order so the rider payout reuses the
	// customer-paid surges 1:1. With no live fix the base card applies.
	deliverySettings, err := s.repo.DeliveryFeeSettings(ctx)
	if err != nil {
		return Order{}, err
	}
	deliveryPrice := pricing.PriceBreakdown{}
	routeProvider := geo.RouteH3Fallback
	quoteHash := ""
	// The furthest store's zone pricing override (0258) applies to the delivery bill; a missing
	// override keeps the district/global rate card.
	effectiveSettings := deliverySettings
	if req.Fulfillment != "PICKUP" {
		distanceKm := 0.0
		cellID := ""
		if req.DeliveryLocation != nil && validLatitude(req.DeliveryLocation.Latitude) && validLongitude(req.DeliveryLocation.Longitude) {
			lat, lng := req.DeliveryLocation.Latitude, req.DeliveryLocation.Longitude
			cellID = geo.GeoCell(lat, lng)
			storeIDs := make([]string, 0, len(vendorSet))
			for id := range vendorSet {
				storeIDs = append(storeIDs, id)
			}
			coords, err := s.repo.StoreCoordinates(ctx, storeIDs)
			if err != nil {
				return Order{}, err
			}
			// Charge for the furthest store in a multi-store order (honest worst case). Each leg
			// resolves through the 15-minute checkout quote lock, so an order placed inside the
			// checkout window reuses the quoted road distance with no second Google call.
			for storeID, c := range coords {
				legKm, legProvider, _, legErr := s.resolveRoadLeg(ctx, c.Latitude, c.Longitude, lat, lng)
				if legErr != nil {
					return Order{}, legErr
				}
				if legKm > distanceKm {
					distanceKm = legKm
					routeProvider = legProvider
					quoteHash = geo.QuoteHashForStore(storeID, c.Latitude, c.Longitude, lat, lng)
					effectiveSettings = s.zonePricingFor(ctx, deliverySettings, geo.GeoCell(c.Latitude, c.Longitude))
				}
			}
		}
		deliveryPrice, err = s.priceDelivery(ctx, distanceKm, effectiveSettings, time.Now(), cellID)
		if err != nil {
			return Order{}, err
		}
	}
	orderDeliveryFeePaisa := deliveryPrice.TotalPaisa

	coins := req.CoinsRedeemed
	if coins < 0 {
		coins = 0
	}
	// Reject a redemption the caller does not actually hold before reserving stock or settling money.
	if err := s.ValidateCoins(ctx, userID, coins); err != nil {
		return Order{}, err
	}
	// Coins are earned on every app but spent on one only (rewards.rates.redeem_app, FOOD by
	// default): a mart or pharma order may not carry a coin discount.
	if coins > 0 {
		if redeemApp := s.RedeemableApp(ctx); redeemApp != "" && !strings.EqualFold(orderApp, redeemApp) {
			return Order{}, ErrCoinsNotRedeemable
		}
	}
	// Coupon settlement: the server re-validates any supplied code against the order's app + state
	// and settles the discount itself (the client's applied discount is display-only). This runs
	// before the stock decrement so an invalid coupon never reserves inventory.
	couponDiscountPaisa := int64(0)
	if req.CouponCode != "" {
		if s.coupons == nil {
			return Order{}, ErrInvalidCoupon
		}
		v, err := s.coupons.ValidateCoupon(ctx, req.CouponCode, orderApp, req.StateCode, totalRupees*100)
		if err != nil {
			return Order{}, err
		}
		if !v.Valid {
			return Order{}, fmt.Errorf("%w: %s", ErrInvalidCoupon, v.Reason)
		}
		couponDiscountPaisa = v.DiscountPaisa
		// A free-delivery coupon is platform-funded: the customer's delivery line is zero while the
		// rider is still paid from the stored distance/surge. Apply it before the invoice is built so
		// the settled total matches what the client displayed.
		orderDeliveryFeePaisa = customerDeliveryFeePaisa(orderDeliveryFeePaisa, v.FreeDelivery)
	}

	// Streak discount-card settlement: the server reads the caller's card and applies the same
	// whole-rupee discount the client displayed, then clears the card after the order commits. A card
	// is mutually exclusive with a coupon, and an expired/absent card fails the order rather than
	// silently charging more than the customer saw.
	cardDiscountPaisa := int64(0)
	usedCardID := ""
	if req.UseDiscountCard {
		if req.CouponCode != "" {
			return Order{}, ErrInvalidDiscountCard
		}
		if s.rewardCard == nil {
			return Order{}, ErrInvalidDiscountCard
		}
		percent, cardID, err := s.rewardCard.ActiveDiscountCardPercent(ctx, userID)
		if err != nil {
			return Order{}, err
		}
		if percent <= 0 || cardID == "" {
			return Order{}, ErrInvalidDiscountCard
		}
		cardDiscountPaisa = discountCardPaisa(totalRupees, percent)
		usedCardID = cardID
	}

	platformRates.DeliveryFeePaisa = orderDeliveryFeePaisa
	breakdown := taxmath.Compute(taxLines, platformRates)

	vendors := make([]string, 0, len(vendorSet))
	for v := range vendorSet {
		vendors = append(vendors, v)
	}
	order := Order{
		ID:             newOrderID(),
		OrderNumber:    "#" + newOrderID(),
		UserID:         userID,
		AddressID:      req.AddressID,
		PlacedAt:       time.Now().UTC().Format(time.RFC3339),
		Status:         "Processing",
		Fulfillment:    req.Fulfillment,
		VendorStoreIDs: vendors,
		LineItems:      lines,
		Pickup:         req.Pickup,
		Pickups:        req.Pickups,
		// The prep SLA promised at placement (0213), locked on the row so the kitchen, the rider and
		// the customer all read one number.
		EstimatedPrepMins: estimatedPrepMins,
	}
	if req.Fulfillment == "DELIVERY" && req.DeliveryLocation != nil &&
		validLatitude(req.DeliveryLocation.Latitude) && validLongitude(req.DeliveryLocation.Longitude) {
		lat, lng := req.DeliveryLocation.Latitude, req.DeliveryLocation.Longitude
		order.DeliveryLatitude, order.DeliveryLongitude = &lat, &lng
	}
	// Persist the customer-paid basis; payout reuses it (never re-derives surges from query params).
	order.DeliveryZoneID = deliveryPrice.ZoneID
	minOrderPaisa, err := s.repo.MinOrderValuePaisa(ctx, order.DeliveryZoneID)
	if err != nil {
		return Order{}, err
	}
	if err := CheckMinOrderValue(breakdown.GrossProductPaisa, minOrderPaisa); err != nil {
		return Order{}, err
	}
	// Rx payment policy: when the resolved policy is ONLINE_ONLY, COINS/COD tenders are refused.
	if req.PaymentMethod != "" && !strings.EqualFold(req.PaymentMethod, "UPI") &&
		strings.EqualFold(req.PaymentMethod, "COD") {
		mode, perr := s.repo.PharmaRxPaymentMode(ctx, order.DeliveryZoneID)
		if perr != nil {
			return Order{}, perr
		}
		for _, it := range req.Items {
			if snap, ok := snapshots[it.ProductID]; ok && strings.EqualFold(snap.App, "PHARMA") {
				if strings.EqualFold(mode, "ONLINE_ONLY") {
					return Order{}, ErrRxOnlineOnly
				}
				break
			}
		}
	}
	order.DeliveryDistanceKm = deliveryPrice.DistanceKm
	order.QuotedDistanceKm = deliveryPrice.DistanceKm
	order.RouteProvider = routeProvider
	order.QuoteHash = quoteHash
	order.DeliverySurgePaisa = deliveryPrice.NightSurgePaisa + deliveryPrice.WeatherSurgePaisa + deliveryPrice.FestivalSurgePaisa
	order.DeliverySurgeReason = strings.Join(deliveryPrice.SurgeReasons, ",")
	if req.Fulfillment != "PICKUP" {
		if basis, err := json.Marshal(deliveryPrice); err == nil {
			order.DeliveryBillingBasis = basis
		}
	}

	// Tax + invoice snapshot. Coupons are platform-funded, so they reduce what the customer pays but
	// never the seller's gross; coins are a payment tender, not a discount on the taxable value.

	// Per-store splits (migration 0221): one seller-visible sub-order per vendor store, each with
	// its own pickup OTP and settlement figures computed from that store's lines alone. The delivery
	// fee belongs to the order, not to any single split, so it is excluded from the split math.
	tipPaisa := req.Tip * 100
	if tipPaisa < 0 {
		tipPaisa = 0
	}
	if tipPaisa > maxTipPaisa {
		tipPaisa = maxTipPaisa
	}
	order.TipPaisa = tipPaisa
	order.CouponCode = strings.ToUpper(strings.TrimSpace(req.CouponCode))
	order.CouponDiscountPaisa = couponDiscountPaisa
	if strings.EqualFold(req.PaymentMethod, "COD") {
		order.PaymentMode = "COD_CASH"
	}
	splitRates := platformRates
	splitRates.DeliveryFeePaisa = 0
	linesByStore := map[string][]taxmath.Line{}
	for _, p := range priced {
		linesByStore[p.storeID] = append(linesByStore[p.storeID], taxmath.Line{
			GrossPaisa: p.grossPaisa, GSTRatePct: p.ratePct, PlatformFeePct: storeFees[p.storeID].PlatformFeePct,
			HSNCode: p.hsnCode,
		})
	}
	splits := make([]OrderSplit, 0, len(storeIDs))
	splitBreakdowns := make(map[string]taxmath.Breakdown, len(storeIDs))
	for _, storeID := range storeIDs {
		storeLines := linesByStore[storeID]
		if len(storeLines) == 0 {
			continue
		}
		sb := taxmath.Compute(storeLines, splitRates)
		splitBreakdowns[storeID] = sb
		splits = append(splits, OrderSplit{
			SplitID:           newSplitID(),
			OrderID:           order.ID,
			StoreID:           storeID,
			SellerID:          storeFees[storeID].SellerID,
			SubtotalPaisa:     sb.GrossProductPaisa,
			ProductTaxPaisa:   sb.ProductTaxPaisa,
			PlatformFeePaisa:  sb.PlatformFeePaisa,
			PlatformGSTPaisa:  sb.PlatformGSTPaisa,
			SellerPayoutPaisa: sb.SellerNetPaisa,
			PickupOTP:         newPickupOTP(),
			Status:            "PLACED",
		})
	}
	order.Splits = splits
	order.TaxableValuePaisa = breakdown.TaxableValuePaisa
	order.ProductTaxPaisa = breakdown.ProductTaxPaisa
	order.PlatformFeePaisa = breakdown.PlatformFeePaisa
	order.PlatformGSTPaisa = breakdown.PlatformGSTPaisa
	order.DeliveryFeePaisa = breakdown.DeliveryFeePaisa
	order.TCSPaisa = breakdown.TCSPaisa
	order.TDSPaisa = breakdown.TDSPaisa

	storeLegal, err := s.repo.StoreLegalProfiles(ctx, storeIDs)
	if err != nil {
		return Order{}, err
	}
	discountTotal := couponDiscountPaisa + cardDiscountPaisa
	placedAt := time.Now().UTC()
	invoices := make([]taxmath.Invoice, 0, len(splits))
	discountRemaining := discountTotal
	for i, sp := range splits {
		prof := profiles[sp.SellerID]
		sb := splitBreakdowns[sp.StoreID]
		share := int64(0)
		if i == len(splits)-1 {
			share = discountRemaining
		} else if breakdown.GrossProductPaisa > 0 {
			share = discountTotal * sb.GrossProductPaisa / breakdown.GrossProductPaisa
			if share > discountRemaining {
				share = discountRemaining
			}
		}
		discountRemaining -= share
		inv := taxmath.NewInvoice(order.ID, order.OrderNumber, userID, sp.SellerID, prof.ShopName, prof.GSTIN, sb, share)
		inv.SplitID = sp.SplitID
		inv.SellerLegalName = prof.ShopName
		inv.SellerFSSAI = storeLegal[sp.StoreID].FSSAI
		inv.SellerDrugLicense = storeLegal[sp.StoreID].DrugLicense
		inv.PharmacistName = storeLegal[sp.StoreID].PharmacistName
		inv.PharmacistRegNo = storeLegal[sp.StoreID].PharmacistRegNo
		inv.PlacedAt = placedAt
		invoices = append(invoices, inv)
		if i == 0 {
			order.InvoiceID = inv.InvoiceID
			order.InvoiceNumber = inv.InvoiceNumber
		}
		if order.PharmacistName == "" && storeLegal[sp.StoreID].PharmacistName != "" {
			order.PharmacistName = storeLegal[sp.StoreID].PharmacistName
			order.PharmacistRegNo = storeLegal[sp.StoreID].PharmacistRegNo
		}
	}
	if len(invoices) == 0 {
		marketplace := taxmath.NewInvoice(order.ID, order.OrderNumber, userID, "", "Faazio Marketplace", "",
			breakdown, discountTotal)
		marketplace.PlacedAt = placedAt
		invoices = append(invoices, marketplace)
		order.InvoiceID = marketplace.InvoiceID
		order.InvoiceNumber = marketplace.InvoiceNumber
	}
	order.TotalChargedPaisa = clampNonNeg(breakdown.TotalChargedPaisa - discountTotal)

	// Durable payment ledger: recorded in the same transaction as the order. The amount is derived
	// server-side from the invoice total minus coins redeemed (client never dictates the amount).
	paidPaisa := order.TotalChargedPaisa - coins
	if paidPaisa < 0 {
		paidPaisa = 0
	}
	paidRupees := paidPaisa / 100
	var payments []Payment
	if req.PaymentMethod != "" || coins > 0 {
		method := req.PaymentMethod
		if method == "" {
			method = "COINS"
		}
		payments = append(payments, Payment{
			ID:            newPaymentID(),
			OrderID:       order.ID,
			UserID:        userID,
			Method:        method,
			Amount:        paidRupees,
			AmountPaisa:   paidPaisa,
			CoinsRedeemed: coins,
			Status:        "PAID",
		})
		// Order-level UPI gate (0077): a UPI order is PENDING_PAYMENT until the Razorpay webhook
		// captures; COD/coins are PAID at placement. The column is informational (the ledger owns
		// money state); it is flipped by SetPaymentStatusByRazorpayOrder on the webhook.
		if strings.EqualFold(method, "UPI") {
			order.PaymentStatus = "PENDING_PAYMENT"
		} else {
			order.PaymentStatus = "PAID"
		}
	}

	// Verify availability and persist the order, lines, invoice, payment and idempotency key in ONE
	// transaction. Stock is a boolean (in_stock) now, not a count: nothing is decremented at
	// checkout, and out-of-stock lines fail before the order row is written.
	if err := s.repo.WithTx(ctx, func(tx pgx.Tx) error {
		// Re-check the pause/publication gate AND every line's own selling window in the same
		// transaction that writes the order: a shop the seller paused, or a dish whose window closed,
		// between the price pass and this commit must not take the order.
		itemIDs := make([]string, 0, len(req.Items))
		for _, it := range req.Items {
			itemIDs = append(itemIDs, it.ProductID)
		}
		if err := s.repo.AssertStoresOpenTx(ctx, tx, storeIDs, itemIDs); err != nil {
			return err
		}
		for _, it := range req.Items {
			// `directory.menus` dishes are made-to-order and have no inventory.stock row: the
			// seller's own In stock toggle is the whole authority, so a dish the restaurant marked
			// Sold out must be refused here instead of being cooked. Only catalog products go
			// through inventory.stock.
			if snap, ok := snapshots[it.ProductID]; ok && snap.IsMenuDish {
				if !snap.InStock {
					return ErrOutOfStock
				}
				continue
			}
			if ok, err := s.stock.EnsureInStock(ctx, tx, it.ProductID); err != nil {
				return err
			} else if !ok {
				return ErrInsufficientStock
			}
		}
		if err := s.repo.InsertOrderTx(ctx, tx, order, lines, req.IdempotencyKey, invoices, splits, payments...); err != nil {
			return err
		}
		if reserver, ok := s.stock.(interface {
			ReserveStockTx(context.Context, pgx.Tx, string, string, []contracts.StockReserveItem, time.Time) error
		}); ok {
			items := make([]contracts.StockReserveItem, 0, len(req.Items))
			for _, it := range req.Items {
				if snap, ok := snapshots[it.ProductID]; ok && snap.IsMenuDish {
					continue
				}
				items = append(items, contracts.StockReserveItem{ProductID: it.ProductID, Qty: it.Qty})
			}
			if err := reserver.ReserveStockTx(ctx, tx, order.ID, userID, items, time.Now().UTC().Add(15*time.Minute)); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		if errors.Is(err, ErrIdempotencyConflict) {
			// A concurrent request with the same key won the race and committed: replay its order.
			if existingID, found, lookupErr := s.repo.OrderByIdempotencyKey(ctx, userID, req.IdempotencyKey); lookupErr == nil && found {
				if existing, ok, loadErr := s.repo.OrderByID(ctx, existingID); loadErr == nil && ok {
					return existing, nil
				}
			}
		}
		return Order{}, err
	}
	s.cache.Del(ctx, cache.Orders(userID))

	// Server-authoritative rewards: best-effort (the order is already committed; the client mirrors
	// this optimistically and reconciles on the next GET /rewards). A failure is logged loudly so a
	// silently-missing coin grant is discoverable and the honest balance is served by the ledger.
	if s.rewards != nil {
		if err := s.rewards.Earn(ctx, userID, order.ID, paidRupees, coins, orderApp); err != nil {
			s.logger.Error("rewards earn failed after order commit", "orderId", order.ID, "coinsRedeemed", coins, "err", err)
		} else {
			s.cache.Del(ctx, cache.Rewards(userID))
		}
	}
	// Spend the streak card only after the order is committed: a failed insert leaves it intact. The
	// clear is conditional on the same card id, so a concurrent order cannot spend a newer card.
	if usedCardID != "" && s.rewardCardConsumer != nil {
		if err := s.rewardCardConsumer.ConsumeDiscountCard(ctx, userID, usedCardID); err != nil {
			s.logger.Error("discount card consume failed after order commit", "orderId", order.ID, "err", err)
		} else {
			s.cache.Del(ctx, cache.Rewards(userID))
		}
	}
	// Closed-loop ads: credit the last-clicked sponsored slot. Best-effort — the order is committed,
	// so an attribution hiccup must not fail checkout.
	if s.ads != nil && req.Attribution.SlotID != "" {
		_ = s.ads.AttributeOrder(ctx, req.Attribution.SlotID, order.TotalChargedPaisa)
	}
	return order, nil
}

// CreateOrderFromRx materialises an accepted prescription quote as a real checkout order so the
// existing payment rail (COD/UPI via Razorpay, invoices, order status) is reused rather than
// duplicated. Idempotent per Rx: a second accept returns the order the first materialised. The seller
// quote is the price authority — the amount is server-derived from pharma.prescriptions, never
// client-supplied.
func (s *Service) CreateOrderFromRx(ctx context.Context, q contracts.PrescriptionQuote) (Order, error) {
	if q.Status != "QUOTED" && q.Status != "READY" {
		return Order{}, ErrRxNotPayable
	}
	if q.VendorID == "" || q.QuotedTotalPaisa <= 0 || len(q.Lines) == 0 {
		return Order{}, ErrRxNotPayable
	}
	if existing, ok, err := s.repo.OrderByRxForUser(ctx, q.ID, q.UserID); err != nil {
		return Order{}, err
	} else if ok {
		return existing, nil
	}
	lines := make([]OrderLineItem, 0, len(q.Lines))
	for i, l := range q.Lines {
		unit := l.Price - l.Discount
		if unit < 0 {
			unit = 0
		}
		lines = append(lines, OrderLineItem{
			LineID:    fmt.Sprintf("%s-l%d", q.ID, i+1),
			ProductID: l.ProductID,
			Name:      l.Name,
			Qty:       l.Qty,
			UnitPrice: unit,
			StoreID:   q.VendorID,
		})
	}
	order := Order{
		ID:                q.ID,
		OrderNumber:       "#" + q.ID,
		UserID:            q.UserID,
		AddressID:         q.AddressID,
		PlacedAt:          time.Now().UTC().Format(time.RFC3339),
		Status:            "Processing",
		Fulfillment:       q.Fulfillment,
		VendorStoreIDs:    []string{q.VendorID},
		LineItems:         lines,
		TotalChargedPaisa: q.QuotedTotalPaisa,
		PaymentStatus:     "PENDING_PAYMENT",
		RxID:              q.ID,
		PharmacistName:    q.PharmacistName,
		PharmacistRegNo:   q.PharmacistRegNo,
	}
	reserveItems := make([]contracts.StockReserveItem, 0, len(lines))
	for _, li := range lines {
		if li.ProductID != "" && li.Qty > 0 {
			reserveItems = append(reserveItems, contracts.StockReserveItem{ProductID: li.ProductID, Qty: li.Qty})
		}
	}
	err := s.repo.WithTx(ctx, func(tx pgx.Tx) error {
		if err := s.repo.insertRxOrderTx(ctx, tx, order, lines); err != nil {
			return err
		}
		if len(reserveItems) == 0 {
			return nil
		}
		if reserver, ok := s.stock.(interface {
			ReserveStockTx(context.Context, pgx.Tx, string, string, []contracts.StockReserveItem, time.Time) error
		}); ok {
			return reserver.ReserveStockTx(ctx, tx, order.ID, q.UserID, reserveItems, time.Now().UTC().Add(15*time.Minute))
		}
		return nil
	})
	if err != nil {
		// Race: a concurrent accept won the unique(rx_id) insert — return that order instead of failing.
		if existing, ok, rerr := s.repo.OrderByRxForUser(ctx, q.ID, q.UserID); rerr == nil && ok {
			return existing, nil
		}
		return Order{}, err
	}
	s.cache.Del(ctx, cache.Orders(q.UserID))
	return order, nil
}

// DeliveryFeeQuote is the server-authoritative delivery bill for one store → drop, including every
// surge line. It is the same shape persisted on the order at settlement.
type DeliveryFeeQuote = pricing.PriceBreakdown

// DeliveryFeeQuoteView is the GET /checkout/delivery-fee wire body: the existing fee breakdown
// plus the routing metadata the app needs (Stage-1 estimate flag, provider and quote hash).
// The embedded breakdown keeps every existing JSON field at the top level.
type DeliveryFeeQuoteView struct {
	pricing.PriceBreakdown
	// Estimate is true for the free Stage-1 preview (H3 road estimate, no Google call).
	Estimate bool `json:"estimate"`
	// RouteProvider is google | h3_fallback.
	RouteProvider string `json:"routeProvider"`
	// QuoteHash binds the pinned store coordinates + rounded drop fix of this quote.
	QuoteHash string `json:"quoteHash"`
}

// DeliveryFeeForStore computes the full checkout delivery bill between one store's pinned
// location and the customer's fix: quote-locked road distance + rate card + zone + active surges.
// An unpinned store returns the base card plus any time-based surge (distance is unknown, so the
// honest default is the base fee).
func (s *Service) DeliveryFeeForStore(ctx context.Context, storeID string, lat, lng float64) (DeliveryFeeQuoteView, error) {
	return s.deliveryFeeForStore(ctx, storeID, lat, lng, true)
}

// PreviewDeliveryFeeForStore is the free Stage-1 quote for store cards and cart browsing: the
// local H3 road estimate (no Google call, no quote lock), priced by the same rate card.
func (s *Service) PreviewDeliveryFeeForStore(ctx context.Context, storeID string, lat, lng float64) (DeliveryFeeQuoteView, error) {
	return s.deliveryFeeForStore(ctx, storeID, lat, lng, false)
}

func (s *Service) deliveryFeeForStore(ctx context.Context, storeID string, lat, lng float64, lock bool) (DeliveryFeeQuoteView, error) {
	coords, err := s.repo.StoreCoordinates(ctx, []string{storeID})
	if err != nil {
		return DeliveryFeeQuoteView{}, err
	}
	settings, err := s.repo.DeliveryFeeSettings(ctx)
	if err != nil {
		return DeliveryFeeQuoteView{}, err
	}
	distanceKm := 0.0
	provider := geo.RouteH3Fallback
	quoteHash := ""
	if c, ok := coords[storeID]; ok {
		if lock {
			legKm, legProvider, _, legErr := s.resolveRoadLeg(ctx, c.Latitude, c.Longitude, lat, lng)
			if legErr != nil {
				return DeliveryFeeQuoteView{}, legErr
			}
			distanceKm, provider = legKm, legProvider
		} else {
			preview := geo.PreviewRoute(c.Latitude, c.Longitude, lat, lng)
			distanceKm, provider = preview.DistanceKm, preview.Provider
		}
		quoteHash = geo.QuoteHashForStore(storeID, c.Latitude, c.Longitude, lat, lng)
	}
	b, err := s.priceDelivery(ctx, distanceKm, s.zonePricingForSettings(ctx, settings, coords, storeID), time.Now(), geo.GeoCell(lat, lng))
	if err != nil {
		return DeliveryFeeQuoteView{}, err
	}
	return DeliveryFeeQuoteView{
		PriceBreakdown: b,
		Estimate:       !lock,
		RouteProvider:  provider,
		QuoteHash:      quoteHash,
	}, nil
}

// priceDelivery resolves the active surge reasons and computes the customer bill. Night is derived
// from the clock; festival reads the DB calendar. Weather is fail-OPEN on a transient provider
// outage (ErrWeatherProviderUnavailable) — the order proceeds on base + distance with the weather
// surge waived and the bill flagged degraded, so an outage never blocks the customer. Hard weather
// failures (provider not configured / budget exhausted) stay fail-closed: an operator must intervene.
func (s *Service) priceDelivery(ctx context.Context, distanceKm float64, settings DeliveryFeeSettings, at time.Time, cellID string) (pricing.PriceBreakdown, error) {
	rates := pricing.SurgeRates{}
	if s.surge != nil {
		if r, err := s.surge.SurgeSettings(ctx); err == nil {
			rates.NightPaisa, rates.WeatherPaisa, rates.FestivalPaisa = r.NightPaisa, r.WeatherPaisa, r.FestivalPaisa
		}
	}
	degraded := false
	// Weather only applies when the zone is actually raining (manual overrides honoured by the checker).
	if s.weather == nil || cellID == "" {
		rates.WeatherPaisa = 0
	} else {
		raining, err := s.weather.IsRaining(ctx, cellID)
		if err != nil {
			if errors.Is(err, contracts.ErrWeatherProviderUnavailable) {
				// Degraded: transient provider outage — waive the weather surge, flag the bill, and let
				// the order go through. The settled amount is server-computed at placement.
				rates.WeatherPaisa = 0
				degraded = true
			} else {
				return pricing.PriceBreakdown{}, err
			}
		} else if !raining {
			rates.WeatherPaisa = 0
		}
	}
	// Festival only applies inside an active super-admin window; that row's amount is authoritative.
	if s.festivals == nil {
		rates.FestivalPaisa = 0
	} else if f, ok, err := s.festivals.ActiveFestival(ctx, at); err != nil || !ok {
		rates.FestivalPaisa = 0
	} else {
		rates.FestivalPaisa = f.SurgePaisa
	}
	b := pricing.ComputeDeliveryPrice(distanceKm, settings.BaseDistanceKm, settings.BaseFeePaisa,
		settings.PerExtraKmPaisa, rates, at)
	b.ZoneID = cellID
	if degraded {
		b.Degraded = true
		// An audit trace on the order: the waived weather surge is recorded as a reason so a degraded
		// bill is distinguishable from a genuinely rain-free one.
		b.SurgeReasons = append(b.SurgeReasons, "weather_degraded")
	}
	return b, nil
}

// taxRateFor resolves a product's GST from tax.category_gst_rates through its taxonomy category id.
// FOOD is always 5% (policy, and a menu dish has no taxonomy link); anything unresolved falls back to
// the conservative default rather than a made-up rate.
func taxRateFor(rates map[string]int, app, taxonomyCategoryID string) int {
	if app == "FOOD" {
		return taxmath.FoodGSTRate
	}
	if rate, ok := rates[taxonomyCategoryID]; ok && taxonomyCategoryID != "" {
		return rate
	}
	return taxmath.DefaultProductGSTRate
}

func newPaymentID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return "pay-" + hex.EncodeToString(b)
}

func newOrderID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return "ORD-" + hex.EncodeToString(b)
}
