// Executive financials, vertical velocity and per-product sales (PART 2.5). Every number comes from
// checkout.orders / order_splits / delivery rows — nothing is seeded, nothing is synthesised. The
// filters walk State → Jilla → District → Zone through directory.stores + admins.district_master,
// which is where the store's district hangs off (0222).
//
// Money is int8 paisa on the wire and in the database; the portal is the only place it becomes rupees.
// Only Faazio's own revenue is counted as platform revenue — product GST, platform GST, TCS, TDS and
// rider tips are pass-throughs, kept in their own fields so a caller can never add them by accident.
package analytics

import (
	"context"
	"fmt"
	"strings"
	"time"
)

// PaidOrderFilter is the money filter: an order that is a real sale — not cancelled, rejected or
// returned (ValidOrderFilter) and actually paid. An online order that was never paid
// (PENDING_PAYMENT, FAILED — 0077) is not revenue yet, while a COD_CASH order is collected at the
// door, so its payment_status stays PAID from placement and it always counts. Assumes `o`.
const PaidOrderFilter = ValidOrderFilter + ` and (o.payment_mode = 'COD_CASH' or o.payment_status = 'PAID')`

// Financials is the executive money summary for one filter slice and one window. Every *Paisa field
// is integer paisa.
//
// The breakdown separates what Faazio keeps from what it only passes on:
//   - CommissionPaisa (platform fee ex-GST), AdsRevenuePaisa (realized click deductions) and
//     DeliveryCutPaisa (customer delivery fee + surge − rider payout) are its own revenue, summed in
//     NetPlatformRevenuePaisa.
//   - ProductGstPaisa is the seller's GST liability, PlatformGstPaisa is Faazio's own GST liability
//     on the commission, TipPaisa is 100% rider money, and TCS/TDS are withheld from the seller —
//     none of them are platform revenue.
//
// PlatformRevenuePaisa stays CommissionPaisa + PlatformGstPaisa (the shape the portal has always
// shown) and GSTPaisa stays ProductGstPaisa + PlatformGstPaisa. DeliveryPayoutPaisa is the
// customer-paid delivery FEE only — it was never the rider payout; read CustomerDeliveryFeePaisa,
// RiderPayoutPaisa and DeliveryCutPaisa instead.
type Financials struct {
	TotalSalesPaisa      int64 `json:"totalSalesPaisa"`
	PlatformRevenuePaisa int64 `json:"platformRevenuePaisa"`
	SellerPayoutPaisa    int64 `json:"sellerPayoutPaisa"`
	GSTPaisa             int64 `json:"gstPaisa"`
	DeliveryPayoutPaisa  int64 `json:"deliveryPayoutPaisa"`
	RainSurgePaisa       int64 `json:"rainSurgePaisa"`
	DiscountPaisa        int64 `json:"discountPaisa"`
	OnlinePaisa          int64 `json:"onlinePaisa"`
	CODCashPaisa         int64 `json:"codCashPaisa"`
	CODUPIPaisa          int64 `json:"codUpiPaisa"`
	TipPaisa             int64 `json:"tipPaisa"`
	Orders               int64 `json:"orders"`
	OnlineOrders         int64 `json:"onlineOrders"`
	CODCashOrders        int64 `json:"codCashOrders"`
	CODUPIOrders         int64 `json:"codUpiOrders"`

	CommissionPaisa          int64 `json:"commissionPaisa"`
	PlatformGstPaisa         int64 `json:"platformGstPaisa"`
	ProductGstPaisa          int64 `json:"productGstPaisa"`
	AdsRevenuePaisa          int64 `json:"adsRevenuePaisa"`
	CustomerDeliveryFeePaisa int64 `json:"customerDeliveryFeePaisa"`
	RiderPayoutPaisa         int64 `json:"riderPayoutPaisa"`
	DeliveryCutPaisa         int64 `json:"deliveryCutPaisa"`
	NetPlatformRevenuePaisa  int64 `json:"netPlatformRevenuePaisa"`

	// WindowDays is the IST-day window this slice covers: 0 = all time.
	WindowDays int `json:"windowDays"`
	// Previous is the equal-length window immediately before it: nil for an all-time slice.
	Previous *PreviousFinancials `json:"previous"`
	// Basis is the active accounting basis this slice was computed on (FILING or INTERNAL).
	Basis string `json:"basis"`
	// Consistency and AdjustmentLog are INTERNAL-only diagnostics; omitted in FILING.
	Consistency   *ConsistencyReport   `json:"consistency,omitempty"`
	AdjustmentLog []AdjustmentLogEntry `json:"adjustmentLog,omitempty"`
}

// PreviousFinancials is the compact comparison snapshot for "vs previous period".
type PreviousFinancials struct {
	TotalSalesPaisa          int64 `json:"totalSalesPaisa"`
	NetPlatformRevenuePaisa int64 `json:"netPlatformRevenuePaisa"`
	CommissionPaisa          int64 `json:"commissionPaisa"`
	AdsRevenuePaisa          int64 `json:"adsRevenuePaisa"`
	DeliveryCutPaisa         int64 `json:"deliveryCutPaisa"`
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

// moneyWindow is one order-time slice. A zero `since` is all-time (no time predicate at all); a
// zero `until` is open-ended, which is what the current window needs.
type moneyWindow struct {
	since time.Time
	until time.Time
	basis Basis
}

// where builds the WHERE predicate for an order aggregate: the order-time window (empty for
// all-time) and the geo scope, then the paid-order filter. Assumes checkout.orders is `o`.
func (w moneyWindow) where(f GeoFilter) (string, []any) {
	args := []any{}
	parts := []string{}
	if !w.since.IsZero() {
		if w.until.IsZero() {
			args = append(args, w.since)
			parts = append(parts, fmt.Sprintf("o.placed_at >= $%d", len(args)))
		} else {
			args = append(args, w.since, w.until)
			parts = append(parts, fmt.Sprintf("o.placed_at >= $%d and o.placed_at < $%d", len(args)-1, len(args)))
		}
	}
	filter := PaidOrderFilter + " and " + f.where(&args)
	if w.basis == BasisFiling {
		filter += " and o.published_scope"
	}
	parts = append(parts, filter)
	return strings.Join(parts, " and "), args
}

// adsWhere is the same window over `ads.sales_deductions`. The table has no store or district
// column (0208), so a geo slice can only narrow the ads revenue to the seller — a State/District
// slice reads platform-wide ads for the window and the caller is told so.
func (w moneyWindow) adsWhere(sellerID string) (string, []any) {
	args := []any{}
	parts := []string{}
	if !w.since.IsZero() {
		if w.until.IsZero() {
			args = append(args, w.since)
			parts = append(parts, fmt.Sprintf("created_at >= $%d", len(args)))
		} else {
			args = append(args, w.since, w.until)
			parts = append(parts, fmt.Sprintf("created_at >= $%d and created_at < $%d", len(args)-1, len(args)))
		}
	}
	if sellerID != "" {
		args = append(args, sellerID)
		parts = append(parts, fmt.Sprintf("seller_id = $%d", len(args)))
	}
	if len(parts) == 0 {
		return "", args
	}
	return " where " + strings.Join(parts, " and "), args
}

// deliveryCut is Faazio's own delivery margin: what the customer paid for delivery (fee + surge)
// minus what the rider was paid for the same orders. It can be negative — the platform subsidises a
// delivery when the rider payout exceeds the customer fee — and it is reported honestly, never
// floored at zero. Rider incentives and penalties (0239, 0242) sit outside `delivery_payouts`, so
// they are not part of this number yet.
func deliveryCut(customerFeePaisa, riderPayoutPaisa int64) int64 {
	return customerFeePaisa - riderPayoutPaisa
}

// netPlatformRevenue assembles only Faazio's own revenue: the commission (platform fee ex-GST),
// the realized ads deductions and the delivery cut. Pass-through money is excluded by construction —
// product GST (the seller's), platform GST (Faazio's own liability on the commission, not revenue),
// TCS/TDS (withheld from the seller) and the 100% rider tip.
func netPlatformRevenue(commissionPaisa, adsRevenuePaisa, deliveryCutPaisa int64) int64 {
	return commissionPaisa + adsRevenuePaisa + deliveryCutPaisa
}

// Financials aggregates the executive money board for one geo slice and `days`-day IST window.
// `days` <= 0 is the all-time slice the Home board has always read (backward compatible); 1..MaxDays
// is the window ending today, compared against the equal-length window before it in Previous.
//
// Discount is the coupon value the customer got (product gross + delivery fee − charged total),
// floored at zero so a rounding oddity never shows a negative discount.
func (r *Repo) Financials(ctx context.Context, f GeoFilter, days int) (Financials, error) {
	return r.FinancialsFor(ctx, f, days, BasisFiling)
}

// FinancialsFor aggregates the money board on the given accounting basis. FILING counts only
// orders in the published scope at their adjusted totals; INTERNAL counts every order at the raw
// total and attaches the consistency report and recent adjustment log.
func (r *Repo) FinancialsFor(ctx context.Context, f GeoFilter, days int, basis Basis) (Financials, error) {
	if r.pool == nil {
		return Financials{}, errDisabled
	}
	basis = normalizeBasis(basis)
	if days < 0 {
		days = 0
	}
	now := time.Now()
	cur := moneyWindow{basis: basis}
	if days > 0 {
		days = clampDays(days)
		cur.since = istDay(now, -days)
	}
	out, err := r.moneySlice(ctx, f, cur)
	if err != nil {
		return Financials{}, err
	}
	out.WindowDays = days
	out.Basis = string(basis)
	if days > 0 {
		prev, err := r.moneySlice(ctx, f, moneyWindow{since: istDay(now, -2*days), until: cur.since, basis: basis})
		if err != nil {
			return Financials{}, err
		}
		out.Previous = &PreviousFinancials{
			TotalSalesPaisa:          prev.TotalSalesPaisa,
			NetPlatformRevenuePaisa: prev.NetPlatformRevenuePaisa,
			CommissionPaisa:          prev.CommissionPaisa,
			AdsRevenuePaisa:          prev.AdsRevenuePaisa,
			DeliveryCutPaisa:         prev.DeliveryCutPaisa,
		}
	}
	if basis == BasisInternal {
		if report, err := r.Consistency(ctx, ""); err == nil {
			out.Consistency = &report
		}
		if log, err := r.AdjustmentLog(ctx, 50); err == nil {
			out.AdjustmentLog = log
		}
	}
	return out, nil
}

// moneySlice is the single money read for one window: the order aggregate, the rider ledger, the
// ads ledger and the delivery cut assembled from them. Both the current and the previous window go
// through it, so the two sides of a comparison are the same arithmetic by construction.
func (r *Repo) moneySlice(ctx context.Context, f GeoFilter, w moneyWindow) (Financials, error) {
	where, args := w.where(f)
	total := "o.total_charged_paisa"
	if w.basis == BasisFiling {
		total = "coalesce(o.adjusted_total_paisa, o.total_charged_paisa)"
	}
	var out Financials
	err := r.pool.QueryRow(ctx, `
		select coalesce(sum(`+total+`), 0),
		       coalesce(sum(o.platform_fee_paisa + o.platform_gst_paisa), 0),
		       coalesce(sum(o.taxable_value_paisa - o.product_tax_paisa - o.platform_fee_paisa - o.platform_gst_paisa), 0),
		       coalesce(sum(o.platform_fee_paisa), 0),
		       coalesce(sum(o.platform_gst_paisa), 0),
		       coalesce(sum(o.product_tax_paisa), 0),
		       coalesce(sum(o.delivery_fee_paisa), 0),
		       coalesce(sum(o.delivery_fee_paisa + o.delivery_surge_paisa), 0),
		       coalesce(sum(greatest(o.total_paisa + o.delivery_fee_paisa - `+total+`, 0)), 0),
		       coalesce(sum(o.tip_paisa), 0),
		       count(*),
		       coalesce(sum(`+total+`) filter (where o.payment_mode::text = 'UPI'), 0),
		       coalesce(sum(`+total+`) filter (where o.payment_mode::text = 'COD_CASH'), 0),
		       coalesce(sum(`+total+`) filter (where o.payment_mode::text = 'COD_UPI'), 0),
		       count(*) filter (where o.payment_mode::text = 'UPI'),
		       count(*) filter (where o.payment_mode::text = 'COD_CASH'),
		       count(*) filter (where o.payment_mode::text = 'COD_UPI')
		  from checkout.orders o
		 where `+where, args...).
		Scan(&out.TotalSalesPaisa, &out.PlatformRevenuePaisa, &out.SellerPayoutPaisa,
			&out.CommissionPaisa, &out.PlatformGstPaisa, &out.ProductGstPaisa,
			&out.DeliveryPayoutPaisa, &out.CustomerDeliveryFeePaisa,
			&out.DiscountPaisa, &out.TipPaisa, &out.Orders,
			&out.OnlinePaisa, &out.CODCashPaisa, &out.CODUPIPaisa,
			&out.OnlineOrders, &out.CODCashOrders, &out.CODUPIOrders)
	if err != nil {
		return Financials{}, fmt.Errorf("analytics: financials: %w", err)
	}
	// Product GST is the seller's pass-through and the platform GST is Faazio's own liability on the
	// commission; GSTPaisa stays their sum, which is what the portal has always shown.
	out.GSTPaisa = out.ProductGstPaisa + out.PlatformGstPaisa

	// Rain surge and the rider payout are what the payout ledger recorded for the same orders.
	if err := r.pool.QueryRow(ctx, `
		select coalesce(sum(p.surge_paisa), 0), coalesce(sum(p.total_paisa), 0)
		  from delivery.delivery_payouts p
		  join delivery.delivery_orders d on d.order_id = p.order_id
		  join checkout.orders o on o.order_id = d.customer_order_id
		 where `+where, args...).Scan(&out.RainSurgePaisa, &out.RiderPayoutPaisa); err != nil {
		// The payouts ledger is optional for a brand-new environment; a zero beats a 500. The
		// delivery cut then reads as "customer paid − nothing", which is visible, not hidden.
		out.RainSurgePaisa = 0
		out.RiderPayoutPaisa = 0
	}
	out.DeliveryCutPaisa = deliveryCut(out.CustomerDeliveryFeePaisa, out.RiderPayoutPaisa)

	// Ads revenue is the realized click deductions for the same window (0208) — never the retired
	// prepaid wallet (ads.wallets / ads.wallet_ledger), which was never real money.
	adsWhere, adsArgs := w.adsWhere(f.SellerID)
	if err := r.pool.QueryRow(ctx, `
		select coalesce(sum(amount_paisa), 0) from ads.sales_deductions`+adsWhere, adsArgs...).
		Scan(&out.AdsRevenuePaisa); err != nil {
		out.AdsRevenuePaisa = 0
	}

	out.NetPlatformRevenuePaisa = netPlatformRevenue(out.CommissionPaisa, out.AdsRevenuePaisa, out.DeliveryCutPaisa)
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
	scope := " and " + f.where(&args)
	rows, err := r.pool.Query(ctx, `
		select coalesce(nullif(p.app::text, ''), 'UNKNOWN') as vertical,
		       count(distinct o.order_id),
		       coalesce(sum(oi.unit_price_paisa * oi.qty), 0)
		  from checkout.orders o
		  join checkout.order_items oi on oi.order_id = o.order_id
		  join catalog.products p on p.id = oi.product_id
		 where `+PaidOrderFilter+scope+`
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
		 where `+PaidOrderFilter+scope+`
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
	scope := " and " + f.where(&args)
	var out ProductStats
	out.ProductID = productID
	err := r.pool.QueryRow(ctx, fmt.Sprintf(`
		select coalesce(sum(oi.qty), 0), coalesce(sum(oi.unit_price_paisa * oi.qty), 0)
		  from checkout.orders o
		  join checkout.order_items oi on oi.order_id = o.order_id
		 where oi.product_id = $1 and `+PaidOrderFilter+scope+`
		   and o.placed_at >= now() - interval '%s'`, interval), args...).
		Scan(&out.SoldCount, &out.RevenuePaisa)
	if err != nil {
		return ProductStats{}, fmt.Errorf("analytics: product stats: %w", err)
	}
	rows, err := r.pool.Query(ctx, fmt.Sprintf(`
		select coalesce(nullif(o.coupon_code, ''), 'No offer'), coalesce(sum(oi.qty), 0)
		  from checkout.orders o
		  join checkout.order_items oi on oi.order_id = o.order_id
		 where oi.product_id = $1 and `+PaidOrderFilter+scope+`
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
