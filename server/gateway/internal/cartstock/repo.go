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
	"github.com/jackc/pgx/v5"
)

// ErrInsufficientStock is returned when a decrement cannot be satisfied.
var ErrInsufficientStock = errors.New("insufficient stock")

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
		select product_id,
		       available and (expiry_date is null or expiry_date >= current_date),
		       in_stock_qty, price_paisa, eta, is_prescription,
		       coalesce(batch_no, ''), expiry_date
		from inventory.stock where product_id = $1`, productID).
		Scan(&s.ProductID, &s.Available, &s.InStockQty, &s.Price, &s.ETA, &rx, &s.BatchNo, &expiry)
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
		select product_id,
		       available and (expiry_date is null or expiry_date >= current_date),
		       in_stock_qty, price_paisa, eta, is_prescription,
		       coalesce(batch_no, ''), expiry_date
		from inventory.stock where product_id = any($1)`, ids)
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
		if err := rows.Scan(&s.ProductID, &s.Available, &s.InStockQty, &s.Price, &s.ETA, &rx,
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

// Decrement atomically reduces stock. Uses SELECT … FOR UPDATE SKIP LOCKED so
// concurrent decrements don't block each other; returns ok=false when unavailable. Runs on the
// provided Querier (the checkout transaction's handle, or the pool for a standalone call) so the
// caller controls the commit boundary.
func (r *Repo) Decrement(ctx context.Context, q contracts.Querier, productID string, qty int64) (int64, bool, error) {
	if r.pool == nil {
		return 0, false, fmt.Errorf("cartstock: database not configured")
	}
	if qty <= 0 {
		return 0, false, ErrInsufficientStock
	}
	var remaining int64
	err := q.QueryRow(ctx, `
		update inventory.stock
		   set in_stock_qty = in_stock_qty - $2, updated_at = now()
		 where product_id = (
		       select product_id from inventory.stock
		        where product_id = $1 and in_stock_qty >= $2 and available
		          and (expiry_date is null or expiry_date >= current_date)
		        for update skip locked
		     )
		 returning in_stock_qty`, productID, qty).Scan(&remaining)
	if err != nil {
		if isNoRows(err) {
			return 0, false, nil
		}
		return 0, false, err
	}
	return remaining, true, nil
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
