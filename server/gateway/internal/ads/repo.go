// Package ads owns the seller-buyable product rails (ads.ad_order_items, migration 0160). Banners
// are NOT this context - they are SDUI layout widgets served by internal/sdui. Sellers fund a
// prepaid wallet, launch CPC campaigns, and only unique valid clicks debit money. Every mutation is
// audited. Non-PII business data, cached by placement for the anon `/ads/live` read.
package ads

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/db"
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

// LiveAd is the anon-visible LIVE ad projection (display fields only; no performance counters).
type LiveAd struct {
	SlotID    string `json:"slotId"`
	SellerID  string `json:"sellerId"`
	ProductID string `json:"productId"`
	Placement string `json:"placement"`
}

// RecordResult reports what a measured event did. Impressions never bill; a click bills only when
// it is the first billable click for this subject/order/product on the IST day and the wallet can
// cover it.
type RecordResult struct {
	Recorded  bool  `json:"recorded"`
	Billed    bool  `json:"billed"`
	CostPaisa int64 `json:"costPaisa"`
}

// Wallet is a seller's prepaid ad balance (paisa internally).
type Wallet struct {
	SellerID           string `json:"sellerId"`
	BalancePaisa       int64  `json:"balancePaisa"`
	LifetimeTopupPaisa int64  `json:"lifetimeTopupPaisa"`
	UpdatedAt          string `json:"updatedAt"`
}

// Rate is one ads.rate_card row. Sector "" means the placement-wide fallback.
type Rate struct {
	Placement     string `json:"placement"`
	Sector        string `json:"sector"`
	CPCPaisa      int64  `json:"cpcPaisa"`
	MinTopupPaisa int64  `json:"minTopupPaisa"`
	IsActive      bool   `json:"isActive"`
}

// OrderItem is one served product on one placement.
type OrderItem struct {
	SlotID           string `json:"slotId"`
	ProductID        string `json:"productId"`
	Placement        string `json:"placement"`
	Name             string `json:"name"`
	ImageURL         string `json:"imageUrl"`
	Emoji            string `json:"emoji"`
	StoreID          string `json:"storeId,omitempty"`
	CPCPaisa         int64  `json:"cpcPaisa"`
	Views            int64  `json:"views"`
	Clicks           int64  `json:"clicks"`
	OrdersAttributed int64  `json:"ordersAttributed"`
	RevenuePaisa     int64  `json:"revenuePaisa"`
}

// Order is one seller campaign (budget cap) with its served items and rolled-up stats.
type Order struct {
	OrderID          string      `json:"orderId"`
	SellerID         string      `json:"sellerId"`
	Status           string      `json:"status"`
	BudgetPaisa      int64       `json:"budgetPaisa"`
	SpentPaisa       int64       `json:"spentPaisa"`
	DistrictCodes    []string    `json:"districtCodes"`
	Views            int64       `json:"views"`
	Clicks           int64       `json:"clicks"`
	OrdersAttributed int64       `json:"ordersAttributed"`
	RevenuePaisa     int64       `json:"revenuePaisa"`
	CreatedAt        string      `json:"createdAt"`
	Items            []OrderItem `json:"items"`
}

// NewItem is one product+placement the seller picked in the wizard.
type NewItem struct {
	ProductID string `json:"productId"`
	Placement string `json:"placement"`
}

// ErrNotFound is returned when a row is absent.
var ErrNotFound = errors.New("ads: not found")

// ErrProductNotOwned is returned when a wizard item is not the seller's own ACTIVE product.
var ErrProductNotOwned = errors.New("ads: product not owned by seller")

// ErrDistrictNotAllowed is returned when a campaign targets a district the seller does not
// operate in (migration 0165: targeting is limited to the seller's own district_code).
var ErrDistrictNotAllowed = errors.New("ads: district not served by seller")

// ErrWalletEmpty is returned when the wallet cannot cover the requested campaign budget.
var ErrWalletEmpty = errors.New("ads: wallet balance too low")

// minTopupPaisa is the platform floor for a custom top-up (₹200); the rate card can raise it.
const minTopupPaisa = 20000

// Repo reads/writes the ads schema.
type Repo struct {
	pool *db.Pool
}

// New returns an ads repo.
func New(pool *db.Pool) *Repo { return &Repo{pool: pool} }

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

// Live lists servable LIVE items, optionally filtered by placement. An item is servable only while
// its campaign is ACTIVE, the wallet can cover one click, the campaign budget has room, the store is
// live, and the product is in stock — never serve (or bill) a closed/out-of-stock card.
// Live returns the anon-visible LIVE ads for a placement, scoped to the shopper's district.
// district "" (unknown location) serves only campaigns with no district targeting; a known
// district serves untargeted campaigns plus campaigns that list that district (migration 0165).
func (r *Repo) Live(ctx context.Context, placement, district string) ([]LiveAd, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("ads: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select i.slot_id, i.seller_id, i.product_id, i.placement::text
		  from ads.ad_order_items i
		  join ads.ad_orders o on o.order_id = i.order_id
		  join ads.wallets w on w.seller_id = i.seller_id
		  join catalog.products p on p.id = i.product_id
		                          and p.status = 'ACTIVE' and p.deleted_at is null
		  join directory.stores st on st.id = p.store_id
		                          and st.is_live and st.approval_status = 'ACTIVE'
		 where o.status = 'ACTIVE'
		   and w.balance_paisa >= i.cpc_paisa
		   and o.spent_paisa + i.cpc_paisa <= o.budget_paisa
		   and (cardinality(o.district_codes) = 0 or $2 = any(o.district_codes))
		   and exists (
		     select 1 from inventory.stock s
		      where s.product_id = p.id
		        and coalesce(s.available, true)
		        and coalesce(p.in_stock, true)
		        and (s.expiry_date is null or s.expiry_date >= current_date))
		   and ($1 = '' or i.placement::text = $1)
		 order by o.created_at desc, i.created_at desc
		 limit 50`, placement, district)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []LiveAd{}
	for rows.Next() {
		var a LiveAd
		if err := rows.Scan(&a.SlotID, &a.SellerID, &a.ProductID, &a.Placement); err != nil {
			return nil, err
		}
		out = append(out, a)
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

// ProductOwnedBy reports whether the catalog product belongs to the seller (through its store).
func (r *Repo) ProductOwnedBy(ctx context.Context, productID, sellerID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("ads: database not configured")
	}
	var ok bool
	err := r.pool.QueryRow(ctx, `
		select exists (
			select 1 from catalog.products p
			  join directory.stores st on st.id = p.store_id
			 where p.id = $1 and st.seller_id = $2
			   and p.status = 'ACTIVE' and p.deleted_at is null)`, productID, sellerID).Scan(&ok)
	return ok, err
}

// SellerScope returns a seller's district and parent state.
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

// RecordEvent measures one impression or click for a subject key ('u:<id>' or 'd:<device>').
// Impressions dedupe once per (subject, slot, IST day). A click dedupes once per (subject, order,
// product, IST day) and debits the seller wallet once when billable.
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
		orderID, sellerID, productID, status            string
		cpcPaisa, budgetPaisa, spentPaisa, balancePaisa int64
	)
	err = tx.QueryRow(ctx, `
		select i.order_id, i.seller_id, i.product_id, i.cpc_paisa,
		       o.budget_paisa, o.spent_paisa, o.status::text, w.balance_paisa
		  from ads.ad_order_items i
		  join ads.ad_orders o on o.order_id = i.order_id
		  join ads.wallets w on w.seller_id = i.seller_id
		 where i.slot_id = $1
		 for update`, slotID).Scan(
		&orderID, &sellerID, &productID, &cpcPaisa, &budgetPaisa, &spentPaisa, &status, &balancePaisa)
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

	billable := status == "ACTIVE" && balancePaisa >= cpcPaisa && spentPaisa+cpcPaisa <= budgetPaisa
	if !billable {
		return RecordResult{Recorded: true}, tx.Commit(ctx)
	}

	if _, err := tx.Exec(ctx, `
		update ads.wallets set balance_paisa = balance_paisa - $1 where seller_id = $2`,
		cpcPaisa, sellerID); err != nil {
		return RecordResult{}, err
	}
	if _, err := tx.Exec(ctx, `
		insert into ads.wallet_ledger
		  (entry_id, seller_id, kind, amount_paisa, balance_after_paisa, order_id, click_id, note)
		values ($1, $2, 'CLICK', $3, $4, $5, $6, '')`,
		"wl-"+shortID(), sellerID, -cpcPaisa, balancePaisa-cpcPaisa, orderID, clickID); err != nil {
		return RecordResult{}, err
	}
	if _, err := tx.Exec(ctx, `
		update ads.ad_orders set spent_paisa = spent_paisa + $1,
		       status = case when spent_paisa + $1 >= budget_paisa then 'EXHAUSTED'::ad_order_status
		                     else status end
		 where order_id = $2`, cpcPaisa, orderID); err != nil {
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

// Wallet returns a seller's balance (zero when no wallet exists yet).
func (r *Repo) Wallet(ctx context.Context, sellerID string) (Wallet, error) {
	if r.pool == nil {
		return Wallet{}, fmt.Errorf("ads: database not configured")
	}
	var w Wallet
	var updated time.Time
	err := r.pool.QueryRow(ctx, `
		select seller_id, balance_paisa, lifetime_topup_paisa, updated_at
		  from ads.wallets where seller_id = $1`, sellerID).Scan(
		&w.SellerID, &w.BalancePaisa, &w.LifetimeTopupPaisa, &updated)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Wallet{SellerID: sellerID, UpdatedAt: time.Now().UTC().Format(time.RFC3339)}, nil
		}
		return Wallet{}, err
	}
	w.UpdatedAt = updated.UTC().Format(time.RFC3339)
	return w, nil
}

// Wallets returns every seller wallet (Super Admin board).
func (r *Repo) Wallets(ctx context.Context) ([]Wallet, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("ads: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select seller_id, balance_paisa, lifetime_topup_paisa, updated_at
		  from ads.wallets order by updated_at desc limit 200`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Wallet{}
	for rows.Next() {
		var w Wallet
		var updated time.Time
		if err := rows.Scan(&w.SellerID, &w.BalancePaisa, &w.LifetimeTopupPaisa, &updated); err != nil {
			return nil, err
		}
		w.UpdatedAt = updated.UTC().Format(time.RFC3339)
		out = append(out, w)
	}
	return out, rows.Err()
}

// Topup credits a seller wallet (test/settlement credit — no live card rail is called) and writes a
// ledger entry. Minimum ₹200 unless the rate card raises it.
func (r *Repo) Topup(ctx context.Context, sellerID string, amountPaisa int64, note string) (Wallet, error) {
	if r.pool == nil {
		return Wallet{}, fmt.Errorf("ads: database not configured")
	}
	min := r.minTopup(ctx)
	if amountPaisa < min {
		return Wallet{}, fmt.Errorf("ads: top-up below the ₹%d minimum", min/100)
	}
	if note == "" {
		note = "Ad wallet top-up (test settlement)"
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Wallet{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var balance int64
	if err := tx.QueryRow(ctx, `
		insert into ads.wallets (seller_id, balance_paisa, lifetime_topup_paisa)
		values ($1, $2, $2)
		on conflict (seller_id) do update
		  set balance_paisa = ads.wallets.balance_paisa + excluded.balance_paisa,
		      lifetime_topup_paisa = ads.wallets.lifetime_topup_paisa + excluded.lifetime_topup_paisa
		returning balance_paisa`, sellerID, amountPaisa).Scan(&balance); err != nil {
		return Wallet{}, err
	}
	if _, err := tx.Exec(ctx, `
		insert into ads.wallet_ledger
		  (entry_id, seller_id, kind, amount_paisa, balance_after_paisa, note)
		values ($1, $2, 'TOPUP', $3, $4, $5)`,
		"wt-"+shortID(), sellerID, amountPaisa, balance, note); err != nil {
		return Wallet{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Wallet{}, err
	}
	return r.Wallet(ctx, sellerID)
}

// minTopup returns the largest minimum top-up configured on any active rate row (₹200 default).
func (r *Repo) minTopup(ctx context.Context) int64 {
	if r.pool == nil {
		return minTopupPaisa
	}
	var m int64
	_ = r.pool.QueryRow(ctx,
		`select coalesce(max(min_topup_paisa), $1) from ads.rate_card where is_active`,
		minTopupPaisa).Scan(&m)
	if m < minTopupPaisa {
		return minTopupPaisa
	}
	return m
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

// CreateOrder validates ownership/placement, caps the budget at the prepaid balance, and inserts the
// campaign with one item per (product, placement). A locked CPC is stored per item. districtCodes
// targets the campaign to shopper districts (empty = every district).
func (r *Repo) CreateOrder(ctx context.Context, sellerID string, budgetPaisa int64, districtCodes []string, items []NewItem) (Order, error) {
	if r.pool == nil {
		return Order{}, fmt.Errorf("ads: database not configured")
	}
	if sellerID == "" || budgetPaisa <= 0 || len(items) == 0 {
		return Order{}, fmt.Errorf("ads: seller, budget and at least one product are required")
	}
	if len(items) > 20 {
		items = items[:20]
	}
	codes := normalizeDistricts(districtCodes)
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Order{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var balance int64
	if err := tx.QueryRow(ctx,
		`select balance_paisa from ads.wallets where seller_id = $1 for update`, sellerID).Scan(&balance); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Order{}, ErrWalletEmpty
		}
		return Order{}, err
	}
	if balance <= 0 || budgetPaisa > balance {
		return Order{}, ErrWalletEmpty
	}

	// District targeting is limited to the seller's own district (migration 0047): a seller with
	// no district_code set cannot target; otherwise every listed code must match their own.
	if len(codes) > 0 {
		var sellerDistrict string
		if err := tx.QueryRow(ctx,
			`select coalesce(district_code,'') from sellers.sellers where seller_id = $1 for update`, sellerID).Scan(&sellerDistrict); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return Order{}, ErrProductNotOwned
			}
			return Order{}, err
		}
		for _, c := range codes {
			if sellerDistrict == "" || c != sellerDistrict {
				return Order{}, ErrDistrictNotAllowed
			}
		}
	}

	orderID := "ad-ord-" + shortID()
	if _, err := tx.Exec(ctx, `
		insert into ads.ad_orders (order_id, seller_id, budget_paisa, district_codes, status)
		values ($1, $2, $3, $4, 'ACTIVE')`, orderID, sellerID, budgetPaisa, codes); err != nil {
		return Order{}, err
	}

	for _, it := range items {
		placement := it.Placement
		if !validPlacement(placement) {
			return Order{}, fmt.Errorf("ads: invalid placement %q", placement)
		}
		var (
			app, storeID, stateCode string
		)
		err := tx.QueryRow(ctx, `
			select p.app::text, coalesce(p.store_id,''), coalesce(st.state_code,'')
			  from catalog.products p
			  join directory.stores st on st.id = p.store_id
			 where p.id = $1 and st.seller_id = $2
			   and p.status = 'ACTIVE' and p.deleted_at is null`, it.ProductID, sellerID).Scan(
			&app, &storeID, &stateCode)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return Order{}, ErrProductNotOwned
			}
			return Order{}, err
		}
		cpc := r.RateFor(ctx, placement, app)
		if _, err := tx.Exec(ctx, `
			insert into ads.ad_order_items
			  (slot_id, order_id, seller_id, product_id, placement, state_code, store_id, cpc_paisa)
			values ($1, $2, $3, $4, $5::ad_placement, nullif($6,''), nullif($7,''), $8)
			on conflict (order_id, product_id, placement) do nothing`,
			"ad-item-"+shortID(), orderID, sellerID, it.ProductID, placement, stateCode, storeID, cpc); err != nil {
			return Order{}, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Order{}, err
	}
	return r.OrderByID(ctx, orderID)
}

// ListOrders returns seller campaigns (all campaigns when sellerID is ""), newest first.
func (r *Repo) ListOrders(ctx context.Context, sellerID string) ([]Order, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("ads: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select order_id, seller_id, status::text, budget_paisa, spent_paisa, district_codes, created_at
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
		var o Order
		var created time.Time
		if err := rows.Scan(&o.OrderID, &o.SellerID, &o.Status, &o.BudgetPaisa, &o.SpentPaisa, &o.DistrictCodes, &created); err != nil {
			return nil, err
		}
		o.CreatedAt = created.UTC().Format(time.RFC3339)
		o.Items = []OrderItem{}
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
		for _, it := range items {
			out[i].Views += it.Views
			out[i].Clicks += it.Clicks
			out[i].OrdersAttributed += it.OrdersAttributed
			out[i].RevenuePaisa += it.RevenuePaisa
		}
	}
	return out, nil
}

// OrderByID returns one campaign with its items.
func (r *Repo) OrderByID(ctx context.Context, orderID string) (Order, error) {
	if r.pool == nil {
		return Order{}, fmt.Errorf("ads: database not configured")
	}
	var o Order
	var created time.Time
	err := r.pool.QueryRow(ctx, `
		select order_id, seller_id, status::text, budget_paisa, spent_paisa, district_codes, created_at
		  from ads.ad_orders where order_id = $1`, orderID).Scan(
		&o.OrderID, &o.SellerID, &o.Status, &o.BudgetPaisa, &o.SpentPaisa, &o.DistrictCodes, &created)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Order{}, ErrNotFound
		}
		return Order{}, err
	}
	o.CreatedAt = created.UTC().Format(time.RFC3339)
	items, err := r.itemsFor(ctx, orderID)
	if err != nil {
		return Order{}, err
	}
	o.Items = items
	for _, it := range items {
		o.Views += it.Views
		o.Clicks += it.Clicks
		o.OrdersAttributed += it.OrdersAttributed
		o.RevenuePaisa += it.RevenuePaisa
	}
	return o, nil
}

func (r *Repo) itemsFor(ctx context.Context, orderID string) ([]OrderItem, error) {
	rows, err := r.pool.Query(ctx, `
		select i.slot_id, i.product_id, i.placement::text,
		       coalesce(p.name,''), coalesce(p.image_url,''), coalesce(p.emoji,''),
		       coalesce(i.store_id,''), i.cpc_paisa, i.views, i.clicks,
		       i.orders_attributed, i.revenue_paisa
		  from ads.ad_order_items i
		  left join catalog.products p on p.id = i.product_id
		 where i.order_id = $1
		 order by i.created_at`, orderID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []OrderItem{}
	for rows.Next() {
		var it OrderItem
		if err := rows.Scan(&it.SlotID, &it.ProductID, &it.Placement, &it.Name, &it.ImageURL,
			&it.Emoji, &it.StoreID, &it.CPCPaisa, &it.Views, &it.Clicks,
			&it.OrdersAttributed, &it.RevenuePaisa); err != nil {
			return nil, err
		}
		out = append(out, it)
	}
	return out, rows.Err()
}

// SetOrderStatus pauses/resumes/ends a campaign. It never credits money back.
func (r *Repo) SetOrderStatus(ctx context.Context, orderID, status string) (Order, error) {
	if r.pool == nil {
		return Order{}, fmt.Errorf("ads: database not configured")
	}
	tag, err := r.pool.Exec(ctx,
		`update ads.ad_orders set status = $2::ad_order_status where order_id = $1`, orderID, status)
	if err != nil {
		return Order{}, err
	}
	if tag.RowsAffected() == 0 {
		return Order{}, ErrNotFound
	}
	return r.OrderByID(ctx, orderID)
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

func shortID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// normalizeDistricts trims, upper-cases, de-duplicates and caps district codes; nil when empty
// (stored as '{}' = every district).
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
	if len(out) == 0 {
		return []string{}
	}
	return out
}

func nullIfEmpty(v string) any {
	if v == "" {
		return nil
	}
	return v
}
