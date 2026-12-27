// Package contracts declares the cross-context interfaces and JSON DTOs of the
// monolith. These shapes mirror the intended scaling-stage gRPC proto messages and the
// mobile @data/* mock twins, so extracting a context is an implementation swap.
//
// Boundary rule (docs/architecture/monolith-breakdown.md §2): contexts depend on these
// interfaces only — never on a sibling context's repo.
package contracts

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/faazio/server/gateway/internal/platform/storehours"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// ------------------------------------------------------------------ blood-donor DTOs (blood schema)

// BloodDonor is a blood.donors row (own profile) or a blood.donor_directory projection.
type BloodDonor struct {
	UserID          string          `json:"userId"`
	Name            string          `json:"name"`
	BloodGroup      string          `json:"bloodGroup"`
	AgeRange        string          `json:"ageRange,omitempty"`
	WeightKg        *int64          `json:"weightKg,omitempty"`
	City            string          `json:"city"`
	WillingToTravel bool            `json:"willingToTravel"`
	DonationType    string          `json:"donationType,omitempty"`
	Notif           json.RawMessage `json:"notif,omitempty"`
	Available       bool            `json:"available"`
	Consent         bool            `json:"consent"`
}

// BloodRequest is a blood.requests row (contact/address redacted for anon).
type BloodRequest struct {
	ID       string `json:"id"`
	Hospital string `json:"hospital"`
	City     string `json:"city"`
	State    string `json:"state"`
	// DistrictCode is the `admins.district_master` code the request broadcasts to. City/State are
	// derived from it server-side on create; empty on legacy city-only rows.
	DistrictCode   string `json:"districtCode,omitempty"`
	CreatedBy      string `json:"createdBy,omitempty"`
	BloodGroup     string `json:"bloodGroup"`
	UnitsRequired  int64  `json:"unitsRequired"`
	PatientContext string `json:"patientContext"`
	NeededWithin   string `json:"neededWithin"`
	Verified       bool   `json:"verified"`
	Urgency        string `json:"urgency"`
	// PatientName is the patient the request is for; ContactPerson is who receives a donor's call.
	// Both are PII and are stripped from the public (anon) board projection, like Contact/Address.
	PatientName    string `json:"patientName,omitempty"`
	ContactPerson  string `json:"contactPerson,omitempty"`
	Contact        string `json:"contact,omitempty"`
	Address        string `json:"address,omitempty"`
	Remarks        string `json:"remarks,omitempty"`
	PostedAt       string `json:"postedAt"`
	PostedHoursAgo int64  `json:"postedHoursAgo"`
	ExpiresAt      string `json:"expiresAt,omitempty"`
	// ExpiresInDays is the requester's chosen shelf life (1, 2, 5 or 7; 0 = legacy 14-day default).
	// Only read on create — the persisted row carries ExpiresAt.
	ExpiresInDays int64 `json:"expiresInDays,omitempty"`
}

// DonorMatch is a blood.match_requests row. Status is pending|accepted|declined|completed;
// RespondedAt is set when the recipient (donor) accepts/declines.
type DonorMatch struct {
	ID              string `json:"id"`
	RequesterUserID string `json:"requesterUserId"`
	DonorUserID     string `json:"donorUserId"`
	BloodGroup      string `json:"bloodGroup"`
	City            string `json:"city"`
	Status          string `json:"status"`
	CreatedAt       string `json:"createdAt"`
	RespondedAt     string `json:"respondedAt,omitempty"`
}

// Money freeze (monolith-breakdown.md §4): the DB stores INT8 paisa (₹1 = 100); every
// JSON DTO here exposes whole rupees as an integer. The repo layer is the single
// conversion boundary (paisa → rupees on read, rupees → paisa on write) — no floats.
//
// App is the sub-app brand. Frozen enum (contract-freeze §4).
type App = string

const (
	AppMart   App = "MART"
	AppFood   App = "FOOD"
	AppPharma App = "PHARMA"
)

// Stock is one inventory row (inventory.stock), JSON shaped for StockRow.
type Stock struct {
	ProductID string `json:"productId"`
	// Available is the purchasable state: seller In stock and store/expiry gates pass.
	Available bool `json:"available"`
	// InStock is the seller's toggle (catalog.products.in_stock, or directory.menus.in_stock).
	InStock        bool   `json:"inStock"`
	Price          int64  `json:"price"` // rupees
	ETA            string `json:"eta"`
	IsPrescription bool   `json:"isPrescription,omitempty"`
	// BatchNo/ExpiryDate are the regulated/perishable lot (0123). Empty when the SKU carries none.
	// A past ExpiryDate makes the row unavailable on every read (see catalog/cartstock SQL).
	BatchNo    string `json:"batchNo,omitempty"`
	ExpiryDate string `json:"expiryDate,omitempty"` // YYYY-MM-DD
}

// Product is a catalog row joined with its live stock (CatalogEntry + ProductView).
type Product struct {
	ID           string   `json:"id"`
	App          App      `json:"app"`
	Category     string   `json:"category"`
	Name         string   `json:"name"`
	SearchTokens []string `json:"searchTokens"`
	Price        int64    `json:"price"` // rupees
	// OriginalPrice is the seller-declared list price (MRP) in rupees. Present only when authored;
	// a discount renders only when OriginalPrice > Price. Never synthesized.
	OriginalPrice *int64  `json:"originalPrice,omitempty"`
	Rating        float64 `json:"rating"`
	Emoji         string  `json:"emoji"`
	Image         string  `json:"image"`
	// Gallery is the ordered extra-image list for the PDP carousel (primary Image stays first).
	Gallery []string `json:"gallery,omitempty"`
	Desc    string   `json:"desc"`
	// Tamil display copy (0107). Empty means "not translated" → the app falls back to English.
	NameTA string `json:"nameTa,omitempty"`
	DescTA string `json:"descTa,omitempty"`
	// Translations is the same name/description in Tamil, Kannada, Hindi and Malayalam, keyed by
	// language (`ta` / `kn` / `hi` / `ml`, migration 0214). Filled on the product detail read
	// only — list and search rows stay slim — so the PDP shows the shopper's language.
	Translations map[string]map[string]string `json:"translations,omitempty"`
	Badge        string                       `json:"badge,omitempty"`
	Shop    string `json:"shop,omitempty"`
	StoreID string `json:"storeId,omitempty"`
	// Store hours (0155): the selling store's IST open/close window, mirrored onto every product row
	// so card surfaces can grey a closed shop's dish and disable its Add without a per-card store
	// read. Empty means the store has no window → the card never guesses a closure.
	OpenTime  string `json:"openTime,omitempty"`
	CloseTime string `json:"closeTime,omitempty"`
	// The selling store's manual switch (0199) and its resolved orderable flag. A paused shop's
	// items keep their own catalogue state but read closed here, so a card greys immediately
	// instead of waiting for the schedule to close.
	ManualClosed bool `json:"manualClosed"`
	IsOpen       bool `json:"isOpen"`
	// AvailabilitySlots are the item's IST selling windows (0195), e.g.
	// [{"start":"07:00","end":"10:30"}]. Empty means "inherit the store window". IsAvailableNow and
	// NextAvailableAt are evaluated at read time so a card never computes a window itself.
	AvailabilitySlots []storehours.TimeSlot `json:"availabilitySlots"`
	IsAvailableNow    bool                  `json:"isAvailableNow"`
	NextAvailableAt   string                `json:"nextAvailableAt,omitempty"`
	// Structured pack size (0137). Unit is the derived display string kept for legacy readers.
	PackType     string         `json:"packType,omitempty"`
	NetQty       *float64       `json:"netQty,omitempty"`
	NetUnit      string         `json:"netUnit,omitempty"`
	ReviewsCount *int64         `json:"reviewsCount,omitempty"`
	Unit         string         `json:"unit,omitempty"`
	Attributes   map[string]any `json:"attributes,omitempty"`
	Stock        *Stock         `json:"stock,omitempty"`
	// IsPrescription is the product-level Rx flag (stock mirrors it for availability reads).
	IsPrescription bool `json:"isPrescription,omitempty"`
	// IsSponsored marks a paid inline placement the compile pass injected into this rail (0208). Only
	// ever set server-side, so the phone's "Ad" pill cannot be faked by a seller. SlotID is the ad
	// slot the card was served through and ImpressionToken is the HMAC proof that it was served —
	// both required to bill the card's click, both absent on an organic row.
	IsSponsored      bool   `json:"isSponsored,omitempty"`
	SlotID           string `json:"slotId,omitempty"`
	ImpressionToken  string `json:"impressionToken,omitempty"`
	// Variants is populated on the product-detail read only: sibling SKUs in the same variant group
	// (sizes/shades). Empty for a single-SKU listing.
	Variants []ProductVariant `json:"variants,omitempty"`
	// DistanceKm is set only by GET /products/nearby (straight-line km from the caller).
	DistanceKm *float64 `json:"distanceKm,omitempty"`
	// RatingRaw is the unrounded column value (`catalog.products.rating` is `real`). Keyset
	// pagination must compare against it exactly; the rounded Rating is display-only. Never serialized.
	RatingRaw float64 `json:"-"`
	// VariantGroupID is internal: it drives the sibling lookup. Never serialized.
	VariantGroupID string `json:"-"`
	// VariantOrder is the seller-set position of this SKU inside its variant group (0137). Internal:
	// it only feeds the deterministic primary-pack pick in CollapseVariants. Never serialized.
	VariantOrder int `json:"-"`
	// TaxonomyCategoryID is the leaf the product is filed under (v3 taxonomy). ParentCategoryID is
	// the leaf's root, both read straight from taxonomy.categories — the customer drill-in filters
	// and groups by these ids instead of free-text category names.
	TaxonomyCategoryID string `json:"taxonomyCategoryId,omitempty"`
	ParentCategoryID   string `json:"parentCategoryId,omitempty"`
	// SectionName/SubCategoryName are the resolved menu taxonomy names of a dish (0138/0124 read
	// side). Empty on a catalogue product: those group by TaxonomyCategoryID alone.
	SectionName     string `json:"sectionName,omitempty"`
	SubCategoryName string `json:"subCategoryName,omitempty"`
	// HasVariants means the product has at least one other ACTIVE sibling SKU, so the PDP will
	// show option chips. Set on list/search rows too, where it drives the card's option caret.
	HasVariants bool `json:"hasVariants,omitempty"`
	// IsDish marks a row that is a `directory.menus` dish rather than a `catalog.products` listing.
	// Search merges the two id spaces into one result list, so the card has to know which it holds:
	// a dish opens its restaurant (Shop/StoreID) where a product opens its own PDP. Server-set only.
	IsDish bool `json:"isDish,omitempty"`
}

// ProductVariant is one sibling SKU in a variant group. Selecting it opens that product's PDP.
type ProductVariant struct {
	ID            string `json:"id"`
	Label         string `json:"label"`
	Price         int64  `json:"price"` // rupees
	OriginalPrice *int64 `json:"originalPrice,omitempty"`
	Unit          string `json:"unit,omitempty"`
	Available     bool   `json:"available"`
	Order         int    `json:"order"`
	// Per-pack selling window (0195), evaluated at read time: the option sheet greys the pack the
	// gateway would refuse, even when a sibling pack is open.
	IsAvailableNow  bool   `json:"isAvailableNow"`
	NextAvailableAt string `json:"nextAvailableAt,omitempty"`
}

// CollapseVariants folds same-group SKUs into the one card a rail or drill-in should show, holding
// the group's first position in the caller's order so the caller's sort still decides where the card
// lands. The surviving card is the group's primary pack, picked deterministically from the rows at
// hand — lowest VariantOrder, then lowest Price, then lowest ID — so the same group always folds to
// the same card no matter what order the read returned its siblings in. A group with 2+ rows marks
// its survivor HasVariants, which is what renders "Add ⌃" / the option sheet instead of a bare Add.
// A group of one keeps the HasVariants the read already computed (no invented option caret). Rows
// without a variant group pass through untouched, so single-SKU listings are never reordered.
func CollapseVariants(in []Product) []Product {
	if len(in) == 0 {
		return in
	}
	// First pass: how many rows each group has, and which row is its primary pack.
	count := make(map[string]int, len(in))
	primary := make(map[string]int, len(in))
	for i, p := range in {
		if p.VariantGroupID == "" {
			continue
		}
		count[p.VariantGroupID]++
		if best, ok := primary[p.VariantGroupID]; !ok || primaryPackPrecedes(p, in[best]) {
			primary[p.VariantGroupID] = i
		}
	}
	out := make([]Product, 0, len(in))
	emitted := make(map[string]struct{}, len(count))
	for _, p := range in {
		if p.VariantGroupID == "" {
			out = append(out, p)
			continue
		}
		if _, dup := emitted[p.VariantGroupID]; dup {
			continue
		}
		emitted[p.VariantGroupID] = struct{}{}
		pick := in[primary[p.VariantGroupID]]
		if count[p.VariantGroupID] > 1 {
			pick.HasVariants = true
		}
		out = append(out, pick)
	}
	return out
}

// primaryPackPrecedes reports whether a should represent its variant group instead of b: the
// seller's pack order leads, then the cheaper pack, then the id so the pick is total.
func primaryPackPrecedes(a, b Product) bool {
	if a.VariantOrder != b.VariantOrder {
		return a.VariantOrder < b.VariantOrder
	}
	if a.Price != b.Price {
		return a.Price < b.Price
	}
	return a.ID < b.ID
}

// Store is a directory.stores row, JSON shaped for StoreRecord.
type Store struct {
	ID             string   `json:"id"`
	App            App      `json:"app"`
	Name           string   `json:"name"`
	ShowSellerName bool     `json:"showSellerName"`
	ShowAddress    bool     `json:"showAddress"`
	Categories     []string `json:"categories"`
	Rating         float64  `json:"rating"`
	ReviewsCount   *int64   `json:"reviewsCount,omitempty"`
	DeliveryTime   string   `json:"deliveryTime"`
	Distance       string   `json:"distance"`
	CoverImage     string   `json:"coverImage"`
	Emoji          string   `json:"emoji"`
	Desc           string   `json:"desc"`
	// Tamil display copy (0108). Empty means "not translated" → the app falls back to English.
	NameTA   string `json:"nameTa,omitempty"`
	DescTA   string `json:"descTa,omitempty"`
	OfferTag string `json:"offerTag,omitempty"`
	IsVeg    *bool  `json:"isVeg,omitempty"`
	// A shop may register under several leaves of one root (0211). SellerSubCategoryIDs is the whole
	// set the merchant picked at "Sell with us"; the customer app uses it to show every leaf a shop
	// sells under. DietaryMode (VEG / NON_VEG / BOTH) is the Food shop's own diet statement, which
	// the app badges the restaurant with and filters by; every other vertical keeps BOTH.
	SellerSubCategoryIDs []string `json:"sellerSubCategoryIds,omitempty"`
	DietaryMode          string   `json:"dietaryMode,omitempty"`
	Address  string `json:"address,omitempty"` // PII — auth-scoped only
	Phone    string `json:"phone,omitempty"`   // PII
	Hours    string `json:"hours,omitempty"`
	// FSSAINumber is the shop's food licence — displayed on the restaurant profile, so it is public
	// catalog data (never PII); empty when a vendor has not supplied one.
	FSSAINumber string `json:"fssaiNumber,omitempty"`
	// DrugLicenseNumber is the pharmacy's drug-selling licence — displayed on the medical-shop
	// profile, so it is public catalog data (never PII); empty when not supplied (0076 is opt-in).
	DrugLicenseNumber string `json:"drugLicenseNumber,omitempty"`
	// Active hours (0155): the local IST window the shop accepts orders in. The customer app greys
	// a closed shop's cards from these two clocks (StoreOpenNow holds the rule), so they are always
	// serialized — unlike Hours, which is display text.
	OpenTime  string `json:"openTime"`
	CloseTime string `json:"closeTime"`
	// Manual open/close switch (0199) and the resulting orderable flag. ManualClosed is the seller's
	// own pause, so a customer surface can say "paused" rather than "outside its hours"; IsOpen is
	// the whole rule evaluated server-side (storehours.IsOpen) so no client re-derives it.
	ManualClosed bool `json:"manualClosed"`
	IsOpen       bool `json:"isOpen"`
	// PausedUntil is when a manual pause lifts itself (0213); empty on an indefinite pause. It lets a
	// card say "back at 3:40 PM" instead of only "paused".
	PausedUntil string `json:"pausedUntil,omitempty"`
	// OpenOverrideUntil is the temporary hours override (0213) every vertical may use to open early or
	// stay open past CloseTime. It is NOT Kitchen Rush Mode: a MART or PHARMA shop can carry it.
	OpenOverrideUntil string `json:"openOverrideUntil,omitempty"`
	// RushUntil + RushPrepBufferMins are FOOD-only Kitchen Rush Mode (0213): the window during which
	// new orders take the extra prep minutes. Both are absent on every other vertical, and RushUntil is
	// clamped server-side to the shop's next close so a rush never outlives the day's shutter.
	RushUntil          string `json:"rushUntil,omitempty"`
	RushPrepBufferMins int    `json:"rushPrepBufferMins,omitempty"`
	// Advance-order availability (0142). A shop may offer instant delivery, pre-orders, or both.
	InstantDelivery         bool     `json:"instantDelivery"`
	AcceptsScheduledOrders  bool     `json:"acceptsScheduledOrders"`
	ScheduleLeadTimeMinutes int      `json:"scheduleLeadTimeMinutes"`
	ScheduleSlots           []string `json:"scheduleSlots"`
	// StateCode scopes dispatch to riders in the store's state (2-letter code). Internal only.
	StateCode string `json:"-"`
	// Public coordinates. DistanceKm is set only by GET /stores/nearby.
	Latitude   *float64 `json:"latitude,omitempty"`
	Longitude  *float64 `json:"longitude,omitempty"`
	DistanceKm *float64 `json:"distanceKm,omitempty"`
	// RatingRaw is the unrounded column value. `directory.stores.rating` is `real`, so the scanned
	// float64 is e.g. 4.900000095367432; keyset pagination must compare against that exact value
	// (a 1-dp cursor would fail the `rating = $3` tie check and drop rows). Never serialized.
	RatingRaw float64 `json:"-"`
	// IsLive is the shop's online flag. Internal only: the public store handler rejects an offline
	// shop, while the dispatch path still resolves one that closed after an order was placed.
	IsLive bool `json:"-"`
}

// PickupPoint is a durable inventory.pickup_points row (a business location; no customer PII).
type PickupPoint struct {
	ID       string `json:"id"`
	StoreID  string `json:"storeId,omitempty"`
	Name     string `json:"name"`
	Address  string `json:"address"`
	Phone    string `json:"phone,omitempty"`
	Hours    string `json:"hours,omitempty"`
	IsActive bool   `json:"isActive"`
}

// DishAttribute is one facet option applied to a dish, resolved to its group and label so the customer
// app can badge a dish without reading the taxonomy itself. GroupName is the superadmin group the
// option belongs to (Patty, Cheese Type, Bun), Label the English option label and NameTa its Tamil
// copy (empty = not translated).
type DishAttribute struct {
	OptionID  string `json:"optionId"`
	GroupName string `json:"groupName"`
	Label     string `json:"label"`
	NameTa    string `json:"nameTa,omitempty"`
}

// DishOption is one selectable choice inside a variant or modifier group. PriceDelta is the additive
// paisa delta on top of the dish price (variants: Half = -4000 for a ₹120/₹200 dish; modifiers: +₹30).
type DishOption struct {
	ID         string `json:"id"`
	Label      string `json:"label"`
	LabelTa    string `json:"labelTa,omitempty"`
	PriceDelta int64  `json:"priceDelta"`
	IsVeg      bool   `json:"isVeg"`
	IsDefault  bool   `json:"isDefault,omitempty"`
}

// DishOptionGroup is one Swiggy/Zomato-style customisation group on a dish: a variant group
// (Half / Full, single-select) or a modifier / add-on group (Extra Cheese, min 0 max 3).
type DishOptionGroup struct {
	ID        string       `json:"id"`
	Name      string       `json:"name"`
	NameTa    string       `json:"nameTa,omitempty"`
	MinSelect int          `json:"minSelect"`
	MaxSelect int          `json:"maxSelect"`
	Required  bool         `json:"required"`
	Options   []DishOption `json:"options"`
}

// StoreMenuSection is a seller-owned storefront section ("Starters", "Biryani & Combos"). It is
// independent of the platform taxonomy section headers.
type StoreMenuSection struct {
	SectionID string `json:"sectionId"`
	StoreID   string `json:"storeId"`
	Name      string `json:"name"`
	NameTa    string `json:"nameTa,omitempty"`
	SortOrder int    `json:"sortOrder"`
	IsActive  bool   `json:"isActive"`
}

// MenuDish is one directory.menus row (a vendor menu item; price in rupees). The display fields
// (Description/Emoji/DeliveryTime) mirror the app's SpecialDish card so the Food restaurant
// screens can leave the `@data/food/menus.ts` fixture (migration 0019). OriginalPrice is the MRP
// (list price) and is present only when authored — a discount is `MRP > Price`, never synthesized.
type MenuDish struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	Price         int64    `json:"price"`
	OriginalPrice *int64   `json:"mrp,omitempty"`
	IsVeg         *bool    `json:"isVeg,omitempty"`
	Cuisine       string   `json:"cuisine,omitempty"`
	Rating        *float64 `json:"rating,omitempty"`
	Image         string   `json:"image,omitempty"`
	Description   string   `json:"description,omitempty"`
	Emoji         string   `json:"emoji,omitempty"`
	DeliveryTime  string   `json:"deliveryTime,omitempty"`
	// Menu taxonomy placement (0124): the section header + leaf sub-category the dish is filed under,
	// with their resolved names, so the customer app can group the menu by section → sub-category.
	SectionID       string `json:"sectionId,omitempty"`
	SubCategoryID   string `json:"subCategoryId,omitempty"`
	SectionName     string `json:"sectionName,omitempty"`
	SubCategoryName string `json:"subCategoryName,omitempty"`
	DietaryType     string `json:"dietaryType,omitempty"`
	// Tamil display copy (0108). Empty means "not translated" → the app falls back to English.
	NameTA        string `json:"nameTa,omitempty"`
	DescriptionTA string `json:"descTa,omitempty"`
	// Selling window (0195), evaluated at read time from the venue hours + the dish's own slots.
	AvailabilitySlots []storehours.TimeSlot `json:"availabilitySlots"`
	IsAvailableNow    bool                  `json:"isAvailableNow"`
	NextAvailableAt   string                `json:"nextAvailableAt,omitempty"`
	// AttributeOptionIDs are the superadmin-defined facet options the seller applied (0138): Patty,
	// Cheese Type, Bun, Dosa Style, etc. The customer filter drawer reads these; optional on a dish.
	AttributeOptionIDs []string `json:"attributeOptionIds,omitempty"`
	// Attributes is the same selection resolved to human labels (group + option), ordered by the
	// group's then the option's display order, so the app renders specification badges without a
	// second taxonomy read. Empty = the dish carries no facet tags.
	Attributes []DishAttribute `json:"attributes,omitempty"`
	// StoreSectionID/Name place the dish in the shop's own menu section ("Starters"), ordered before
	// the taxonomy grouping on the customer menu.
	StoreSectionID   string `json:"storeSectionId,omitempty"`
	StoreSectionName string `json:"storeSectionName,omitempty"`
	// VariantGroups (Half / Full) and ModifierGroups (add-ons) are the dish's customisation groups.
	VariantGroups  []DishOptionGroup `json:"variantGroups,omitempty"`
	ModifierGroups []DishOptionGroup `json:"modifierGroups,omitempty"`
	// InStock mirrors the seller's In stock / Out of stock toggle. The app disables ordering when false.
	InStock bool `json:"inStock"`
}

// Review is one product review row, JSON shaped for ReviewRow.
type Review struct {
	ID        string `json:"id"`
	ProductID string `json:"productId"`
	App       App    `json:"app"`
	User      string `json:"user"`
	Avatar    string `json:"avatar,omitempty"`
	Rating    int64  `json:"rating"`
	Comment   string `json:"comment"`
	Date      string `json:"date"`
}

// VendorReview is the public projection of reviews.vendor_reviews — no user_id/order_ids.
type VendorReview struct {
	ID       string `json:"id"`
	VendorID string `json:"vendorId"`
	App      App    `json:"app"`
	UserName string `json:"userName"`
	Rating   int64  `json:"rating"`
	Comment  string `json:"comment"`
	Date     string `json:"date"`
}

// OrderFeedback is one post-delivery order feedback row. user_id is never part of the public
// projection; the handler returns only the caller's own row.
type OrderFeedback struct {
	OrderID   string `json:"orderId"`
	Rating    int64  `json:"rating"`
	Comment   string `json:"comment"`
	UpdatedAt string `json:"updatedAt,omitempty"`
}

// SduiSection is one ID-only screen section, stored in that screen's Postgres document
// (admins.sdui_layout_versions.payload.sections).
type SduiSection struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Subtitle string `json:"subtitle,omitempty"`
	Accent   string `json:"accent"`
	// FillMode decides how the compile pass fills the rail (super-admin choice, default pinned):
	//   "" / "pinned" — serve ProductIDs exactly (legacy behaviour);
	//   "pinned_auto"  — pinned first, then the newest approved products of the district up to Limit;
	//   "auto"         — ignore ProductIDs, serve only the newest approved products up to Limit.
	FillMode string `json:"fillMode,omitempty"`
	// Limit bounds an auto-filled rail (auto / pinned_auto). Zero means the rail's default limit.
	Limit int `json:"limit,omitempty"`
	// Kind is the locked native widget preset the section renders as on the phone (productRail,
	// chipGrid, …). Empty on legacy documents, where the client uses the id.
	Kind string `json:"kind,omitempty"`
	// Preset carries the locked geometry metadata published with the kind ({"columns":3}, {"ratio":"7:2"}).
	// Display metadata only — never money, never a second data source.
	Preset map[string]any `json:"preset,omitempty"`
	// TaxonomyCategoryIDs narrows an auto-filled rail/grid to those taxonomy.categories leaves. A
	// section that sets it is filled from live catalog rows; its pinned ids are dropped.
	TaxonomyCategoryIDs []string `json:"taxonomyCategoryIds,omitempty"`
	// HideWhenEmpty collapses a dynamic section to 0px when the shopper's district resolves no rows.
	// nil means the compile pass decides (true for every auto-filled section).
	HideWhenEmpty *bool `json:"hideWhenEmpty,omitempty"`
	// TitleTa is the Tamil section headline. The app prefers it when the shopper's locale is `ta`
	// and `Title` otherwise.
	TitleTa string `json:"titleTa,omitempty"`
	// TitleI18n / SubtitleI18n / SeeAllLabelI18n are the five-language maps the Studio authors
	// (0214): {"en": …, "ta": …, "kn": …, "hi": …, "ml": …}. The compile pass resolves them into
	// Title / Subtitle / SeeAllLabel for the requested `?locale=`, falling back to English when a
	// language is blank — one published layout serves all five languages and the phone never has to
	// pick. A payload authored before these maps existed keeps its plain fields.
	TitleI18n       map[string]string `json:"titleI18n,omitempty"`
	SubtitleI18n    map[string]string `json:"subtitleI18n,omitempty"`
	SeeAllLabelI18n map[string]string `json:"seeAllLabelI18n,omitempty"`
	// SeeAllLabel / SeeAllRoute are the section's trailing CTA ("See all" → a deep link). Empty
	// means the section renders no CTA.
	SeeAllLabel string `json:"seeAllLabel,omitempty"`
	SeeAllRoute string `json:"seeAllRoute,omitempty"`
	// Sort orders the rows the compile pass resolves for this section: "" / "newest" | "discount" |
	// "top_rated" | "price_asc". Pinned ids keep the admin's order; the sort only ranks live rows.
	Sort string `json:"sort,omitempty"`
	// ActiveFrom / ActiveTo are an IST dayparting window ("HH:MM", 24h). A section outside it is
	// omitted from the feed. Both empty means always live; one set means open-ended on that side.
	ActiveFrom string `json:"activeFrom,omitempty"`
	ActiveTo   string `json:"activeTo,omitempty"`
	// ActiveWindows are the section's IST selling windows (migration 0195 slot semantics). Empty
	// means the section is live all day, 00:00–23:59; non-empty means it is live while the current
	// IST time is inside ANY one window, so a breakfast + dinner section is one row, not two copies
	// of the same title and CTA. When set, it replaces ActiveFrom/ActiveTo for liveness.
	ActiveWindows []storehours.TimeSlot `json:"activeWindows,omitempty"`
	// MaxDistanceKm bounds the section to rows whose store is within that straight-line band of the
	// shopper's lat/lng. Zero means the 25 km service radius default on located requests for every
	// item/store section (product, dish, store and recently-viewed rails); a non-zero value is the
	// authored band. Evaluated only when the request carries both coords, and only on sections that
	// list items or shops — the phone never filters these client-side.
	MaxDistanceKm float64 `json:"maxDistanceKm,omitempty"`
	// InlineAds turns inline sponsored ads on for this rail (0208). nil means ON: every organic
	// product/food rail interleaves up to four bought items unless the Studio turned it off.
	// There is no per-rail count and no placement choice — the engine owns both.
	InlineAds *bool `json:"inlineAds,omitempty"`
	// DistrictIDs restricts the section to those district codes. Empty means every district.
	DistrictIDs []string       `json:"districtIds,omitempty"`
	ProductIDs  []string       `json:"productIds"`
	StoreIDs    []string       `json:"storeIds,omitempty"`
	Chips       []SduiChip     `json:"chips,omitempty"`
	Campaigns   []SduiCampaign `json:"campaigns,omitempty"`
	// Vertical / Screen is the surface the section belongs to ("home" | "mart" | "food" | "pharma").
	// Empty means the feed derives it from the id prefix, exactly as before.
	Vertical string `json:"vertical,omitempty"`
	Screen   string `json:"screen,omitempty"`
	// Hidden keeps a section in the document while removing it from every compiled feed, so the
	// Studio's visibility toggle survives publish + reload instead of deleting the row.
	Hidden bool `json:"hidden,omitempty"`
}

// SduiCampaign is one editorial vendor campaign carried by a Home section (ID-only refs to a
// directory store + its catalog products). The gateway compiles it (joins store + products) into the
// anon `GET /home/campaigns(/{id})` projection — never a money-bearing row in the doc itself.
type SduiCampaign struct {
	ID         string   `json:"id"`
	StoreID    string   `json:"storeId"`
	ProductIDs []string `json:"productIds"`
	Carousel   int      `json:"carousel"`
}

// CampaignView is a compiled editorial campaign: the ID-only definition joined to its store and
// products. Display-only (no counters) — the anon merchandising read for the Home "Deals of the day"
// drill-in, distinct from the seller-scoped ads.campaigns hero control plane.
type CampaignView struct {
	ID       string    `json:"id"`
	Carousel int       `json:"carousel"`
	StoreID  string    `json:"storeId"`
	Store    *Store    `json:"store,omitempty"`
	Products []Product `json:"products"`
}

// SduiChip is a filter-feed chip (ID-only product refs).
type SduiChip struct {
	ID         string   `json:"id"`
	Label      string   `json:"label"`
	Accent     string   `json:"accent"`
	ProductIDs []string `json:"productIds"`
	// LabelI18n is the five-language map of the chip label (0214), resolved per `?locale=` at
	// compile time exactly like a section title.
	LabelI18n map[string]string `json:"labelI18n,omitempty"`
}

// MediaAsset is a media.assets registry row: the single SQL identity for an image whose bytes live in
// Cloudflare R2. `Key` is the immutable object key; `URL` is the resolved CDN URL (PUBLIC assets only).
// PRIVATE assets (Rx/KYC) never carry a public URL — callers request a short-lived presigned GET.
type MediaAsset struct {
	ID        string `json:"id"`
	OwnerType string `json:"ownerType,omitempty"`
	OwnerID   string `json:"ownerId,omitempty"`
	Kind      string `json:"kind"`
	Bucket    string `json:"bucket,omitempty"`
	Key       string `json:"key,omitempty"`
	URL       string `json:"url,omitempty"`
	Mime      string `json:"mime,omitempty"`
	Bytes     int64  `json:"bytes,omitempty"`
	Width     *int   `json:"width,omitempty"`
	Height    *int   `json:"height,omitempty"`
	Hash      string `json:"hash,omitempty"`
	Status    string `json:"status"`
	CreatedBy string `json:"createdBy,omitempty"`
	CreatedAt string `json:"createdAt,omitempty"`
}

// MediaUploadResponse is the body every upload route answers ({assetId,key,url,...}): the map
// literals in media/handler.go and contractgen's MediaUploadResponse TS interface must stay in step.
type MediaUploadResponse struct {
	AssetID   string `json:"assetId"`
	Key       string `json:"key"`
	Bucket    string `json:"bucket,omitempty"`
	URL       string `json:"url,omitempty"`
	UploadURL string `json:"uploadUrl,omitempty"`
	PublicURL string `json:"publicUrl,omitempty"`
	ExpiresIn int    `json:"expiresIn,omitempty"`
	Width     int    `json:"width,omitempty"`
	Height    int    `json:"height,omitempty"`
	Bytes     int    `json:"bytes,omitempty"`
	Status    string `json:"status,omitempty"`
}

// MediaReader resolves a media asset id (or its object key) to its registry row (implemented by
// internal/media). Owning contexts (catalog/directory) use it to link an uploaded asset into their
// `*_key`/`*_asset_id` columns without importing the media package (boundary rule §2).
type MediaReader interface {
	ByID(ctx context.Context, id string) (MediaAsset, bool, error)
	ByKey(ctx context.Context, key string) (MediaAsset, bool, error)
}

// ErrPhotoNotClaimable marks a shop-photo id that is neither a claimable draft nor a public image
// this owner already holds: a guessed id, a private KYC document, or another shop's photo. It is a
// typed error so the seller handler can answer the merchant's one recovery step (re-upload the
// photos) instead of a 500 that names no cause.
var ErrPhotoNotClaimable = errors.New("media: photo is not claimable")

// PhotoClaimer promotes pre-uploaded DRAFT shop photos to ACTIVE and links them to the row that now
// owns them (implemented by internal/media). A shop-front photo is uploaded before its seller/
// inquiry row exists (the client only learns the row id after the create call), so the create path
// claims the drafts inside its own transaction.
//
// An id is claimable when it is a PUBLIC AVIF asset that is still a DRAFT, or one the SAME owner
// already holds ACTIVE — a merchant resubmitting a rejected application, or a second shop of one
// account attaching the gallery it already published. Claim returns the object keys in the same
// order as ids and fails with ErrPhotoNotClaimable when any id is unknown or in the wrong state, so
// a forged id can never attach another merchant's image.
type PhotoClaimer interface {
	Claim(ctx context.Context, q Querier, ids []string, ownerType, ownerID string) (keys []string, err error)
}

// ProductReader reads catalog products (implemented by internal/catalog).
type ProductReader interface {
	ByID(ctx context.Context, id string) (Product, bool, error)
	ByIDs(ctx context.Context, ids []string) ([]Product, error)
	Search(ctx context.Context, q, app, district string, limit int) ([]Product, error)
}

// ProductFeeder is the optional district-scoped read set the SDUI rails use to fill a section
// beyond its admin-pinned ids (implemented by internal/catalog; a reader that does not implement it
// simply serves the pinned ids alone). district may be empty — callers then get the nationwide
// newest order instead of a hard error, so an unresolved address never blanks Home.
type ProductFeeder interface {
	// ByIDsScoped is ByIDs restricted to the shopper's district (empty district = unscoped).
	ByIDsScoped(ctx context.Context, ids []string, district string) ([]Product, error)
	// NewestApproved lists ACTIVE products of one app in the district, newest approval first.
	// taxonomyCategoryIDs narrows the read to those taxonomy.categories rows and their subtree (a
	// picked root category matches its child leaves); empty means every subcategory, so a rail
	// without a curated leaf list still fills. An empty app means every active sub-app, which is
	// how a rail authored on Main Home merchandises across MART/FOOD/PHARMA.
	NewestApproved(ctx context.Context, app, district string, taxonomyCategoryIDs []string, limit int) ([]Product, error)
	// NewestDiscounted is NewestApproved for rows priced below their MRP (mrp_paisa > price).
	NewestDiscounted(ctx context.Context, app, district string, taxonomyCategoryIDs []string, limit int) ([]Product, error)
}

// StoreFeeder is the optional district-scoped store read the dining rails use to drop their pinned
// venue ids and rank the district's live restaurants. A reader that does not implement it keeps the
// pinned-only behaviour.
// StoreFeeder ranks a district's stores for the auto-filled dining rails.
type StoreFeeder interface {
	// TopRatedStores lists live stores of one app in the district ordered by rating then recency,
	// keeping only those with at least minDishes ACTIVE dishes on file. taxonomyCategoryIDs
	// narrows a FOOD read to the restaurants that actually serve one of those taxonomy.categories
	// rows (a picked section matches the dishes filed under any of its leaves); empty means every
	// restaurant with a menu, which is what a rail without a curated scope wants.
	TopRatedStores(ctx context.Context, app, district string, taxonomyCategoryIDs []string, minDishes, limit int) ([]Store, error)
}

// SponsoredSource lists the servable inline ads for one district (implemented by internal/ads over
// ads.ad_order_items + its schedule/budget/store/district gates). vertical "" means every catalog app,
// which is what Main Home merchandises.
type SponsoredSource interface {
	LiveInline(ctx context.Context, vertical, district string) ([]SponsoredAd, error)
}

// SponsoredAd is one servable inline ad joined to its catalog/directory row: the slot it was bought
// through, the item a rail can inject, and the display fields the card needs. Money is display-only
// (Price/MRP in rupees, like Product); ImpressionToken is the HMAC proof a click redeems.
type SponsoredAd struct {
	SlotID          string
	SellerID        string
	ProductID       string
	// ItemType is PRODUCT (catalog.products, MART/PHARMA) or DISH (directory.menus, FOOD).
	ItemType string
	// Vertical is the catalog app the item belongs to (MART / FOOD / PHARMA).
	Vertical         string
	Placement        string
	StoreID          string
	StoreName        string
	Name             string
	NameTA           string
	Image            string
	Emoji            string
	Price            int64 // rupees
	OriginalPrice    *int64
	Rating           *float64
	SubCategoryID    string
	ParentCategoryID string
	OpenTime         string
	CloseTime        string
	// The serving shop's manual pause (0199) and its resolved orderable flag. Serve never picks a
	// paused shop; the flag travels so a sponsored card already compiled can grey in place.
	ManualClosed    bool
	IsOpen          bool
	Availability     []storehours.TimeSlot
	ImpressionToken  string
}

// ProductSalesRanker returns recent paid-order unit volume per product id (implemented by
// catalog.Repo over checkout.order_items). Backs the "most_bought" rail sort.
type ProductSalesRanker interface {
	SalesCounts(ctx context.Context, productIDs []string) (map[string]int64, error)
}

// DishReader reads directory menus (implemented by internal/directory). It is optional on the SDUI
// service: without it the Food rail serves its pinned ids only.
type DishReader interface {
	// NewestDishes lists ACTIVE, in-stock dishes of live stores in the district, newest approval
	// first. taxonomyCategoryIDs narrows the read to those taxonomy.categories rows: a leaf id
	// matches the dishes filed under it, and a root (section) id matches the dishes filed under any
	// of its leaves, so a rail can scope either a sub-category or a whole section. Empty means every
	// dish of the district.
	NewestDishes(ctx context.Context, district string, taxonomyCategoryIDs []string, limit int) ([]DishCard, error)
	// CuisinePills lists the cuisines with ACTIVE dishes in the district, most dishes first.
	CuisinePills(ctx context.Context, district string, limit int) ([]CuisinePill, error)
}

// DishSearcher is the optional full-text read over directory.menus (implemented by
// internal/directory). /search uses it so a dish a seller created in /seller/menus is findable by
// name, Tamil name, phonetic alias, cuisine or its taxonomy section/sub-category — the three things
// the catalogue FTS can never see. Rows come back Product-shaped with IsDish set, so one result list
// carries both products and dishes without a second envelope.
type DishSearcher interface {
	// SearchDishes matches ACTIVE, in-stock dishes of live FOOD shops in the district. query is one
	// typed term; an empty query means "no text filter" (a leaf drill-in). categoryID matches the
	// dish's section root or that leaf itself, subCategoryID matches the leaf only.
	SearchDishes(ctx context.Context, query, district, categoryID, subCategoryID string, limit int) ([]Product, error)
	// VoiceSearchDishes is SearchDishes for up to three STT alternatives, so a spoken Tamil or
	// English name matches the dish's name, Tamil name or phonetic alias.
	VoiceSearchDishes(ctx context.Context, candidates []string, district string, limit int) ([]Product, error)
}

// DishCard is one ACTIVE menu dish flattened for a Home rail card. It carries its venue so the card
// can name the restaurant without a second read.
type DishCard struct {
	DishID   string   `json:"id"`
	VenueID  string   `json:"venueId"`
	Venue    string   `json:"venue,omitempty"`
	Name     string   `json:"name"`
	NameTA   string   `json:"nameTa,omitempty"`
	Price    int64    `json:"price"`
	Original *int64   `json:"originalPrice,omitempty"`
	Image    string   `json:"image,omitempty"`
	Cuisine  string   `json:"cuisine,omitempty"`
	IsVeg    *bool    `json:"isVeg,omitempty"`
	Rating   *float64 `json:"rating,omitempty"`
	InStock  bool     `json:"inStock"`
	// Menu taxonomy placement (0124): the leaf sub-category the dish is filed under and the section
	// header it belongs to, resolved server-side from the same join the venue menu uses, so a rail
	// card and the restaurant page group a dish the same way.
	SectionID       string `json:"sectionId,omitempty"`
	SectionName     string `json:"sectionName,omitempty"`
	SubCategoryID   string `json:"subCategoryId,omitempty"`
	SubCategoryName string `json:"subCategoryName,omitempty"`
	// Selling window (0195), evaluated at read time from the venue hours + the dish's own slots.
	AvailabilitySlots []storehours.TimeSlot `json:"availabilitySlots"`
	IsAvailableNow    bool                  `json:"isAvailableNow"`
	NextAvailableAt   string                `json:"nextAvailableAt,omitempty"`
	// OpenTime/CloseTime mirror the venue's IST window so a cached rail card can re-evaluate
	// IsAvailableNow when it is served (the same reason Product carries them).
	OpenTime  string `json:"openTime,omitempty"`
	CloseTime string `json:"closeTime,omitempty"`
	// The venue's manual switch (0199) and the resolved orderable flag, so a cached rail card can
	// grey a paused kitchen without a second venue read.
	ManualClosed bool `json:"manualClosed"`
	IsOpen       bool `json:"isOpen"`
	// Injected sponsored dish (0208): the same three fields a sponsored Product carries — the "Ad"
	// pill's server-side flag, the slot a click bills through and the impression token it redeems.
	IsSponsored     bool   `json:"isSponsored,omitempty"`
	SlotID          string `json:"slotId,omitempty"`
	ImpressionToken string `json:"impressionToken,omitempty"`
}

// CuisinePill is one Food cuisine/category pill: the label a shopper taps and the id the drill-in
// filters by.
type CuisinePill struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Count int    `json:"count"`
}

// StoreReader reads directory stores (implemented by internal/directory).
type StoreReader interface {
	ByApp(ctx context.Context, app string) ([]Store, error)
	ByID(ctx context.Context, id string) (Store, bool, error)
	ByIDs(ctx context.Context, ids []string) ([]Store, error)
}

// LayoutSource reads a screen's published SDUI section plane for the PAN_INDIA scope (implemented by
// internal/sdui over Postgres admins.sdui_layout_versions). It returns the layout version alongside
// the sections so the gateway can emit a stable ETag per publish. A screen's sections live in that
// screen's own document, so `vertical` selects the document as well as the feed.
type LayoutSource interface {
	Home(ctx context.Context, vertical string) ([]SduiSection, int64, error)
}

// DistrictLayoutSource optionally resolves the same document for one district. A district with its
// own published document shadows PAN_INDIA; one without keeps the global document.
type DistrictLayoutSource interface {
	HomeFor(ctx context.Context, vertical, district string) ([]SduiSection, int64, error)
}

// ErrLayoutNotFound marks a missing layout document so callers can fall back to the global one.
var ErrLayoutNotFound = errors.New("sdui: layout not found")

// Querier is the row-returning handle shared by the Postgres pool and a pgx.Tx, so a context can
// run a write (e.g. a stock decrement) inside the same DB transaction as a second context's insert.
// `*db.Pool` (pgxpool.Pool) and `pgx.Tx` both implement it.
type Querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// StockWriter repairs or verifies the in_stock availability of a listing (implemented by
// internal/cartstock). It runs on the caller-provided Querier so checkout can update stock in the
// same transaction as the order insert — a failed insert rolls the stock update back instead of
// marking a listing in stock with no order. Future service: Go + DynamoDB (monolith-breakdown §1).
type StockWriter interface {
	EnsureInStock(ctx context.Context, q Querier, productID string) (ok bool, err error)
}

// StockReserveItem is one line requested for FEFO stock reservation at checkout.
type StockReserveItem struct {
	ProductID string
	Qty       int64
}

// LowStockAlert is one SKU whose stock_qty is at/below its threshold after reservation.
type LowStockAlert struct {
	StoreID   string `json:"storeId"`
	ProductID string `json:"productId"`
	Name      string `json:"name"`
	StockQty  int64  `json:"stockQty"`
	Threshold int64  `json:"threshold"`
}

// PurchaseGate derives rating eligibility from order history (implemented by
// internal/checkout, db-schema §7.7). Never a stored flag.
type PurchaseGate interface {
	PurchaseProof(ctx context.Context, userID, vendorID string) (eligible bool, orderIDs []string, err error)
}

// FeedbackGate derives post-delivery review/feedback eligibility from delivered order history
// (implemented by internal/checkout). Never a stored flag.
type FeedbackGate interface {
	ProductPurchaseProof(ctx context.Context, userID, productID string) (eligible bool, orderIDs []string, err error)
	OrderDeliveredProof(ctx context.Context, userID, orderID string) (eligible bool, err error)
}

// RewardsWriter applies an order's reward effect during checkout (implemented by internal/rewards).
// The server is the money-adjacent authority: the client is optimistic and reconciles via
// GET /rewards. chosen over a public reconcile endpoint so coins can never be forged. appBrand is
// the order's app_brand (MART / FOOD / PHARMA) and selects the per-vertical earn rate.
type RewardsWriter interface {
	Earn(ctx context.Context, userID, orderID string, paidRupees, coinsRedeemed int64, appBrand string) error
}

// RewardsPolicy exposes the app_brand on which coins may be redeemed (rewards.rates.redeem_app, a
// superadmin setting, default FOOD). Checkout rejects a redemption on any other app.
type RewardsPolicy interface {
	RedeemApp(ctx context.Context) string
}

// RewardsReader exposes the caller's coin balance so checkout can reject a redemption larger than
// the balance the server actually holds (implemented by internal/rewards). The ledger writer clamps
// the same value, but the payment amount must be settled against the clamped figure too.
type RewardsReader interface {
	Coins(ctx context.Context, userID string) (int64, error)
}

// RewardsCardReader exposes the caller's active streak discount card so checkout can settle the
// discount the client displayed. It returns 0 when there is no card or the card has expired.
type RewardsCardReader interface {
	ActiveDiscountCardPercent(ctx context.Context, userID string) (percent int64, cardID string, err error)
}

// RewardsCardConsumer clears a discount card after it has been used, so it can never discount a
// second order. It is best-effort after the order commits; a miss only leaves the card reusable.
type RewardsCardConsumer interface {
	ConsumeDiscountCard(ctx context.Context, userID, cardID string) error
}

// CouponValidation is the server-authoritative verdict on a coupon code for a given cart. Money is
// paisa internally; the HTTP layer projects whole rupees. Reason is a machine code when invalid
// (not_found|inactive|expired|wrong_sector|wrong_state|min_order) and empty when valid.
type CouponValidation struct {
	Valid            bool
	Reason           string
	Code             string
	ValuePercent     int
	MaxDiscountPaisa int64
	MinOrderPaisa    int64
	DiscountPaisa    int64 // server-computed: min(subtotal*valuePercent, maxDiscount)
	FreeDelivery     bool
}

// CouponValidator validates a coupon code against an app/sector, state and cart subtotal
// (implemented by internal/promo). Checkout is the money authority: it calls this both for the
// public preview endpoint and again at order settlement — the client never dictates the discount.
type CouponValidator interface {
	ValidateCoupon(ctx context.Context, code, app, stateCode string, subtotalPaisa int64) (CouponValidation, error)
}

// ActiveDiscount is the best live festival discount for one product — a percent off the catalog
// price, derived from a LIVE campaign + APPROVED opt-in capped by sector policy (db-schema §7).
type ActiveDiscount struct {
	ProductID       string `json:"productId"`
	CampaignID      string `json:"campaignId"`
	DiscountPercent int    `json:"discountPercent"`
}

// DiscountReader returns the active festival discount per requested product (implemented by
// internal/promo). Checkout calls it to re-price authoritatively, so a shopper is charged the same
// festival price the app overlays — the client never dictates the discounted amount.
type DiscountReader interface {
	ActiveDiscounts(ctx context.Context, productIDs []string) ([]ActiveDiscount, error)
}

// AdAttributor records a closed-loop ad conversion (implemented by internal/ads). Checkout calls it
// best-effort after an order commits, crediting the last-clicked sponsored slot with the order's
// rupee value (so the seller board can show revenue generated from ad clicks).
type AdAttributor interface {
	AttributeOrder(ctx context.Context, slotID string, revenuePaisa int64) error
}

// AuditEntry is one admins.audit_logs row (who did what to which entity). Before/After are opaque
// JSON snapshots, guarded ≤ 8 KB at the DB.
type AuditEntry struct {
	ActorID   string
	ActorRole string
	Action    string
	Entity    string
	EntityID  string
	Before    json.RawMessage
	After     json.RawMessage
}

// AuditWriter records a partner-console mutation (implemented by internal/admins). Every mutation
// in a partner context should write one row; the caller never trusts a client-supplied actor.
type AuditWriter interface {
	Audit(ctx context.Context, e AuditEntry) error
}

// Notifier enqueues a durable user-facing notification (implemented by internal/notifications).
// Contexts that trigger a customer event (pharma Rx READY, order status) call this; delivery
// (push/polling) is drained by the notifications context. data must stay PII-free.
type Notifier interface {
	Enqueue(ctx context.Context, userID, kind, title, body string, data map[string]any) error
	// EnqueueMany enqueues one notification to many users in a single write. Implementations must
	// skip recipients that have no deliverable push token: such a row would stay PENDING forever
	// (the drain only claims token-backed rows) and would bloat the shared outbox scan. Used for
	// board-broadcast nudges where the board itself remains the source of truth.
	EnqueueMany(ctx context.Context, userIDs []string, kind, title, body string, data map[string]any) error
	// EnqueueManyInbox is EnqueueMany for a district-wide audience: every listed recipient gets an
	// inbox row, and only those with a push token are left PENDING for the drain. Recipients without
	// a token get a 'SENT' row (in-app only) so a tokenless user still sees the notification in the
	// app instead of being silently dropped — without ever queueing a row the drain cannot resolve.
	EnqueueManyInbox(ctx context.Context, userIDs []string, kind, title, body string, data map[string]any) error
	// EnqueueSeller fans a notification out to every active portal login that owns one of the
	// given stores. Used for the seller app's new-order ping (no customer PII in data).
	EnqueueSeller(ctx context.Context, storeIDs []string, kind, title, body string, data map[string]any) error
	// EnqueueSellerAccount fans a notification out to every active owner portal login of one
	// seller, whether or not the account owns a shop yet. Unlike EnqueueSeller (keyed by store),
	// this still reaches an onboarding seller whose shop is not published; used for document
	// requests and other account-level asks.
	EnqueueSellerAccount(ctx context.Context, sellerID, kind, title, body string, data map[string]any) error
}

// SellerLogin is the outcome of auto-provisioning a SELLER portal login when an application is
// approved. TemporaryPassword is a one-time plaintext shown to the approving admin and is never
// persisted or logged; it is empty when an existing login was reused or provisioning was skipped.
type SellerLogin struct {
	UserID            string `json:"userId,omitempty"`
	Email             string `json:"email,omitempty"`
	TemporaryPassword string `json:"temporaryPassword,omitempty"`
	Created           bool   `json:"created"`
	Skipped           bool   `json:"skipped,omitempty"`
	Reason            string `json:"reason,omitempty"`
	// ExistingSellerID / ExistingUserID name the other seller's live login that already owns the
	// requested email, set on a refusal so the superadmin console can offer the one-click override
	// (0209). Both are empty when nothing collided, and for an admin or staff login — those are
	// never overridable.
	ExistingSellerID string `json:"existingSellerId,omitempty"`
	ExistingUserID   string `json:"existingUserId,omitempty"`
	// ReassignedFromSellerID is the seller that owned the login before a force override moved it to
	// the requested account and reset its password. Empty on every other outcome.
	ReassignedFromSellerID string `json:"reassignedFromSellerId,omitempty"`
	// RelinkedFromSellerID is the EMPTY account shell (0 shops) that owned the login before the
	// approval re-linked it to the newly approved seller, keeping the merchant's password. Empty on
	// every other outcome.
	RelinkedFromSellerID string `json:"relinkedFromSellerId,omitempty"`
}

// SellerLoginProvisioner auto-creates a scoped SELLER portal credential on approval (implemented by
// internal/portal). Provisioning must be idempotent: a seller that already has this login is reused,
// never duplicated or re-passworded. forceOverride is the superadmin's deliberate override of an
// email that already belongs to ANOTHER seller's login: that row is reassigned to this seller and
// reset with a fresh password. It never applies to an admin or staff login.
type SellerLoginProvisioner interface {
	ProvisionSellerLogin(ctx context.Context, sellerID, email, displayName string, forceOverride bool) (SellerLogin, error)
	// CheckSellerLoginConflict is the read-only half of the provisioner: it reports the live login that
	// already owns email without creating, reassigning or resetting anything. An approval asks it BEFORE
	// it commits, because activating a seller whose login can only be skipped leaves an ACTIVE account
	// with nothing to sign in with. Skipped=false means the address is free (or already this seller's
	// own login); Skipped=true with ExistingSellerID names the other seller's owner login — the one
	// collision a superadmin can merge or transfer instead of stranding the account.
	CheckSellerLoginConflict(ctx context.Context, sellerID, email string) (SellerLogin, error)
}

// Sub-user invite/credential errors (portal implements the provisioner; sellers maps them to HTTP).
var (
	ErrSubUserEmailInUse = errors.New("contracts: sub-user email already has a portal login")
	ErrWeakPassword      = errors.New("contracts: password does not meet the policy")
)

// SubUserLogin is the input for minting a seller staff credential when an invite is accepted. The
// password is chosen by the invitee; it is hashed immediately and never persisted or logged.
type SubUserLogin struct {
	SellerID    string
	SubUserID   string
	Email       string
	DisplayName string
	Password    string
	SubRole     string // STAFF | VIEWER
}

// SubUserLoginResult is the created/reused credential identity (never the password).
type SubUserLoginResult struct {
	UserID string `json:"userId"`
	Email  string `json:"email"`
}

// SubUserProvisioner mints and deactivates a seller sub-user portal credential (implemented by
// internal/portal, which owns admins.portal_users). Create is idempotent by SubUserID.
type SubUserProvisioner interface {
	// EmailInUse reports whether the email already belongs to any portal login (the global
	// one-person-one-role gate), so an invite can be rejected before it is stored.
	EmailInUse(ctx context.Context, email string) (bool, error)
	CreateSubUserLogin(ctx context.Context, in SubUserLogin) (SubUserLoginResult, error)
	DeactivateSubUser(ctx context.Context, subUserID string) error
}

// Drainer runs one synchronous notification-outbox drain (implemented by notifications.Worker). The
// admin endpoint uses it as a manual trigger when no background worker is deployed.
type Drainer interface {
	DrainOnce(ctx context.Context) error
}

// PushNudger asks the outbox drain worker to deliver now instead of on its next tick. A ring push
// has a 45s TTL against a 30s tick, so an un-nudged call could land too late to answer. Implemented
// by notifications.Worker; nil (non-blocking, no-op) when no worker runs.
type PushNudger interface {
	Nudge()
}

// Sweeper runs one media GC pass — deletes orphaned DRAFT assets (R2 object + registry row) past the
// draft TTL (implemented by media.Sweeper). The admin endpoint uses it as a manual trigger when no
// background worker is deployed; it returns the number of assets reclaimed.
type Sweeper interface {
	SweepOnce(ctx context.Context) (int, error)
}

// AuditPurger runs one audit-log retention pass (implemented by internal/admins.Purger). The
// SUPER_ADMIN endpoint uses it as a manual trigger; main.go schedules the daily 00:00 IST pass via
// Purger.Run. It returns the number of rows purged. 0037 owns the batched DELETE.
type AuditPurger interface {
	PurgeOnce(ctx context.Context, actorID, actorRole string) (int, error)
}

// HomeSection is a compiled Home section (SduiSection + joined products/stores).
type HomeSection struct {
	SduiSection
	Products []Product `json:"products"`
	// Stores are the rows joined from the section's StoreIDs (dining rails). Empty for
	// product-only sections.
	Stores []Store `json:"stores,omitempty"`
	// Dishes are the ACTIVE menu dishes compiled into a Food rail (foodSpecials auto-fill). Empty
	// for a product/store-only section, so Mart and Home payloads are unchanged.
	Dishes []DishCard `json:"dishes,omitempty"`
	// Cuisines are the Food cuisine/category pills available in the shopper's district.
	Cuisines []CuisinePill `json:"cuisines,omitempty"`
}

// OrderOwnership reports whether a checkout order belongs to a user (implemented by checkout.Repo).
// The delivery context uses it to refuse cross-user delivery ratings and to notify the customer when
// their delivery completes.
type OrderOwnership interface {
	OrderOwnedBy(ctx context.Context, orderID, userID string) (bool, error)
	// CustomerUserID returns the auth user_id that owns the checkout order, or "" when unknown. The
	// delivery context uses it to enqueue an ORDER_DELIVERED notification to the customer.
	CustomerUserID(ctx context.Context, orderID string) (string, error)
}

// PrescriptionQuoteLine is one priced line of a seller's prescription quote (money in whole rupees).
type PrescriptionQuoteLine struct {
	ProductID string
	Name      string
	Qty       int64
	MRP       int64
	Price     int64
	Discount  int64
}

// PrescriptionQuote is the server-verified quote behind a customer accepting a prescription. The
// pharma context resolves it from its own tables; checkout turns it into a real order so the payment
// rail is reused (boundary rule §2 — checkout never imports pharma).
type PrescriptionQuote struct {
	ID               string
	UserID           string
	VendorID         string
	Fulfillment      string
	AddressID        string
	Status           string
	QuotedTotalPaisa int64
	PharmacistName   string
	PharmacistRegNo  string
	Lines            []PrescriptionQuoteLine
}

// PrescriptionQuoteReader resolves an owner-scoped prescription quote for checkout materialisation
// (implemented by pharma.Repo). ok=false when the Rx is absent or owned by another user.
type PrescriptionQuoteReader interface {
	QuoteForCheckout(ctx context.Context, id, userID string) (PrescriptionQuote, bool, error)
}

// DeliveryDispatchRequest is the internal order-ready → dispatch call. Checkout composes the
// customer drop (PII, server-side only) and the store pickup, then delivery owns candidate
// selection, assignment and the rider ping. Never logged.
type DeliveryDispatchRequest struct {
	CustomerOrderID   string
	StoreID           string
	StoreName         string
	StoreAddress      string
	StoreLatitude     float64
	StoreLongitude    float64
	StateCode         string
	CustomerName      string
	CustomerPhone     string
	CustomerAddress   string
	DropLatitude      float64
	DropLongitude     float64
	RequireOTP        bool
	PayoutAmountPaisa int64
	// CustomerUserID is the order owner; delivery uses it to enqueue the handover OTP notification.
	CustomerUserID string
}

// DeliveryDispatcher assigns a ready order to the best rider. Implemented by delivery.Handler.
// A nil error with assigned=false means no eligible rider; checkout must not fail the order.
type DeliveryDispatcher interface {
	DispatchOrder(ctx context.Context, req DeliveryDispatchRequest) (assigned bool, err error)
}

// PickupHandover is the seller-facing pickup code payload (0194). OTP is the 4-digit code the seller
// reads out and the rider types at the store; the seller console only renders it. Implemented by
// delivery.Handler so checkout never imports the delivery repo.
type PickupHandover struct {
	CustomerOrderID string    `json:"customerOrderId"`
	StopID          string    `json:"stopId"`
	OTP             string    `json:"otp"`
	ExpiresAt       time.Time `json:"expiresAt"`
}

// PickupHandoverIssuer mints (or re-shows) the seller pickup code for an active delivery job.
// Implemented by delivery.Handler; checkout maps a missing/closed pickup stop to 409.
type PickupHandoverIssuer interface {
	IssuePickupHandover(ctx context.Context, customerOrderID string) (PickupHandover, error)
}

// DeliveryCanceller follows an order cancellation into the delivery context (0194). Checkout calls it
// after committing CANCELLED/REJECTED so the rider's live job is cancelled before pickup or turned
// into a Return-to-Origin after pickup. Implemented by delivery.Handler.
type DeliveryCanceller interface {
	CancelForCustomerOrder(ctx context.Context, customerOrderID, reason string) error
}

// DeliveryReadyRetry re-runs the order-ready auto-dispatch for one PACKED order the delivery
// retry sweeper picked back up (0255). A PACKED order whose pack-time dispatch failed (no rider
// free, a Routes outage or a database error) is retried here instead of waiting for a human.
// Implemented by checkout.Handler, which owns the order context and composes the dispatch
// request (payment gate, handover OTP, per-store splits); delivery owns the ticker and the
// candidate query, so the two contexts stay one-directional. A nil error means the retry ran —
// the order itself is never moved by this call, and an error leaves it PACKED for the next tick.
type DeliveryReadyRetry interface {
	RetryOrderDispatch(ctx context.Context, customerOrderID string) error
}

// ErrSellerDeleting is returned when a customer adds to cart or places an order with a seller whose
// Super Admin deletion is queued (status PENDING_DELETION). The seller is already hidden; this stops
// the last race where a cached catalogue still lists their items.
var ErrSellerDeleting = errors.New("seller is being removed")

// SellerDeletionDrainer completes a seller's queued deletion once their live orders are terminal
// (implemented by sellers.Repo). Checkout calls it after a terminal status transition.
type SellerDeletionDrainer interface {
	DrainPurgeQueue(ctx context.Context) (int, error)
}

// SurgeRates is the server-owned surcharge card in paisa (delivery.payout_settings). Checkout reads
// it through SurgeReader so the customer bill and rider payout use one authoritative card without
// importing the delivery context.
type SurgeRates struct {
	NightPaisa    int64
	WeatherPaisa  int64
	FestivalPaisa int64
}

// SurgeReader exposes the surcharge card (implemented by delivery.Handler).
type SurgeReader interface {
	SurgeSettings(ctx context.Context) (SurgeRates, error)
}

// Weather error taxonomy returned by WeatherChecker.IsRaining.
// ErrWeatherProviderUnavailable is the DEGRADED class: a transient provider outage (network/HTTP/
// parse). Delivery pricing fails OPEN on it — the order proceeds on base + distance with the
// weather surge waived and the quote flagged degraded. The other two are FAIL-CLOSED: an operator
// must fix the wiring or top up the budget before delivery bills are computed.
var (
	ErrWeatherProviderUnavailable   = errors.New("weather: provider unavailable (degraded)")
	ErrWeatherProviderNotConfigured = errors.New("weather: provider not configured")
	ErrWeatherBudgetExhausted       = errors.New("weather: annual call budget exhausted")
)

// WeatherChecker resolves whether a zone is raining now (implemented by weather.Checker).
// Hard failures (disabled provider / exhausted budget) are matched by the sentinels above and must
// fail delivery pricing; a transient provider outage must be treated as degraded (see the error
// taxonomy). A nil checker or an empty cell returns false, nil — no zone data, so no rain surge.
type WeatherChecker interface {
	IsRaining(ctx context.Context, cellID string) (bool, error)
}

// Festival is the active super-admin festival window projection.
type Festival struct {
	ID         string
	Name       string
	SurgePaisa int64
}

// FestivalLookup resolves the active festival for a day (implemented by festival.Repo).
type FestivalLookup interface {
	ActiveFestival(ctx context.Context, day time.Time) (Festival, bool, error)
}


// SellerReadiness is the computed "Set up your shop" state of one seller account (0232). It is
// derived on every read from the seller row, its payout account, KYC documents, shops and the
// active legal document versions — never stored as a flag — so a missing GSTIN, an unverified phone
// or a stale agreement is reported the moment it becomes true. SetupComplete is the full verdict
// (no missing field or document, phone verified, agreements signed); CreationReady is the product
// and menu write gate — the phone verified and every agreement signed — so a missing GSTIN, a
// missing document or a bank detail never blocks a listing. The seller portal shows what is still
// missing as a reminder on the Notifications page only.
type SellerReadiness struct {
	SetupComplete bool `json:"setupComplete"`
	// CreationReady is true when the phone is verified and every active SELLER/ALL agreement is
	// signed at its current version, regardless of missing fields or documents.
	CreationReady bool `json:"creationReady"`
	// MissingFields names each business or shop field still to be filled in (`gstin`, `pan`,
	// `fssai_number`, `shop_pin`, …), in the order the setup screen renders them.
	MissingFields []string `json:"missingFields"`
	// MissingDocuments names each document still to be uploaded (`PASSBOOK`, `FSSAI`,
	// `DRUG_LICENSE`, `SHOP_PHOTO`).
	MissingDocuments []string `json:"missingDocuments"`
	// PhoneVerified is true only when sellers.sellers.otp_verified is true.
	PhoneVerified bool `json:"phoneVerified"`
	// TargetPhone is the canonical +91 number the Firebase phone OTP must verify.
	TargetPhone string `json:"targetPhone"`
	// AgreementsSigned is true only when every active SELLER/ALL legal document has been accepted
	// at its current version.
	AgreementsSigned bool `json:"agreementsSigned"`
	// PendingAgreementSlugs are the active documents whose current version is not yet accepted.
	PendingAgreementSlugs []string `json:"pendingAgreementSlugs"`
}

// SellerReadinessReader computes a seller's setup readiness (implemented by internal/sellers).
// The catalog and directory contexts use it to refuse a product or dish write while the shop is
// not set up, without importing the sellers package.
type SellerReadinessReader interface {
	Readiness(ctx context.Context, sellerID string) (SellerReadiness, error)
}

// LegalDocumentVersion is the slug → active version pair a seller's acceptance is checked against.
type LegalDocumentVersion struct {
	Slug    string
	Version int
}

// LegalCatalogue lists the active legal document versions one audience must accept (implemented by
// internal/legal). audience is SELLER (SELLER + ALL rows) or CUSTOMER (CUSTOMER + ALL rows).
type LegalCatalogue interface {
	ActiveVersions(ctx context.Context, audience string) ([]LegalDocumentVersion, error)
}
