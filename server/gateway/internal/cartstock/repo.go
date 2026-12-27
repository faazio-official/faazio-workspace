// Package cartstock serves the cart + stock context. Future service: Go + DynamoDB
// / Firestore (monolith-breakdown §1). Stock decrements use SELECT … FOR UPDATE SKIP
// LOCKED for production contention safety (mvp-backend §1).
package cartstock

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/faazio/server/gateway/internal/platform/storehours"
	"github.com/jackc/pgx/v5"
)

// ErrInsufficientStock is returned when a decrement cannot be satisfied.
var ErrInsufficientStock = errors.New("insufficient stock")

// ErrItemUnavailable refuses a cart add outside the item's IST selling window (0195). The store's
// active hours are the floor and the item's own slots narrow it — the same rule checkout enforces,
// applied at the tap so the shopper is told which item closed instead of failing at Place Order.
var ErrItemUnavailable = errors.New("cartstock: item is outside its selling window")

// ItemWindowError carries the closed item's display name and next opening so the client can name it.
type ItemWindowError struct {
	ProductID string
	Name      string
	NextAt    string
}

func (e *ItemWindowError) Error() string {
	if e.NextAt != "" {
		return fmt.Sprintf("cartstock: %s is outside its selling window (opens %s)", e.Name, e.NextAt)
	}
	return fmt.Sprintf("cartstock: %s is outside its selling window", e.Name)
}

// Unwrap keeps errors.Is(err, ErrItemUnavailable) working for the handler.
func (e *ItemWindowError) Unwrap() error { return ErrItemUnavailable }

// CartItem is one cart line (inventory.carts.items JSON). Addon fields are display-only hints:
// checkout re-validates and re-prices every add-on from directory.addons.
type CartItem struct {
	ProductID    string   `json:"productId"`
	Qty          int64    `json:"qty"`
	AddonIDs     []string `json:"addonIds,omitempty"`
	AddonPrice   int64    `json:"addonPrice,omitempty"` // rupees, per unit
	AddonSummary string   `json:"addonSummary,omitempty"`
	// Scope is derived from catalog.products on every read/write and never stored on the line, so a
	// product's vertical and vendor cannot drift inside a saved cart.
	App     string `json:"app,omitempty"`     // FOOD | MART | PHARMA
	StoreID string `json:"storeId,omitempty"` // vendor that sells the product
}

// Repo reads/writes inventory.
type Repo struct {
	pool *db.Pool
}

// New returns a cartstock repo.
func New(pool *db.Pool) *Repo { return &Repo{pool: pool} }

// StockByProductID returns one stock row.
func (r *Repo) StockByProductID(ctx context.Context, productID string) (contracts.Stock, bool, error) {
	if r.pool == nil {
		return contracts.Stock{}, false, fmt.Errorf("cartstock: database not configured")
	}
	var (
		s      contracts.Stock
		rx     *bool
		expiry *time.Time
	)
	err := r.pool.QueryRow(ctx, `
		select s.product_id,
		       p.in_stock and s.available
		         and (s.expiry_date is null or s.expiry_date >= current_date),
		       coalesce(p.in_stock, true), s.price_paisa, s.eta, s.is_prescription,
		       coalesce(s.batch_no, ''), s.expiry_date
		from inventory.stock s
		join catalog.products p on p.id = s.product_id
		where s.product_id = $1`, productID).
		Scan(&s.ProductID, &s.Available, &s.InStock, &s.Price, &s.ETA, &rx, &s.BatchNo, &expiry)
	if err != nil {
		if isNoRows(err) {
			return contracts.Stock{}, false, nil
		}
		return contracts.Stock{}, false, err
	}
	s.Price = s.Price / 100
	s.IsPrescription = rx != nil && *rx
	if expiry != nil {
		s.ExpiryDate = expiry.Format("2006-01-02")
	}
	return s, true, nil
}

// StockByProductIDs returns stock rows keyed by product id.
func (r *Repo) StockByProductIDs(ctx context.Context, ids []string) (map[string]contracts.Stock, error) {
	out := map[string]contracts.Stock{}
	if r.pool == nil || len(ids) == 0 {
		return out, nil
	}
	rows, err := r.pool.Query(ctx, `
		select s.product_id,
		       p.in_stock and s.available
		         and (s.expiry_date is null or s.expiry_date >= current_date),
		       coalesce(p.in_stock, true), s.price_paisa, s.eta, s.is_prescription,
		       coalesce(s.batch_no, ''), s.expiry_date
		from inventory.stock s
		join catalog.products p on p.id = s.product_id
		where s.product_id = any($1)`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var (
			s      contracts.Stock
			rx     *bool
			expiry *time.Time
		)
		if err := rows.Scan(&s.ProductID, &s.Available, &s.InStock, &s.Price, &s.ETA, &rx,
			&s.BatchNo, &expiry); err != nil {
			return nil, err
		}
		s.Price = s.Price / 100
		s.IsPrescription = rx != nil && *rx
		if expiry != nil {
			s.ExpiryDate = expiry.Format("2006-01-02")
		}
		out[s.ProductID] = s
	}
	return out, rows.Err()
}

// EnsureInStock validates that a product is sellable right now: the listing is ACTIVE, the seller's
// In stock toggle is on, and the inventory row is available with a live lot. Read-only on purpose —
// checkout never repairs a seller's stock state behind their back, so an out-of-stock listing fails
// with ErrInsufficientStock instead of silently becoming buyable. Returns ok=false when the product
// has no inventory row. Runs on the provided Querier so the caller controls the commit boundary.
func (r *Repo) EnsureInStock(ctx context.Context, q contracts.Querier, productID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("cartstock: database not configured")
	}
	var ok bool
	err := q.QueryRow(ctx, `
		select coalesce(p.in_stock, true) and s.available
		       and (s.stock_qty is null or s.stock_qty > 0)
		       and (s.expiry_date is null or s.expiry_date >= current_date)
		  from catalog.products p
		  join inventory.stock s on s.product_id = p.id
		 where p.id = $1
		   and p.status = 'ACTIVE'
		   and p.deleted_at is null
		   and not p.admin_locked_disabled`, productID).Scan(&ok)
	if err != nil {
		if isNoRows(err) {
			return false, nil
		}
		return false, err
	}
	return ok, nil
}

// GetCart returns the user's cart lines.
func (r *Repo) GetCart(ctx context.Context, userID string) ([]CartItem, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("cartstock: database not configured")
	}
	var raw []byte
	err := r.pool.QueryRow(ctx, `select items from inventory.carts where user_id = $1`, userID).Scan(&raw)
	if err != nil {
		if isNoRows(err) {
			return []CartItem{}, nil
		}
		return nil, err
	}
	items := []CartItem{}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &items)
	}
	return r.attachScope(ctx, items)
}

// attachScope fills App + StoreID on each line from the catalog.
func (r *Repo) attachScope(ctx context.Context, items []CartItem) ([]CartItem, error) {
	if len(items) == 0 {
		return items, nil
	}
	ids := make([]string, 0, len(items))
	for _, it := range items {
		ids = append(ids, it.ProductID)
	}
	rows, err := r.pool.Query(ctx, `select id, app::text, coalesce(store_id, '') from catalog.products where id = any($1)`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type scope struct{ app, storeID string }
	byID := make(map[string]scope, len(ids))
	for rows.Next() {
		var id string
		var s scope
		if err := rows.Scan(&id, &s.app, &s.storeID); err != nil {
			return nil, err
		}
		byID[id] = s
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range items {
		if s, ok := byID[items[i].ProductID]; ok {
			items[i].App = s.app
			items[i].StoreID = s.storeID
		}
	}
	return items, nil
}

// SetCartItem adds or updates a line (qty <= 0 removes it).
func (r *Repo) SetCartItem(ctx context.Context, userID, productID string, qty int64, addonIDs []string, addonPrice int64, addonSummary string) ([]CartItem, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("cartstock: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if qty > 0 {
		if err := r.assertSellerLive(ctx, tx, productID); err != nil {
			return nil, err
		}
		// A shop paused (0199) or unlisted (0201) cannot take a new line at all: refuse the tap now
		// instead of letting the cart fill and failing at Place Order.
		if err := assertStoreOrderable(ctx, tx, productID); err != nil {
			return nil, err
		}
		// A removal (qty 0) is always allowed: an item that closed while it sat in the cart must stay
		// removable, and checkout is the last word on the window anyway.
		if err := assertSellableNow(ctx, tx, productID); err != nil {
			return nil, err
		}
	}

	var raw []byte
	err = tx.QueryRow(ctx, `select items from inventory.carts where user_id = $1 for update`, userID).Scan(&raw)
	items := []CartItem{}
	if err == nil && len(raw) > 0 {
		_ = json.Unmarshal(raw, &items)
	} else if err != nil && !isNoRows(err) {
		return nil, err
	}
	items = mergeItem(items, productID, qty, addonIDs, addonPrice, addonSummary)

	encoded, err := json.Marshal(stripScope(items))
	if err != nil {
		return nil, err
	}
	_, err = tx.Exec(ctx, `
		insert into inventory.carts (user_id, items, updated_at)
		values ($1, $2, now())
		on conflict (user_id) do update set items = excluded.items, updated_at = now()`,
		userID, encoded)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return r.attachScope(ctx, items)
}

// assertSellerLive refuses a new cart line while its seller is parked in PENDING_DELETION: the
// storefront is already hidden, and a cached catalogue must not slip an order past the drain.
func (r *Repo) assertSellerLive(ctx context.Context, q contracts.Querier, productID string) error {
	var status string
	err := q.QueryRow(ctx, `
		select coalesce(se.status::text, '')
		  from catalog.products p
		  join directory.stores st on st.id = p.store_id
		  left join sellers.sellers se on se.seller_id = st.seller_id
		 where p.id = $1`, productID).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if status == "PENDING_DELETION" {
		return contracts.ErrSellerDeleting
	}
	return nil
}

// ErrStorePaused refuses a new cart line while the selling shop is paused by its seller (0199) or is
// not published (0201). The tap is the first place a shopper can be told "this shop stopped"; checkout
// is the last. Removal (qty 0) is never refused.
var ErrStorePaused = errors.New("cartstock: store is not taking orders")

// assertStoreOrderable refuses a new line on a paused, unlisted or unapproved shop, so a cart never
// grows against a kitchen that has stopped taking orders. The lookup resolves a catalog product's
// store, or a menu dish's venue, and an unknown id is left to the stock/seller checks. The rule is the
// shared `storehours.IsOpen`, fed with the shop's pause expiry and its temporary hours override
// (0213) — the columns that made an hours-override cart line fail at checkout with
// `409 store_closed` while the card read "open".
func assertStoreOrderable(ctx context.Context, q contracts.Querier, productID string) error {
	var (
		manualClosed      bool
		live              bool
		approval          string
		openTime          string
		closeTime         string
		pausedUntil       *time.Time
		openOverrideUntil *time.Time
	)
	err := q.QueryRow(ctx, `
		select coalesce(st.manual_closed, false), coalesce(st.is_live, false),
		       coalesce(st.approval_status::text, ''),
		       coalesce(st.open_time::text, ''), coalesce(st.close_time::text, ''),
		       st.paused_until, st.open_override_until
		  from directory.stores st
		 where st.id = coalesce(
		         (select p.store_id from catalog.products p where p.id = $1),
		         (select m.venue_id from directory.menus m where m.dish_id = $1))`, productID).
		Scan(&manualClosed, &live, &approval, &openTime, &closeTime, &pausedUntil, &openOverrideUntil)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if !live || approval != "ACTIVE" {
		return ErrStorePaused
	}
	if !storehours.IsOpen(manualClosed, pausedUntil, openOverrideUntil, openTime, closeTime, time.Now()) {
		return ErrStorePaused
	}
	return nil
}

// assertSellableNow refuses a new cart line while the item is outside its IST selling window
// (migration 0195): the store's own state (pause, pause expiry, hours override) gates every item,
// then the item's own slots (an empty list means "inherit the store window"). The id is a catalog
// product (Mart/Pharma) or a directory.menus dish (Food); an unknown id is left to the
// stock/seller checks and to checkout.
func assertSellableNow(ctx context.Context, q contracts.Querier, productID string) error {
	item, err := itemWindow(ctx, q, productID)
	if err != nil {
		return err
	}
	return windowErr(productID, item, time.Now())
}

// windowErr returns an untyped nil when the window allows the sale — returning the typed
// *ItemWindowError directly would wrap a nil pointer in the error interface.
func windowErr(productID string, item sellableItem, now time.Time) error {
	if e := itemWindowError(productID, item, now); e != nil {
		return e
	}
	return nil
}

// sellableItem is the window input `itemWindowError` decides on: the item's own name and slots plus
// the state of the shop that sells it. Keeping it a value type is what makes the window rules —
// inherit, overnight, paused, override, closed, empty — unit-testable without a database.
type sellableItem struct {
	Name              string
	OpenTime          string
	CloseTime         string
	Slots             []storehours.TimeSlot
	ManualClosed      bool
	PausedUntil       *time.Time
	OpenOverrideUntil *time.Time
}

// itemWindowError is the pure decision behind assertSellableNow: nil when the item may be sold now,
// otherwise the 409 payload (which item, when it reopens). An unknown id (no name) is never blocked.
func itemWindowError(productID string, item sellableItem, now time.Time) *ItemWindowError {
	if item.Name == "" {
		return nil
	}
	if ok, next := storehours.IsItemAvailable(item.ManualClosed, item.PausedUntil,
		item.OpenOverrideUntil, item.OpenTime, item.CloseTime, item.Slots, now); !ok {
		return &ItemWindowError{ProductID: productID, Name: item.Name, NextAt: next}
	}
	return nil
}

// itemWindow loads an item's display name and slots together with its venue's IST hours and its
// pause/override flags. A dish lookup is only attempted when no catalog product matches, so the
// common Mart/Pharma tap stays one query.
func itemWindow(ctx context.Context, q contracts.Querier, productID string) (sellableItem, error) {
	var item sellableItem
	var raw []byte
	err := q.QueryRow(ctx, `
		select p.name, coalesce(st.open_time, ''), coalesce(st.close_time, ''),
		       coalesce(p.availability_slots, '[]'::jsonb),
		       coalesce(st.manual_closed, false), st.paused_until, st.open_override_until
		  from catalog.products p
		  left join directory.stores st on st.id = p.store_id
		 where p.id = $1`, productID).
		Scan(&item.Name, &item.OpenTime, &item.CloseTime, &raw,
			&item.ManualClosed, &item.PausedUntil, &item.OpenOverrideUntil)
	if err == nil {
		decodeSlots(raw, &item)
		return item, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return sellableItem{}, err
	}
	err = q.QueryRow(ctx, `
		select m.name, coalesce(st.open_time, ''), coalesce(st.close_time, ''),
		       coalesce(m.availability_slots, '[]'::jsonb),
		       coalesce(st.manual_closed, false), st.paused_until, st.open_override_until
		  from directory.menus m
		  left join directory.stores st on st.id = m.venue_id
		 where m.dish_id = $1
		 order by m.approved_at desc nulls last
		 limit 1`, productID).
		Scan(&item.Name, &item.OpenTime, &item.CloseTime, &raw,
			&item.ManualClosed, &item.PausedUntil, &item.OpenOverrideUntil)
	if errors.Is(err, pgx.ErrNoRows) {
		return sellableItem{}, nil
	}
	if err != nil {
		return sellableItem{}, err
	}
	decodeSlots(raw, &item)
	return item, nil
}

// decodeSlots reads an item's stored selling windows; a malformed payload reads as "inherit the store
// window" rather than blocking the line.
func decodeSlots(raw []byte, item *sellableItem) {
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &item.Slots)
	}
}

// stripScope drops the derived fields so they are never written into the stored line.
func stripScope(items []CartItem) []CartItem {
	out := make([]CartItem, len(items))
	copy(out, items)
	for i := range out {
		out[i].App = ""
		out[i].StoreID = ""
	}
	return out
}

func mergeItem(items []CartItem, productID string, qty int64, addonIDs []string, addonPrice int64, addonSummary string) []CartItem {
	out := make([]CartItem, 0, len(items)+1)
	found := false
	for _, it := range items {
		if it.ProductID == productID {
			found = true
			if qty > 0 {
				next := CartItem{ProductID: productID, Qty: qty, AddonIDs: addonIDs, AddonPrice: addonPrice, AddonSummary: addonSummary}
				// An omitted addonIds (nil) keeps the existing selection; an explicit empty list clears it.
				if addonIDs == nil {
					next.AddonIDs = it.AddonIDs
					next.AddonPrice = it.AddonPrice
					next.AddonSummary = it.AddonSummary
				}
				out = append(out, next)
			}
			continue
		}
		out = append(out, it)
	}
	if !found && qty > 0 {
		out = append(out, CartItem{ProductID: productID, Qty: qty, AddonIDs: addonIDs, AddonPrice: addonPrice, AddonSummary: addonSummary})
	}
	return out
}

func isNoRows(err error) bool {
	return errors.Is(err, pgx.ErrNoRows)
}
