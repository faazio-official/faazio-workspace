// Executive financials, vertical velocity and per-product sales (PART 2.5). Every number comes from
// checkout.orders / order_splits / delivery rows — nothing is seeded, nothing is synthesised. The
// filters walk State → Jilla → District → Zone through directory.stores + admins.district_master,
// which is where the store's district hangs off (0222).
package analytics

import (
	"context"
	"fmt"
	"strings"
)

// Financials is the executive money summary for one filter slice.
type Financials struct {
	TotalSalesPaisa       int64 `json:"totalSalesPaisa"`
	PlatformRevenuePaisa  int64 `json:"platformRevenuePaisa"`
	SellerPayoutPaisa     int64 `json:"sellerPayoutPaisa"`
	GSTPaisa              int64 `json:"gstPaisa"`
	DeliveryPayoutPaisa   int64 `json:"deliveryPayoutPaisa"`
	RainSurgePaisa        int64 `json:"rainSurgePaisa"`
	DiscountPaisa         int64 `json:"discountPaisa"`
	OnlinePaisa           int64 `json:"onlinePaisa"`
	CODCashPaisa          int64 `json:"codCashPaisa"`
	CODUPIPaisa           int64 `json:"codUpiPaisa"`
	TipPaisa              int64 `json:"tipPaisa"`
	Orders                int64 `json:"orders"`
	OnlineOrders          int64 `json:"onlineOrders"`
	CODCashOrders         int64 `json:"codCashOrders"`
	CODUPIOrders          int64 `json:"codUpiOrders"`
}

// GeoFilter is the four-tier drill-down the console sends. Empty means "all".
type GeoFilter struct {
	State    string
	Jilla    string
	District string
	Zone     string
	SellerID string
}

// where builds the store-scoped predicate shared by all three reads. The order's stores are its
// vendor_store_ids; a multi-seller order matches when any of its stores is in the slice.
func (f GeoFilter) where(args *[]any) string {
	conds := []string{"exists (select 1 from directory.stores s where s.id = any(o.vendor_store_ids)"}
	if f.State != "" {
		*args = append(*args, f.State)
		conds = append(conds, fmt.Sprintf(" and s.state_code = $%d", len(*args)))
	}
	if f.District != "" {
		*args = append(*args, f.District)
		conds = append(conds, fmt.Sprintf(" and s.district_code = $%d", len(*args)))
	}
	if f.SellerID != "" {
		*args = append(*args, f.SellerID)
		conds = append(conds, fmt.Sprintf(" and s.seller_id = $%d", len(*args)))
	}
	if f.Jilla != "" || f.Zone != "" {
		dm := []string{"dm.district_code = s.district_code"}
		if f.Jilla != "" {
			*args = append(*args, f.Jilla)
			dm = append(dm, fmt.Sprintf("dm.jilla_code = $%d", len(*args)))
		}
		if f.Zone != "" {
			*args = append(*args, f.Zone)
			dm = append(dm, fmt.Sprintf("dm.zone_code = $%d", len(*args)))
		}
		conds = append(conds, fmt.Sprintf(" and exists (select 1 from admins.district_master dm where %s)", strings.Join(dm, " and ")))
	}
	conds = append(conds, ")")
	return strings.Join(conds, "")
}

// Financials aggregates the executive money board. Discount is the coupon value the customer got
// (product gross + delivery fee − charged total), floored at zero so a rounding oddity never shows a
// negative discount.
func (r *Repo) Financials(ctx context.Context, f GeoFilter) (Financials, error) {
	if r.pool == nil {
		return Financials{}, errDisabled
	}
	args := []any{}
	scope := f.where(&args)
	var out Financials
	err := r.pool.QueryRow(ctx, `
		select coalesce(sum(o.total_charged_paisa), 0),
		       coalesce(sum(o.platform_fee_paisa + o.platform_gst_paisa), 0),
		       coalesce(sum(o.taxable_value_paisa - o.product_tax_paisa - o.platform_fee_paisa - o.platform_gst_paisa), 0),
		       coalesce(sum(o.product_tax_paisa + o.platform_gst_paisa), 0),
		       coalesce(sum(o.delivery_fee_paisa), 0),
		       coalesce(sum(greatest(o.total_paisa + o.delivery_fee_paisa - o.total_charged_paisa, 0)), 0),
		       coalesce(sum(o.tip_paisa), 0),
		       count(*),
		       coalesce(sum(o.total_charged_paisa) filter (where o.payment_mode::text = 'UPI'), 0),
		       coalesce(sum(o.total_charged_paisa) filter (where o.payment_mode::text = 'COD_CASH'), 0),
		       coalesce(sum(o.total_charged_paisa) filter (where o.payment_mode::text = 'COD_UPI'), 0),
		       count(*) filter (where o.payment_mode::text = 'UPI'),
		       count(*) filter (where o.payment_mode::text = 'COD_CASH'),
		       count(*) filter (where o.payment_mode::text = 'COD_UPI')
		  from checkout.orders o
		 where `+ValidOrderFilter+scope, args...).
		Scan(&out.TotalSalesPaisa, &out.PlatformRevenuePaisa, &out.SellerPayoutPaisa, &out.GSTPaisa,
			&out.DeliveryPayoutPaisa, &out.DiscountPaisa, &out.TipPaisa, &out.Orders,
			&out.OnlinePaisa, &out.CODCashPaisa, &out.CODUPIPaisa,
			&out.OnlineOrders, &out.CODCashOrders, &out.CODUPIOrders)
	if err != nil {
		return Financials{}, fmt.Errorf("analytics: financials: %w", err)
	}
	// Rain surge is what the rider payout ledger recorded for the same slice.
	if err := r.pool.QueryRow(ctx, `
		select coalesce(sum(p.surge_paisa), 0)
		  from delivery.delivery_payouts p
		  join delivery.delivery_orders d on d.order_id = p.order_id
		  join checkout.orders o on o.order_id = d.customer_order_id
		 where `+ValidOrderFilter+scope, args...).Scan(&out.RainSurgePaisa); err != nil {
		// The payouts ledger is optional for a brand-new environment; a zero surge beats a 500.
		out.RainSurgePaisa = 0
	}
	return out, nil
}

// VerticalCount is one vertical's order volume and top categories.
type VerticalCount struct {
	Vertical   string       `json:"vertical"`
	Orders     int64        `json:"orders"`
	GMVPaisa   int64        `json:"gmvPaisa"`
	Categories []CategoryRow `json:"categories"`
}

// CategoryRow is one category inside a vertical.
type CategoryRow struct {
	Name   string `json:"name"`
	Orders int64  `json:"orders"`
}

// Velocity answers "what is moving" per vertical and top categories inside the slice.
func (r *Repo) Velocity(ctx context.Context, f GeoFilter) ([]VerticalCount, error) {
	if r.pool == nil {
		return nil, errDisabled
	}
	args := []any{}
	scope := f.where(&args)
	rows, err := r.pool.Query(ctx, `
		select coalesce(nullif(p.app::text, ''), 'UNKNOWN') as vertical,
		       count(distinct o.order_id),
		       coalesce(sum(oi.unit_price_paisa * oi.qty), 0)
		  from checkout.orders o
		  join checkout.order_items oi on oi.order_id = o.order_id
		  join catalog.products p on p.id = oi.product_id
		 where `+ValidOrderFilter+scope+`
		 group by 1 order by 2 desc`, args...)
	if err != nil {
		return nil, fmt.Errorf("analytics: velocity: %w", err)
	}
	out := []VerticalCount{}
	index := map[string]int{}
	for rows.Next() {
		var v VerticalCount
		if err := rows.Scan(&v.Vertical, &v.Orders, &v.GMVPaisa); err != nil {
			rows.Close()
			return nil, err
		}
		v.Categories = []CategoryRow{}
		index[v.Vertical] = len(out)
		out = append(out, v)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	cats, err := r.pool.Query(ctx, `
		select coalesce(nullif(p.app::text, ''), 'UNKNOWN') as vertical,
		       coalesce(nullif(p.category, ''), 'Uncategorised') as category,
		       count(*) as orders
		  from checkout.orders o
		  join checkout.order_items oi on oi.order_id = o.order_id
		  join catalog.products p on p.id = oi.product_id
		 where `+ValidOrderFilter+scope+`
		 group by 1, 2 order by 3 desc`, args...)
	if err != nil {
		return nil, fmt.Errorf("analytics: velocity categories: %w", err)
	}
	defer cats.Close()
	kept := map[string]int{}
	for cats.Next() {
		var vertical, name string
		var n int64
		if err := cats.Scan(&vertical, &name, &n); err != nil {
			return nil, err
		}
		i, ok := index[vertical]
		if !ok || kept[vertical] >= 5 {
			continue
		}
		kept[vertical]++
		out[i].Categories = append(out[i].Categories, CategoryRow{Name: name, Orders: n})
	}
	return out, cats.Err()
}

// ProductStats is one product's sales over a period.
type ProductStats struct {
	ProductID    string        `json:"productId"`
	SoldCount    int64         `json:"soldCount"`
	RevenuePaisa int64         `json:"revenuePaisa"`
	ByOffer      []OfferSold   `json:"byOffer"`
}

// OfferSold is the count sold while one coupon code was applied.
type OfferSold struct {
	CouponCode string `json:"couponCode"`
	Sold       int64  `json:"sold"`
}

// ProductStats reads a product's units and revenue for the period bucket (day|week|month|year).
func (r *Repo) ProductStats(ctx context.Context, productID, period string, f GeoFilter) (ProductStats, error) {
	if r.pool == nil {
		return ProductStats{}, errDisabled
	}
	interval := "30 days"
	switch period {
	case "day":
		interval = "1 day"
	case "week":
		interval = "7 days"
	case "month":
		interval = "30 days"
	case "year":
		interval = "365 days"
	}
	args := []any{productID}
	scope := f.where(&args)
	var out ProductStats
	out.ProductID = productID
	err := r.pool.QueryRow(ctx, fmt.Sprintf(`
		select coalesce(sum(oi.qty), 0), coalesce(sum(oi.unit_price_paisa * oi.qty), 0)
		  from checkout.orders o
		  join checkout.order_items oi on oi.order_id = o.order_id
		 where oi.product_id = $1 and `+ValidOrderFilter+scope+`
		   and o.placed_at >= now() - interval '%s'`, interval), args...).
		Scan(&out.SoldCount, &out.RevenuePaisa)
	if err != nil {
		return ProductStats{}, fmt.Errorf("analytics: product stats: %w", err)
	}
	rows, err := r.pool.Query(ctx, fmt.Sprintf(`
		select coalesce(nullif(o.coupon_code, ''), 'No offer'), coalesce(sum(oi.qty), 0)
		  from checkout.orders o
		  join checkout.order_items oi on oi.order_id = o.order_id
		 where oi.product_id = $1 and `+ValidOrderFilter+scope+`
		   and o.placed_at >= now() - interval '%s'
		 group by 1 order by 2 desc`, interval), args...)
	if err != nil {
		return ProductStats{}, fmt.Errorf("analytics: product offers: %w", err)
	}
	defer rows.Close()
	out.ByOffer = []OfferSold{}
	for rows.Next() {
		var o OfferSold
		if err := rows.Scan(&o.CouponCode, &o.Sold); err != nil {
			return ProductStats{}, err
		}
		out.ByOffer = append(out.ByOffer, o)
	}
	return out, rows.Err()
}
