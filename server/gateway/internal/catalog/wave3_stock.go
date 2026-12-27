package catalog

import (
	"context"
	"fmt"
)

// OptionalCount distinguishes an omitted field (Set false: leave unchanged) from an explicit null
// (Set true, Value nil: clear the limit). The portal always sends all four count keys.
type OptionalCount struct {
	Set   bool
	Value *int64
}

// SellerStockCounts are the optional Wave 3 unit-count fields for a seller stock edit.
type SellerStockCounts struct {
	StockQty          OptionalCount
	LowStockThreshold OptionalCount
	MinQty            OptionalCount
	MaxQty            OptionalCount
}

// SetSellerStockCounts updates unit counts on inventory.stock for a product the seller owns.
// stock_qty/min_qty/max_qty NULL clears the limit (unlimited); low_stock_threshold is NOT NULL in
// the schema, so clearing it falls back to the default 10. A zero count also flips the listing out
// of stock.
func (r *Repo) SetSellerStockCounts(ctx context.Context, productID, sellerID string, c SellerStockCounts) error {
	if r.pool == nil {
		return fmt.Errorf("catalog: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		update inventory.stock s
		   set stock_qty = case when $3 then $4::int8 else s.stock_qty end,
		       low_stock_threshold = case when $5 then coalesce($6::int8, 10) else s.low_stock_threshold end,
		       min_qty = case when $7 then $8::int8 else s.min_qty end,
		       max_qty = case when $9 then $10::int8 else s.max_qty end,
		       updated_at = now()
		  from catalog.products p
		  join directory.stores st on st.id = p.store_id
		 where s.product_id = p.id and p.id = $1 and st.seller_id = $2`,
		productID, sellerID,
		c.StockQty.Set, c.StockQty.Value,
		c.LowStockThreshold.Set, c.LowStockThreshold.Value,
		c.MinQty.Set, c.MinQty.Value,
		c.MaxQty.Set, c.MaxQty.Value)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return fmt.Errorf("catalog: product not found")
	}
	if c.StockQty.Value != nil && *c.StockQty.Value == 0 {
		if _, err := r.pool.Exec(ctx, `
			update catalog.products p set in_stock = false
			  from directory.stores st
			 where p.store_id = st.id and p.id = $1 and st.seller_id = $2`, productID, sellerID); err != nil {
			return err
		}
	}
	return nil
}
