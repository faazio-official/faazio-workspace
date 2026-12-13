// Package ads owns the seller-buyable inline ads plane (ads.ad_order_items, migration 0160 as
// reworked by 0208). Banners are NOT this context - they are SDUI layout widgets served by
// internal/sdui. A seller buys a scheduled campaign capped by a budget; only a unique valid click is
// billed, and the billed amount is deducted from the seller's sales payout (ads.sales_deductions) rather
// than from a prepaid wallet. Every mutation is audited. Non-PII business data, cached per district.
package ads

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/faazio/server/gateway/internal/platform/storehours"
	"github.com/jackc/pgx/v5"
)

// Slot is one legacy ads.sponsored_slots row (kept for audit/history and attribution).
type Slot struct {
	SlotID           string `json:"slotId"`
	SellerID         string `json:"sellerId"`
	ProductID        string `json:"productId"`
	Placement        string `json:"placement"`
	StateCode        string `json:"stateCode,omitempty"`
	Status           string `json:"status"`
	Impressions      int64  `json:"impressions"`
	Clicks           int64  `json:"clicks"`
	OrdersAttributed int64  `json:"ordersAttributed"`
	RequestedAt      string `json:"requestedAt"`
}

// LiveAd is one servable inline ad joined to its catalog/directory row. It is display data only (no
// seller money, no performance counters) plus the ids the phone needs to measure: the slot it was bought
// through and the HMAC impression token that makes a click billable.
type LiveAd struct {
	SlotID          string `json:"slotId"`
	SellerID        string `json:"sellerId"`
	ProductID       string `json:"productId"`
	ItemType        string `json:"itemType"`  // PRODUCT | DISH
	Placement       string `json:"placement"` // SECTOR_RAIL (the single inline placement)
	StoreID         string `json:"storeId,omitempty"`
	Name            string `json:"name"`
	NameTA          string `json:"nameTa,omitempty"`
	ImageURL        string `json:"image,omitempty"`
	Emoji           string `json:"emoji,omitempty"`
	PricePaisa      int64  `json:"pricePaisa"`
	MRPPaisa        *int64 `json:"mrpPaisa,omitempty"`
	Rating          *float64 `json:"rating,omitempty"`
	SubCategoryID   string `json:"subCategoryId,omitempty"`
	ParentCategory  string `json:"parentCategoryId,omitempty"`
	StoreName       string `json:"storeName,omitempty"`
	Vertical        string `json:"app,omitempty"`
	OpenTime        string `json:"openTime,omitempty"`
	CloseTime       string `json:"closeTime,omitempty"`
	// The serving store's manual pause (0199) and its resolved orderable flag. A paused shop never
	// serves an ad (serve filters it), but the flag still travels so a card already on screen can
	// grey the sponsored tile the moment the shop pauses.
	ManualClosed    bool   `json:"manualClosed"`
	IsOpen          bool   `json:"isOpen"`
	// 0213: the pause expiry and the temporary hours override the serving shop is under, so the tile
	// greyed by "paused" can also say when it lifts.
	PausedUntil       string `json:"pausedUntil,omitempty"`
	OpenOverrideUntil string `json:"openOverrideUntil,omitempty"`
	Availability      []storehours.TimeSlot `json:"availabilitySlots"`
	ImpressionToken string `json:"impressionToken,omitempty"`
}

// RecordResult reports what a measured event did. Impressions never bill; a click bills only when it is
// the first click for this subject/order/product on the IST day and the campaign can pay for it.
type RecordResult struct {
	Recorded  bool  `json:"recorded"`
	Billed    bool  `json:"billed"`
	CostPaisa int64 `json:"costPaisa"`
}

// isoTime formats an optional instant for the wire, so a served tile can omit the field instead of
// publishing an empty string a client would parse as a date.
func isoTime(at *time.Time) string {
	if at == nil {
		return ""
	}
	return at.UTC().Format(time.RFC3339)
}

// Rate is one ads.rate_card row. Sector "" means the placement-wide fallback.
type Rate struct {
	Placement     string `json:"placement"`
	Sector        string `json:"sector"`
	CPCPaisa      int64  `json:"cpcPaisa"`
	MinTopupPaisa int64  `json:"minTopupPaisa"`
	IsActive      bool   `json:"isActive"`
}

// Item is one promoted item on one campaign: a Mart/Pharma product or a Food dish.
type Item struct {
	SlotID           string `json:"slotId"`
	ProductID        string `json:"productId"`
	ItemType         string `json:"itemType"`
	Placement        string `json:"placement"`
	Name             string `json:"name"`
	ImageURL         string `json:"imageUrl"`
	Emoji            string `json:"emoji"`
	StoreID          string `json:"storeId,omitempty"`
	SubCategoryID    string `json:"subCategoryId,omitempty"`
	CPCPaisa         int64  `json:"cpcPaisa"`
	Views            int64  `json:"views"`
	Clicks           int64  `json:"clicks"`
	OrdersAttributed int64  `json:"ordersAttributed"`
	RevenuePaisa     int64  `json:"revenuePaisa"`
}

// Order is one seller campaign (a budget cap + a schedule) with its promoted items and rolled-up stats.
type Order struct {
	OrderID          string   `json:"orderId"`
	SellerID         string   `json:"sellerId"`
	Title            string   `json:"title"`
	Status           string   `json:"status"`
	BudgetPaisa      int64    `json:"budgetPaisa"`
	SpentPaisa       int64    `json:"spentPaisa"`
	DistrictCodes    []string `json:"districtCodes"`
	StartsAt         string   `json:"startsAt"`
	EndsAt           string   `json:"endsAt,omitempty"`
	Views            int64    `json:"views"`
	Clicks           int64    `json:"clicks"`
	OrdersAttributed int64    `json:"ordersAttributed"`
	RevenuePaisa     int64    `json:"revenuePaisa"`
	CreatedAt        string   `json:"createdAt"`
	Items            []Item   `json:"items"`
}

// OrderInput is a campaign create/update. ItemIDs are the seller's own live product ids (MART/PHARMA) or
// dish ids (FOOD); the item type and its category are derived server-side from the seller's store.
// StartsAt/EndsAt are optional: nil starts now and runs until the budget is exhausted.
type OrderInput struct {
	Title         string
	BudgetPaisa   int64
	DistrictCodes []string
	StartsAt      *time.Time
	EndsAt        *time.Time
	ItemIDs       []string
}

// SellerAdSummary is one row of the Super Admin per-seller search: the shop and its ad spend.
type SellerAdSummary struct {
	SellerID     string `json:"sellerId"`
	ShopName     string `json:"shopName"`
	OwnerName    string `json:"ownerName"`
	Phone        string `json:"phone,omitempty"`
	Email        string `json:"email,omitempty"`
	DistrictCode string `json:"districtCode"`
	App          string `json:"app"`
	Cycle        string `json:"cycle"`
	SpendPaisa   int64  `json:"spendPaisa"`
}

// SalesBalance is the seller's payouts-side net sales balance (implemented by internal/payouts). The
// admin ads board shows what a campaign's billed clicks are being deducted from.
type SalesBalance interface {
	NetPayable(ctx context.Context, sellerID string) (int64, error)
}

// ErrNotFound is returned when a row is absent.
var ErrNotFound = errors.New("ads: not found")

// ErrItemNotOwned is returned when a campaign item is not the seller's own ACTIVE product/dish.
var ErrItemNotOwned = errors.New("ads: item not owned by seller")

// ErrDistrictNotAllowed is returned when a campaign targets a district the seller does not operate in
// (migration 0165: targeting is limited to the seller's own district_code).
var ErrDistrictNotAllowed = errors.New("ads: district not served by seller")

// ErrInvalidCampaign is returned for a create/update the schema cannot accept.
var ErrInvalidCampaign = errors.New("ads: invalid campaign")

// ErrInvalidStatus is returned for a status transition the engine does not allow.
var ErrInvalidStatus = errors.New("ads: invalid campaign status")

// inlinePlacement is the single placement an inline campaign buys; the item's own store supplies the
// sector (MART/FOOD/PHARMA), which is what the rate card prices.
const inlinePlacement = "SECTOR_RAIL"

// maxCampaignItems caps one campaign's promoted items.
const maxCampaignItems = 20

// Repo reads/writes the ads schema.
type Repo struct {
	pool   *db.Pool
	signer *TokenSigner
}

// New returns an ads repo.
func New(pool *db.Pool) *Repo { return &Repo{pool: pool} }

// WithSigner attaches the impression-token signer so a served inline ad carries a token a click can
// redeem. Nil keeps impressions (free) working and fails closed on billing: no token, no bill.
func (r *Repo) WithSigner(s *TokenSigner) *Repo {
	r.signer = s
	return r
}

// Signer returns the repo's token signer (nil when no ads secret is configured).
func (r *Repo) Signer() *TokenSigner { return r.signer }

const slotSelect = `
	select slot_id, seller_id, product_id, placement::text, coalesce(state_code,''),
	       status::text, impressions, clicks, orders_attributed, requested_at
	  from ads.sponsored_slots`

// List returns legacy slot rows scoped by seller and/or state.
func (r *Repo) List(ctx context.Context, sellerID, stateCode string) ([]Slot, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("ads: database not configured")
	}
	rows, err := r.pool.Query(ctx, slotSelect+`
		 where ($1 = '' or seller_id = $1) and ($2 = '' or state_code = $2)
		 order by requested_at desc`, sellerID, stateCode)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Slot{}
	for rows.Next() {
		s, err := scanSlot(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// ByID returns one legacy slot.
func (r *Repo) ByID(ctx context.Context, id string) (Slot, bool, error) {
	if r.pool == nil {
		return Slot{}, false, fmt.Errorf("ads: database not configured")
	}
	s, err := scanSlot(r.pool.QueryRow(ctx, slotSelect+` where slot_id = $1`, id))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Slot{}, false, nil
		}
		return Slot{}, false, err
	}
	return s, true, nil
}

// Request inserts a legacy REQUESTED slot.
func (r *Repo) Request(ctx context.Context, s Slot) (Slot, error) {
	if r.pool == nil {
		return Slot{}, fmt.Errorf("ads: database not configured")
	}
	s.SlotID = "ad-" + shortID()
	return scanSlot(r.pool.QueryRow(ctx, `
		insert into ads.sponsored_slots (slot_id, seller_id, product_id, placement, state_code)
		values ($1,$2,$3,$4::ad_placement,$5)
		returning slot_id, seller_id, product_id, placement::text, coalesce(state_code,''),
		          status::text, impressions, clicks, orders_attributed, requested_at`,
		s.SlotID, s.SellerID, s.ProductID, s.Placement, nullIfEmpty(s.StateCode)))
}

// SetStatus moderates a legacy slot (REQUESTED/APPROVED/REJECTED/LIVE).
func (r *Repo) SetStatus(ctx context.Context, id, status string) (Slot, bool, error) {
	if r.pool == nil {
		return Slot{}, false, fmt.Errorf("ads: database not configured")
	}
	s, err := scanSlot(r.pool.QueryRow(ctx, `
		update ads.sponsored_slots set status = $2::ad_status
		 where slot_id = $1
		 returning slot_id, seller_id, product_id, placement::text, coalesce(state_code,''),
		           status::text, impressions, clicks, orders_attributed, requested_at`, id, status))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Slot{}, false, nil
		}
		return Slot{}, false, err
	}
	return s, true, nil
}

// Live returns the servable inline ads of one placement for a shopper district. `placement` "" means
// every placement; `vertical` "" means every catalog app (Main Home merchandises across all three).
// A row is servable only while its campaign is ACTIVE inside its schedule, the budget still covers one
// click, the store is live + approved + open now, the item is ACTIVE and in stock, and the store's
// registered district is the shopper's district (a targeted campaign must also list it).
func (r *Repo) Live(ctx context.Context, placement, vertical, district string) ([]LiveAd, error) {
	return r.serve(ctx, placement, vertical, district, true)
}

// LiveInline is Live for the SDUI compile pass: it always bills through the inline placement and
// resolves every vertical unless one is named.
func (r *Repo) LiveInline(ctx context.Context, vertical, district string) ([]LiveAd, error) {
	return r.serve(ctx, "", vertical, district, true)
}

// dueCampaigns resigns every due campaign on the serve path (implements contracts.SponsoredSource's
// scheduled/ended semantics). It is deliberately not exported: the index scans are cheap and the
// caller has nothing to repair.
func (r *Repo) serve(ctx context.Context, placement, vertical, district string, sign bool) ([]LiveAd, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("ads: database not configured")
	}
	_ = r.tick(ctx)
	rows, err := r.pool.Query(ctx, `
		select i.slot_id, i.seller_id, i.product_id, i.item_type, i.placement::text,
		       coalesce(i.store_id, ''), coalesce(p.name, m.name, ''), coalesce(p.name_ta, m.name_ta, ''),
		       coalesce(p.image_url, m.image, ''), coalesce(p.emoji, m.emoji, ''),
		       coalesce(p.price_paisa, m.price_paisa, 0),
		       coalesce(p.mrp_paisa, m.mrp_paisa),
		       coalesce(p.rating::float8, m.rating::float8),
		       coalesce(i.sub_category_id, m.sub_category_id, ''),
		       coalesce(tc.parent_id, sub.parent_id, ''),
		       coalesce(st.name, ''), coalesce(st.app::text, ''),
		       coalesce(st.open_time, ''), coalesce(st.close_time, ''),
		       coalesce(p.availability_slots, m.availability_slots, '[]'::jsonb),
		       coalesce(st.manual_closed, false), st.rush_until, st.paused_until, st.open_override_until
		  from ads.ad_order_items i
		  join ads.ad_orders o on o.order_id = i.order_id
		  join directory.stores st on st.id = coalesce(
		         i.store_id,
		         (select p1.store_id from catalog.products p1 where p1.id = i.product_id limit 1),
		         (select m1.venue_id from directory.menus m1 where m1.dish_id = i.product_id limit 1))
		  left join catalog.products p on p.id = i.product_id and i.item_type = 'PRODUCT'
		  left join directory.menus m on m.dish_id = i.product_id and i.item_type = 'DISH'
		  left join taxonomy.categories tc on tc.id = p.taxonomy_category_id
		  left join taxonomy.categories sub on sub.id = m.sub_category_id
		 where o.status = 'ACTIVE'
		   and o.starts_at <= now()
		   and (o.ends_at is null or o.ends_at > now())
		   and o.spent_paisa + i.cpc_paisa <= o.budget_paisa
		   and st.is_live and st.approval_status = 'ACTIVE'
		   and not coalesce(st.manual_closed, false)
		   and st.district_code = $2
		   and (cardinality(o.district_codes) = 0 or st.district_code = any(o.district_codes))
		   and ($1 = '' or i.placement::text = $1)
		   and ($3 = '' or st.app::text = $3)
		   and (
		     (i.item_type = 'PRODUCT'
		       and p.status = 'ACTIVE' and p.deleted_at is null and coalesce(p.in_stock, true)
		       and public.is_item_available_ist(st.open_time, st.close_time, p.availability_slots,
		               now(), coalesce(st.manual_closed, false), st.paused_until, st.open_override_until)
		       and exists (select 1 from inventory.stock s
		                    where s.product_id = p.id and coalesce(s.available, true)
		                      and (s.expiry_date is null or s.expiry_date >= current_date)))
		     or
		     (i.item_type = 'DISH'
		       and m.status = 'ACTIVE' and coalesce(m.in_stock, true)
		       and public.is_item_available_ist(st.open_time, st.close_time, m.availability_slots,
		               now(), coalesce(st.manual_closed, false), st.paused_until, st.open_override_until))
		   )
		 order by o.created_at desc, i.created_at desc
		 limit 50`, placement, district, vertical)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []LiveAd{}
	for rows.Next() {
		var (
			a                 LiveAd
			slotsRaw          []byte
			rushTill          *time.Time
			pausedUntil       *time.Time
			openOverrideUntil *time.Time
		)
		if err := rows.Scan(&a.SlotID, &a.SellerID, &a.ProductID, &a.ItemType, &a.Placement,
			&a.StoreID, &a.Name, &a.NameTA, &a.ImageURL, &a.Emoji, &a.PricePaisa, &a.MRPPaisa,
			&a.Rating, &a.SubCategoryID, &a.ParentCategory, &a.StoreName, &a.Vertical,
			&a.OpenTime, &a.CloseTime, &slotsRaw, &a.ManualClosed, &rushTill,
			&pausedUntil, &openOverrideUntil); err != nil {
			return nil, err
		}
		a.IsOpen = storehours.IsOpen(a.ManualClosed, pausedUntil, openOverrideUntil, a.OpenTime, a.CloseTime, time.Now())
		a.PausedUntil = isoTime(pausedUntil)
		a.OpenOverrideUntil = isoTime(openOverrideUntil)
		_ = json.Unmarshal(slotsRaw, &a.Availability)
		if sign {
			a.ImpressionToken = r.signer.Issue(a.SlotID, time.Now())
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// tick promotes a campaign whose start arrived and completes one whose end passed, so the seller and
// the Super Admin always read the status the engine is actually serving.
func (r *Repo) tick(ctx context.Context) error {
	if r.pool == nil {
		return fmt.Errorf("ads: database not configured")
	}
	if _, err := r.pool.Exec(ctx, `
		update ads.ad_orders set status = 'ACTIVE'
		 where status = 'SCHEDULED' and starts_at <= now()
		   and (ends_at is null or ends_at > now())`); err != nil {
		return err
	}
	_, err := r.pool.Exec(ctx, `
		update ads.ad_orders set status = 'ENDED'
		 where status in ('ACTIVE', 'SCHEDULED') and ends_at is not null and ends_at <= now()`)
	return err
}

// RecordEvent measures one impression or click for a subject key ('u:<id>' or 'd:<device>').
// Impressions dedupe once per (subject, slot, IST day) and never bill. A click dedupes once per
// (subject, order, product, IST day); the first one bills when the campaign can pay for it.
func (r *Repo) RecordEvent(ctx context.Context, subjectKey, slotID, event string) (RecordResult, error) {
	if r.pool == nil {
		return RecordResult{}, fmt.Errorf("ads: database not configured")
	}
	if subjectKey == "" {
		return RecordResult{}, fmt.Errorf("ads: subject required")
	}
	switch event {
	case "impression":
		return r.recordImpression(ctx, subjectKey, slotID)
	case "click":
		return r.recordClick(ctx, subjectKey, slotID)
	default:
		return RecordResult{}, fmt.Errorf("ads: unknown event %q", event)
	}
}

func (r *Repo) recordImpression(ctx context.Context, subjectKey, slotID string) (RecordResult, error) {
	tag, err := r.pool.Exec(ctx, `
		insert into ads.ad_views (subject_key, slot_id, placement, ist_date)
		select $1, slot_id, placement, (now() at time zone 'Asia/Kolkata')::date
		  from ads.ad_order_items where slot_id = $2
		on conflict (subject_key, slot_id, ist_date) do nothing`, subjectKey, slotID)
	if err != nil {
		return RecordResult{}, err
	}
	if tag.RowsAffected() == 0 {
		return RecordResult{Recorded: false}, nil
	}
	if _, err := r.pool.Exec(ctx,
		`update ads.ad_order_items set views = views + 1 where slot_id = $1`, slotID); err != nil {
		return RecordResult{Recorded: true}, err
	}
	return RecordResult{Recorded: true}, nil
}

// recordClick is the billing transaction: one click row (deduped per subject/order/product/IST day),
// then - only when the campaign can still pay - a budget debit and one ads.sales_deductions row, which
// internal/payouts subtracts from the seller's net sales payable. No wallet is touched.
func (r *Repo) recordClick(ctx context.Context, subjectKey, slotID string) (res RecordResult, err error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return RecordResult{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	clickID := "cl-" + shortID()
	tag, err := tx.Exec(ctx, `
		insert into ads.ad_clicks (click_id, subject_key, slot_id, order_id, product_id, ist_date)
		select $1, $2, slot_id, order_id, product_id, (now() at time zone 'Asia/Kolkata')::date
		  from ads.ad_order_items where slot_id = $3
		on conflict (subject_key, order_id, product_id, ist_date) do nothing`,
		clickID, subjectKey, slotID)
	if err != nil {
		return RecordResult{}, err
	}
	if tag.RowsAffected() == 0 {
		return RecordResult{Recorded: false}, nil
	}

	var (
		orderID, sellerID, productID, status string
		cpcPaisa, budgetPaisa, spentPaisa    int64
		startsAt                             time.Time
		endsAt                               *time.Time
	)
	err = tx.QueryRow(ctx, `
		select i.order_id, i.seller_id, i.product_id, i.cpc_paisa,
		       o.budget_paisa, o.spent_paisa, o.status::text, o.starts_at, o.ends_at
		  from ads.ad_order_items i
		  join ads.ad_orders o on o.order_id = i.order_id
		 where i.slot_id = $1
		 for update of o`, slotID).Scan(
		&orderID, &sellerID, &productID, &cpcPaisa, &budgetPaisa, &spentPaisa, &status,
		&startsAt, &endsAt)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// The slot vanished between the insert and the lookup; the deferred rollback drops the
			// orphan click row, so report nothing measured.
			return RecordResult{}, nil
		}
		return RecordResult{}, err
	}

	if _, err := tx.Exec(ctx,
		`update ads.ad_order_items set clicks = clicks + 1 where slot_id = $1`, slotID); err != nil {
		return RecordResult{}, err
	}

	now := time.Now()
	inWindow := status == "ACTIVE" && !startsAt.After(now) && (endsAt == nil || endsAt.After(now))
	billable := inWindow && spentPaisa+cpcPaisa <= budgetPaisa
	if !billable {
		return RecordResult{Recorded: true}, tx.Commit(ctx)
	}

	if _, err := tx.Exec(ctx, `
		update ads.ad_orders
		   set spent_paisa = spent_paisa + $1,
		       status = case when spent_paisa + $1 >= budget_paisa then 'EXHAUSTED'::ad_order_status
		                     else status end
		 where order_id = $2`, cpcPaisa, orderID); err != nil {
		return RecordResult{}, err
	}
	// One deduction row per billed click: the seller's sales payout carries it (0208).
	if _, err := tx.Exec(ctx, `
		insert into ads.sales_deductions
		  (deduction_id, seller_id, order_id, click_id, amount_paisa, cycle)
		values ($1, $2, $3, $4, $5, to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM'))
		on conflict (click_id) do nothing`,
		"sd-"+shortID(), sellerID, orderID, clickID, cpcPaisa); err != nil {
		return RecordResult{}, err
	}
	if _, err := tx.Exec(ctx,
		`update ads.ad_clicks set cost_paisa = $1, billed = true where click_id = $2`,
		cpcPaisa, clickID); err != nil {
		return RecordResult{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return RecordResult{}, err
	}
	return RecordResult{Recorded: true, Billed: true, CostPaisa: cpcPaisa}, nil
}

// Claim reconciles a device's IST-day views/clicks onto the signed-in user so a guest→login switch
// never records a duplicate view or bills the same click twice.
func (r *Repo) Claim(ctx context.Context, userID, deviceID string) error {
	if r.pool == nil {
		return fmt.Errorf("ads: database not configured")
	}
	if userID == "" || deviceID == "" {
		return nil
	}
	userKey, deviceKey := "u:"+userID, "d:"+deviceID
	if _, err := r.pool.Exec(ctx, `
		insert into ads.ad_views (subject_key, slot_id, placement, ist_date)
		select $1, slot_id, placement, ist_date
		  from ads.ad_views
		 where subject_key = $2
		   and ist_date = (now() at time zone 'Asia/Kolkata')::date
		on conflict (subject_key, slot_id, ist_date) do nothing`,
		userKey, deviceKey); err != nil {
		return err
	}
	_, err := r.pool.Exec(ctx, `
		insert into ads.ad_clicks (click_id, subject_key, slot_id, order_id, product_id, ist_date,
		                           cost_paisa, billed)
		select 'clm-' || click_id, $1, slot_id, order_id, product_id, ist_date, 0, false
		  from ads.ad_clicks
		 where subject_key = $2
		   and ist_date = (now() at time zone 'Asia/Kolkata')::date
		on conflict (subject_key, order_id, product_id, ist_date) do nothing`,
		userKey, deviceKey)
	return err
}

// AttributeOrder credits a click-attributed conversion (order count + rupee value) to the item.
func (r *Repo) AttributeOrder(ctx context.Context, slotID string, revenuePaisa int64) error {
	if r.pool == nil {
		return fmt.Errorf("ads: database not configured")
	}
	if slotID == "" {
		return nil
	}
	if revenuePaisa < 0 {
		revenuePaisa = 0
	}
	_, err := r.pool.Exec(ctx, `
		update ads.ad_order_items
		   set orders_attributed = orders_attributed + 1,
		       revenue_paisa = revenue_paisa + $2
		 where slot_id = $1`, slotID, revenuePaisa)
	return err
}

// Rates returns the whole rate card.
func (r *Repo) Rates(ctx context.Context) ([]Rate, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("ads: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select placement::text, coalesce(sector::text,''), cpc_paisa, min_topup_paisa, is_active
		  from ads.rate_card
		 order by placement, coalesce(sector::text,'')`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Rate{}
	for rows.Next() {
		var x Rate
		if err := rows.Scan(&x.Placement, &x.Sector, &x.CPCPaisa, &x.MinTopupPaisa, &x.IsActive); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// UpsertRate writes one rate (Super Admin). sector "" writes the placement fallback.
func (r *Repo) UpsertRate(ctx context.Context, placement, sector string, cpcPaisa, minTopupPaisa int64) (Rate, error) {
	if r.pool == nil {
		return Rate{}, fmt.Errorf("ads: database not configured")
	}
	if cpcPaisa <= 0 {
		return Rate{}, fmt.Errorf("ads: cpc must be positive")
	}
	if minTopupPaisa <= 0 {
		minTopupPaisa = 20000
	}
	// Update by scope first (the seeded rate_ids are not derived from the wire casing), then insert
	// only when the scope is new. `is not distinct from` handles the null (default) sector.
	tag, err := r.pool.Exec(ctx, `
		update ads.rate_card
		   set cpc_paisa = $3, min_topup_paisa = $4, is_active = true
		 where placement = $1::ad_placement
		   and sector is not distinct from nullif($2,'')::app_brand`,
		placement, sector, cpcPaisa, minTopupPaisa)
	if err != nil {
		return Rate{}, err
	}
	if tag.RowsAffected() == 0 {
		rateID := "rc-" + strings.ToLower(placement) + "-" + strings.ToLower(sector)
		if sector == "" {
			rateID = "rc-" + strings.ToLower(placement) + "-any"
		}
		if _, err := r.pool.Exec(ctx, `
			insert into ads.rate_card (rate_id, placement, sector, cpc_paisa, min_topup_paisa, is_active)
			values ($1, $2::ad_placement, nullif($3,'')::app_brand, $4, $5, true)`,
			rateID, placement, sector, cpcPaisa, minTopupPaisa); err != nil {
			return Rate{}, err
		}
	}
	var x Rate
	err = r.pool.QueryRow(ctx, `
		select placement::text, coalesce(sector::text,''), cpc_paisa, min_topup_paisa, is_active
		  from ads.rate_card
		 where placement = $1::ad_placement
		   and sector is not distinct from nullif($2,'')::app_brand
		 limit 1`, placement, sector).Scan(
		&x.Placement, &x.Sector, &x.CPCPaisa, &x.MinTopupPaisa, &x.IsActive)
	if err != nil {
		return Rate{}, err
	}
	return x, nil
}

// RateFor resolves the locked CPC for a placement+sector (sector row, then fallback, then ₹2).
func (r *Repo) RateFor(ctx context.Context, placement, sector string) int64 {
	if r.pool == nil {
		return 200
	}
	var cpc int64
	err := r.pool.QueryRow(ctx, `
		select coalesce(
		  (select cpc_paisa from ads.rate_card
		    where placement = $1::ad_placement and sector = $2::app_brand and is_active limit 1),
		  (select cpc_paisa from ads.rate_card
		    where placement = $1::ad_placement and sector is null and is_active limit 1),
		  200)`, placement, sector).Scan(&cpc)
	if err != nil || cpc <= 0 {
		return 200
	}
	return cpc
}

// CreateOrder validates the picked items (the seller's own live product/dish rows), locks the CPC,
// keeps the campaign inside the seller's own district, and inserts the campaign + one item per pick.
// A campaign never touches a wallet: the budget is a ceiling on what billed clicks may deduct.
func (r *Repo) CreateOrder(ctx context.Context, sellerID string, in OrderInput) (Order, error) {
	if r.pool == nil {
		return Order{}, fmt.Errorf("ads: database not configured")
	}
	if sellerID == "" || in.BudgetPaisa <= 0 || len(in.ItemIDs) == 0 {
		return Order{}, fmt.Errorf("%w: seller, budget and at least one item are required", ErrInvalidCampaign)
	}
	if in.EndsAt != nil && in.StartsAt != nil && !in.EndsAt.After(*in.StartsAt) {
		return Order{}, fmt.Errorf("%w: the end must be after the start", ErrInvalidCampaign)
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Order{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	codes, err := r.scopeDistricts(ctx, tx, sellerID, in.DistrictCodes)
	if err != nil {
		return Order{}, err
	}
	orderID := "ad-ord-" + shortID()
	startsAt, endsAt := in.StartsAt, in.EndsAt
	status := "ACTIVE"
	if startsAt == nil {
		now := time.Now()
		startsAt = &now
	}
	if startsAt.After(time.Now()) {
		status = "SCHEDULED"
	}
	if _, err := tx.Exec(ctx, `
		insert into ads.ad_orders
		  (order_id, seller_id, title, budget_paisa, district_codes, status, starts_at, ends_at)
		values ($1, $2, $3, $4, $5, $6::ad_order_status, $7, $8)`,
		orderID, sellerID, strings.TrimSpace(in.Title), in.BudgetPaisa, codes,
		status, *startsAt, endsAt); err != nil {
		return Order{}, err
	}
	seen := map[string]struct{}{}
	for _, id := range in.ItemIDs {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		if len(seen) > maxCampaignItems {
			break
		}
		if err := r.insertItem(ctx, tx, orderID, sellerID, id); err != nil {
			return Order{}, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Order{}, err
	}
	return r.OrderByID(ctx, orderID)
}

// insertItem resolves one picked id to the seller's own PRODUCT or DISH row and inserts its served item
// with the rate locked at launch. A picked id that is not the seller's own ACTIVE row is rejected.
func (r *Repo) insertItem(ctx context.Context, tx pgx.Tx, orderID, sellerID, itemID string) error {
	var (
		itemType, storeID, app, subCategory, stateCode string
		placement                                      = inlinePlacement
	)
	err := tx.QueryRow(ctx, `
		select 'PRODUCT', st.id, st.app::text, coalesce(p.taxonomy_category_id, ''),
		       coalesce(st.state_code, '')
		  from catalog.products p
		  join directory.stores st on st.id = p.store_id
		 where p.id = $1 and st.seller_id = $2
		   and p.status = 'ACTIVE' and p.deleted_at is null
		 limit 1`, itemID, sellerID).Scan(&itemType, &storeID, &app, &subCategory, &stateCode)
	if errors.Is(err, pgx.ErrNoRows) {
		err = tx.QueryRow(ctx, `
			select 'DISH', st.id, st.app::text, coalesce(m.sub_category_id, ''),
			       coalesce(st.state_code, '')
			  from directory.menus m
			  join directory.stores st on st.id = m.venue_id
			 where m.dish_id = $1 and st.seller_id = $2
			   and m.status = 'ACTIVE'
			 limit 1`, itemID, sellerID).Scan(
			&itemType, &storeID, &app, &subCategory, &stateCode)
	}
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrItemNotOwned
		}
		return err
	}
	cpc := r.RateFor(ctx, placement, app)
	_, err = tx.Exec(ctx, `
		insert into ads.ad_order_items
		  (slot_id, order_id, seller_id, product_id, item_type, sub_category_id, placement,
		   state_code, store_id, cpc_paisa)
		values ($1, $2, $3, $4, $5, nullif($6,''), $7::ad_placement, nullif($8,''), nullif($9,''), $10)
		on conflict (order_id, product_id, placement) do nothing`,
		"ad-item-"+shortID(), orderID, sellerID, itemID, itemType, subCategory, placement,
		stateCode, storeID, cpc)
	return err
}

// UpdateOrder edits an ACTIVE, PAUSED or SCHEDULED campaign: its title, budget, schedule and item
// list. Money already spent is never refunded; the budget may only be raised above what was spent.
func (r *Repo) UpdateOrder(ctx context.Context, orderID string, in OrderInput) (Order, error) {
	if r.pool == nil {
		return Order{}, fmt.Errorf("ads: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Order{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var (
		sellerID, status            string
		spentPaisa, budgetPaisa     int64
		startsAt                    time.Time
		endsAt                      *time.Time
	)
	err = tx.QueryRow(ctx, `
		select seller_id, status::text, spent_paisa, budget_paisa, starts_at, ends_at
		  from ads.ad_orders where order_id = $1 for update`, orderID).Scan(
		&sellerID, &status, &spentPaisa, &budgetPaisa, &startsAt, &endsAt)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Order{}, ErrNotFound
		}
		return Order{}, err
	}
	switch status {
	case "ACTIVE", "PAUSED", "SCHEDULED":
	default:
		return Order{}, fmt.Errorf("%w: a %s campaign can no longer be edited", ErrInvalidStatus, status)
	}
	if in.BudgetPaisa > 0 && in.BudgetPaisa < spentPaisa {
		return Order{}, fmt.Errorf("%w: the budget cannot drop below what is already spent", ErrInvalidCampaign)
	}
	nextStart := startsAt
	if in.StartsAt != nil {
		nextStart = *in.StartsAt
	}
	nextEnd := endsAt
	if in.EndsAt != nil {
		nextEnd = in.EndsAt
	}
	if nextEnd != nil && !nextEnd.After(nextStart) {
		return Order{}, fmt.Errorf("%w: the end must be after the start", ErrInvalidCampaign)
	}
	nextBudget := budgetPaisa
	if in.BudgetPaisa > 0 {
		nextBudget = in.BudgetPaisa
	}
	nextStatus := status
	if status == "SCHEDULED" {
		if nextStart.After(time.Now()) {
			nextStatus = "SCHEDULED"
		} else {
			nextStatus = "ACTIVE"
		}
	}
	codes := []string{}
	if in.DistrictCodes != nil {
		codes, err = r.scopeDistricts(ctx, tx, sellerID, in.DistrictCodes)
		if err != nil {
			return Order{}, err
		}
	}
	title := strings.TrimSpace(in.Title)
	if _, err := tx.Exec(ctx, `
		update ads.ad_orders
		   set title = case when $2 = '' then title else $2 end,
		       budget_paisa = $3, district_codes = case when $4 then $5 else district_codes end,
		       starts_at = $6, ends_at = $7, status = $8::ad_order_status
		 where order_id = $1`,
		orderID, title, nextBudget, in.DistrictCodes != nil, codes, nextStart, nextEnd,
		nextStatus); err != nil {
		return Order{}, err
	}
	if len(in.ItemIDs) > 0 {
		keep := make([]string, 0, len(in.ItemIDs))
		for _, id := range in.ItemIDs {
			if id = strings.TrimSpace(id); id != "" {
				keep = append(keep, id)
			}
		}
		if len(keep) == 0 {
			return Order{}, fmt.Errorf("%w: at least one item is required", ErrInvalidCampaign)
		}
		// Items already on the campaign keep their locked CPC and counters; a dropped item is deleted
		// only while it has never been served (a billed click must keep its row for the ledger).
		if _, err := tx.Exec(ctx, `
			delete from ads.ad_order_items
			 where order_id = $1 and product_id <> all($2::text[])
			   and views = 0 and clicks = 0`, orderID, keep); err != nil {
			return Order{}, err
		}
		existing := map[string]struct{}{}
		rows, err := tx.Query(ctx, `select product_id from ads.ad_order_items where order_id = $1`, orderID)
		if err != nil {
			return Order{}, err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return Order{}, err
			}
			existing[id] = struct{}{}
		}
		rows.Close()
		for _, id := range keep {
			if _, ok := existing[id]; ok {
				continue
			}
			if err := r.insertItem(ctx, tx, orderID, sellerID, id); err != nil {
				return Order{}, err
			}
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Order{}, err
	}
	return r.OrderByID(ctx, orderID)
}

// SellerScope returns a seller's district and parent state (for admin scope checks), the same read the
// payouts board and promo opt-ins use. A seller row that does not exist is `ok == false`, not an error.
func (r *Repo) SellerScope(ctx context.Context, sellerID string) (districtCode, stateCode string, ok bool, err error) {
	if r.pool == nil {
		return "", "", false, fmt.Errorf("ads: database not configured")
	}
	err = r.pool.QueryRow(ctx, `
		select coalesce(district_code,''), coalesce(state_code,'')
		  from sellers.sellers where seller_id = $1`, sellerID).Scan(&districtCode, &stateCode)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", "", false, nil
		}
		return "", "", false, err
	}
	return districtCode, stateCode, true, nil
}

// scopeDistricts normalizes the campaign's district targeting and rejects one outside the seller's own
// district (0047): a seller with no registered district cannot target. An empty list keeps the store's
// own district, which is the only district the engine serves the campaign in.
func (r *Repo) scopeDistricts(ctx context.Context, tx pgx.Tx, sellerID string, want []string) ([]string, error) {
	var sellerDistrict string
	if err := tx.QueryRow(ctx,
		`select coalesce(district_code,'') from sellers.sellers where seller_id = $1`, sellerID).
		Scan(&sellerDistrict); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrItemNotOwned
		}
		return nil, err
	}
	codes := normalizeDistricts(want)
	if len(codes) == 0 {
		if sellerDistrict == "" {
			return []string{}, nil
		}
		return []string{sellerDistrict}, nil
	}
	for _, c := range codes {
		if sellerDistrict == "" || c != sellerDistrict {
			return nil, ErrDistrictNotAllowed
		}
	}
	return codes, nil
}

// ListOrders returns seller campaigns (all campaigns when sellerID is ""), newest first.
func (r *Repo) ListOrders(ctx context.Context, sellerID string) ([]Order, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("ads: database not configured")
	}
	if err := r.tick(ctx); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `
		select order_id, seller_id, coalesce(title,''), status::text, budget_paisa, spent_paisa,
		       coalesce(district_codes, '{}'::text[]), starts_at, ends_at, created_at
		  from ads.ad_orders
		 where ($1 = '' or seller_id = $1)
		 order by created_at desc
		 limit 100`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Order{}
	for rows.Next() {
		o, err := scanOrder(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range out {
		items, err := r.itemsFor(ctx, out[i].OrderID)
		if err != nil {
			return nil, err
		}
		out[i].Items = items
		rollUp(&out[i], items)
	}
	return out, nil
}

// OrderByID returns one campaign with its items.
func (r *Repo) OrderByID(ctx context.Context, orderID string) (Order, error) {
	if r.pool == nil {
		return Order{}, fmt.Errorf("ads: database not configured")
	}
	o, err := scanOrder(r.pool.QueryRow(ctx, `
		select order_id, seller_id, coalesce(title,''), status::text, budget_paisa, spent_paisa,
		       coalesce(district_codes, '{}'::text[]), starts_at, ends_at, created_at
		  from ads.ad_orders where order_id = $1`, orderID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Order{}, ErrNotFound
		}
		return Order{}, err
	}
	items, err := r.itemsFor(ctx, orderID)
	if err != nil {
		return Order{}, err
	}
	o.Items = items
	rollUp(&o, items)
	return o, nil
}

func (r *Repo) itemsFor(ctx context.Context, orderID string) ([]Item, error) {
	rows, err := r.pool.Query(ctx, `
		select i.slot_id, i.product_id, i.item_type, i.placement::text,
		       coalesce(p.name, m.name, ''), coalesce(p.image_url, m.image, ''),
		       coalesce(p.emoji, m.emoji, ''), coalesce(i.store_id, ''),
		       coalesce(i.sub_category_id, ''), i.cpc_paisa, i.views, i.clicks,
		       i.orders_attributed, i.revenue_paisa
		  from ads.ad_order_items i
		  left join catalog.products p on p.id = i.product_id and i.item_type = 'PRODUCT'
		  left join directory.menus m on m.dish_id = i.product_id and i.item_type = 'DISH'
		 where i.order_id = $1
		 order by i.created_at`, orderID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Item{}
	for rows.Next() {
		var it Item
		if err := rows.Scan(&it.SlotID, &it.ProductID, &it.ItemType, &it.Placement, &it.Name,
			&it.ImageURL, &it.Emoji, &it.StoreID, &it.SubCategoryID, &it.CPCPaisa, &it.Views,
			&it.Clicks, &it.OrdersAttributed, &it.RevenuePaisa); err != nil {
			return nil, err
		}
		out = append(out, it)
	}
	return out, rows.Err()
}

// SetOrderStatus transitions a campaign. ACTIVE is "Launch" / "Continue" (a scheduled campaign whose
// start has not arrived stays SCHEDULED); PAUSED and ENDED stop serving immediately. A campaign never
// refunds: what was spent is billed, only a budget raise changes what can still be spent.
func (r *Repo) SetOrderStatus(ctx context.Context, orderID, status string) (Order, error) {
	if r.pool == nil {
		return Order{}, fmt.Errorf("ads: database not configured")
	}
	switch status {
	case "ACTIVE", "PAUSED", "ENDED", "SCHEDULED":
	default:
		return Order{}, ErrInvalidStatus
	}
	var (
		current          string
		startsAt         time.Time
		endsAt           *time.Time
		spent, budget    int64
	)
	if err := r.pool.QueryRow(ctx, `
		select status::text, starts_at, ends_at, spent_paisa, budget_paisa
		  from ads.ad_orders where order_id = $1`, orderID).Scan(
		&current, &startsAt, &endsAt, &spent, &budget); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Order{}, ErrNotFound
		}
		return Order{}, err
	}
	if status == "ACTIVE" {
		if endsAt != nil && !endsAt.After(time.Now()) {
			return Order{}, fmt.Errorf("%w: the schedule has already ended", ErrInvalidStatus)
		}
		if spent >= budget {
			return Order{}, fmt.Errorf("%w: the budget is spent", ErrInvalidStatus)
		}
		if startsAt.After(time.Now()) {
			status = "SCHEDULED"
		}
	}
	if _, err := r.pool.Exec(ctx,
		`update ads.ad_orders set status = $2::ad_order_status where order_id = $1`,
		orderID, status); err != nil {
		return Order{}, err
	}
	return r.OrderByID(ctx, orderID)
}

// Sellers searches the sellers the Super Admin can create ads for: by shop name, owner name, phone or
// email. An empty query lists the sellers that spent on ads in the current cycle, newest spend first.
func (r *Repo) Sellers(ctx context.Context, query string) ([]SellerAdSummary, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("ads: database not configured")
	}
	q := strings.ToLower(strings.TrimSpace(query))
	rows, err := r.pool.Query(ctx, `
		select s.seller_id, coalesce(max(st.name), ''), coalesce(max(s.owner_name), ''),
		       coalesce(max(s.phone), ''), coalesce(max(s.contact_email), ''),
		       coalesce(max(s.district_code), ''), coalesce(max(st.app::text), ''),
		       coalesce(sum(sd.amount_paisa), 0)::bigint
		  from sellers.sellers s
		  left join directory.stores st on st.seller_id = s.seller_id
		  left join ads.sales_deductions sd
		         on sd.seller_id = s.seller_id
		        and sd.cycle = to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM')
		 where $1 = ''
		    or lower(coalesce(st.name,'')) like '%' || $1 || '%'
		    or lower(coalesce(s.owner_name,'')) like '%' || $1 || '%'
		    or coalesce(s.phone,'') like '%' || $1 || '%'
		    or lower(coalesce(s.contact_email,'')) like '%' || $1 || '%'
		 group by s.seller_id
		 order by sum(sd.amount_paisa) desc nulls last, s.seller_id
		 limit 30`, q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cycle := time.Now().In(istZone).Format("2006-01")
	out := []SellerAdSummary{}
	for rows.Next() {
		var s SellerAdSummary
		if err := rows.Scan(&s.SellerID, &s.ShopName, &s.OwnerName, &s.Phone, &s.Email,
			&s.DistrictCode, &s.App, &s.SpendPaisa); err != nil {
			return nil, err
		}
		s.Cycle = cycle
		out = append(out, s)
	}
	return out, rows.Err()
}

// Summary returns one seller's shop identity plus their sales-deducted ad spend for a cycle ("" = the
// current IST cycle), for the Super Admin's individual campaign management view.
func (r *Repo) Summary(ctx context.Context, sellerID, cycle string) (SellerAdSummary, error) {
	if r.pool == nil {
		return SellerAdSummary{}, fmt.Errorf("ads: database not configured")
	}
	if strings.TrimSpace(cycle) == "" {
		cycle = time.Now().In(istZone).Format("2006-01")
	}
	var s SellerAdSummary
	err := r.pool.QueryRow(ctx, `
		select s.seller_id, coalesce((select st.name from directory.stores st
		                              where st.seller_id = s.seller_id order by st.name limit 1), ''),
		       coalesce(s.owner_name,''), coalesce(s.phone,''), coalesce(s.contact_email,''),
		       coalesce(s.district_code,''),
		       coalesce((select st.app::text from directory.stores st
		                  where st.seller_id = s.seller_id order by st.name limit 1), ''),
		       coalesce((select sum(sd.amount_paisa) from ads.sales_deductions sd
		                  where sd.seller_id = s.seller_id and sd.cycle = $2), 0)::bigint
		  from sellers.sellers s
		 where s.seller_id = $1`, sellerID, cycle).Scan(
		&s.SellerID, &s.ShopName, &s.OwnerName, &s.Phone, &s.Email, &s.DistrictCode, &s.App,
		&s.SpendPaisa)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SellerAdSummary{}, ErrNotFound
		}
		return SellerAdSummary{}, err
	}
	s.Cycle = cycle
	return s, nil
}

func scanSlot(row interface{ Scan(...any) error }) (Slot, error) {
	var (
		s           Slot
		requestedAt time.Time
	)
	if err := row.Scan(&s.SlotID, &s.SellerID, &s.ProductID, &s.Placement, &s.StateCode,
		&s.Status, &s.Impressions, &s.Clicks, &s.OrdersAttributed, &requestedAt); err != nil {
		return Slot{}, err
	}
	s.RequestedAt = requestedAt.UTC().Format(time.RFC3339)
	return s, nil
}

func scanOrder(row interface{ Scan(...any) error }) (Order, error) {
	var (
		o        Order
		startsAt time.Time
		endsAt   *time.Time
		created  time.Time
	)
	if err := row.Scan(&o.OrderID, &o.SellerID, &o.Title, &o.Status, &o.BudgetPaisa,
		&o.SpentPaisa, &o.DistrictCodes, &startsAt, &endsAt, &created); err != nil {
		return Order{}, err
	}
	o.StartsAt = startsAt.UTC().Format(time.RFC3339)
	if endsAt != nil {
		o.EndsAt = endsAt.UTC().Format(time.RFC3339)
	}
	o.CreatedAt = created.UTC().Format(time.RFC3339)
	o.Items = []Item{}
	return o, nil
}

// rollUp sums the campaign's item counters onto the order (the board reads one row per campaign).
func rollUp(o *Order, items []Item) {
	for _, it := range items {
		o.Views += it.Views
		o.Clicks += it.Clicks
		o.OrdersAttributed += it.OrdersAttributed
		o.RevenuePaisa += it.RevenuePaisa
	}
}

func shortID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// normalizeDistricts trims, upper-cases, de-duplicates and caps district codes; empty when none.
func normalizeDistricts(codes []string) []string {
	if len(codes) > 12 {
		codes = codes[:12]
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(codes))
	for _, c := range codes {
		c = strings.ToUpper(strings.TrimSpace(c))
		if c == "" || seen[c] {
			continue
		}
		seen[c] = true
		out = append(out, c)
	}
	return out
}

func nullIfEmpty(v string) any {
	if v == "" {
		return nil
	}
	return v
}
