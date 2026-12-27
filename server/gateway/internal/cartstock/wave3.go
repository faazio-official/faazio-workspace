package cartstock

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/jackc/pgx/v5"
)

// Batch is one non-expired stock lot ordered by expiry for FEFO allocation.
type Batch struct {
	BatchID      string `json:"batchId"`
	QtyAvailable int64  `json:"qtyAvailable"`
	ExpiryDate   string `json:"expiryDate"` // YYYY-MM-DD
	MRPPaisa     int64  `json:"mrpPaisa"`
}

// AllocateFEFO allocates qty from non-expired batches in expiry order. Expired batches (or those
// before today) are skipped (expired stock is never sellable). It returns an allocation error when
// the available lots cannot satisfy qty.
func AllocateFEFO(batches []Batch, qty int64, today string) ([]Batch, error) {
	if qty <= 0 {
		return nil, nil
	}
	remaining := qty
	var out []Batch
	for _, b := range batches {
		if b.QtyAvailable <= 0 || b.ExpiryDate < today {
			continue
		}
		if remaining == 0 {
			break
		}
		take := b.QtyAvailable
		if take > remaining {
			take = remaining
		}
		out = append(out, Batch{BatchID: b.BatchID, QtyAvailable: take, ExpiryDate: b.ExpiryDate, MRPPaisa: b.MRPPaisa})
		remaining -= take
	}
	if remaining > 0 {
		return out, ErrInsufficientStock
	}
	return out, nil
}

// ReserveStockTx decrements unit stock using FEFO batches and records RESERVED rows in the same
// transaction as the order. Legacy rows with stock_qty NULL (unlimited) are left unchanged.
func (r *Repo) ReserveStockTx(ctx context.Context, tx pgx.Tx, orderID, userID string, items []contracts.StockReserveItem, expires time.Time) error {
	for _, it := range items {
		if it.Qty <= 0 {
			continue
		}
		var (
			stockQty     *int64
			available    bool
			inStock      *bool
			productState string
			deleted      *time.Time
			disabled     bool
		)
		err := tx.QueryRow(ctx, `
			select s.stock_qty, s.available, p.in_stock, coalesce(p.status::text,''), p.deleted_at,
			       coalesce(p.admin_locked_disabled, false)
			  from catalog.products p
			  left join inventory.stock s on s.product_id = p.id
			 where p.id = $1
			 for update of p`, it.ProductID).
			Scan(&stockQty, &available, &inStock, &productState, &deleted, &disabled)
		if err != nil {
			if err == pgx.ErrNoRows {
				return ErrInsufficientStock
			}
			return err
		}
		if productState != "ACTIVE" || deleted != nil || disabled || !available ||
			(inStock != nil && !*inStock) || stockQty == nil {
			if stockQty == nil && productState == "ACTIVE" && deleted == nil && !disabled && available &&
				(inStock == nil || *inStock) {
				continue // legacy unlimited stock row
			}
			return ErrInsufficientStock
		}
		if *stockQty < it.Qty {
			return ErrInsufficientStock
		}
		rows, err := tx.Query(ctx, `
			select batch_id, qty_available, expiry_date::text, mrp_paisa
			  from inventory.product_batches
			 where product_id = $1 and qty_available > 0 and expiry_date >= current_date
			 order by expiry_date asc, created_at asc
			 for update`, it.ProductID)
		if err != nil {
			return err
		}
		var batches []Batch
		for rows.Next() {
			var b Batch
			if err := rows.Scan(&b.BatchID, &b.QtyAvailable, &b.ExpiryDate, &b.MRPPaisa); err != nil {
				rows.Close()
				return err
			}
			batches = append(batches, b)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
		allocs, aerr := AllocateFEFO(batches, it.Qty, time.Now().UTC().Format("2006-01-02"))
		unbatched := int64(0)
		if aerr != nil {
			if len(batches) == 0 {
				unbatched = it.Qty // stock_qty is authoritative when no lots exist yet
				allocs = nil
			} else {
				return ErrInsufficientStock
			}
		}
		ours := len(batches) == 0
		// Only enforce FEFO sum when batches exist: if they cover less than qty, treat remainder
		// as unbatched stock provisioned through stock_qty.
		if aerr != nil && !ours {
			return ErrInsufficientStock
		}
		for _, a := range allocs {
			if _, err := tx.Exec(ctx, `
				update inventory.product_batches
				   set qty_available = qty_available - $2, updated_at = now()
				 where batch_id = $1`, a.BatchID, a.QtyAvailable); err != nil {
				return err
			}
		}
		_ = unbatched
		if _, err := tx.Exec(ctx, `
			update inventory.stock set stock_qty = stock_qty - $2, updated_at = now()
			 where product_id = $1`, it.ProductID, it.Qty); err != nil {
			return err
		}
		allocJSON, _ := json.Marshal(allocs)
		if allocJSON == nil {
			allocJSON = []byte("[]")
		}
		if _, err := tx.Exec(ctx, `
			insert into inventory.stock_reservations
			  (user_id, product_id, qty, expires_at, order_id, status, batch_allocations)
			values ($1,$2,$3,$4,$5,'RESERVED',$6::jsonb)`,
			userID, it.ProductID, it.Qty, expires, orderID, string(allocJSON)); err != nil {
			return err
		}
	}
	return nil
}

// ReleaseStockForOrder releases RESERVED reservations and restores batch + unit counts (idempotent).
func (r *Repo) ReleaseStockForOrder(ctx context.Context, orderID string) error {
	if r.pool == nil {
		return fmt.Errorf("cartstock: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	rows, err := tx.Query(ctx, `
		select reservation_id, product_id, qty, batch_allocations
		  from inventory.stock_reservations
		 where order_id = $1 and status = 'RESERVED' for update`, orderID)
	if err != nil {
		return err
	}
	type res struct {
		id, product string
		qty         int64
		allocs      []byte
	}
	var list []res
	for rows.Next() {
		var x res
		if err := rows.Scan(&x.id, &x.product, &x.qty, &x.allocs); err != nil {
			rows.Close()
			return err
		}
		list = append(list, x)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, x := range list {
		if _, err := tx.Exec(ctx, `
			update inventory.stock set stock_qty = coalesce(stock_qty,0) + $2, updated_at = now()
			 where product_id = $1`, x.product, x.qty); err != nil {
			return err
		}
		var allocs []Batch
		_ = json.Unmarshal(x.allocs, &allocs)
		for _, a := range allocs {
			if _, err := tx.Exec(ctx, `
				update inventory.product_batches
				   set qty_available = qty_available + $2, updated_at = now()
				 where batch_id = $1`, a.BatchID, a.QtyAvailable); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `
			update inventory.stock_reservations set status = 'RELEASED', released_at = now()
			 where reservation_id = $1`, x.id); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// CommitStockForOrder marks RESERVED reservations COMMITTED at packing (no stock change: units
// were already decremented at placement).
func (r *Repo) CommitStockForOrder(ctx context.Context, orderID string) error {
	if r.pool == nil {
		return fmt.Errorf("cartstock: database not configured")
	}
	_, err := r.pool.Exec(ctx, `
		update inventory.stock_reservations
		   set status = 'COMMITTED', committed_at = now()
		 where order_id = $1 and status = 'RESERVED'`, orderID)
	return err
}

// ReleaseExpiredReservations releases RESERVED rows past their TTL and restores unit + batch counts.
func (r *Repo) ReleaseExpiredReservations(ctx context.Context, now time.Time) (int, error) {
	if r.pool == nil {
		return 0, fmt.Errorf("cartstock: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	rows, err := tx.Query(ctx, `
		select reservation_id, product_id, qty, batch_allocations
		  from inventory.stock_reservations
		 where status = 'RESERVED' and expires_at < $1
		 for update`, now)
	if err != nil {
		return 0, err
	}
	type res struct {
		id, product string
		qty         int64
		allocs      []byte
	}
	var list []res
	for rows.Next() {
		var x res
		if err := rows.Scan(&x.id, &x.product, &x.qty, &x.allocs); err != nil {
			rows.Close()
			return 0, err
		}
		list = append(list, x)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	for _, x := range list {
		if _, err := tx.Exec(ctx, `
			update inventory.stock set stock_qty = coalesce(stock_qty,0) + $2, updated_at = now()
			 where product_id = $1`, x.product, x.qty); err != nil {
			return 0, err
		}
		var allocs []Batch
		_ = json.Unmarshal(x.allocs, &allocs)
		for _, a := range allocs {
			if _, err := tx.Exec(ctx, `
				update inventory.product_batches
				   set qty_available = qty_available + $2, updated_at = now()
				 where batch_id = $1`, a.BatchID, a.QtyAvailable); err != nil {
				return 0, err
			}
		}
		if _, err := tx.Exec(ctx, `
			update inventory.stock_reservations set status = 'RELEASED', released_at = now()
			 where reservation_id = $1`, x.id); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, err
	}
	return len(list), nil
}

// LowStockForOrder returns SKUs reserved by an order that are now at/below their low-stock mark.
func (r *Repo) LowStockForOrder(ctx context.Context, orderID string) ([]contracts.LowStockAlert, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("cartstock: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select distinct p.store_id, p.id, p.name, s.stock_qty, s.low_stock_threshold
		  from inventory.stock_reservations r
		  join inventory.stock s on s.product_id = r.product_id
		  join catalog.products p on p.id = r.product_id
		 where r.order_id = $1 and r.status = 'RESERVED'
		   and s.stock_qty is not null and s.low_stock_threshold is not null
		   and s.stock_qty <= s.low_stock_threshold`, orderID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []contracts.LowStockAlert
	for rows.Next() {
		var a contracts.LowStockAlert
		if err := rows.Scan(&a.StoreID, &a.ProductID, &a.Name, &a.StockQty, &a.Threshold); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}
