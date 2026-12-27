// Package checkout serves the checkout/orders + accounts context. Future service: Go
// + CockroachDB (monolith-breakdown §1). Owns the derived rating-eligibility gate.
package checkout

import (
	"context"
	crand "crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/contact"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/faazio/server/gateway/internal/platform/storehours"
	"github.com/faazio/server/gateway/internal/platform/taxmath"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// ErrInvalidProfileName rejects an empty or oversized display name on PUT /profile.
var ErrInvalidProfileName = errors.New("checkout: invalid profile name")

// ErrInvalidPincode rejects a non-6-digit PIN on PUT /profile/location.
var ErrInvalidPincode = errors.New("checkout: invalid pincode")

// ErrUnknownDistrict rejects a district code that is not in admins.district_master.
var ErrUnknownDistrict = errors.New("checkout: unknown district")

// ErrOrderStatusConflict marks a lifecycle move the transition table forbids.
var ErrOrderStatusConflict = errors.New("checkout: order status transition not allowed")

// maxProfileNameRunes bounds a customer display name. The client caps input to the same value so a
// legitimate name never fails server-side; the bound exists so a crafted body cannot store bloat.
const maxProfileNameRunes = 80

// defaultProfileName is the placeholder written when a phone-OTP user is first provisioned. It is
// the single marker for "the customer has not chosen a name yet": GET /profile exposes
// `hasName = name != defaultProfileName`, so the client asks for a name only on first sign-in.
const defaultProfileName = "Faazio User"

// profileNameConfigured reports whether the customer has chosen a real display name (anything but
// the provisioning placeholder). Names are trimmed by UpdateProfileName, so only the placeholder
// itself needs a direct comparison.
func profileNameConfigured(name string) bool {
	trimmed := strings.TrimSpace(name)
	return trimmed != "" && trimmed != defaultProfileName
}

// OrderLineAddon is one selected extra snapshot on an order line (checkout.order_item_addons).
type OrderLineAddon struct {
	AddonID   string `json:"addonId,omitempty"`
	Name      string `json:"name"`
	UnitPrice int64  `json:"unitPrice"` // rupees
	Qty       int64  `json:"qty"`
}

// OrderLineItem is one order_items row, JSON shaped for OrderLineItem.
type OrderLineItem struct {
	LineID    string `json:"lineId"`
	ProductID string `json:"productId,omitempty"`
	Name      string `json:"name"`
	Variant   string `json:"variant,omitempty"`
	Qty       int64  `json:"qty"`
	UnitPrice int64  `json:"unitPrice"` // rupees
	StoreID   string `json:"storeId,omitempty"`
	// ImageURL is the picture frozen on the line at checkout, so a receipt still renders after the
	// seller (and their catalogue) is purged (0193).
	ImageURL string `json:"imageUrl,omitempty"`
	// ItemRemoved marks a historical line whose product was purged with its seller: it stays on the
	// receipt for money/tax accuracy, but is shown as "This item was removed".
	ItemRemoved bool             `json:"itemRemoved,omitempty"`
	Addons      []OrderLineAddon `json:"addons,omitempty"`
	IsOOS       bool             `json:"isOos,omitempty"`
}

// Order is a checkout.orders row with its line items, JSON shaped for OrderRow.
type Order struct {
	ID             string          `json:"id"`
	OrderNumber    string          `json:"orderNumber"`
	UserID         string          `json:"userId"`
	AddressID      string          `json:"addressId,omitempty"`
	PlacedAt       string          `json:"placedAt"`
	Status         string          `json:"status"`
	StatusDate     string          `json:"statusDate,omitempty"`
	LineItems      []OrderLineItem `json:"lineItems"`
	Fulfillment    string          `json:"fulfillment,omitempty"`
	VendorStoreIDs []string        `json:"vendorStoreIds"`
	Pickup         json.RawMessage `json:"pickup,omitempty"`
	Pickups        json.RawMessage `json:"pickups,omitempty"`
	// Direct-call contacts. Only the seller order detail populates these (customer login phone and
	// currently assigned rider phone); every other projection leaves them nil and omitted.
	CustomerContact *contact.ContactView `json:"customerContact,omitempty"`
	RiderContact    *contact.ContactView `json:"riderContact,omitempty"`
	// DeliveryLatitude/Longitude are the customer's live drop fix captured at placement. Internal
	// only (never serialized to the app): auto-dispatch at PACKED and admin assignment use them.
	DeliveryLatitude  *float64 `json:"-"`
	DeliveryLongitude *float64 `json:"-"`

	// Tax/invoice snapshot. Amounts are server-derived at placement and immutable afterwards.
	InvoiceID         string `json:"invoiceId,omitempty"`
	InvoiceNumber     string `json:"invoiceNumber,omitempty"`
	InvoiceURL        string `json:"invoiceUrl,omitempty"`
	TaxableValuePaisa int64  `json:"taxableValuePaisa,omitempty"`
	ProductTaxPaisa   int64  `json:"productTaxPaisa,omitempty"`
	PlatformFeePaisa  int64  `json:"platformFeePaisa,omitempty"`
	PlatformGSTPaisa  int64  `json:"platformGstPaisa,omitempty"`
	DeliveryFeePaisa  int64  `json:"deliveryFeePaisa,omitempty"`
	TCSPaisa          int64  `json:"tcsPaisa,omitempty"`
	TDSPaisa          int64  `json:"tdsPaisa,omitempty"`
	TotalChargedPaisa int64  `json:"totalChargedPaisa,omitempty"`

	// Server-computed delivery basis persisted at placement; payout reuses these surges 1:1.
	DeliveryZoneID       string          `json:"deliveryZoneId,omitempty"`
	DeliveryDistanceKm   float64         `json:"deliveryDistanceKm,omitempty"`
	DeliverySurgePaisa   int64           `json:"deliverySurgePaisa,omitempty"`
	DeliverySurgeReason  string          `json:"deliverySurgeReason,omitempty"`
	DeliveryBillingBasis json.RawMessage `json:"deliveryBillingBasis,omitempty"`

	// Quote-locked road distance snapshot (0238): the checkout quote km fed into the rate card,
	// the engine behind it (google | h3_fallback) and the hash binding the pinned store
	// coordinates + rounded drop fix.
	QuotedDistanceKm float64 `json:"quotedDistanceKm,omitempty"`
	RouteProvider    string  `json:"routeProvider,omitempty"`
	QuoteHash        string  `json:"quoteHash,omitempty"`

	// RefundedPaisa is set on a seller rejection response so the app can show the customer refund
	// amount. It is never stored on checkout.orders (the payment ledger owns money state).
	RefundedPaisa int64 `json:"refundedPaisa,omitempty"`
	PharmacistName   string `json:"pharmacistName,omitempty"`
	PharmacistRegNo  string `json:"pharmacistRegNo,omitempty"`
	// RejectionReason is the seller's NEW → REJECTED reason (bounded to 500 bytes server-side).
	RejectionReason string `json:"rejectionReason,omitempty"`
	// PaymentStatus is the order-level UPI gate (0077): UPI orders are PENDING_PAYMENT at placement
	// until the Razorpay webhook flips them; COD/coins are PAID. Informational — the payment ledger
	// (checkout.payments) remains authoritative for money state.
	PaymentStatus string `json:"paymentStatus,omitempty"`
	// RxID marks an order materialised from a prescription quote (0086). The order_id equals the Rx
	// id; rx_id lets the generic My Orders history hide it so the Rx is listed once (via
	// pharma.prescriptions). Internal only — never serialized to the app.
	RxID string `json:"-"`
	// EstimatedPrepMins is the prep SLA promised at placement (0213): the base store prep plus the
	// Food shop's active Kitchen Rush buffer, frozen on the row. A rush that turns on or off later
	// never rewrites an order that is already in the kitchen.
	EstimatedPrepMins int `json:"estimatedPrepMins,omitempty"`
	// TipPaisa is the customer's optional delivery tip (0225). It is separate from the invoice
	// total: the payment ledger and rewards stay tip-free and the rider collects it at the door.
	TipPaisa int64 `json:"tipPaisa,omitempty"`
	// AcceptExpiresAt is the server-side accept deadline for a NEW seller order.
	AcceptExpiresAt string `json:"acceptExpiresAt,omitempty"`
	// CouponCode is the redeemed code and CouponDiscountPaisa the settled discount (0225). Both ride
	// the order row so the usage cap and the per-user limit can be enforced inside the order's own
	// transaction — a coupon is consumed only if the order it paid for actually lands.
	CouponCode          string `json:"couponCode,omitempty"`
	CouponDiscountPaisa int64  `json:"couponDiscountPaisa,omitempty"`
	// PaymentMode mirrors checkout.orders.payment_mode (0221): UPI at placement, flipped to
	// COD_CASH / COD_UPI when the rider records the COD collection.
	PaymentMode string `json:"paymentMode,omitempty"`
	// Splits is one sub-order per vendor store (migration 0221). A multi-store cart is one
	// customer order but N seller-visible splits, each with its own pickup OTP and settlement
	// figures. Additive JSON — existing consumers ignore it.
	Splits []OrderSplit `json:"splits,omitempty"`
}

// OrderSplit is one store's slice of an order (checkout.order_splits, migration 0221): the
// seller-scoped sub-order with its own pickup OTP and payout figures.
type OrderSplit struct {
	SplitID           string `json:"splitId"`
	OrderID           string `json:"orderId"`
	StoreID           string `json:"storeId"`
	StoreName         string `json:"storeName,omitempty"`
	SellerID          string `json:"sellerId,omitempty"`
	SellerName        string `json:"sellerName,omitempty"`
	SubtotalPaisa     int64  `json:"subtotalPaisa"`
	ProductTaxPaisa   int64  `json:"productTaxPaisa"`
	PlatformFeePaisa  int64  `json:"platformFeePaisa"`
	PlatformGSTPaisa  int64  `json:"platformGstPaisa"`
	SellerPayoutPaisa int64  `json:"sellerPayoutPaisa"`
	PickupOTP         string `json:"pickupOtp,omitempty"`
	Status            string `json:"status"`
}

// SellerScope is the caller's order-visibility scope. A seller sees orders touching their own
// stores; a district admin sees sellers in their district (legacy district-less sellers fall back
// to the parent state); a super admin sees every order. At least one of the fields must be set or
// the SQL predicate matches nothing.
type SellerScope struct {
	SellerID     string
	StateCode    string
	DistrictCode string
	SuperAdmin   bool
}

// AdminOrderFilter narrows an admin order board. Every field is optional: the empty slice / ""
// means "no narrowing". Status carries the stored order_status labels the caller asked for (the
// handler maps the portal vocabulary onto them, e.g. NEW -> {NEW, Processing}).
type AdminOrderFilter struct {
	Status       []string
	SellerID     string
	StoreID      string
	StateCode    string
	DistrictCode string
	JillaCode    string
	ZoneCode     string
	PaymentMode  string
	Query        string
	From         *time.Time
	To           *time.Time
	Limit        int
}

// AdminOrderRow is one order on the super/district admin board: the checkout.orders row joined to
// the customer address, vendor store and seller so an admin sees the real customer identity + the
// operational district and SLA. JSON shaped for the portal's OrderRecord.
type AdminOrderRow struct {
	OrderID       string `json:"orderId"`
	OrderNumber   string `json:"orderNumber"`
	CustomerName  string `json:"customerName"`
	CustomerPhone string `json:"customerPhone"`
	// DistrictName is the vendor's revenue district (admins.district_master). It is NOT a city: the
	// order carries no city column, so the board exposes the district under its own name instead of
	// aliasing it onto `city` (which made every "City" column and city-mix chart show districts).
	DistrictName string `json:"districtName"`
	StateCode    string `json:"stateCode"`
	DistrictCode string `json:"districtCode"`
	SellerID     string `json:"sellerId"`
	SellerName   string `json:"sellerName"`
	Sector       string `json:"sector"`
	StoreID      string `json:"storeId"`
	JillaCode    string `json:"jillaCode,omitempty"`
	ZoneCode     string `json:"zoneCode,omitempty"`
	ItemsCount   int64  `json:"itemsCount"`
	AmountPaisa  int64  `json:"amountPaisa"`
	Status       string `json:"status"`
	PlacedAt     string `json:"placedAt"`
	StatusDate   string `json:"statusDate,omitempty"`
	SlaDueAt     string `json:"slaDueAt"`
	Fulfillment  string `json:"fulfillment"`
	PaymentMode  string `json:"paymentMode,omitempty"`
	CollectedMode string `json:"collectedMode,omitempty"`
	TipPaisa     int64  `json:"tipPaisa,omitempty"`
	SplitCount   int64  `json:"splitCount,omitempty"`
	Splits       []OrderSplit `json:"splits,omitempty"`
}

// AdminOrderDelivery is the latest delivery job for an order (nil when the order was never
// dispatched, e.g. pickup or a rejected NEW order).
type AdminOrderDelivery struct {
	JobID      string `json:"jobId,omitempty"`
	RiderID    string `json:"riderId,omitempty"`
	RiderName  string `json:"riderName,omitempty"`
	RiderPhone string `json:"riderPhone,omitempty"`
	Status     string `json:"status,omitempty"`
	PayoutMode string `json:"payoutMode,omitempty"`
	AssignedAt string `json:"assignedAt,omitempty"`
}

// AdminOrderDetail is one order with its line items + latest delivery job, used by the admin
// drill-in ("customer called — when will it be delivered?").
type AdminOrderDetail struct {
	AdminOrderRow
	LineItems []OrderLineItem     `json:"lineItems"`
	Delivery  *AdminOrderDelivery `json:"delivery,omitempty"`
}

// OrderTracking is the lightweight owner-scoped status projection (polling/monitoring): no line
// items, addresses or payments. Status is already mapped to the mobile vocabulary.
type OrderTracking struct {
	ID         string `json:"id"`
	Status     string `json:"status"`
	StatusDate string `json:"statusDate,omitempty"`
	PlacedAt   string `json:"placedAt"`
	// RiderName/RiderPhone are projected only while the order is out for delivery and a rider has
	// accepted the job, so the customer can tap-to-call the assigned rider directly.
	RiderName string `json:"riderName,omitempty"`
	RiderPhone string `json:"riderPhone,omitempty"`
	// Direct-call contact projections. ShopContact (shop phone, never the owner phone) is present
	// from ACCEPTED through delivery; RiderContact only while OUT_FOR_DELIVERY with an accepted job.
	ShopContact  *contact.ContactView `json:"shopContact,omitempty"`
	RiderContact *contact.ContactView `json:"riderContact,omitempty"`
}

// Payment is one checkout.payments row, JSON shaped for PaymentRow (amount in rupees).
type Payment struct {
	ID            string `json:"id"`
	OrderID       string `json:"orderId"`
	UserID        string `json:"userId"`
	Method        string `json:"method"`
	Amount        int64  `json:"amount"`
	CoinsRedeemed int64  `json:"coinsRedeemed"`
	Status        string `json:"status"`
	CreatedAt     string `json:"createdAt"`
	// RazorpayOrderID/RazorpayPaymentID link a UPI row to the Razorpay rail (empty for other
	// methods). The webhook reconciles by razorpay order id (migration 0066).
	RazorpayOrderID   string `json:"razorpayOrderId,omitempty"`
	RazorpayPaymentID string `json:"razorpayPaymentId,omitempty"`
	// AmountPaisa is the exact ledger amount (json-hidden). Fractional-km delivery fees mean the
	// whole-rupee wire Amount can lose paise, so the DB write must use this when set.
	AmountPaisa int64 `json:"-"`
}

// ledgerPaisa is the exact amount to persist: the paisa field when the caller set it, otherwise
// the whole-rupee wire figure (migrations pre-dating fractional delivery fees).
func (p Payment) ledgerPaisa() int64 {
	if p.AmountPaisa > 0 {
		return p.AmountPaisa
	}
	return p.Amount * 100
}

// Profile is accounts.profile.
type Profile struct {
	ID        string `json:"id"`
	AccountID string `json:"accountId"`
	Name      string `json:"name"`
	Email     string `json:"email"`
	Phone     string `json:"phone"`
	// HasName is false while the row still carries the provisioning placeholder. The sign-in flow
	// reads it after OTP verification to ask for a name only when the customer has none.
	HasName bool `json:"hasName"`
}

// Membership is accounts.membership.
type Membership struct {
	ID          string `json:"id"`
	UserID      string `json:"userId"`
	Title       string `json:"title"`
	SavedLabel  string `json:"savedLabel,omitempty"`
	SavedAmount int64  `json:"savedAmount,omitempty"`
}

// OrderStatus is accounts.order_status.
type OrderStatus struct {
	ID     string `json:"id"`
	UserID string `json:"userId"`
	Key    string `json:"key"`
	Label  string `json:"label"`
	Count  int64  `json:"count"`
}

// Nav is accounts.nav.
type Nav struct {
	UserID string          `json:"userId"`
	Key    string          `json:"key"`
	Rows   json.RawMessage `json:"rows"`
}

// Details is accounts.details.
type Details struct {
	UserID    string          `json:"userId"`
	AccountID string          `json:"accountId,omitempty"`
	Data      json.RawMessage `json:"data"`
}

// Repo reads/writes checkout + accounts.
type Repo struct {
	pool  *db.Pool
	cache *cache.Cache
}

// New returns a checkout repo.
func New(pool *db.Pool) *Repo { return &Repo{pool: pool} }

// NewWithCache returns a checkout repo that also caches the auth_uid → user_id mapping.
func NewWithCache(pool *db.Pool, c *cache.Cache) *Repo { return &Repo{pool: pool, cache: c} }

// ResolveUserID maps a verified auth subject (Firebase UID) to the app user slug (auth.UserResolver). The mapping
// is immutable for a given subject, so it is read-through cached for 1 h — removing a query from
// every authenticated request. Invalidation (profile merge) deletes cache.AuthUser(subject).
//
// Read-only: a subject with no checkout.users row resolves to "" (the caller is then treated as
// unauthenticated by auth.Require). New phone-OTP users are provisioned by ProvisionUserID, which
// auth.Middleware prefers when the resolver implements it.
func (r *Repo) ResolveUserID(ctx context.Context, authUID string) (string, error) {
	if r.pool == nil {
		return "", fmt.Errorf("checkout: database not configured")
	}
	if cached, ok := r.cachedUserID(ctx, authUID); ok {
		return cached, nil
	}
	var userID string
	err := r.pool.QueryRow(ctx, `select user_id from checkout.users where auth_uid = $1`, authUID).Scan(&userID)
	if err != nil {
		if err == pgx.ErrNoRows {
			return "", nil
		}
		return "", err
	}
	r.cacheUserID(ctx, authUID, userID)
	return userID, nil
}

// ProvisionUserID implements auth.UserProvisioner: it resolves the auth subject, inserting a
// checkout.users row on first login so a Firebase phone-OTP user works without a portal/manual row.
// The user slug is deterministic from the subject (`u-<sha256 prefix>`), so a concurrent first
// login converges on one row via `on conflict (auth_uid)`. Phone/email are optional (empty when the
// token omits them) and only forward-filled — never overwritten with blank values.
func (r *Repo) ProvisionUserID(ctx context.Context, authUID, phone, email string) (string, error) {
	if authUID == "" {
		return "", nil
	}
	if r.pool == nil {
		return "", fmt.Errorf("checkout: database not configured")
	}
	if cached, ok := r.cachedUserID(ctx, authUID); ok {
		return cached, nil
	}
	sum := sha256.Sum256([]byte(authUID))
	userID := "u-" + hex.EncodeToString(sum[:8])
	var linked bool
	lookupErr := r.pool.QueryRow(ctx,
		`select coalesce(auth_uid = $2, false) from checkout.users where user_id = $1`,
		userID, authUID).Scan(&linked)
	if lookupErr != nil && lookupErr != pgx.ErrNoRows {
		return "", lookupErr
	}
	if lookupErr == nil && !linked {
		userID = userID + "-" + shortAddrID()
	}
	var (
		resolved      string
		resolvedEmail string
		resolvedPhone string
	)
	err := r.pool.QueryRow(ctx, `
		insert into checkout.users (user_id, auth_uid, name, email, phone, last_login_at)
		values ($1, $2, $3, $4, $5, now())
		on conflict (auth_uid) do update
		   set email = coalesce(nullif(excluded.email, ''), checkout.users.email),
		       phone = coalesce(nullif(excluded.phone, ''), checkout.users.phone),
		       last_login_at = now()
		returning user_id, email, phone`, userID, authUID, defaultProfileName, email, phone).Scan(&resolved, &resolvedEmail, &resolvedPhone)
	if err != nil {
		return "", err
	}
	// The account screens read accounts.profile; without this row a brand-new user would see the
	// @data fixture (a fabricated name/phone) instead of their own (possibly empty) details. The
	// upsert only forward-fills non-empty values so it never erases a profile the user has edited.
	if _, err := r.pool.Exec(ctx, `
		insert into accounts.profile (id, account_id, name, email, phone)
		values ($1, $1, $2, $3, $4)
		on conflict (id) do update
		   set email = coalesce(nullif(excluded.email, ''), accounts.profile.email),
		       phone = coalesce(nullif(excluded.phone, ''), accounts.profile.phone),
		       updated_at = now()`, resolved, defaultProfileName, resolvedEmail, resolvedPhone); err != nil {
		return "", err
	}
	r.cacheUserID(ctx, authUID, resolved)
	return resolved, nil
}

// cachedUserID returns the read-through cached auth_uid → user_id mapping when present.
func (r *Repo) cachedUserID(ctx context.Context, authUID string) (string, bool) {
	if r.cache == nil || !r.cache.Enabled() {
		return "", false
	}
	var cached string
	if r.cache.GetJSON(ctx, cache.AuthUser(authUID), &cached) && cached != "" {
		return cached, true
	}
	return "", false
}

func (r *Repo) cacheUserID(ctx context.Context, authUID, userID string) {
	if userID == "" || r.cache == nil || !r.cache.Enabled() {
		return
	}
	r.cache.SetJSON(ctx, cache.AuthUser(authUID), userID, cache.TTLAuth)
}

// OwnsAddress reports whether addressID belongs to userID (server-side ownership check).
// AddressDistrict returns the saved address's district ("" when the row has none). The address is
// already known to belong to userID by OwnsAddress.
func (r *Repo) AddressDistrict(ctx context.Context, userID, addressID string) (string, error) {
	if r.pool == nil {
		return "", fmt.Errorf("checkout: database not configured")
	}
	var district *string
	err := r.pool.QueryRow(ctx, `
		select coalesce(a.district_code,
		         (select u.district_code from checkout.users u where u.user_id = a.user_id))
		  from checkout.addresses a
		 where a.address_id = $1 and a.user_id = $2`, addressID, userID).Scan(&district)
	if err != nil {
		if err == pgx.ErrNoRows {
			return "", nil
		}
		return "", err
	}
	if district == nil {
		return "", nil
	}
	return *district, nil
}

// StoreOutOfDistrict reports whether a store (or any of its items' sellers) sits outside district.
// `directory.stores.district_code` is denormalised from the seller (0188) so this is one indexed
// lookup; a store with no district set is treated as servable (legacy rows predate scoping).
func (r *Repo) StoreOutOfDistrict(ctx context.Context, storeID, district string) (bool, error) {
	if district == "" {
		return false, nil
	}
	if r.pool == nil {
		return false, fmt.Errorf("checkout: database not configured")
	}
	var out bool
	err := r.pool.QueryRow(ctx, `
		select exists (
		  select 1 from directory.stores s
		   where s.id = $1 and s.district_code is not null and s.district_code <> $2)`,
		storeID, district).Scan(&out)
	if err != nil {
		return false, err
	}
	return out, nil
}

// DeletingSellerAmong reports whether any of ids is queued for deletion (0193). A cart line from a
// seller in PENDING_DELETION must fail the order instead of selling stock that is about to vanish.
func (r *Repo) DeletingSellerAmong(ctx context.Context, ids []string) (bool, error) {
	if len(ids) == 0 {
		return false, nil
	}
	if r.pool == nil {
		return false, fmt.Errorf("checkout: database not configured")
	}
	var found bool
	err := r.pool.QueryRow(ctx, `
		select exists (
		  select 1 from sellers.sellers
		   where seller_id = any($1) and status = 'PENDING_DELETION')`, ids).Scan(&found)
	if err != nil {
		return false, err
	}
	return found, nil
}

// OwnsAddress reports whether addressID belongs to userID.
func (r *Repo) OwnsAddress(ctx context.Context, userID, addressID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("checkout: database not configured")
	}
	var one int
	err := r.pool.QueryRow(ctx, `select 1 from checkout.addresses where address_id = $1 and user_id = $2`, addressID, userID).Scan(&one)
	if err != nil {
		if err == pgx.ErrNoRows {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

// OrderByIdempotencyKey returns the order id previously recorded for (userID, key).
func (r *Repo) OrderByIdempotencyKey(ctx context.Context, userID, key string) (string, bool, error) {
	if r.pool == nil {
		return "", false, fmt.Errorf("checkout: database not configured")
	}
	var orderID string
	err := r.pool.QueryRow(ctx, `select order_id from checkout.idempotency_keys where user_id = $1 and key = $2`, userID, key).Scan(&orderID)
	if err != nil {
		if err == pgx.ErrNoRows {
			return "", false, nil
		}
		return "", false, err
	}
	return orderID, true, nil
}

// OrdersByUser returns a user's orders with line items. Prescription-checkout orders (rx_id set)
// are excluded: the Rx is surfaced from pharma.prescriptions, so listing the materialised order too
// would duplicate it in My Orders.
func (r *Repo) OrdersByUser(ctx context.Context, userID string) ([]Order, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx, orderHeaderSelect+` where user_id = $1 and rx_id is null order by placed_at desc`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	orders, err := scanOrderHeaders(rows)
	if err != nil {
		return nil, err
	}
	return r.attachOrderItems(ctx, orders)
}

const orderHeaderSelect = `
select order_id, order_number, user_id, coalesce(address_id,''), placed_at, status::text,
       status_date, coalesce(fulfillment::text,''), vendor_store_ids, pickup, pickups,
       coalesce(invoice_id,''), coalesce(taxable_value_paisa,0), coalesce(product_tax_paisa,0),
       coalesce(platform_fee_paisa,0), coalesce(platform_gst_paisa,0), coalesce(delivery_fee_paisa,0),
       coalesce(tcs_paisa,0), coalesce(tds_paisa,0), coalesce(total_charged_paisa,0),
       coalesce(delivery_zone_id,''), coalesce(delivery_distance_km,0)::float8,
       coalesce(delivery_surge_paisa,0), coalesce(delivery_surge_reason,''), delivery_billing_basis,
       coalesce(payment_status,''), coalesce(rejection_reason,''),
       coalesce(quoted_distance_km,0)::float8, coalesce(route_provider,'h3_fallback'), coalesce(quote_hash,'')
  from checkout.orders`

func scanOrderHeaders(rows pgx.Rows) ([]Order, error) {
	orders := []Order{}
	for rows.Next() {
		var (
			o          Order
			placedAt   time.Time
			statusDate *time.Time
			pickup     []byte
			pickups    []byte
			basis      []byte
		)
		if err := rows.Scan(&o.ID, &o.OrderNumber, &o.UserID, &o.AddressID, &placedAt, &o.Status,
			&statusDate, &o.Fulfillment, &o.VendorStoreIDs, &pickup, &pickups,
			&o.InvoiceID, &o.TaxableValuePaisa, &o.ProductTaxPaisa, &o.PlatformFeePaisa,
			&o.PlatformGSTPaisa, &o.DeliveryFeePaisa, &o.TCSPaisa, &o.TDSPaisa,
			&o.TotalChargedPaisa, &o.DeliveryZoneID, &o.DeliveryDistanceKm,
			&o.DeliverySurgePaisa, &o.DeliverySurgeReason, &basis, &o.PaymentStatus,
			&o.RejectionReason, &o.QuotedDistanceKm, &o.RouteProvider, &o.QuoteHash); err != nil {
			return nil, err
		}
		o.Pickup = json.RawMessage(pickup)
		o.Pickups = json.RawMessage(pickups)
		o.DeliveryBillingBasis = json.RawMessage(basis)
		o.PlacedAt = placedAt.UTC().Format(time.RFC3339)
		if statusDate != nil {
			o.StatusDate = statusDate.UTC().Format(time.RFC3339)
		}
		o.LineItems = []OrderLineItem{}
		orders = append(orders, o)
	}
	return orders, rows.Err()
}

// loadOrderAddons returns the selected extras for the given orders keyed by line id.
func (r *Repo) loadOrderAddons(ctx context.Context, orderIDs []string) (map[string][]OrderLineAddon, error) {
	out := map[string][]OrderLineAddon{}
	if len(orderIDs) == 0 {
		return out, nil
	}
	rows, err := r.pool.Query(ctx, `
		select line_id, coalesce(addon_id,''), addon_name, addon_price_paisa, qty
		  from checkout.order_item_addons
		 where order_id = any($1)
		 order by addon_name asc`, orderIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var (
			lineID string
			a      OrderLineAddon
		)
		if err := rows.Scan(&lineID, &a.AddonID, &a.Name, &a.UnitPrice, &a.Qty); err != nil {
			return nil, err
		}
		a.UnitPrice = a.UnitPrice / 100
		out[lineID] = append(out[lineID], a)
	}
	return out, rows.Err()
}

func (r *Repo) attachOrderItems(ctx context.Context, orders []Order) ([]Order, error) {
	if len(orders) == 0 {
		return orders, nil
	}
	index := make(map[string]int, len(orders))
	for i, o := range orders {
		index[o.ID] = i
	}
	itemRows, err := r.pool.Query(ctx, `
		select line_id, order_id, coalesce(product_id,''), name, coalesce(variant,''), qty, unit_price_paisa,
		       coalesce(store_id,''), coalesce(image_url,''), item_removed, is_oos
		  from checkout.order_items where order_id = any($1)`, orderIDs(orders))
	if err != nil {
		return nil, err
	}
	defer itemRows.Close()
	for itemRows.Next() {
		var (
			li      OrderLineItem
			orderID string
		)
		if err := itemRows.Scan(&li.LineID, &orderID, &li.ProductID, &li.Name, &li.Variant, &li.Qty, &li.UnitPrice, &li.StoreID, &li.ImageURL, &li.ItemRemoved, &li.IsOOS); err != nil {
			return nil, err
		}
		li.UnitPrice = li.UnitPrice / 100
		if idx, ok := index[orderID]; ok {
			orders[idx].LineItems = append(orders[idx].LineItems, li)
		}
	}
	if err := itemRows.Err(); err != nil {
		return nil, err
	}
	addons, err := r.loadOrderAddons(ctx, orderIDs(orders))
	if err != nil {
		return nil, err
	}
	for idx := range orders {
		for i := range orders[idx].LineItems {
			line := &orders[idx].LineItems[i]
			if list, ok := addons[line.LineID]; ok {
				line.Addons = list
			}
		}
	}
	return orders, nil
}

// sellerScopePredicate is the shared order-authorization predicate. Parameters:
// $1 superAdmin, $2 sellerID, $3 districtCode, $4 stateCode. The district branch joins the seller
// row so an admin can never broaden their view by passing a sellerId query parameter.
const sellerScopePredicate = `(
	$1
	or ($2 <> '' and exists (
	      select 1 from directory.stores s
	       where s.seller_id = $2 and s.id = any(vendor_store_ids)))
	or ($2 = '' and ($3 <> '' or $4 <> '') and exists (
	      select 1 from directory.stores s
	        join sellers.sellers sl on sl.seller_id = s.seller_id
	       where s.id = any(vendor_store_ids)
	         and (($3 <> '' and sl.district_code = $3)
	              or ((sl.district_code is null or sl.district_code = '' or $3 = '')
	                  and sl.state_code = $4))))
)`

// SellerOrders returns orders in the caller's scope, newest first. status filters the stored enum
// label (legacy TitleCase or upper-case) when set; filterSellerID narrows an admin to one seller.
func (r *Repo) SellerOrders(ctx context.Context, scope SellerScope, status, filterSellerID string) ([]Order, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx, orderHeaderSelect+`
		where `+sellerScopePredicate+`
		  and ($5 = '' or status::text = $5)
		  and ($6 = '' or exists (
		        select 1 from directory.stores fs
		         where fs.seller_id = $6 and fs.id = any(vendor_store_ids)))
		order by placed_at desc`,
		scope.SuperAdmin, scope.SellerID, scope.DistrictCode, scope.StateCode, status, filterSellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	orders, err := scanOrderHeaders(rows)
	if err != nil {
		return nil, err
	}
	withItems, err := r.attachOrderItems(ctx, orders)
	if err != nil {
		return nil, err
	}
	// A seller sees only their slice of a multi-store order (0221): their items, their split with
	// its own pickup OTP. Admin scopes keep the whole order.
	if scope.SellerID != "" {
		return r.narrowOrdersToSeller(ctx, withItems, scope.SellerID)
	}
	return withItems, nil
}

// narrowOrdersToSeller reduces every order to the caller's stores: line items of those stores only,
// Splits reduced to those stores' rows (pickup OTP included), and the order dropped entirely when
// nothing of it belongs to the seller.
func (r *Repo) narrowOrdersToSeller(ctx context.Context, orders []Order, sellerID string) ([]Order, error) {
	storeRows, err := r.pool.Query(ctx, `select id from directory.stores where seller_id = $1`, sellerID)
	if err != nil {
		return nil, err
	}
	defer storeRows.Close()
	stores := map[string]bool{}
	for storeRows.Next() {
		var id string
		if err := storeRows.Scan(&id); err != nil {
			return nil, err
		}
		stores[id] = true
	}
	if err := storeRows.Err(); err != nil {
		return nil, err
	}
	splitRows, err := r.pool.Query(ctx, `
		select split_id, order_id, store_id, coalesce(seller_id,''), subtotal_paisa, product_tax_paisa,
		       platform_fee_paisa, platform_gst_paisa, seller_payout_paisa, pickup_otp, status
		  from checkout.order_splits where order_id = any($1)`, orderIDs(orders))
	if err != nil {
		return nil, err
	}
	defer splitRows.Close()
	splitsByOrder := map[string][]OrderSplit{}
	for splitRows.Next() {
		var sp OrderSplit
		if err := splitRows.Scan(&sp.SplitID, &sp.OrderID, &sp.StoreID, &sp.SellerID, &sp.SubtotalPaisa, &sp.ProductTaxPaisa,
			&sp.PlatformFeePaisa, &sp.PlatformGSTPaisa, &sp.SellerPayoutPaisa, &sp.PickupOTP, &sp.Status); err != nil {
			return nil, err
		}
		splitsByOrder[sp.OrderID] = append(splitsByOrder[sp.OrderID], sp)
	}
	if err := splitRows.Err(); err != nil {
		return nil, err
	}
	out := make([]Order, 0, len(orders))
	for _, o := range orders {
		var mine []OrderLineItem
		for _, li := range o.LineItems {
			if stores[li.StoreID] {
				mine = append(mine, li)
			}
		}
		var mySplits []OrderSplit
		for _, sp := range splitsByOrder[o.ID] {
			if stores[sp.StoreID] {
				mySplits = append(mySplits, sp)
			}
		}
		// The seller owns the order's store even when the seed has no line items yet — never drop
		// an order whose store is theirs.
		ownsStore := false
		for _, sid := range o.VendorStoreIDs {
			if stores[sid] {
				ownsStore = true
				break
			}
		}
		if len(mySplits) == 0 && len(mine) == 0 && !ownsStore {
			continue
		}
		o.LineItems = mine
		o.Splits = mySplits
		out = append(out, o)
	}
	return out, nil
}

// adminOrderSelect is the shared admin-board projection. The order's vendor is resolved from its
// first order item (0082 backfill) falling back to the vendor_store_ids snapshot, then joined to
// the store and seller so customer / vendor / district identity comes from Postgres — never from a
// hardcoded client placeholder.
const adminOrderSelect = `
select o.order_id,
       o.order_number,
       coalesce(a.name, u.name, '')      as customer_name,
       coalesce(a.phone, u.phone, '')    as customer_phone,
       coalesce(dm.district_name, '')    as district_name,
       coalesce(sl.state_code, '')       as state_code,
       coalesce(sl.district_code, '')    as district_code,
       coalesce(st.seller_id, '')        as seller_id,
       coalesce(st.name, '')             as seller_name,
       coalesce(st.app::text, '')        as sector,
       coalesce(st.id, '')               as store_id,
       (select coalesce(sum(oi.qty), 0) from checkout.order_items oi where oi.order_id = o.order_id) as items_count,
       coalesce(nullif(o.total_charged_paisa, 0), o.total_paisa, 0) as amount_paisa,
       o.status::text                    as status,
       o.placed_at,
       coalesce(o.status_date, o.placed_at) as status_date,
       coalesce(o.fulfillment::text, '') as fulfillment,
       coalesce(st.jilla_code, '') as jilla_code,
       coalesce(st.zone_code, '') as zone_code,
       o.payment_mode::text as payment_mode,
       coalesce(o.collected_mode::text, '') as collected_mode,
       o.tip_paisa,
       (select count(*) from checkout.order_splits os where os.order_id = o.order_id) as split_count
  from checkout.orders o
  left join checkout.addresses a on a.address_id = o.address_id
  left join checkout.users u on u.user_id = o.user_id
  left join directory.stores st on st.id = o.vendor_store_ids[1]
  left join sellers.sellers sl on sl.seller_id = st.seller_id
  left join admins.district_master dm on dm.district_code = sl.district_code`

// AllOrders returns every order across every district/state (SUPER_ADMIN; no row filter beyond the
// optional AdminOrderFilter narrowing). The handler guarantees the caller is a super admin, so the
// scope predicate is a match-all.
func (r *Repo) AllOrders(ctx context.Context, f AdminOrderFilter) ([]AdminOrderRow, error) {
	return r.queryAdminOrders(ctx, SellerScope{SuperAdmin: true}, f)
}

// DistrictOrders returns orders scoped to one district (legacy state fallback). The district/state
// come from the caller's verified claims, never a query param, so a district admin cannot widen it.
func (r *Repo) DistrictOrders(ctx context.Context, district, state string, f AdminOrderFilter) ([]AdminOrderRow, error) {
	return r.queryAdminOrders(ctx, SellerScope{DistrictCode: strings.ToUpper(strings.TrimSpace(district)), StateCode: strings.ToUpper(strings.TrimSpace(state))}, f)
}

// queryAdminOrders runs the shared admin-board query under a scope predicate. The predicate
// short-circuits true for a super admin; a district admin passes their district/state.
func (r *Repo) queryAdminOrders(ctx context.Context, scope SellerScope, f AdminOrderFilter) ([]AdminOrderRow, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	if f.Limit <= 0 {
		f.Limit = 100
	}
	if f.Limit > 200 {
		f.Limit = 200
	}
	status := f.Status
	if status == nil {
		status = []string{}
	}
	rows, err := r.pool.Query(ctx, adminOrderSelect+`
		where `+sellerScopePredicate+`
		  and (coalesce(cardinality($5::text[]), 0) = 0 or o.status::text = any($5))
		  and ($6 = '' or exists (
		        select 1 from directory.stores fs
		         where fs.seller_id = $6 and fs.id = any(o.vendor_store_ids)))
		  and ($7 = '' or $7 = any(o.vendor_store_ids))
		  and ($8 = '' or sl.district_code = $8)
		  and ($9 = '' or sl.state_code = $9)
		  and ($10 = '' or o.order_number ilike '%' || $10 || '%'
		                or o.order_id ilike '%' || $10 || '%'
		                or coalesce(a.name, u.name, '') ilike '%' || $10 || '%'
		                or coalesce(a.phone, u.phone, '') ilike '%' || $10 || '%')
		  and ($11::timestamptz is null or o.placed_at >= $11)
		  and ($12::timestamptz is null or o.placed_at <= $12)
		  and ($14 = '' or coalesce(st.jilla_code, '') = $14)
		  and ($15 = '' or coalesce(st.zone_code, '') = $15)
		  and ($16 = '' or o.payment_mode::text = $16)
		order by o.placed_at desc
		limit $13`,
		scope.SuperAdmin, scope.SellerID, scope.DistrictCode, scope.StateCode,
		status, f.SellerID, f.StoreID, f.DistrictCode, f.StateCode, f.Query,
		f.From, f.To, f.Limit, f.JillaCode, f.ZoneCode, f.PaymentMode)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out, err := scanAdminOrderRows(rows)
	if err != nil {
		return nil, err
	}
	if err := r.attachAdminSplits(ctx, out); err != nil {
		return nil, err
	}
	return out, nil
}

// attachAdminSplits fills each admin row's splitCount and splits[] in one batch query, so a
// multi-seller order shows its per-seller pickup legs on the admin board without N+1 reads.
func (r *Repo) attachAdminSplits(ctx context.Context, rows []AdminOrderRow) error {
	if len(rows) == 0 {
		return nil
	}
	ids := make([]string, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.OrderID)
	}
	q, err := r.pool.Query(ctx, `
		select s.split_id, s.order_id, s.store_id, coalesce(st.name, ''), coalesce(s.seller_id, ''),
		       coalesce(sl.owner_name, ''), s.subtotal_paisa, s.product_tax_paisa, s.platform_fee_paisa,
		       s.platform_gst_paisa, s.seller_payout_paisa, s.pickup_otp, s.status
		  from checkout.order_splits s
		  left join directory.stores st on st.id = s.store_id
		  left join sellers.sellers sl on sl.seller_id = s.seller_id
		 where s.order_id = any($1)
		 order by s.order_id, st.name`, ids)
	if err != nil {
		return err
	}
	defer q.Close()
	byOrder := map[string][]OrderSplit{}
	for q.Next() {
		var sp OrderSplit
		if err := q.Scan(&sp.SplitID, &sp.OrderID, &sp.StoreID, &sp.StoreName, &sp.SellerID,
			&sp.SellerName, &sp.SubtotalPaisa, &sp.ProductTaxPaisa, &sp.PlatformFeePaisa,
			&sp.PlatformGSTPaisa, &sp.SellerPayoutPaisa, &sp.PickupOTP, &sp.Status); err != nil {
			return err
		}
		byOrder[sp.OrderID] = append(byOrder[sp.OrderID], sp)
	}
	if err := q.Err(); err != nil {
		return err
	}
	for i := range rows {
		if rows[i].Splits = byOrder[rows[i].OrderID]; rows[i].Splits != nil {
			rows[i].SplitCount = int64(len(rows[i].Splits))
		}
	}
	return nil
}

// AdminOrderByID returns one admin-board row with its line items + latest delivery job, inside the
// caller's scope. A SUPER_ADMIN scope is unscoped; a district admin must match their district.
func (r *Repo) AdminOrderByID(ctx context.Context, orderID string, scope SellerScope) (AdminOrderDetail, bool, error) {
	if r.pool == nil {
		return AdminOrderDetail{}, false, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx, adminOrderSelect+`
		where o.order_id = $5 and `+sellerScopePredicate,
		scope.SuperAdmin, scope.SellerID, scope.DistrictCode, scope.StateCode, orderID)
	if err != nil {
		return AdminOrderDetail{}, false, err
	}
	listed, err := scanAdminOrderRows(rows)
	rows.Close()
	if err != nil {
		return AdminOrderDetail{}, false, err
	}
	if len(listed) == 0 {
		return AdminOrderDetail{}, false, nil
	}
	items, err := r.lineItemsForOrder(ctx, orderID)
	if err != nil {
		return AdminOrderDetail{}, false, err
	}
	delivery, err := r.deliveryForOrder(ctx, orderID)
	if err != nil {
		return AdminOrderDetail{}, false, err
	}
	return AdminOrderDetail{AdminOrderRow: listed[0], LineItems: items, Delivery: delivery}, true, nil
}

func scanAdminOrderRows(rows pgx.Rows) ([]AdminOrderRow, error) {
	out := []AdminOrderRow{}
	for rows.Next() {
		var (
			row        AdminOrderRow
			placedAt   time.Time
			statusDate time.Time
		)
		if err := rows.Scan(&row.OrderID, &row.OrderNumber, &row.CustomerName, &row.CustomerPhone,
			&row.DistrictName, &row.StateCode, &row.DistrictCode, &row.SellerID, &row.SellerName,
			&row.Sector, &row.StoreID, &row.ItemsCount, &row.AmountPaisa, &row.Status,
			&placedAt, &statusDate, &row.Fulfillment, &row.JillaCode, &row.ZoneCode,
			&row.PaymentMode, &row.CollectedMode, &row.TipPaisa, &row.SplitCount); err != nil {
			return nil, err
		}
		row.Status = adminPortalStatus(row.Status)
		row.PlacedAt = placedAt.UTC().Format(time.RFC3339)
		row.StatusDate = statusDate.UTC().Format(time.RFC3339)
		// The board's delivery SLA: a 4-hour promise from placement, matching the portal's prior
		// client-side convention. There is no per-order promised_at column yet.
		row.SlaDueAt = placedAt.UTC().Add(4 * time.Hour).Format(time.RFC3339)
		out = append(out, row)
	}
	return out, rows.Err()
}

// deliveryForOrder returns the latest delivery job for an order, or nil when it was never
// dispatched. Joined to delivery_boys for the rider identity.
func (r *Repo) deliveryForOrder(ctx context.Context, orderID string) (*AdminOrderDelivery, error) {
	var (
		d          AdminOrderDelivery
		assignedAt *time.Time
	)
	err := r.pool.QueryRow(ctx, `
		select coalesce(d.order_id, ''), coalesce(d.rider_id, ''), coalesce(rb.full_name, ''),
		       coalesce(rb.phone, ''), coalesce(d.status::text, ''), coalesce(d.payout_mode::text, ''),
		       d.assigned_at
		  from delivery.delivery_orders d
		  left join delivery.delivery_boys rb on rb.rider_id = d.rider_id
		 where d.customer_order_id = $1
		 order by d.created_at desc
		 limit 1`, orderID).Scan(&d.JobID, &d.RiderID, &d.RiderName, &d.RiderPhone,
		&d.Status, &d.PayoutMode, &assignedAt)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	if assignedAt != nil {
		d.AssignedAt = assignedAt.UTC().Format(time.RFC3339)
	}
	return &d, nil
}

// lineItemsForOrder loads one order's line items + addons (shared by OrderByID and AdminOrderByID).
func (r *Repo) lineItemsForOrder(ctx context.Context, orderID string) ([]OrderLineItem, error) {
	rows, err := r.pool.Query(ctx, `
		select line_id, coalesce(product_id,''), name, coalesce(variant,''), qty, unit_price_paisa,
		       coalesce(store_id,''), coalesce(image_url,''), item_removed, is_oos
		  from checkout.order_items where order_id = $1`, orderID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []OrderLineItem{}
	for rows.Next() {
		var li OrderLineItem
		if err := rows.Scan(&li.LineID, &li.ProductID, &li.Name, &li.Variant, &li.Qty, &li.UnitPrice, &li.StoreID, &li.ImageURL, &li.ItemRemoved, &li.IsOOS); err != nil {
			return nil, err
		}
		li.UnitPrice = li.UnitPrice / 100
		items = append(items, li)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	addons, err := r.loadOrderAddons(ctx, []string{orderID})
	if err != nil {
		return nil, err
	}
	for i := range items {
		if list, ok := addons[items[i].LineID]; ok {
			items[i].Addons = list
		}
	}
	return items, nil
}

// SetOrderStatus transitions an order inside the caller's scope.
func (r *Repo) SetOrderStatus(ctx context.Context, orderID string, scope SellerScope, status string) (Order, bool, error) {
	if r.pool == nil {
		return Order{}, false, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx, orderHeaderSelect+`
		where order_id = $5 and `+sellerScopePredicate,
		scope.SuperAdmin, scope.SellerID, scope.DistrictCode, scope.StateCode, orderID)
	if err != nil {
		return Order{}, false, err
	}
	orders, err := scanOrderHeaders(rows)
	rows.Close()
	if err != nil {
		return Order{}, false, err
	}
	if len(orders) == 0 {
		return Order{}, false, nil
	}
	var (
		statusDate time.Time
		newStatus  string
	)
	// One lifecycle gate for every seller/superadmin status write: moving an order to a state the
	// transition table forbids (e.g. Delivered → NEW) is a conflict, not a silent overwrite.
	if !CanOrderTransition(orders[0].Status, status) {
		return Order{}, false, ErrOrderStatusConflict
	}
	if err := r.pool.QueryRow(ctx, `
		update checkout.orders set status = $2::order_status, status_date = now(),
		       accepted_at = case when $2::text = 'ACCEPTED' then coalesce(accepted_at, now()) else accepted_at end
		 where order_id = $1
		 returning status::text, status_date`, orderID, status).Scan(&newStatus, &statusDate); err != nil {
		return Order{}, false, err
	}
	o := orders[0]
	o.Status = newStatus
	o.StatusDate = statusDate.UTC().Format(time.RFC3339)
	return o, true, nil
}

// HasAssignedDelivery reports whether a live platform rider job exists for this customer order. Once
// it does, the delivery engine owns the customer-visible status and the seller may not override it.
func (r *Repo) HasAssignedDelivery(ctx context.Context, orderID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("checkout: database not configured")
	}
	var exists bool
	err := r.pool.QueryRow(ctx, `
		select exists(
			select 1 from delivery.delivery_orders
			 where customer_order_id=$1 and status in ('ASSIGNED','ACCEPTED','ROUTE_COMPLETE'))`, orderID).Scan(&exists)
	return exists, err
}

// SellerOrderByID returns one order with its line items when it is inside the caller's scope. It
// is the read gate for seller accept/reject/detail.
func (r *Repo) SellerOrderByID(ctx context.Context, orderID string, scope SellerScope) (Order, bool, error) {
	if r.pool == nil {
		return Order{}, false, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx, orderHeaderSelect+`
		where order_id = $5 and `+sellerScopePredicate,
		scope.SuperAdmin, scope.SellerID, scope.DistrictCode, scope.StateCode, orderID)
	if err != nil {
		return Order{}, false, err
	}
	orders, err := scanOrderHeaders(rows)
	rows.Close()
	if err != nil {
		return Order{}, false, err
	}
	if len(orders) == 0 {
		return Order{}, false, nil
	}
	withItems, err := r.attachOrderItems(ctx, orders)
	if err != nil {
		return Order{}, false, err
	}
	if err := r.pool.QueryRow(ctx, `
		select coalesce(sum(amount_paisa), 0)
		  from checkout.payments
		 where order_id = $1 and status in ('REFUND_PENDING', 'REFUNDED')`, orderID).Scan(&withItems[0].RefundedPaisa); err != nil {
		return Order{}, false, err
	}
	return withItems[0], true, nil
}

// TransitionSellerOrder atomically moves an order from one status to another inside the caller's
// scope. It returns false when the row is missing, out of scope, or no longer in the expected
// status (the caller maps that to a 409 conflict).
func (r *Repo) TransitionSellerOrder(ctx context.Context, orderID string, scope SellerScope, from, to, reason string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("checkout: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		update checkout.orders o
		   set status = $5::order_status,
		       status_date = now(),
		       rejection_reason = case when $5 = 'REJECTED' then nullif($6,'') else o.rejection_reason end
		 where o.order_id = $7
		   and o.status::text = $8
		   and `+sellerScopePredicate,
		scope.SuperAdmin, scope.SellerID, scope.DistrictCode, scope.StateCode,
		to, reason, orderID, from)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// RejectSellerOrder atomically moves a NEW order to REJECTED and marks every captured payment row
// REFUNDED in one transaction, returning the refunded amount in paisa. A concurrent decision or an
// out-of-scope caller returns changed=false and nothing is written. A missing payment row (cash on
// delivery) is an honest zero, not an error. Money state never diverges from order state.
func (r *Repo) RejectSellerOrder(ctx context.Context, orderID string, scope SellerScope, from, reason string) (refunded int64, changed bool, err error) {
	if r.pool == nil {
		return 0, false, fmt.Errorf("checkout: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return 0, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	tag, err := tx.Exec(ctx, `
		update checkout.orders o
		   set status = 'REJECTED'::order_status,
		       status_date = now(),
		       rejection_reason = nullif($5,'')
		 where o.order_id = $6
		   and o.status::text = $7
		   and `+sellerScopePredicate,
		scope.SuperAdmin, scope.SellerID, scope.DistrictCode, scope.StateCode,
		reason, orderID, from)
	if err != nil {
		return 0, false, err
	}
	if tag.RowsAffected() == 0 {
		return 0, false, nil
	}
	// Queue the real Razorpay refund (or none for COD/unpaid) inside this transaction; the
	// payment row only moves to REFUND_PENDING until Razorpay confirms the refund.
	refunded, err = enqueueOrderRefundsTx(ctx, tx, orderID, reason)
	if err != nil {
		return 0, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, false, err
	}
	return refunded, true, nil
}

// OrderByID returns one order with its line items.
func (r *Repo) OrderByID(ctx context.Context, orderID string) (Order, bool, error) {
	if r.pool == nil {
		return Order{}, false, fmt.Errorf("checkout: database not configured")
	}
	var (
		o          Order
		placedAt   time.Time
		statusDate *time.Time
		pickup     []byte
		pickups    []byte
		basis      []byte
	)
	err := r.pool.QueryRow(ctx, `
		select order_id, order_number, user_id, coalesce(address_id,''), placed_at, status::text,
		       status_date, coalesce(fulfillment::text,''), vendor_store_ids, pickup, pickups,
		       coalesce(invoice_id,''), coalesce(taxable_value_paisa,0), coalesce(product_tax_paisa,0),
		       coalesce(platform_fee_paisa,0), coalesce(platform_gst_paisa,0), coalesce(delivery_fee_paisa,0),
		       coalesce(tcs_paisa,0), coalesce(tds_paisa,0), coalesce(total_charged_paisa,0),
		       coalesce(delivery_zone_id,''), coalesce(delivery_distance_km,0)::float8,
		       coalesce(delivery_surge_paisa,0), coalesce(delivery_surge_reason,''), delivery_billing_basis,
		       coalesce(payment_status,''), coalesce(quoted_distance_km,0)::float8,
		       coalesce(route_provider,'h3_fallback'), coalesce(quote_hash,'')
		  from checkout.orders where order_id = $1`, orderID).
		Scan(&o.ID, &o.OrderNumber, &o.UserID, &o.AddressID, &placedAt, &o.Status,
			&statusDate, &o.Fulfillment, &o.VendorStoreIDs, &pickup, &pickups,
			&o.InvoiceID, &o.TaxableValuePaisa, &o.ProductTaxPaisa, &o.PlatformFeePaisa,
			&o.PlatformGSTPaisa, &o.DeliveryFeePaisa, &o.TCSPaisa, &o.TDSPaisa,
			&o.TotalChargedPaisa, &o.DeliveryZoneID, &o.DeliveryDistanceKm,
			&o.DeliverySurgePaisa, &o.DeliverySurgeReason, &basis, &o.PaymentStatus,
			&o.QuotedDistanceKm, &o.RouteProvider, &o.QuoteHash)
	if err != nil {
		if err == pgx.ErrNoRows {
			return Order{}, false, nil
		}
		return Order{}, false, err
	}
	o.Pickup = json.RawMessage(pickup)
	o.Pickups = json.RawMessage(pickups)
	o.DeliveryBillingBasis = json.RawMessage(basis)
	o.PlacedAt = placedAt.UTC().Format(time.RFC3339)
	if statusDate != nil {
		o.StatusDate = statusDate.UTC().Format(time.RFC3339)
	}
	items, err := r.lineItemsForOrder(ctx, orderID)
	if err != nil {
		return Order{}, false, err
	}
	o.LineItems = items
	return o, true, nil
}

func orderIDs(orders []Order) []string {
	out := make([]string, 0, len(orders))
	for _, o := range orders {
		out = append(out, o.ID)
	}
	return out
}

// PurchaseProof derives the rating eligibility gate (never a stored flag).
func (r *Repo) PurchaseProof(ctx context.Context, userID, vendorID string) (bool, []string, error) {
	if r.pool == nil {
		return false, nil, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select order_id from checkout.orders
		 where user_id = $1 and status <> 'Cancelled' and vendor_store_ids @> array[$2]`, userID, vendorID)
	if err != nil {
		return false, nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return false, nil, err
		}
		ids = append(ids, id)
	}
	return len(ids) > 0, ids, rows.Err()
}

// ProductPurchaseProof derives product-review eligibility: the user must own a DELIVERED order
// containing the product. Returns the qualifying order ids (provenance), never a stored flag.
func (r *Repo) ProductPurchaseProof(ctx context.Context, userID, productID string) (bool, []string, error) {
	if r.pool == nil {
		return false, nil, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select distinct o.order_id
		  from checkout.orders o
		  join checkout.order_items i on i.order_id = o.order_id
		 where o.user_id = $1 and o.status = 'Delivered' and i.product_id = $2`, userID, productID)
	if err != nil {
		return false, nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return false, nil, err
		}
		ids = append(ids, id)
	}
	return len(ids) > 0, ids, rows.Err()
}

// OrderDeliveredProof reports whether the order belongs to the user and was delivered. Order-level
// feedback is only accepted after delivery (post-delivery feedback).
func (r *Repo) OrderDeliveredProof(ctx context.Context, userID, orderID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("checkout: database not configured")
	}
	var ok bool
	err := r.pool.QueryRow(ctx, `
		select exists (
			select 1 from checkout.orders
			 where order_id = $1 and user_id = $2 and status = 'Delivered')`, orderID, userID).Scan(&ok)
	return ok, err
}

// ProductSnapshot is the catalog data checkout needs to price an order line.
type ProductSnapshot struct {
	ID         string
	Name       string
	App        string
	Category   string
	PricePaisa int64
	SellerID   string
	StoreID    *string
	// TaxonomyCategoryID is the product's `taxonomy.categories` link. GST resolves from it
	// (`tax.category_gst_rates`); empty means unresolved and the app default applies.
	TaxonomyCategoryID string
	// VenueID is the ordering venue used to resolve add-on links. For catalog products it is the
	// store id; for a `directory.menus` dish it is the menu venue id.
	VenueID string
	// IsMenuDish marks a `directory.menus` fallback row (no inventory.stock row to decrement).
	IsMenuDish bool
	// InStock is the seller's In stock / Out of stock toggle on a menu dish
	// (`directory.menus.in_stock`). It is only read for IsMenuDish rows: a catalogue product's
	// availability stays with inventory.stock, so its snapshot leaves this at the zero value.
	InStock bool
	// VariantLabel is the pack label of this exact option row ("250 g", "500 g", "1 L"). Each option is
	// its own catalog.products row, so the ordered id is already the option; the label is what the
	// seller's packing list and the rider's route need to tell two packs of the same product apart.
	VariantLabel string
	// DrugSchedule is catalog.products.drug_schedule (0265): OTC | H | H1 | X. H/H1/X require Rx.
	DrugSchedule string
	// HSNCode is catalog.products.hsn_code (0265); empty falls back to the unclassified HSN row.
	HSNCode string
	// StockMinQty/StockMaxQty are the nullable per-SKU order quantity bounds on inventory.stock.
	StockMinQty int64
	StockMaxQty int64
}

// ProductSnapshots reads catalog.products rows for the given ids.
func (r *Repo) ProductSnapshots(ctx context.Context, ids []string) (map[string]ProductSnapshot, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	out := map[string]ProductSnapshot{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := r.pool.Query(ctx, `
		select p.id, p.name, p.app::text, p.category, p.price_paisa,
		       coalesce(s.seller_id, ''), p.store_id, coalesce(p.taxonomy_category_id, ''),
		       coalesce(nullif(btrim(p.variant_label), ''), p.unit, ''),
		       coalesce(p.drug_schedule, 'OTC'), coalesce(p.hsn_code, ''),
		       coalesce(st.min_qty, 0), coalesce(st.max_qty, 0)
		  from catalog.products p
		  left join directory.stores s on s.id = p.store_id
		  left join inventory.stock st on st.product_id = p.id
		 where p.id = any($1)`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var s ProductSnapshot
		if err := rows.Scan(&s.ID, &s.Name, &s.App, &s.Category, &s.PricePaisa, &s.SellerID,
			&s.StoreID, &s.TaxonomyCategoryID, &s.VariantLabel, &s.DrugSchedule, &s.HSNCode,
			&s.StockMinQty, &s.StockMaxQty); err != nil {
			return nil, err
		}
		s.VenueID = derefStr(s.StoreID)
		out[s.ID] = s
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// Food menus live in directory.menus (dish ids are not catalog.products ids), so a menu dish
	// ordered from the Food surface needs a second snapshot source. Only ACTIVE menu rows are
	// orderable. A store-backed venue (venue_id = directory.stores.id) supplies the payout/seller
	// identity; a pure dining venue has no store and is rejected later with the same
	// "no vendor store" error as any unbillable item.
	missing := make([]string, 0, len(ids))
	for _, id := range ids {
		if _, ok := out[id]; !ok {
			missing = append(missing, id)
		}
	}
	if len(missing) == 0 {
		return out, nil
	}
	menuRows, err := r.pool.Query(ctx, `
		select m.dish_id, m.name, coalesce(m.cuisine, ''), m.price_paisa, m.venue_id,
		       coalesce(st.app::text, 'FOOD'), coalesce(st.seller_id, ''), coalesce(st.id, ''),
		       coalesce(m.in_stock, true)
		  from directory.menus m
		  left join directory.stores st on st.id = m.venue_id
		 where m.dish_id = any($1) and m.status = 'ACTIVE'::product_status
		   and not m.admin_locked_disabled`, missing)
	if err != nil {
		return nil, err
	}
	defer menuRows.Close()
	for menuRows.Next() {
		var (
			dishID, name, category, venueID, app, sellerID, storeID string
			pricePaisa                                              int64
			inStock                                                 bool
		)
		if err := menuRows.Scan(&dishID, &name, &category, &pricePaisa, &venueID, &app, &sellerID, &storeID, &inStock); err != nil {
			return nil, err
		}
		if _, exists := out[dishID]; exists {
			continue
		}
		category = strings.TrimSpace(category)
		if category == "" {
			category = "Food"
		}
		snap := ProductSnapshot{
			ID: dishID, Name: name, App: app, Category: category, PricePaisa: pricePaisa,
			SellerID: sellerID, VenueID: venueID, IsMenuDish: true, InStock: inStock,
		}
		// Only a store-backed venue can carry the payout/pricing identity. A dining venue leaves
		// StoreID nil and fails the "no vendor store" check in CreateOrder.
		if storeID != "" {
			snap.StoreID = &storeID
		}
		out[dishID] = snap
	}
	return out, menuRows.Err()
}

// AddonSnapshot is the authoritative add-on price used to re-price a line at placement.
type AddonSnapshot struct {
	ID         string
	Name       string
	PricePaisa int64
}

// AddonSnapshots reads the ACTIVE, enabled add-ons linked to one orderable line. The line is a dish
// (`menu_addon_links.dish_id`) for Food menus and a product (`product_addon_links.product_id`) for
// Mart/Pharmacy and Food packaged SKUs — dish and product ids live in separate namespaces, so one
// query matches either link table on the same id without ambiguity. An unknown/removed id is simply
// absent from the map, which the caller treats as an invalid selection.
func (r *Repo) AddonSnapshots(ctx context.Context, venueID, dishID string, ids []string) (map[string]AddonSnapshot, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	out := map[string]AddonSnapshot{}
	if len(ids) == 0 || venueID == "" || dishID == "" {
		return out, nil
	}
	rows, err := r.pool.Query(ctx, `
		select a.addon_id, a.name, a.price_paisa
		  from directory.menu_addon_links l
		  join directory.addons a on a.addon_id = l.addon_id and a.venue_id = l.venue_id
		 where l.venue_id = $1 and l.dish_id = $2 and l.is_enabled
		   and a.status = 'ACTIVE'::product_status
		   and a.addon_id = any($3)
		union
		select a.addon_id, a.name, a.price_paisa
		  from directory.product_addon_links l
		  join directory.addons a on a.addon_id = l.addon_id and a.venue_id = l.venue_id
		 where l.venue_id = $1 and l.product_id = $2 and l.is_enabled
		   and a.status = 'ACTIVE'::product_status
		   and a.addon_id = any($3)`, venueID, dishID, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var a AddonSnapshot
		if err := rows.Scan(&a.ID, &a.Name, &a.PricePaisa); err != nil {
			return nil, err
		}
		out[a.ID] = a
	}
	return out, rows.Err()
}

// SellerTaxProfile is the seller identity + commission settings needed for tax and invoicing.
type SellerTaxProfile struct {
	SellerID string
	ShopName string
	GSTIN    string
}

// TaxRates returns the mandatory GST rate of each taxonomy category, keyed by category id. A product
// resolves its rate through its `taxonomy_category_id`, so a rename or a new category cannot silently
// change the tax a listing pays.
func (r *Repo) TaxRates(ctx context.Context) (map[string]int, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select category_id, gst_rate_pct
		  from tax.category_gst_rates where is_active`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var categoryID string
		var rate int
		if err := rows.Scan(&categoryID, &rate); err != nil {
			return nil, err
		}
		out[categoryID] = rate
	}
	return out, rows.Err()
}

// PlatformRates reads the singleton tax rate card (falls back to statutory defaults).
func (r *Repo) PlatformRates(ctx context.Context) (taxmath.Rates, error) {
	if r.pool == nil {
		return taxmath.DefaultRates(), nil
	}
	var (
		gst float64
		tcs float64
		tds float64
		fee int64
	)
	err := r.pool.QueryRow(ctx, `
		select platform_gst_pct::float8, tcs_pct::float8, tds_pct::float8, delivery_fee_paisa
		  from tax.platform_settings where id = 1`).Scan(&gst, &tcs, &tds, &fee)
	if err != nil {
		if err == pgx.ErrNoRows {
			return taxmath.DefaultRates(), nil
		}
		return taxmath.DefaultRates(), err
	}
	return taxmath.Rates{PlatformGSTPct: gst, TCSPct: tcs, TDSPct: tds, DeliveryFeePaisa: fee}, nil
}

// DeliveryFeeSettings reads the singleton dynamic delivery-fee rate card
// (tax.delivery_fee_settings). Falls back to 3 km / ₹35 / ₹7-per-extra-km when the row is absent.
func (r *Repo) DeliveryFeeSettings(ctx context.Context) (DeliveryFeeSettings, error) {
	if r.pool == nil {
		return DefaultDeliveryFeeSettings(), nil
	}
	var (
		baseKm   float64
		baseFee  int64
		perExtra int64
	)
	err := r.pool.QueryRow(ctx, `
		select base_distance_km::float8, base_fee_paisa, per_extra_km_paisa
		  from tax.delivery_fee_settings where id = 1`).Scan(&baseKm, &baseFee, &perExtra)
	if err != nil {
		if err == pgx.ErrNoRows {
			return DefaultDeliveryFeeSettings(), nil
		}
		return DefaultDeliveryFeeSettings(), err
	}
	return DeliveryFeeSettings{BaseDistanceKm: baseKm, BaseFeePaisa: baseFee, PerExtraKmPaisa: perExtra}, nil
}

// StoreCoordinate is a pinned directory.stores location used for delivery-fee math.
type StoreCoordinate struct {
	Latitude  float64
	Longitude float64
}

// StoreCoordinates returns pinned coordinates for the given store ids; stores without a pin are
// simply absent from the map (the caller falls back to the rate card's base fee for the order).
func (r *Repo) StoreCoordinates(ctx context.Context, storeIDs []string) (map[string]StoreCoordinate, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	out := map[string]StoreCoordinate{}
	if len(storeIDs) == 0 {
		return out, nil
	}
	rows, err := r.pool.Query(ctx, `
		select id, latitude, longitude
		  from directory.stores
		 where id = any($1) and latitude is not null and longitude is not null`, storeIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var c StoreCoordinate
		var id string
		if err := rows.Scan(&id, &c.Latitude, &c.Longitude); err != nil {
			return nil, err
		}
		out[id] = c
	}
	return out, rows.Err()
}

// AssertStoresOpenTx re-reads the pause, publication, trading-hours and per-item selling windows
// INSIDE the order transaction. The gate at the top of CreateOrder can be seconds old by the time the
// row is written, so a shop paused — or a window that closed — in that gap would still take the
// order; this closes the gap at commit time and returns ErrStoreClosed for the first shop that is no
// longer orderable, or ErrItemUnavailable for the first item whose own window has closed. Every
// statement is evaluated with the same `storehours` rules the cart and the cards use, so no surface
// can disagree with the commit. itemIDs carries the order's lines so each one's own window is
// re-checked too, not only its shop's.
func (r *Repo) AssertStoresOpenTx(ctx context.Context, tx pgx.Tx, storeIDs, itemIDs []string) error {
	if len(storeIDs) == 0 {
		return nil
	}
	rows, err := tx.Query(ctx, `
		select id, coalesce(manual_closed, false), coalesce(is_live, false),
		       coalesce(approval_status::text, ''),
		       coalesce(open_time,'09:00'), coalesce(close_time,'21:00'),
		       paused_until, open_override_until
		  from directory.stores
		 where id = any($1)`, storeIDs)
	if err != nil {
		return err
	}
	now := time.Now()
	open := make(map[string]bool, len(storeIDs))
	windows := make(map[string][2]string, len(storeIDs))
	for rows.Next() {
		var (
			id, approval, openTime, closeTime string
			manualClosed, isLive             bool
			pausedUntil, openOverrideUntil   *time.Time
		)
		if err := rows.Scan(&id, &manualClosed, &isLive, &approval,
			&openTime, &closeTime, &pausedUntil, &openOverrideUntil); err != nil {
			rows.Close()
			return err
		}
		windows[id] = [2]string{openTime, closeTime}
		if !isLive || approval != "ACTIVE" {
			rows.Close()
			return fmt.Errorf("%w: store %s", ErrStoreClosed, id)
		}
		if !storehours.IsOpen(manualClosed, pausedUntil, openOverrideUntil, openTime, closeTime, now) {
			rows.Close()
			return fmt.Errorf("%w: store %s", ErrStoreClosed, id)
		}
		open[id] = true
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	return r.assertItemsSellableTx(ctx, tx, itemIDs, open, windows, now)
}

// assertItemsSellableTx re-checks every line's own `availability_slots` inside the order
// transaction, using the shop window read by AssertStoresOpenTx. An item whose window closed between
// the cart and the commit is refused here, so a scheduled dish can never be ordered after its last
// slot — the gap the quote-time check alone left open.
func (r *Repo) assertItemsSellableTx(
	ctx context.Context,
	tx pgx.Tx,
	itemIDs []string,
	storeOpen map[string]bool,
	windows map[string][2]string,
	now time.Time,
) error {
	if len(itemIDs) == 0 {
		return nil
	}
	rows, err := tx.Query(ctx, `
		select p.id, coalesce(p.store_id, ''), p.name, coalesce(p.availability_slots, '[]'::jsonb),
		       coalesce(p.timing_only_mode, false)
		  from catalog.products p
		 where p.id = any($1)`, itemIDs)
	if err != nil {
		return err
	}
	for rows.Next() {
		var (
			id, storeID, name string
			raw               []byte
			timed             bool
		)
		if err := rows.Scan(&id, &storeID, &name, &raw, &timed); err != nil {
			rows.Close()
			return err
		}
		if err := assertLineWindow(id, name, storeID, raw, timed, storeOpen, windows, now); err != nil {
			rows.Close()
			return err
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	dishRows, err := tx.Query(ctx, `
		select m.dish_id, m.venue_id, m.name, coalesce(m.availability_slots, '[]'::jsonb),
		       coalesce(m.timing_only_mode, false)
		  from directory.menus m
		 where m.dish_id = any($1)`, itemIDs)
	if err != nil {
		return err
	}
	defer dishRows.Close()
	for dishRows.Next() {
		var (
			id, storeID, name string
			raw               []byte
			timed             bool
		)
		if err := dishRows.Scan(&id, &storeID, &name, &raw, &timed); err != nil {
			return err
		}
		if err := assertLineWindow(id, name, storeID, raw, timed, storeOpen, windows, now); err != nil {
			return err
		}
	}
	return dishRows.Err()
}

// assertLineWindow is the per-line commit gate: an item with no slots inherits its shop (already
// checked), and an item with slots must be inside one of them. An unknown item, or a line with no
// shop left in scope, is left to the stock and store checks rather than invented here.
func assertLineWindow(
	id, name, storeID string,
	raw []byte,
	timingOnly bool,
	storeOpen map[string]bool,
	windows map[string][2]string,
	now time.Time,
) error {
	if name == "" || storeID == "" || !storeOpen[storeID] {
		return nil
	}
	var slots []storehours.TimeSlot
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &slots)
	}
	if len(slots) == 0 {
		return nil
	}
	w, ok := windows[storeID]
	if !ok {
		return nil
	}
	if available, next := storehours.IsItemAvailableTimed(false, nil, nil, w[0], w[1], slots, timingOnly, now); !available {
		return &ItemUnavailableError{ProductID: id, Name: name, NextAt: next}
	}
	return nil
}

// StoreFeeProfile is the per-vendor commercial identity needed for commission and invoicing. The fee
// is a property of the SHOP (0069), not of the seller account, so checkout resolves it per vendor.
type StoreFeeProfile struct {
	StoreID        string
	SellerID       string
	PlatformFeePct int
	// Active hours (0155). An order placed outside them is refused — the seller's window is the
	// authority, not the UI that greyed the cards out.
	OpenTime  string
	CloseTime string
	// Manual open/close + rush window (0199). A manually closed shop refuses every order even
	// inside its window; a running temporary hours override (0213) keeps it orderable outside it.
	ManualClosed      bool
	PausedUntil       *time.Time
	OpenOverrideUntil *time.Time
	// Kitchen Rush Mode (0213) is FOOD-only: the window plus the prep buffer it adds to new orders.
	// Both are absent on every other vertical, and the window is clamped to the day's shutter.
	RushUntil          *time.Time
	RushPrepBufferMins int
	// App is the shop's vertical, which decides whether a rush buffer may apply at all; DeliveryTime
	// is its published prep estimate ("30 min"), the base of the order's prep promise.
	App          string
	DeliveryTime string
	// Publication state (0201). `is_live` is the seller's own listing switch and the approval is the
	// Super Admin's verdict; either one off means the shop is not orderable, so checkout refuses it
	// exactly like a manual pause. Unlisting a shop is the same red line as pausing it.
	IsLive         bool
	ApprovalStatus string
}

// ItemSlots returns the per-item IST selling windows (0195) keyed by "venueID/productID" for menu
// dishes and by productID for catalog products. An item absent from the map inherits its store
// window. The item's own windows are the authority, so checkout refuses an out-of-window item even
// when its store is open.
func (r *Repo) ItemSlots(ctx context.Context, productIDs, venueIDs []string) (map[string][]storehours.TimeSlot, error) {
	out := map[string][]storehours.TimeSlot{}
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	if len(productIDs) == 0 {
		return out, nil
	}
	rows, err := r.pool.Query(ctx,
		`select id, availability_slots from catalog.products where id = any($1)`, productIDs)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id string
		var raw []byte
		if err := rows.Scan(&id, &raw); err != nil {
			rows.Close()
			return nil, err
		}
		var slots []storehours.TimeSlot
		if len(raw) > 0 {
			_ = json.Unmarshal(raw, &slots)
		}
		if len(slots) > 0 {
			out[id] = slots
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	dishRows, err := r.pool.Query(ctx,
		`select venue_id, dish_id, availability_slots
		   from directory.menus
		  where dish_id = any($1) and ($2::text[] is null or venue_id = any($2))`,
		productIDs, venueIDs)
	if err != nil {
		return nil, err
	}
	defer dishRows.Close()
	for dishRows.Next() {
		var venueID, dishID string
		var raw []byte
		if err := dishRows.Scan(&venueID, &dishID, &raw); err != nil {
			return nil, err
		}
		var slots []storehours.TimeSlot
		if len(raw) > 0 {
			_ = json.Unmarshal(raw, &slots)
		}
		if len(slots) > 0 {
			out[venueID+"/"+dishID] = slots
		}
	}
	return out, dishRows.Err()
}

// ItemTimingOnly returns each item's strict timing-only flag (0224/0226), keyed like ItemSlots:
// "venueID/productID" for menu dishes and productID for catalog products. A true item is sold
// strictly inside its own slots regardless of the store's open–close window.
func (r *Repo) ItemTimingOnly(ctx context.Context, productIDs, venueIDs []string) (map[string]bool, error) {
	out := map[string]bool{}
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	if len(productIDs) == 0 {
		return out, nil
	}
	rows, err := r.pool.Query(ctx,
		`select id, coalesce(timing_only_mode, false) from catalog.products where id = any($1)`, productIDs)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id string
		var timed bool
		if err := rows.Scan(&id, &timed); err != nil {
			rows.Close()
			return nil, err
		}
		if timed {
			out[id] = true
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	dishRows, err := r.pool.Query(ctx,
		`select venue_id, dish_id, coalesce(timing_only_mode, false)
		   from directory.menus
		  where dish_id = any($1) and ($2::text[] is null or venue_id = any($2))`,
		productIDs, venueIDs)
	if err != nil {
		return nil, err
	}
	defer dishRows.Close()
	for dishRows.Next() {
		var venueID, dishID string
		var timed bool
		if err := dishRows.Scan(&venueID, &dishID, &timed); err != nil {
			return nil, err
		}
		if timed {
			out[venueID+"/"+dishID] = true
		}
	}
	return out, dishRows.Err()
}
// the three columns that decide whether the shop may take an order at all: its published flag, its
// approval verdict and the seller's manual pause. A store with no owning seller is not returned (it
// cannot be paid out).
func (r *Repo) StoreFeeProfiles(ctx context.Context, storeIDs []string) (map[string]StoreFeeProfile, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	out := map[string]StoreFeeProfile{}
	if len(storeIDs) == 0 {
		return out, nil
	}
	rows, err := r.pool.Query(ctx, `
		select id, seller_id, platform_fee_pct,
		       coalesce(open_time,'09:00'), coalesce(close_time,'21:00'),
		       manual_closed, rush_until,
		       coalesce(is_live, false), coalesce(approval_status::text, ''),
		       app::text, coalesce(delivery_time,''), paused_until, open_override_until,
		       coalesce(rush_prep_buffer_mins, 0)
		  from directory.stores
		 where id = any($1) and seller_id is not null and seller_id <> ''`, storeIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var p StoreFeeProfile
		if err := rows.Scan(&p.StoreID, &p.SellerID, &p.PlatformFeePct, &p.OpenTime, &p.CloseTime,
			&p.ManualClosed, &p.RushUntil, &p.IsLive, &p.ApprovalStatus,
			&p.App, &p.DeliveryTime, &p.PausedUntil, &p.OpenOverrideUntil, &p.RushPrepBufferMins); err != nil {
			return nil, err
		}
		out[p.StoreID] = p
	}
	return out, rows.Err()
}

// EstimatedPrepMins is the prep SLA this order promises at placement (0213): the shop's published
// prep estimate plus the Food shop's active Kitchen Rush buffer, frozen on the order so a later rush
// window never rewrites an order already in the kitchen. It never exceeds the column's 180-minute
// bound, and a shop without a delivery estimate is never invented as a promise.
func EstimatedPrepMins(p StoreFeeProfile, now time.Time) int {
	mins := parsePrepMinutes(p.DeliveryTime)
	mins += storehours.PrepBufferMins(p.App, p.RushPrepBufferMins, p.RushUntil,
		p.OpenTime, p.CloseTime, p.OpenOverrideUntil, now)
	if mins < 0 {
		return 0
	}
	if mins > maxEstimatedPrepMins {
		return maxEstimatedPrepMins
	}
	return mins
}

// maxEstimatedPrepMins mirrors the 0213 column bound on checkout.orders.estimated_prep_mins.
const maxEstimatedPrepMins = 180

// parsePrepMinutes reads the leading minute count of a shop's published prep text ("30 min",
// "25-30 mins", "40") and returns 0 when the text carries none, so a data gap never invents one.
func parsePrepMinutes(text string) int {
	best := 0
	digits := ""
	for _, r := range text {
		switch {
		case r >= '0' && r <= '9':
			digits += string(r)
			continue
		case digits != "":
			if n := atoiSafe(digits); n > best {
				best = n
			}
			digits = ""
		}
	}
	if digits != "" {
		if n := atoiSafe(digits); n > best {
			best = n
		}
	}
	return best
}

// atoiSafe parses a short digit run, saturating rather than overflowing on a nonsense string.
func atoiSafe(digits string) int {
	if len(digits) > 3 {
		digits = digits[:3]
	}
	n := 0
	for _, r := range digits {
		n = n*10 + int(r-'0')
	}
	return n
}

// SellerTaxProfiles returns commission/GST identity for the given sellers.
func (r *Repo) SellerTaxProfiles(ctx context.Context, sellerIDs []string) (map[string]SellerTaxProfile, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	out := map[string]SellerTaxProfile{}
	if len(sellerIDs) == 0 {
		return out, nil
	}
	rows, err := r.pool.Query(ctx, `
		select s.seller_id,
		       coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id
		                  order by st.created_at limit 1), s.owner_name, ''),
		       coalesce(s.gstin,'')
		  from sellers.sellers s where s.seller_id = any($1)`, sellerIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var p SellerTaxProfile
		if err := rows.Scan(&p.SellerID, &p.ShopName, &p.GSTIN); err != nil {
			return nil, err
		}
		out[p.SellerID] = p
	}
	return out, rows.Err()
}

// InsertInvoice writes the immutable tax invoice for an order (idempotent on order_id).
func (r *Repo) InsertInvoice(ctx context.Context, inv taxmath.Invoice) error {
	if r.pool == nil {
		return fmt.Errorf("checkout: database not configured")
	}
	_, err := r.pool.Exec(ctx, `
		insert into tax.tax_invoices
		  (invoice_id, invoice_number, order_id, order_number, customer_id, seller_id, seller_name,
		   seller_gstin, tax_rate_pct, taxable_value_paisa, product_tax_paisa, platform_fee_paisa,
		   platform_gst_paisa, delivery_fee_paisa, tcs_paisa, tds_paisa, coupon_discount_paisa,
		   total_paisa, seller_net_paisa, pdf_key, split_id, seller_legal_name, seller_fssai,
		   seller_drug_license, pharmacist_name, pharmacist_reg_no, hsn_breakdown)
		values ($1,$2,$3,$4,$5,nullif($6,''),$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,nullif($20,''),nullif($21,''),$22,$23,$24,$25,$26,$27::jsonb)
		on conflict do nothing`,
		inv.InvoiceID, inv.InvoiceNumber, inv.OrderID, inv.OrderNumber, inv.CustomerID,
		inv.SellerID, inv.SellerName, inv.SellerGSTIN, inv.TaxRatePct, inv.TaxableValuePaisa,
		inv.ProductTaxPaisa, inv.PlatformFeePaisa, inv.PlatformGSTPaisa, inv.DeliveryFeePaisa,
		inv.TCSPaisa, inv.TDSPaisa, inv.CouponDiscountPaisa, inv.TotalPaisa, inv.SellerNetPaisa,
		inv.PDFKey, inv.SplitID, inv.SellerLegalName, inv.SellerFSSAI, inv.SellerDrugLicense,
		inv.PharmacistName, inv.PharmacistRegNo, hsnBreakdownJSON(inv.HSNBreakdown))
	return err
}

func hsnBreakdownJSON(rows []taxmath.HSNSummary) string {
	if rows == nil {
		rows = []taxmath.HSNSummary{}
	}
	b, err := json.Marshal(rows)
	if err != nil {
		return "[]"
	}
	return string(b)
}

// InvoiceForUser returns the invoice for one of the caller's own orders.
func (r *Repo) InvoiceForUser(ctx context.Context, orderID, userID string) (taxmath.Invoice, bool, error) {
	if r.pool == nil {
		return taxmath.Invoice{}, false, fmt.Errorf("checkout: database not configured")
	}
	inv, err := scanInvoice(r.pool.QueryRow(ctx, `
		select `+invoiceSelectCols+`
		  from tax.tax_invoices where order_id = $1 and customer_id = $2
		 order by split_id nulls first, invoice_id limit 1`, orderID, userID))
	if err != nil {
		if err == pgx.ErrNoRows {
			return taxmath.Invoice{}, false, nil
		}
		return taxmath.Invoice{}, false, err
	}
	return inv, true, nil
}

// WithTx runs fn inside one DB transaction, committing when it returns nil and rolling back
// otherwise. Used by CreateOrder so the stock decrements and the order insert (plus idempotency
// key, invoice and payment) commit or roll back together — a failed insert never leaves stock
// drained without an order.
func (r *Repo) WithTx(ctx context.Context, fn func(tx pgx.Tx) error) error {
	if r.pool == nil {
		return fmt.Errorf("checkout: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// InsertOrder writes an order, its line items, an optional payment row, and (when idempotencyKey is
// set) the replay record in one transaction, so a retry can never observe an order without its
// idempotency key. The optional payment is passed as a variadic to keep existing callers source-stable.
func (r *Repo) InsertOrder(ctx context.Context, o Order, lines []OrderLineItem, idempotencyKey string, invoices []taxmath.Invoice, splits []OrderSplit, payments ...Payment) error {
	if r.pool == nil {
		return fmt.Errorf("checkout: database not configured")
	}
	return r.WithTx(ctx, func(tx pgx.Tx) error {
		return r.InsertOrderTx(ctx, tx, o, lines, idempotencyKey, invoices, splits, payments...)
	})
}

// InsertOrderTx writes the order + lines + invoice + payment + idempotency record on a caller-owned
// transaction (no commit — the caller controls the boundary, e.g. to include stock decrements).
func (r *Repo) InsertOrderTx(ctx context.Context, tx pgx.Tx, o Order, lines []OrderLineItem, idempotencyKey string, invoices []taxmath.Invoice, splits []OrderSplit, payments ...Payment) error {
	var fulfillment any
	if o.Fulfillment == "PICKUP" || o.Fulfillment == "DELIVERY" {
		fulfillment = o.Fulfillment
	}
	if _, err := tx.Exec(ctx, `
		insert into checkout.orders
		  (order_id, order_number, user_id, address_id, placed_at, status, fulfillment, total_paisa, vendor_store_ids, pickup, pickups,
		   delivery_latitude, delivery_longitude, invoice_id, taxable_value_paisa, product_tax_paisa,
		   platform_fee_paisa, platform_gst_paisa, delivery_fee_paisa, tcs_paisa, tds_paisa, total_charged_paisa,
		   delivery_zone_id, delivery_distance_km, delivery_surge_paisa, delivery_surge_reason, delivery_billing_basis,
		   payment_status, estimated_prep_mins, tip_paisa, payment_mode, coupon_code,
		   quoted_distance_km, route_provider, quote_hash, pharmacist_name, pharmacist_reg_no)
		values ($1,$2,$3,$4, now(), $5::order_status, $6::fulfillment_mode, $7, $8, $9::jsonb, $10::jsonb, $11, $12,
		        nullif($13,''), $14, $15, $16, $17, $18, $19, $20, $21,
		        nullif($22,''), $23, $24, $25, $26::jsonb, coalesce(nullif($27,''),'PAID'), $28, $29,
		        coalesce(nullif($30,''),'UPI'), coalesce(nullif($31,''),''),
		        coalesce(($32::float8)::numeric,0), coalesce(nullif($33,''),'h3_fallback'), coalesce(nullif($34,''),''),
		        $35, $36)`,
		o.ID, o.OrderNumber, o.UserID, nullIfEmpty(o.AddressID), o.Status, fulfillment, totalPaisa(lines), o.VendorStoreIDs,
		nullIfEmptyJSON(o.Pickup), nullIfEmptyJSON(o.Pickups), o.DeliveryLatitude, o.DeliveryLongitude,
		o.InvoiceID, o.TaxableValuePaisa, o.ProductTaxPaisa, o.PlatformFeePaisa, o.PlatformGSTPaisa,
		o.DeliveryFeePaisa, o.TCSPaisa, o.TDSPaisa, o.TotalChargedPaisa,
		o.DeliveryZoneID, o.DeliveryDistanceKm, o.DeliverySurgePaisa, o.DeliverySurgeReason,
		nullIfEmptyJSON(o.DeliveryBillingBasis), o.PaymentStatus, o.EstimatedPrepMins, o.TipPaisa, o.PaymentMode,
		o.CouponCode, o.QuotedDistanceKm, o.RouteProvider, o.QuoteHash,
		o.PharmacistName, o.PharmacistRegNo); err != nil {
		return err
	}
	// Coupon usage cap + per-user limit (0225). The conditional UPDATE is the atomic guard: exactly
	// one order wins the last remaining use. The redemption row records who spent it.
	if o.CouponCode != "" && o.CouponDiscountPaisa > 0 {
		var couponID string
		err := tx.QueryRow(ctx, `
			update promo.coupons
			   set current_uses = current_uses + 1
			 where code = $1
			   and (max_total_uses is null or current_uses < max_total_uses)
			   and (per_user_limit <= 0 or
			        (select count(*) from promo.coupon_redemptions r
			          where r.coupon_id = promo.coupons.coupon_id and r.user_id = $2) < per_user_limit)
			returning coupon_id`, o.CouponCode, o.UserID).Scan(&couponID)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrInvalidCoupon
			}
			return err
		}
		if _, err := tx.Exec(ctx, `
			insert into promo.coupon_redemptions (coupon_id, user_id, order_id, discount_paisa)
			values ($1, $2, $3, $4) on conflict (coupon_id, order_id) do nothing`,
			couponID, o.UserID, o.ID, o.CouponDiscountPaisa); err != nil {
			return err
		}
	}
	// Splits (migration 0221): one seller-visible sub-order per vendor store. Every order gets at
	// least one split, so a seller never has to fall back to vendor_store_ids[1]. A store with no
	// seller row cannot own a seller sub-order (seller_id is not null), so its lines keep a null
	// split_id rather than failing the whole order.
	splits = resolveSplitSellers(ctx, tx, splits)
	splitByStore := map[string]string{}
	for _, sp := range splits {
		splitByStore[sp.StoreID] = sp.SplitID
	}
	for _, sp := range splits {
		status := sp.Status
		if status == "" {
			status = "PLACED"
		}
		if _, err := tx.Exec(ctx, `
			insert into checkout.order_splits
			  (split_id, order_id, store_id, seller_id, subtotal_paisa, product_tax_paisa,
			   platform_fee_paisa, platform_gst_paisa, seller_payout_paisa, pickup_otp, status)
			values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
			on conflict (order_id, store_id) do nothing`,
			sp.SplitID, o.ID, sp.StoreID, sp.SellerID, sp.SubtotalPaisa, sp.ProductTaxPaisa,
			sp.PlatformFeePaisa, sp.PlatformGSTPaisa, sp.SellerPayoutPaisa, sp.PickupOTP, status); err != nil {
			return err
		}
	}
	for _, li := range lines {
		if _, err := tx.Exec(ctx, `
			insert into checkout.order_items (line_id, order_id, product_id, name, variant, qty, unit_price_paisa, store_id, split_id)
			values ($1,$2,$3,$4,$5,$6,$7,coalesce(nullif($8,''),null),nullif($9,''))`,
			li.LineID, o.ID, nullIfEmpty(li.ProductID), li.Name, nullIfEmpty(li.Variant), li.Qty, li.UnitPrice*100, li.StoreID,
			splitByStore[li.StoreID]); err != nil {
			return err
		}
		for _, a := range li.Addons {
			if _, err := tx.Exec(ctx, `
				insert into checkout.order_item_addons
				  (order_item_addon_id, order_id, line_id, addon_id, addon_name, addon_price_paisa, qty)
				values ($1,$2,$3,nullif($4,''),$5,$6,$7)`,
				newOrderAddonID(), o.ID, li.LineID, a.AddonID, a.Name, a.UnitPrice*100, a.Qty); err != nil {
				return err
			}
		}
	}
	// tax.tax_invoices carries a unique (order_id) constraint (0051), so an N-store order keeps its
	// single order-level invoice. When the order has exactly one split the invoice is linked to it;
	// per-store invoices need a migration that drops that constraint and is out of scope here.
	invoiceSplitID := ""
	if len(splits) == 1 {
		invoiceSplitID = splits[0].SplitID
	}
	for _, inv := range invoices {
		splitArg := inv.SplitID
		if splitArg == "" {
			splitArg = invoiceSplitID
		}
		if _, err := tx.Exec(ctx, `
			insert into tax.tax_invoices
			  (invoice_id, invoice_number, order_id, order_number, customer_id, seller_id, seller_name,
			   seller_gstin, tax_rate_pct, taxable_value_paisa, product_tax_paisa, platform_fee_paisa,
			   platform_gst_paisa, delivery_fee_paisa, tcs_paisa, tds_paisa, coupon_discount_paisa,
			   total_paisa, seller_net_paisa, pdf_key, split_id, seller_legal_name, seller_fssai,
			   seller_drug_license, pharmacist_name, pharmacist_reg_no, hsn_breakdown)
			values ($1,$2,$3,$4,$5,nullif($6,''),$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,nullif($20,''),nullif($21,''),$22,$23,$24,$25,$26,$27::jsonb)
			on conflict do nothing`,
			inv.InvoiceID, inv.InvoiceNumber, inv.OrderID, inv.OrderNumber, inv.CustomerID,
			inv.SellerID, inv.SellerName, inv.SellerGSTIN, inv.TaxRatePct, inv.TaxableValuePaisa,
			inv.ProductTaxPaisa, inv.PlatformFeePaisa, inv.PlatformGSTPaisa, inv.DeliveryFeePaisa,
			inv.TCSPaisa, inv.TDSPaisa, inv.CouponDiscountPaisa, inv.TotalPaisa, inv.SellerNetPaisa,
			inv.PDFKey, splitArg,
			inv.SellerLegalName, inv.SellerFSSAI, inv.SellerDrugLicense,
			inv.PharmacistName, inv.PharmacistRegNo, hsnBreakdownJSON(inv.HSNBreakdown)); err != nil {
			return err
		}
	}
	if len(payments) > 0 {
		p := payments[0]
		if _, err := tx.Exec(ctx, `
			insert into checkout.payments (id, order_id, user_id, method, amount_paisa, coins_redeemed, status)
			values ($1,$2,$3,$4,$5,$6,$7)`,
			p.ID, o.ID, o.UserID, p.Method, p.ledgerPaisa(), p.CoinsRedeemed, p.Status); err != nil {
			return err
		}
	}
	if idempotencyKey != "" {
		// The idempotency key row is the commit-time authority: with no row returned, a concurrent
		// order already claimed the (user_id, key) pair — ON CONFLICT DO NOTHING waits out the
		// other transaction, so this one aborts before committing a second order even when the
		// checkout cache lock is unavailable.
		var claimed string
		if err := tx.QueryRow(ctx, `
			insert into checkout.idempotency_keys (user_id, key, order_id)
			values ($1, $2, $3)
			on conflict (user_id, key) do nothing
			returning order_id`,
			o.UserID, idempotencyKey, o.ID).Scan(&claimed); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrIdempotencyConflict
			}
			return err
		}
	}
	return nil
}

func totalPaisa(lines []OrderLineItem) int64 {
	var total int64
	for _, li := range lines {
		total += li.Qty * li.UnitPrice * 100
		for _, a := range li.Addons {
			total += a.Qty * a.UnitPrice * 100
		}
	}
	return total
}

func newOrderAddonID() string {
	b := make([]byte, 6)
	_, _ = crand.Read(b)
	return "OA-" + hex.EncodeToString(b)
}

// newSplitID generates the primary key of a checkout.order_splits row (migration 0221).
func newSplitID() string {
	b := make([]byte, 6)
	_, _ = crand.Read(b)
	return "SP-" + hex.EncodeToString(b)
}

// newPickupOTP generates a 6-digit seller pickup OTP (crypto/rand, so never a clock-derived value).
func newPickupOTP() string {
	// checkout.order_splits.pickup_otp requires exactly four digits (0221).
	n, err := crand.Int(crand.Reader, big.NewInt(9000))
	if err != nil {
		// A crypto failure must not yield a guessable OTP: fail the order instead.
		return ""
	}
	return fmt.Sprintf("%04d", n.Int64()+1000)
}

// resolveSplitSellers fills each split's seller from directory.stores when the fee profile did not
// carry one, and drops splits whose store has no seller at all: checkout.order_splits.seller_id is
// not null, and a store with no seller has nothing to show in a seller queue.
func resolveSplitSellers(ctx context.Context, tx pgx.Tx, splits []OrderSplit) []OrderSplit {
	missing := make([]string, 0, len(splits))
	for _, sp := range splits {
		if sp.SellerID == "" {
			missing = append(missing, sp.StoreID)
		}
	}
	sellers := map[string]string{}
	if len(missing) > 0 {
		rows, err := tx.Query(ctx, `select id, coalesce(seller_id, '') from directory.stores where id = any($1)`, missing)
		if err == nil {
			for rows.Next() {
				var storeID, sellerID string
				if rows.Scan(&storeID, &sellerID) == nil && sellerID != "" {
					sellers[storeID] = sellerID
				}
			}
			rows.Close()
		}
	}
	out := make([]OrderSplit, 0, len(splits))
	for _, sp := range splits {
		if sp.SellerID == "" {
			sp.SellerID = sellers[sp.StoreID]
		}
		if sp.SellerID == "" {
			continue
		}
		out = append(out, sp)
	}
	return out
}

// OrderByRxForUser returns the checkout order materialised for a prescription (rx_id), scoped to its
// owner. ok=false when the quote has not been accepted yet.
func (r *Repo) OrderByRxForUser(ctx context.Context, rxID, userID string) (Order, bool, error) {
	if r.pool == nil {
		return Order{}, false, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx, orderHeaderSelect+` where rx_id = $1 and user_id = $2`, rxID, userID)
	if err != nil {
		return Order{}, false, err
	}
	defer rows.Close()
	orders, err := scanOrderHeaders(rows)
	if err != nil {
		return Order{}, false, err
	}
	if len(orders) == 0 {
		return Order{}, false, nil
	}
	withItems, err := r.attachOrderItems(ctx, orders)
	if err != nil {
		return Order{}, false, err
	}
	return withItems[0], true, nil
}

// InsertRxOrder materialises an accepted prescription quote as a real checkout order (0086):
// order_id = the Rx id, rx_id set. No invoice or payment row is written — the seller quote is the
// price and the customer payment rail (POST /orders/{id}/payments or the Razorpay flow) writes the
// ledger afterwards. The partial unique index on rx_id makes it idempotent: a concurrent duplicate
// insert fails and the caller re-reads the winner.
func (r *Repo) InsertRxOrder(ctx context.Context, o Order, lines []OrderLineItem) error {
	return r.WithTx(ctx, func(tx pgx.Tx) error {
		return r.insertRxOrderTx(ctx, tx, o, lines)
	})
}

// insertRxOrderTx writes the Rx order + its lines inside the caller's transaction so stock
// reservations commit atomically with the order.
func (r *Repo) insertRxOrderTx(ctx context.Context, tx pgx.Tx, o Order, lines []OrderLineItem) error {
	var fulfillment any
	if o.Fulfillment == "PICKUP" || o.Fulfillment == "DELIVERY" {
		fulfillment = o.Fulfillment
	}
	if _, err := tx.Exec(ctx, `
		insert into checkout.orders
		  (order_id, order_number, user_id, address_id, placed_at, status, fulfillment, total_paisa,
		   vendor_store_ids, total_charged_paisa, payment_status, rx_id,
		   pharmacist_name, pharmacist_reg_no)
		values ($1,$2,$3,$4, now(), $5::order_status, $6::fulfillment_mode, $7, $8, $9,
		        coalesce(nullif($10,''),'PENDING_PAYMENT'), $11, coalesce($12,''), coalesce($13,''))`,
		o.ID, o.OrderNumber, o.UserID, nullIfEmpty(o.AddressID), o.Status, fulfillment,
		totalPaisa(lines), o.VendorStoreIDs, o.TotalChargedPaisa, o.PaymentStatus, o.RxID,
		o.PharmacistName, o.PharmacistRegNo); err != nil {
		return err
	}
	for _, li := range lines {
		if _, err := tx.Exec(ctx, `
			insert into checkout.order_items (line_id, order_id, product_id, name, variant, qty, unit_price_paisa, store_id)
			values ($1,$2,$3,$4,$5,$6,$7,coalesce(nullif($8,''),null))`,
			li.LineID, o.ID, nullIfEmpty(li.ProductID), li.Name, nullIfEmpty(li.Variant), li.Qty, li.UnitPrice*100, li.StoreID); err != nil {
			return err
		}
	}
	return nil
}

func nullIfEmpty(v string) any {
	if v == "" {
		return nil
	}
	return v
}

func nullIfEmptyJSON(v json.RawMessage) any {
	if len(v) == 0 {
		return nil
	}
	return string(v)
}

// OrderTotalForUser returns an order's stored total (paisa) when it belongs to userID.
func (r *Repo) OrderTotalForUser(ctx context.Context, orderID, userID string) (int64, bool, error) {
	if r.pool == nil {
		return 0, false, fmt.Errorf("checkout: database not configured")
	}
	var total int64
	err := r.pool.QueryRow(ctx, `
		select coalesce(nullif(total_charged_paisa,0), total_paisa)
		  from checkout.orders where order_id = $1 and user_id = $2`, orderID, userID).Scan(&total)
	if err != nil {
		if err == pgx.ErrNoRows {
			return 0, false, nil
		}
		return 0, false, err
	}
	return total, true, nil
}

// OrderAppForUser returns the order's app_brand (” when unknown) if it belongs to the caller.
func (r *Repo) OrderAppForUser(ctx context.Context, orderID, userID string) (string, bool, error) {
	if r.pool == nil {
		return "", false, fmt.Errorf("checkout: database not configured")
	}
	var app string
	err := r.pool.QueryRow(ctx, `
		select coalesce(app::text, '') from checkout.orders where order_id = $1 and user_id = $2`,
		orderID, userID).Scan(&app)
	if err != nil {
		if err == pgx.ErrNoRows {
			return "", false, nil
		}
		return "", false, err
	}
	return app, true, nil
}

// PaidPaymentForOrder returns the owned order's existing PAID ledger row FOR THIS METHOD, if any.
// payOrder uses it to stay idempotent: a retry (double-tap, re-sent request) must return the
// receipt that already exists instead of inserting a second PAID row.
//
// It is keyed by (order, method) on purpose: PlaceOrder records a PAID row for a UPI order at
// placement (only the order-level gate reads PENDING_PAYMENT, and the webhook reconciles the row),
// so a switch-to-COD afterwards legitimately writes a SECOND PAID row with method COD. Keying on
// the order alone would swallow that payment and report the UPI row instead.
func (r *Repo) PaidPaymentForOrder(ctx context.Context, orderID, userID, method string) (Payment, bool, error) {
	if r.pool == nil {
		return Payment{}, false, fmt.Errorf("checkout: database not configured")
	}
	var (
		p         Payment
		createdAt time.Time
	)
	err := r.pool.QueryRow(ctx, `
		select p.id, p.order_id, p.user_id, p.method, p.amount_paisa, p.coins_redeemed, p.status,
		       p.created_at, coalesce(p.razorpay_order_id, ''), coalesce(p.razorpay_payment_id, '')
		  from checkout.payments p
		  join checkout.orders o on o.order_id = p.order_id
		 where p.order_id = $1 and o.user_id = $2 and p.status = 'PAID' and p.method = $3
		 order by p.created_at asc limit 1`, orderID, userID, method).
		Scan(&p.ID, &p.OrderID, &p.UserID, &p.Method, &p.AmountPaisa, &p.CoinsRedeemed, &p.Status,
			&createdAt, &p.RazorpayOrderID, &p.RazorpayPaymentID)
	if err != nil {
		if err == pgx.ErrNoRows {
			return Payment{}, false, nil
		}
		return Payment{}, false, err
	}
	p.Amount = p.AmountPaisa / 100
	p.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	return p, true, nil
}

// InsertPaymentPaid records a payment row and clears the order-level payment gate in ONE
// transaction. The ledger (checkout.payments) is the truth for money and the gate
// (checkout.orders.payment_status) is what the seller packing gate and autoDispatch read, so a
// paid receipt must never be persisted next to an order that still reads PENDING_PAYMENT — the
// two were separate statements before, and a failure of the second left the order stuck
// (DEF-005 in docs/qa/DEFECT_REGISTER.md).
func (r *Repo) InsertPaymentPaid(ctx context.Context, p Payment) error {
	if r.pool == nil {
		return fmt.Errorf("checkout: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `
		insert into checkout.payments (id, order_id, user_id, method, amount_paisa, coins_redeemed, status)
		values ($1,$2,$3,$4,$5,$6,$7)`,
		p.ID, p.OrderID, p.UserID, p.Method, p.ledgerPaisa(), p.CoinsRedeemed, p.Status); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		update checkout.orders set payment_status = 'PAID' where order_id = $1`, p.OrderID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// InsertPayment records a payment for an order the caller owns (server derives the order link).
func (r *Repo) InsertPayment(ctx context.Context, p Payment) error {
	if r.pool == nil {
		return fmt.Errorf("checkout: database not configured")
	}
	_, err := r.pool.Exec(ctx, `
		insert into checkout.payments (id, order_id, user_id, method, amount_paisa, coins_redeemed, status)
		values ($1,$2,$3,$4,$5,$6,$7)`,
		p.ID, p.OrderID, p.UserID, p.Method, p.ledgerPaisa(), p.CoinsRedeemed, p.Status)
	return err
}

// PaymentsByUser returns the caller's payment rows, newest first.
func (r *Repo) PaymentsByUser(ctx context.Context, userID string) ([]Payment, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select id, order_id, user_id, method, amount_paisa, coins_redeemed, status, created_at
		  from checkout.payments where user_id = $1 order by created_at desc`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Payment{}
	for rows.Next() {
		var (
			p         Payment
			createdAt time.Time
		)
		if err := rows.Scan(&p.ID, &p.OrderID, &p.UserID, &p.Method, &p.Amount, &p.CoinsRedeemed, &p.Status, &createdAt); err != nil {
			return nil, err
		}
		p.Amount = p.Amount / 100
		p.CreatedAt = createdAt.UTC().Format(time.RFC3339)
		out = append(out, p)
	}
	return out, rows.Err()
}

// PaymentStatus is the client-facing payment state for one order (GET /orders/{id}/payment-status).
type PaymentStatus struct {
	Status            string `json:"status"`
	AmountPaisa       int64  `json:"amountPaisa"`
	RazorpayOrderID   string `json:"razorpayOrderId,omitempty"`
	RazorpayPaymentID string `json:"razorpayPaymentId,omitempty"`
}

// OrderPaymentContext returns an owned order's charged total (paisa) and the coins redeemed on its
// most recent payment row, so the customer payment amount is derived server-side (never client-set).
func (r *Repo) OrderPaymentContext(ctx context.Context, orderID, userID string) (totalPaisa, coins int64, ok bool, err error) {
	if r.pool == nil {
		return 0, 0, false, fmt.Errorf("checkout: database not configured")
	}
	err = r.pool.QueryRow(ctx, `
		select coalesce(nullif(o.total_charged_paisa, 0), o.total_paisa),
		       coalesce((select p.coins_redeemed from checkout.payments p
		                  where p.order_id = o.order_id order by p.created_at desc limit 1), 0)
		  from checkout.orders o
		 where o.order_id = $1 and o.user_id = $2`, orderID, userID).Scan(&totalPaisa, &coins)
	if err != nil {
		if err == pgx.ErrNoRows {
			return 0, 0, false, nil
		}
		return 0, 0, false, err
	}
	return totalPaisa, coins, true, nil
}

// AttachRazorpayOrder binds the order's customer payment row to a Razorpay order and moves it to
// PENDING (awaiting the webhook). It reuses the placeholder row written with the order when one
// exists; otherwise it inserts a fresh row. Idempotent per (order, razorpay order) pair.
func (r *Repo) AttachRazorpayOrder(ctx context.Context, orderID, userID, method string, amountPaisa, coins int64, rzpOrderID string) error {
	if r.pool == nil {
		return fmt.Errorf("checkout: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		update checkout.payments
		   set razorpay_order_id = $2, status = 'PENDING', method = $3, amount_paisa = $4, coins_redeemed = $5
		 where id = (
		   select id from checkout.payments
		    where order_id = $1 and method <> 'COINS'
		    order by created_at desc limit 1
		 )`, orderID, rzpOrderID, method, amountPaisa, coins)
	if err != nil {
		return err
	}
	if tag.RowsAffected() > 0 {
		_ = r.SetOrderPaymentStatus(ctx, orderID, "PENDING_PAYMENT")
		return nil
	}
	_, err = r.pool.Exec(ctx, `
		insert into checkout.payments (id, order_id, user_id, method, amount_paisa, coins_redeemed, status, razorpay_order_id)
		values ($1, $2, $3, $4, $5, $6, 'PENDING', $7)`,
		newPaymentID(), orderID, userID, method, amountPaisa, coins, rzpOrderID)
	return err
}

// SetOrderPaymentStatus writes the order-level payment gate (0077). Best-effort and idempotent;
// the payment ledger (checkout.payments) remains authoritative for money state.
func (r *Repo) SetOrderPaymentStatus(ctx context.Context, orderID, status string) error {
	if r.pool == nil {
		return fmt.Errorf("checkout: database not configured")
	}
	_, err := r.pool.Exec(ctx, `
		update checkout.orders set payment_status = $2 where order_id = $1`, orderID, status)
	return err
}

// PaymentStatusForOrder returns the latest payment row's status for an owned order.
func (r *Repo) PaymentStatusForOrder(ctx context.Context, orderID, userID string) (PaymentStatus, bool, error) {
	if r.pool == nil {
		return PaymentStatus{}, false, fmt.Errorf("checkout: database not configured")
	}
	var s PaymentStatus
	err := r.pool.QueryRow(ctx, `
		select p.status, p.amount_paisa, coalesce(p.razorpay_order_id, ''), coalesce(p.razorpay_payment_id, '')
		  from checkout.payments p
		  join checkout.orders o on o.order_id = p.order_id
		 where p.order_id = $1 and o.user_id = $2
		 order by p.created_at desc limit 1`, orderID, userID).
		Scan(&s.Status, &s.AmountPaisa, &s.RazorpayOrderID, &s.RazorpayPaymentID)
	if err != nil {
		if err == pgx.ErrNoRows {
			return PaymentStatus{}, false, nil
		}
		return PaymentStatus{}, false, err
	}
	return s, true, nil
}

// SetPaymentStatusByRazorpayOrder flips the ledger row matched by razorpay order id (webhook),
// keeps the order-level payment gate (0077) in sync, and returns the owning user id so the caller
// can purge the orders cache. Idempotent.
func (r *Repo) SetPaymentStatusByRazorpayOrder(ctx context.Context, rzpOrderID, status, rzpPaymentID string) (userID string, ok bool, err error) {
	if r.pool == nil {
		return "", false, fmt.Errorf("checkout: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return "", false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	err = tx.QueryRow(ctx, `
		update checkout.payments
		   set status = $2,
		       razorpay_payment_id = coalesce(nullif($3, ''), razorpay_payment_id)
		 where razorpay_order_id = $1
		 returning user_id`, rzpOrderID, status, rzpPaymentID).Scan(&userID)
	if err != nil {
		if err == pgx.ErrNoRows {
			return "", false, nil
		}
		return "", false, err
	}
	// Map the ledger status onto the order gate: PENDING_PAYMENT → PAID on capture, FAILED on a
	// failed/expired payment. The default (coalesce) leaves legacy rows untouched.
	if _, err := tx.Exec(ctx, `
		update checkout.orders o
		   set payment_status = case when $1 = 'PAID' then 'PAID'
		                             when $1 = 'FAILED' then 'FAILED'
		                             else o.payment_status end
		  where o.order_id = (select p.order_id from checkout.payments p
		                       where p.razorpay_order_id = $2
		                       order by p.created_at desc limit 1)
		    and o.payment_status = 'PENDING_PAYMENT'`, status, rzpOrderID); err != nil {
		return "", false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return "", false, err
	}
	return userID, true, nil
}

// OrderPaymentStatusByID returns the order-level UPI gate for any order (auto-dispatch path: an
// unpaid UPI order must never be pushed to a rider regardless of how it reached PACKED).
func (r *Repo) OrderPaymentStatusByID(ctx context.Context, orderID string) (string, bool, error) {
	if r.pool == nil {
		return "", false, fmt.Errorf("checkout: database not configured")
	}
	var ps string
	err := r.pool.QueryRow(ctx, `select coalesce(payment_status,'') from checkout.orders where order_id = $1`, orderID).Scan(&ps)
	if err != nil {
		if err == pgx.ErrNoRows {
			return "", false, nil
		}
		return "", false, err
	}
	return ps, true, nil
}

// OrderPaymentMethodByID returns the latest recorded payment method for an order (auto-dispatch
// uses it to decide whether the handover needs an OTP). found=false when no payment row exists.
func (r *Repo) OrderPaymentMethodByID(ctx context.Context, orderID string) (string, bool, error) {
	if r.pool == nil {
		return "", false, fmt.Errorf("checkout: database not configured")
	}
	var method string
	err := r.pool.QueryRow(ctx, `
		select coalesce(method,'') from checkout.payments
		 where order_id = $1 order by created_at desc limit 1`, orderID).Scan(&method)
	if err == pgx.ErrNoRows {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return method, true, nil
}

// OrderMetaByRazorpayOrderID resolves the checkout order a Razorpay order id belongs to (webhook
// auto-dispatch target), returning the order id, stored status and payment gate. found=false when
// the razorpay id is unknown. Idempotent.
func (r *Repo) OrderMetaByRazorpayOrderID(ctx context.Context, rzpOrderID string) (orderID, status, paymentStatus string, ok bool, err error) {
	if r.pool == nil {
		return "", "", "", false, fmt.Errorf("checkout: database not configured")
	}
	err = r.pool.QueryRow(ctx, `
		select o.order_id, o.status::text, coalesce(o.payment_status,'')
		  from checkout.orders o
		  join checkout.payments p on p.order_id = o.order_id
		 where p.razorpay_order_id = $1
		 order by p.created_at desc limit 1`, rzpOrderID).
		Scan(&orderID, &status, &paymentStatus)
	if err != nil {
		if err == pgx.ErrNoRows {
			return "", "", "", false, nil
		}
		return "", "", "", false, err
	}
	return orderID, status, paymentStatus, true, nil
}

// ProfileByUser returns accounts.profile.
func (r *Repo) ProfileByUser(ctx context.Context, userID string) (Profile, bool, error) {
	if r.pool == nil {
		return Profile{}, false, fmt.Errorf("checkout: database not configured")
	}
	var p Profile
	err := r.pool.QueryRow(ctx, `select id, account_id, name, email, phone from accounts.profile where id = $1`, userID).
		Scan(&p.ID, &p.AccountID, &p.Name, &p.Email, &p.Phone)
	if err != nil {
		if err != pgx.ErrNoRows {
			return Profile{}, false, err
		}
		// Legacy/first-login users may not have an accounts.profile row yet. Fall back to the
		// checkout.users identity (real, possibly empty contact fields) instead of returning 404 and
		// letting the app render the @data fixture as if it were the signed-in user.
		var name, email, phone string
		if err := r.pool.QueryRow(ctx, `select name, email, phone from checkout.users where user_id = $1`, userID).
			Scan(&name, &email, &phone); err != nil {
			if err == pgx.ErrNoRows {
				return Profile{}, false, nil
			}
			return Profile{}, false, err
		}
		return Profile{
			ID:        userID,
			AccountID: userID,
			Name:      name,
			Email:     email,
			Phone:     phone,
			HasName:   profileNameConfigured(name),
		}, true, nil
	}
	p.HasName = profileNameConfigured(p.Name)
	return p, true, nil
}

// MembershipByUser returns accounts.membership.
func (r *Repo) MembershipByUser(ctx context.Context, userID string) (Membership, bool, error) {
	if r.pool == nil {
		return Membership{}, false, fmt.Errorf("checkout: database not configured")
	}
	var m Membership
	err := r.pool.QueryRow(ctx, `select id, user_id, title, coalesce(saved_label,''), coalesce(saved_amount,0) from accounts.membership where user_id = $1`, userID).
		Scan(&m.ID, &m.UserID, &m.Title, &m.SavedLabel, &m.SavedAmount)
	if err != nil {
		if err == pgx.ErrNoRows {
			return Membership{}, false, nil
		}
		return Membership{}, false, err
	}
	m.SavedAmount = m.SavedAmount / 100
	return m, true, nil
}

// OrderStatusByUser returns accounts.order_status rows.
func (r *Repo) OrderStatusByUser(ctx context.Context, userID string) ([]OrderStatus, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx, `select id, user_id, key, label, count from accounts.order_status where user_id = $1 order by id`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []OrderStatus{}
	for rows.Next() {
		var s OrderStatus
		if err := rows.Scan(&s.ID, &s.UserID, &s.Key, &s.Label, &s.Count); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// NavByUser returns accounts.nav rows (per-user menu overrides).
func (r *Repo) NavByUser(ctx context.Context, userID string) ([]Nav, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx, `select user_id, key, rows from accounts.nav where user_id = $1`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Nav{}
	for rows.Next() {
		var n Nav
		if err := rows.Scan(&n.UserID, &n.Key, &n.Rows); err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

// NavDefaults returns the universal account-menu chrome from accounts.nav_defaults.
func (r *Repo) NavDefaults(ctx context.Context) ([]NavDefault, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx,
		`select key, title, sort_order, rows from accounts.nav_defaults order by sort_order, key`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []NavDefault{}
	for rows.Next() {
		var n NavDefault
		if err := rows.Scan(&n.Key, &n.Title, &n.SortOrder, &n.Rows); err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

// Address is one checkout.addresses row (delivery PII — auth-scoped only).
type Address struct {
	AddressID string `json:"addressId"`
	Label     string `json:"label,omitempty"`
	Name      string `json:"name,omitempty"`
	Phone     string `json:"phone,omitempty"`
	Address   string `json:"address"`
	IsDefault bool   `json:"isDefault"`
	// Latitude/Longitude are the exact delivery point (PII, paired). Null when the row was saved
	// before 0125 or was never pinned; the app then falls back to the text address.
	Latitude  *float64 `json:"latitude,omitempty"`
	Longitude *float64 `json:"longitude,omitempty"`
}

// Coordinates returns the row's stored point, or ok=false when it has none (or an invalid pair).
func (a Address) Coordinates() (lat, lng float64, ok bool) {
	if a.Latitude == nil || a.Longitude == nil {
		return 0, 0, false
	}
	if !validLatitude(*a.Latitude) || !validLongitude(*a.Longitude) {
		return 0, 0, false
	}
	return *a.Latitude, *a.Longitude, true
}

// AddressesByUser returns the caller's saved addresses (default first).
func (r *Repo) AddressesByUser(ctx context.Context, userID string) ([]Address, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select coalesce(address_id,''), coalesce(label,''), coalesce(name,''), coalesce(phone,''), address, is_default,
		       latitude, longitude
		  from checkout.addresses where user_id = $1 order by is_default desc, address_id`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Address{}
	for rows.Next() {
		var a Address
		if err := rows.Scan(&a.AddressID, &a.Label, &a.Name, &a.Phone, &a.Address, &a.IsDefault,
			&a.Latitude, &a.Longitude); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// UpsertAddress inserts or updates an address owned by userID. When the supplied id does not belong
// to the caller the write is refused (ok=false). Setting isDefault clears the caller's other defaults.
// Coordinates are optional but strictly both-or-neither and range-checked: a lone axis is rejected
// rather than silently stored, because the app treats a stored point as authoritative for delivery
// pricing and proximity matching.
func (r *Repo) UpsertAddress(ctx context.Context, userID string, a Address) (Address, bool, error) {
	if r.pool == nil {
		return Address{}, false, fmt.Errorf("checkout: database not configured")
	}
	if a.Address == "" || len(a.Address) > 512 {
		return Address{}, false, fmt.Errorf("checkout: invalid address")
	}
	if (a.Latitude == nil) != (a.Longitude == nil) {
		return Address{}, false, fmt.Errorf("checkout: address coordinates must be both or neither")
	}
	if a.Latitude != nil && (!validLatitude(*a.Latitude) || !validLongitude(*a.Longitude)) {
		return Address{}, false, fmt.Errorf("checkout: address coordinates out of range")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Address{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if a.AddressID == "" {
		a.AddressID = "addr-" + shortAddrID()
	} else {
		var owner string
		err := tx.QueryRow(ctx, `select user_id from checkout.addresses where address_id = $1`, a.AddressID).Scan(&owner)
		if err != nil {
			if err != pgx.ErrNoRows {
				return Address{}, false, err
			}
		} else if owner != userID {
			return Address{}, false, nil
		}
	}
	if a.IsDefault {
		if _, err := tx.Exec(ctx, `update checkout.addresses set is_default = false where user_id = $1`, userID); err != nil {
			return Address{}, false, err
		}
	}
	if _, err := tx.Exec(ctx, `
		insert into checkout.addresses (address_id, user_id, label, name, phone, address, is_default, latitude, longitude)
		values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
		on conflict (address_id) do update
		  set label = excluded.label, name = excluded.name, phone = excluded.phone,
		      address = excluded.address, is_default = excluded.is_default,
		      latitude = excluded.latitude, longitude = excluded.longitude`,
		a.AddressID, userID, a.Label, nullIfEmpty(a.Name), nullIfEmpty(a.Phone), a.Address, a.IsDefault,
		a.Latitude, a.Longitude); err != nil {
		return Address{}, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Address{}, false, err
	}
	return a, true, nil
}

// DeleteAddress removes an address owned by userID. It returns ok=false when the address does not
// exist or belongs to a different caller, so a cross-user delete is a no-op, never an error.
func (r *Repo) DeleteAddress(ctx context.Context, userID, addressID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("checkout: database not configured")
	}
	if addressID == "" {
		return false, nil
	}
	tag, err := r.pool.Exec(ctx, `delete from checkout.addresses where address_id = $1 and user_id = $2`, addressID, userID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// UpdateProfileName persists the customer's display name (captured at sign-in) and returns the
// refreshed accounts.profile row. Both identity rows are written so the account screen and the
// admin/seller projections agree: accounts.profile is the read surface, checkout.users.name the
// projection source. The row is created on first write for a user provisioned before this endpoint.
// ErrInvalidProfileName covers an empty or over-long name; ok=false when the user does not exist.
func (r *Repo) UpdateProfileName(ctx context.Context, userID, name string) (Profile, bool, error) {
	if r.pool == nil {
		return Profile{}, false, fmt.Errorf("checkout: database not configured")
	}
	if userID == "" {
		return Profile{}, false, nil
	}
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > maxProfileNameRunes {
		return Profile{}, false, ErrInvalidProfileName
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Profile{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// checkout.users is the identity row every projection joins; it must exist for this user. The
	// deleted_at filter refuses to re-personalise an anonymised account-deletion tombstone.
	tag, err := tx.Exec(ctx,
		`update checkout.users set name = $2 where user_id = $1 and deleted_at is null`, userID, name)
	if err != nil {
		return Profile{}, false, err
	}
	if tag.RowsAffected() == 0 {
		return Profile{}, false, nil
	}
	// accounts.profile may be missing for a pre-provision row — insert rather than update only.
	if _, err := tx.Exec(ctx, `
		insert into accounts.profile (id, account_id, name, email, phone)
		select u.user_id, u.user_id, $2, u.email, u.phone from checkout.users u where u.user_id = $1
		on conflict (id) do update set name = excluded.name, updated_at = now()`,
		userID, name); err != nil {
		return Profile{}, false, err
	}
	var p Profile
	if err := tx.QueryRow(ctx,
		`select id, account_id, name, email, phone from accounts.profile where id = $1`, userID).
		Scan(&p.ID, &p.AccountID, &p.Name, &p.Email, &p.Phone); err != nil {
		return Profile{}, false, err
	}
	p.HasName = profileNameConfigured(p.Name)
	if err := tx.Commit(ctx); err != nil {
		return Profile{}, false, err
	}
	return p, true, nil
}

// CustomerLocation is the customer's reported serviceable location, as persisted on checkout.users
// by PUT /profile/location. CustomerCode is the visible unique id (fa + pincode + phone); it is only
// present once both a pincode and a phone are known.
type CustomerLocation struct {
	StateCode    string `json:"stateCode,omitempty"`
	DistrictCode string `json:"districtCode,omitempty"`
	Pincode      string `json:"pincode,omitempty"`
	CustomerCode string `json:"customerCode,omitempty"`
}

// UpdateCustomerLocation persists the state/district/pincode the app reverse-geocoded for a covered
// origin. The district is validated against admins.district_master and its state is derived from the
// master, never trusted from the client. An empty field is forward-filled (it never erases a value
// learned earlier). When a pincode and the account phone are both known, the stable customer_code is
// minted once; later location changes update the location columns but never rewrite the code.
// ok=false means the user row does not exist (or is a deletion tombstone).
func (r *Repo) UpdateCustomerLocation(ctx context.Context, userID, stateCode, districtCode, pincode string) (CustomerLocation, bool, error) {
	if r.pool == nil {
		return CustomerLocation{}, false, fmt.Errorf("checkout: database not configured")
	}
	if userID == "" {
		return CustomerLocation{}, false, nil
	}
	stateCode = strings.ToUpper(strings.TrimSpace(stateCode))
	districtCode = strings.ToUpper(strings.TrimSpace(districtCode))
	pincode = strings.TrimSpace(pincode)
	if pincode != "" {
		pincode = digitsOnly(pincode)
		if !isSixDigitPincode(pincode) {
			return CustomerLocation{}, false, ErrInvalidPincode
		}
	}

	if districtCode != "" {
		var masterState string
		err := r.pool.QueryRow(ctx,
			`select state_code from admins.district_master where district_code = $1`, districtCode).
			Scan(&masterState)
		if errors.Is(err, pgx.ErrNoRows) {
			return CustomerLocation{}, false, ErrUnknownDistrict
		}
		if err != nil {
			return CustomerLocation{}, false, err
		}
		stateCode = strings.ToUpper(strings.TrimSpace(masterState))
	} else if stateCode != "" {
		var known bool
		if err := r.pool.QueryRow(ctx, `
			select exists (select 1 from admins.states where state_code = $1)
			    or exists (select 1 from admins.district_master where state_code = $1)`,
			stateCode).Scan(&known); err != nil {
			return CustomerLocation{}, false, err
		}
		if !known {
			return CustomerLocation{}, false, ErrUnknownDistrict
		}
	}

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return CustomerLocation{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var (
		phone        string
		code         string
		storedPin    string
		storedState  string
		storedDistri string
	)
	err = tx.QueryRow(ctx, `
		update checkout.users
		   set state_code    = coalesce(nullif($2, ''), state_code),
		       district_code = coalesce(nullif($3, ''), district_code),
		       pincode       = coalesce(nullif($4, ''), pincode)
		 where user_id = $1 and deleted_at is null
		 returning coalesce(phone, ''), coalesce(customer_code, ''), coalesce(pincode, ''),
		           coalesce(state_code, ''), coalesce(district_code, '')`,
		userID, stateCode, districtCode, pincode).
		Scan(&phone, &code, &storedPin, &storedState, &storedDistri)
	if errors.Is(err, pgx.ErrNoRows) {
		return CustomerLocation{}, false, nil
	}
	if err != nil {
		return CustomerLocation{}, false, err
	}

	if code == "" {
		if minted := buildCustomerCode(storedPin, phone); minted != "" {
			code = minted
			// A savepoint keeps the transaction usable if the code collides (shared phone+pincode):
			// Postgres aborts the whole tx on a unique violation, so roll back to here before retry.
			if _, serr := tx.Exec(ctx, `savepoint customer_code`); serr != nil {
				return CustomerLocation{}, false, serr
			}
			tag, uerr := tx.Exec(ctx,
				`update checkout.users set customer_code = $2 where user_id = $1 and customer_code is null`,
				userID, code)
			if isUniqueViolation(uerr) {
				if _, rerr := tx.Exec(ctx, `rollback to savepoint customer_code`); rerr != nil {
					return CustomerLocation{}, false, rerr
				}
				code = minted + "-" + shortAddrID()
				tag, uerr = tx.Exec(ctx,
					`update checkout.users set customer_code = $2 where user_id = $1 and customer_code is null`,
					userID, code)
			}
			if uerr != nil {
				return CustomerLocation{}, false, uerr
			}
			if tag.RowsAffected() == 0 {
				// Another concurrent write already minted the code; read the winner.
				if err := tx.QueryRow(ctx,
					`select coalesce(customer_code, '') from checkout.users where user_id = $1`, userID).
					Scan(&code); err != nil {
					return CustomerLocation{}, false, err
				}
			}
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return CustomerLocation{}, false, err
	}
	return CustomerLocation{
		StateCode:    storedState,
		DistrictCode: storedDistri,
		Pincode:      storedPin,
		CustomerCode: code,
	}, true, nil
}

// buildCustomerCode is the public customer id: fa + 6-digit pincode + last 10 phone digits. Any
// missing/invalid part returns "" (no code yet), never a malformed one.
func buildCustomerCode(pincode, phone string) string {
	pin := digitsOnly(pincode)
	if !isSixDigitPincode(pin) {
		return ""
	}
	digits := digitsOnly(phone)
	if len(digits) > 10 {
		digits = digits[len(digits)-10:]
	}
	if len(digits) != 10 {
		return ""
	}
	return "fa" + pin + digits
}

func isSixDigitPincode(v string) bool {
	if len(v) != 6 {
		return false
	}
	for i := 0; i < len(v); i++ {
		if v[i] < '0' || v[i] > '9' {
			return false
		}
	}
	return true
}

func digitsOnly(v string) string {
	var b strings.Builder
	b.Grow(len(v))
	for _, r := range v {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// DeleteAccount erases a customer's personal data and anonymises their checkout.users row. The row
// is kept because checkout.orders, checkout.payments and tax.tax_invoices reference it for
// tax/accounting/dispute-resolution retention; those financial rows survive but are no longer
// linked to a name, email or phone. auth_uid is unlinked so a stale Firebase token can never
// resolve (or re-provision) the deleted identity. It returns the previous auth_uid for cache
// invalidation and ok=false when the user does not exist. Repeated calls are idempotent.
func (r *Repo) DeleteAccount(ctx context.Context, userID string) (authUID string, ok bool, err error) {
	if r.pool == nil {
		return "", false, fmt.Errorf("checkout: database not configured")
	}
	if userID == "" {
		return "", false, nil
	}
	var alreadyDeleted bool
	err = r.pool.QueryRow(ctx, `select coalesce(auth_uid, ''), deleted_at is not null
		from checkout.users where user_id = $1`, userID).Scan(&authUID, &alreadyDeleted)
	if err == pgx.ErrNoRows {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	if alreadyDeleted {
		return authUID, true, nil
	}

	// Order matters only for readability: every statement is scoped to this user (or to the user's
	// own delivery orders) and the whole set commits atomically.
	statements := []string{
		`delete from checkout.addresses where user_id = $1`,
		`delete from inventory.carts where user_id = $1`,
		// Stock reservations are left to the existing expiry sweep: deleting them here would
		// release the row without restoring the stock it holds.
		`delete from favourites.items where user_id = $1`,
		`delete from rewards.ledger where user_id = $1`,
		`delete from rewards.balances where user_id = $1`,
		`delete from pharma.prescriptions where user_id = $1`,
		`delete from blood.interests where donor_user_id = $1`,
		`delete from blood.match_requests where requester_user_id = $1 or donor_user_id = $1`,
		`delete from blood.donors where user_id = $1`,
		// The author's own posted requests carry contact/address PII; interests on them cascade.
		`delete from blood.requests where created_by = $1`,
		`delete from notifications.outbox where user_id = $1`,
		`delete from notifications.push_tokens where user_id = $1`,
		`delete from delivery.delivery_ratings where customer_id = $1`,
		`delete from accounts.profile where id = $1 or account_id = $1`,
		`delete from accounts.membership where user_id = $1`,
		`delete from accounts.order_status where user_id = $1`,
		`delete from accounts.nav where user_id = $1`,
		`delete from accounts.details where user_id = $1`,
		`update support.tickets set user_id = null, subject = '', body = '' where user_id = $1`,
		`update checkout.returns set reason = '' where user_id = $1`,
		`update reviews.vendor_reviews set user_name = 'Deleted user', comment = null where user_id = $1`,
		`update reviews.reviews set user_name = 'Deleted user', comment = '', avatar = null where user_id = $1`,
		`update reviews.order_feedback set user_name = 'Deleted user', comment = '' where user_id = $1`,
		`update media.assets set created_by = '' where created_by = $1`,
		`update checkout.orders
		    set delivery_latitude = null, delivery_longitude = null
		  where user_id = $1`,
		`update delivery.delivery_stops s
		    set label = '', address = '', latitude = null, longitude = null,
		        customer_name = '', customer_phone = '', customer_otp_hash = null,
		        otp_expires_at = null, failure_reason = null
		   from delivery.delivery_orders o
		  where s.delivery_order_id = o.order_id
		    and s.stop_type = 'DROP'
		    and o.customer_order_id in (select order_id from checkout.orders where user_id = $1)`,
		// route_sequence lists the drop stop ids carried by a rider; when a rider's linked
		// checkout.users row is deleted, reset it so no retained route can point at PII coords
		// (rider_id is a delivery_boys slug, so scope through delivery_boys.user_id).
		`update delivery.delivery_orders o
		    set route_sequence = '[]'::jsonb
		   where o.rider_id in (select rider_id from delivery.delivery_boys where user_id = $1)`,
	}
	err = r.WithTx(ctx, func(tx pgx.Tx) error {
		for _, q := range statements {
			if _, execErr := tx.Exec(ctx, q, userID); execErr != nil {
				return execErr
			}
		}
		_, execErr := tx.Exec(ctx, `
			update checkout.users
			   set name = 'Deleted user',
			       email = $2,
			       phone = '',
			       default_address_id = null,
			       state_code = null,
			       district_code = null,
			       pincode = null,
			       customer_code = null,
			       last_login_at = null,
			       auth_uid = null,
			       deleted_at = now()
			 where user_id = $1`, userID, deletedAccountEmail(userID))
		return execErr
	})
	if err != nil {
		return "", false, err
	}
	return authUID, true, nil
}

// ReviewedVendorIDs lists the vendors whose public review pages include this user's display name.
// The account-deletion handler purges those caches after anonymising the review rows.
func (r *Repo) ReviewedVendorIDs(ctx context.Context, userID string) ([]string, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx,
		`select vendor_id from reviews.vendor_reviews where user_id = $1`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// ReviewedProductIDs lists the products whose public review pages include this user's display name.
// The account-deletion handler purges those caches after anonymising the review rows.
func (r *Repo) ReviewedProductIDs(ctx context.Context, userID string) ([]string, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx,
		`select distinct product_id from reviews.reviews where user_id = $1`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// PrescriptionImagePaths returns the private object keys referenced by the user's prescriptions.
// Callers read them before deleting the rows so the blobs can be removed from object storage too.
func (r *Repo) PrescriptionImagePaths(ctx context.Context, userID string) ([]string, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select distinct p
		  from pharma.prescriptions, unnest(image_paths) as p
		 where user_id = $1 and p <> ''`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var paths []string
	for rows.Next() {
		var path string
		if err := rows.Scan(&path); err != nil {
			return nil, err
		}
		paths = append(paths, path)
	}
	return paths, rows.Err()
}

// DeleteUserData erases the selected categories of personal data while keeping the account active.
// Order/payment/tax records are intentionally not a category: they are retained for legal reasons.
func (r *Repo) DeleteUserData(ctx context.Context, userID string, categories []string) ([]string, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	if userID == "" || len(categories) == 0 {
		return nil, nil
	}
	allowed := map[string]string{
		"addresses":     `delete from checkout.addresses where user_id = $1`,
		"favourites":    `delete from favourites.items where user_id = $1`,
		"prescriptions": `delete from pharma.prescriptions where user_id = $1`,
	}
	done := make([]string, 0, len(categories))
	seen := make(map[string]bool, len(categories))
	err := r.WithTx(ctx, func(tx pgx.Tx) error {
		for _, category := range categories {
			q, ok := allowed[category]
			if !ok || seen[category] {
				continue
			}
			seen[category] = true
			if _, execErr := tx.Exec(ctx, q, userID); execErr != nil {
				return execErr
			}
			if category == "addresses" {
				if _, execErr := tx.Exec(ctx,
					`update checkout.users set default_address_id = null
					  where user_id = $1 and default_address_id is not null`, userID); execErr != nil {
					return execErr
				}
			}
			done = append(done, category)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return done, nil
}

// deletedAccountEmail is deterministic and non-routable (.invalid) so the retained, anonymised row
// still satisfies the NOT NULL email column without keeping the customer's real address.
func deletedAccountEmail(userID string) string {
	return "deleted+" + userID + "@deleted.invalid"
}

// OrderOwnedBy reports whether the order belongs to userID (contracts.OrderOwnership). It is a
// single indexed lookup so sibling contexts (delivery ratings) can enforce ownership without
// loading the full order.
func (r *Repo) OrderOwnedBy(ctx context.Context, orderID, userID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("checkout: database not configured")
	}
	var owner string
	err := r.pool.QueryRow(ctx, `select user_id from checkout.orders where order_id = $1`, orderID).Scan(&owner)
	if err == pgx.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return owner == userID, nil
}

// CustomerUserID returns the auth user_id that owns the checkout order (contracts.OrderOwnership),
// or "" when the order does not exist. Used by delivery to notify the customer on completion.
func (r *Repo) CustomerUserID(ctx context.Context, orderID string) (string, error) {
	if r.pool == nil {
		return "", fmt.Errorf("checkout: database not configured")
	}
	var owner string
	err := r.pool.QueryRow(ctx, `select coalesce(user_id,'') from checkout.orders where order_id = $1`, orderID).Scan(&owner)
	if err == pgx.ErrNoRows {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return owner, nil
}

// OrderDetail returns one order with line items when it belongs to userID.
func (r *Repo) OrderDetail(ctx context.Context, orderID, userID string) (Order, bool, error) {
	if r.pool == nil {
		return Order{}, false, fmt.Errorf("checkout: database not configured")
	}
	var owner string
	if err := r.pool.QueryRow(ctx, `select user_id from checkout.orders where order_id = $1`, orderID).Scan(&owner); err != nil {
		if err == pgx.ErrNoRows {
			return Order{}, false, nil
		}
		return Order{}, false, err
	}
	if owner != userID {
		return Order{}, false, nil
	}
	return r.OrderByID(ctx, orderID)
}

// DeliveryContext is the minimal order + customer drop projection auto-dispatch needs. It is
// internal-only (PII never leaves the gateway; no JSON tags needed for a client response).
type DeliveryContext struct {
	OrderID       string
	UserID        string
	AddressID     string
	Fulfillment   string
	StoreIDs      []string
	CustomerName  string
	CustomerPhone string
	CustomerAddr  string
	Latitude      *float64
	Longitude     *float64
}

// DeliveryContextForOrder reads the sender drop snapshot for one order (no ownership scope: the
// caller is the order-status transition, already authorized). Missing rows return ok=false.
func (r *Repo) DeliveryContextForOrder(ctx context.Context, orderID string) (DeliveryContext, bool, error) {
	if r.pool == nil {
		return DeliveryContext{}, false, fmt.Errorf("checkout: database not configured")
	}
	var dc DeliveryContext
	var fulfillment *string
	err := r.pool.QueryRow(ctx, `
		select o.order_id, o.user_id, coalesce(o.address_id,''), o.fulfillment::text,
		       vendor_store_ids, coalesce(a.name,''), coalesce(a.phone,''), coalesce(a.address,''),
		       o.delivery_latitude, o.delivery_longitude
		  from checkout.orders o
		  left join checkout.addresses a on a.address_id = o.address_id
		 where o.order_id = $1`, orderID).
		Scan(&dc.OrderID, &dc.UserID, &dc.AddressID, &fulfillment, &dc.StoreIDs,
			&dc.CustomerName, &dc.CustomerPhone, &dc.CustomerAddr, &dc.Latitude, &dc.Longitude)
	if err == pgx.ErrNoRows {
		return DeliveryContext{}, false, nil
	}
	if err != nil {
		return DeliveryContext{}, false, err
	}
	if fulfillment != nil {
		dc.Fulfillment = *fulfillment
	}
	return dc, true, nil
}

// UpsertOrderAlert opens (or refreshes) one admins.order_alerts row for the order (0255). The
// order_alerts_open_idx partial unique index keeps a single open row per (customer_order_id,
// kind), matching alerts.Repo.Scan's own upsert, so a repeated failure bumps last_seen instead
// of stacking rows. The district is derived the same way the allocation board does (store →
// seller) so a district admin's bell sees the alert too. A missing order inserts nothing.
func (r *Repo) UpsertOrderAlert(ctx context.Context, orderID, kind, detail string) error {
	if r.pool == nil {
		return fmt.Errorf("checkout: database not configured")
	}
	if orderID == "" || kind == "" {
		return nil
	}
	_, err := r.pool.Exec(ctx, `
		insert into admins.order_alerts (alert_id, customer_order_id, kind, district, detail)
		select gen_random_uuid()::text, o.order_id, $2::text,
		       coalesce((select sl.district_code
		                   from directory.stores st
		                   left join sellers.sellers sl on sl.seller_id = st.seller_id
		                  where st.id = any(o.vendor_store_ids) limit 1), ''),
		       $3::text
		  from checkout.orders o
		 where o.order_id = $1
		on conflict (customer_order_id, kind) where resolved_at is null
		do update set last_seen = now(), district = excluded.district, detail = excluded.detail`,
		orderID, kind, detail)
	return err
}

// ResolveOrderAlert closes the open alert of that kind for the order. Idempotent: an order with
// no open alert of the kind updates nothing. Used once a delivery job is assigned (0255), so the
// bell only ever shows live auto-dispatch failures.
func (r *Repo) ResolveOrderAlert(ctx context.Context, orderID, kind string) error {
	if r.pool == nil {
		return fmt.Errorf("checkout: database not configured")
	}
	if orderID == "" || kind == "" {
		return nil
	}
	_, err := r.pool.Exec(ctx, `
		update admins.order_alerts
		   set resolved_at = now()
		 where customer_order_id = $1 and kind = $2 and resolved_at is null`,
		orderID, kind)
	return err
}

// OrderTrackingForUser returns the lightweight status projection for one of the caller's own orders
// (never cross-user). Used by the app's order-tracking poll so it does not refetch full orders.
// trackingRiderVisible allows the assigned rider's phone to be projected only while the order is
// out for delivery; before dispatch and after delivery/cancel the customer gets nothing.
func trackingRiderVisible(rawStatus string) bool {
	return rawStatus == "OUT_FOR_DELIVERY"
}

func (r *Repo) OrderTrackingForUser(ctx context.Context, orderID, userID string) (OrderTracking, bool, error) {
	if r.pool == nil {
		return OrderTracking{}, false, fmt.Errorf("checkout: database not configured")
	}
	var (
		t          OrderTracking
		placedAt   time.Time
		statusDate *time.Time
	)
	err := r.pool.QueryRow(ctx, `
		select order_id, status::text, status_date, placed_at
		  from checkout.orders where order_id = $1 and user_id = $2`, orderID, userID).
		Scan(&t.ID, &t.Status, &statusDate, &placedAt)
	if err != nil {
		if err == pgx.ErrNoRows {
			return OrderTracking{}, false, nil
		}
		return OrderTracking{}, false, err
	}
	t.PlacedAt = placedAt.UTC().Format(time.RFC3339)
	if statusDate != nil {
		t.StatusDate = statusDate.UTC().Format(time.RFC3339)
	}
	rawStatus := t.Status
	t.Status = mobileStatus(rawStatus)
	if contact.CanExposeDirectPhone(contact.RoleCustomer, contact.RoleSeller, rawStatus, false) {
		var shopPhone string
		err := r.pool.QueryRow(ctx, `
			select coalesce(st.phone,'')
			  from checkout.orders o
			  left join directory.stores st on st.id = o.vendor_store_ids[1]
			 where o.order_id = $1`, orderID).Scan(&shopPhone)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return OrderTracking{}, false, err
		}
		// Shop phone only: an empty directory.stores.phone stays honestly unavailable and never
		// falls back to the seller owner's personal phone.
		cv := contact.Contact("Shop", shopPhone)
		if !cv.Available {
			cv = contact.Unavailable("Shop", "SHOP_PHONE_UNAVAILABLE")
		}
		t.ShopContact = &cv
	}
	if trackingRiderVisible(rawStatus) {
		var riderPhone string
		err := r.pool.QueryRow(ctx, `
			select coalesce(rb.full_name,''), coalesce(rb.phone,'')
			  from delivery.delivery_orders d
			  left join delivery.delivery_boys rb on rb.rider_id = d.rider_id
			 where d.customer_order_id = $1 and d.status = 'ACCEPTED'
			 order by d.created_at desc
			 limit 1`, orderID).Scan(&t.RiderName, &riderPhone)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return OrderTracking{}, false, err
		}
		cv := contact.Contact("Delivery Partner", riderPhone)
		if !cv.Available {
			cv = contact.Unavailable("Delivery Partner", "PHONE_UNAVAILABLE")
		}
		if cv.Available {
			t.RiderPhone = cv.PhoneE164
		}
		t.RiderContact = &cv
	}
	return t, true, nil
}

// SellerOrderContacts attaches the seller's direct-call projections to an order: the customer's
// login phone while the shop order is accepted through delivery, and the currently assigned
// (delivery job ACCEPTED or active RTO) rider's phone. Missing/garbage phone columns stay honestly unavailable;
// there is no fallback to any alternate number. Call only from seller-scoped handlers.
func (r *Repo) SellerOrderContacts(ctx context.Context, order Order) (Order, error) {
	if r.pool == nil {
		return order, fmt.Errorf("checkout: database not configured")
	}
	rawStatus := order.Status
	if contact.CanExposeDirectPhone(contact.RoleSeller, contact.RoleCustomer, rawStatus, false) {
		var phone string
		err := r.pool.QueryRow(ctx, `select coalesce(phone,'') from checkout.users where user_id = $1`, order.UserID).Scan(&phone)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return order, err
		}
		cv := contact.Contact("Customer", phone)
		if !cv.Available {
			cv = contact.Unavailable("Customer", "PHONE_UNAVAILABLE")
		}
		order.CustomerContact = &cv
	}
	var riderPhone, jobStatus string
	err := r.pool.QueryRow(ctx, `
		select coalesce(rb.phone,''), d.status::text
		  from delivery.delivery_orders d
		  left join delivery.delivery_boys rb on rb.rider_id = d.rider_id
		 where d.customer_order_id = $1 and d.status in ('ACCEPTED', 'RTO')
		 order by d.created_at desc
		 limit 1`, order.ID).Scan(&riderPhone, &jobStatus)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return order, err
	}
	if err == nil && contact.CanExposeDirectPhone(contact.RoleSeller, contact.RoleRider, jobStatus, true) {
		cv := contact.Contact("Delivery Partner", riderPhone)
		if !cv.Available {
			cv = contact.Unavailable("Delivery Partner", "PHONE_UNAVAILABLE")
		}
		order.RiderContact = &cv
	}
	return order, nil
}

func shortAddrID() string {
	b := make([]byte, 5)
	_, _ = crand.Read(b)
	return hex.EncodeToString(b)
}

// isUniqueViolation reports a Postgres unique-constraint error (SQLSTATE 23505).
func isUniqueViolation(err error) bool {
	if err == nil {
		return false
	}
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// DetailsByUser returns accounts.details.
func (r *Repo) DetailsByUser(ctx context.Context, userID string) (Details, bool, error) {
	if r.pool == nil {
		return Details{}, false, fmt.Errorf("checkout: database not configured")
	}
	var d Details
	var accountID *string
	err := r.pool.QueryRow(ctx, `select user_id, account_id, data from accounts.details where user_id = $1`, userID).
		Scan(&d.UserID, &accountID, &d.Data)
	if err != nil {
		if err == pgx.ErrNoRows {
			return Details{}, false, nil
		}
		return Details{}, false, err
	}
	if accountID != nil {
		d.AccountID = *accountID
	}
	return d, true, nil
}
