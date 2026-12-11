package analytics

import (
	"context"
	"errors"
	"fmt"
	"sort"

	"github.com/jackc/pgx/v5"
)

func sortPoints(points []Point) {
	sort.Slice(points, func(i, j int) bool { return points[i].Date < points[j].Date })
}

// StoreFee is one of the seller's stores with the platform fee that applies to its lines and the
// Super Admin customer-visibility settings (0169) used by the seller page toggles.
type StoreFee struct {
	StoreID        string `json:"storeId"`
	ShopName       string `json:"shopName"`
	PlatformFeePct int    `json:"platformFeePct"`
	ShowSellerName bool   `json:"showSellerName"`
	ShowAddress    bool   `json:"showAddress"`
	// Mart binding (0192) + per-shop approval, so Super Admin can review and adjust the category
	// on the seller's detail page before approving the shop.
	App                   string `json:"app,omitempty"`
	ApprovalStatus        string `json:"approvalStatus,omitempty"`
	SellerCategoryID      string `json:"sellerCategoryId,omitempty"`
	SellerCategoryName    string `json:"sellerCategoryName,omitempty"`
	SellerSubCategoryID   string `json:"sellerSubCategoryId,omitempty"`
	SellerSubCategoryName string `json:"sellerSubCategoryName,omitempty"`
	// 0207: a Food shop cannot be live without a valid 14-digit FSSAI, so the admin page shows
	// the number it is gated on instead of leaving the reviewer to guess.
	FSSAINumber string `json:"fssaiNumber,omitempty"`
}

// ProductInsight is one live product of the seller with its traffic and sales for the window.
type ProductInsight struct {
	ProductID      string `json:"productId"`
	Name           string `json:"name"`
	Category       string `json:"category"`
	StoreID        string `json:"storeId"`
	ShopName       string `json:"shopName"`
	PricePaisa     int64  `json:"pricePaisa"`
	PlatformFeePct int    `json:"platformFeePct"`
	Views          int64  `json:"views"`
	Orders         int64  `json:"orders"`
	GMVPaisa       int64  `json:"gmvPaisa"`
	FeePaisa       int64  `json:"feePaisa"`
}

// LedgerTotals sums the window for the seller before and after commission.
type LedgerTotals struct {
	Orders     int64 `json:"orders"`
	Views      int64 `json:"views"`
	GMVPaisa   int64 `json:"gmvPaisa"`
	FeePaisa   int64 `json:"feePaisa"`
	NetPaisa   int64 `json:"netPaisa"`
	UniqueDays int   `json:"uniqueDays"`
}

// SellerLedger is the superadmin seller page payload: identity, payout cadence, store fees,
// product-level views-vs-orders, the daily series and the window totals.
type SellerLedger struct {
	SellerID    string           `json:"sellerId"`
	SellerName  string           `json:"sellerName"`
	ShopName    string           `json:"shopName"`
	PayoutCycle string           `json:"payoutCycle"`
	Days        int              `json:"days"`
	Stores      []StoreFee       `json:"stores"`
	Totals      LedgerTotals     `json:"totals"`
	Series      []Point          `json:"series"`
	Products    []ProductInsight `json:"products"`
}

// ViewDay is one IST day of product visits across the marketplace.
type ViewDay struct {
	Date  string `json:"date"`
	Views int64  `json:"views"`
}

// StoreTraffic is one store's visits and the orders they produced in the window.
type StoreTraffic struct {
	StoreID  string `json:"storeId"`
	ShopName string `json:"shopName"`
	SellerID string `json:"sellerId"`
	Views    int64  `json:"views"`
	Orders   int64  `json:"orders"`
	GMVPaisa int64  `json:"gmvPaisa"`
	Products int64  `json:"productsViewed"`
}

// TrafficOverview is the superadmin daily-visits page payload.
type TrafficOverview struct {
	Days   int            `json:"days"`
	Totals ViewDay        `json:"totals"`
	Daily  []ViewDay      `json:"daily"`
	Stores []StoreTraffic `json:"stores"`
}

// SellerLedger reads one seller's window straight from the ledger: orders come from
// checkout.order_items scoped to the seller's own stores, views from catalog.product_views, and the
// platform fee from each store's platform_fee_pct. No seeded or generated numbers.
func (r *Repo) SellerLedger(ctx context.Context, sellerID string, days int) (*SellerLedger, error) {
	if r.pool == nil {
		return nil, errDisabled
	}
	if days < 1 {
		days = 30
	}
	if days > MaxDays {
		days = MaxDays
	}
	out := &SellerLedger{SellerID: sellerID, Days: days, Stores: []StoreFee{}, Products: []ProductInsight{}, Series: []Point{}}

	err := r.pool.QueryRow(ctx, `
		select coalesce(nullif(trim(owner_name), ''), seller_id), payout_cycle
		  from sellers.sellers where seller_id = $1`, sellerID).Scan(&out.SellerName, &out.PayoutCycle)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrSellerNotFound
		}
		return nil, fmt.Errorf("analytics: seller ledger identity: %w", err)
	}

	storeRows, err := r.pool.Query(ctx, `
		select s.id, s.name, s.platform_fee_pct, s.show_seller_name, s.show_address,
		       coalesce(s.app::text, ''), coalesce(s.approval_status::text, ''),
		       coalesce(s.seller_category_id::text, ''), coalesce(cat.name, ''),
		       coalesce(s.seller_subcategory_id::text, ''), coalesce(sub.name, ''),
		       coalesce(s.fssai_number, '')
		  from directory.stores s
		  left join taxonomy.categories cat on cat.id = s.seller_category_id
		  left join taxonomy.categories sub on sub.id = s.seller_subcategory_id
		 where s.seller_id = $1 order by s.name`, sellerID)
	if err != nil {
		return nil, fmt.Errorf("analytics: seller ledger stores: %w", err)
	}
	for storeRows.Next() {
		var s StoreFee
		if err := storeRows.Scan(&s.StoreID, &s.ShopName, &s.PlatformFeePct, &s.ShowSellerName, &s.ShowAddress,
			&s.App, &s.ApprovalStatus, &s.SellerCategoryID, &s.SellerCategoryName,
			&s.SellerSubCategoryID, &s.SellerSubCategoryName, &s.FSSAINumber); err != nil {
			storeRows.Close()
			return nil, fmt.Errorf("analytics: seller ledger store scan: %w", err)
		}
		if out.ShopName == "" {
			out.ShopName = s.ShopName
		}
		out.Stores = append(out.Stores, s)
	}
	storeRows.Close()
	if err := storeRows.Err(); err != nil {
		return nil, fmt.Errorf("analytics: seller ledger stores: %w", err)
	}

	productRows, err := r.pool.Query(ctx, `
		select p.id, p.name, p.category, p.store_id, st.name, p.price_paisa, st.platform_fee_pct,
		       coalesce(v.views, 0), coalesce(o.orders, 0), coalesce(o.gmv, 0),
		       coalesce(o.gmv, 0) * st.platform_fee_pct / 100
		  from catalog.products p
		  join directory.stores st on st.id = p.store_id
		  left join (
		        select product_id, count(*) as views
		          from catalog.product_views
		         where seller_id = $1 and viewed_on >= (current_date - ($2::int - 1))
		         group by product_id
		       ) v on v.product_id = p.id
		  left join (
		        select oi.product_id, count(distinct o.order_id) as orders,
		               sum(oi.unit_price_paisa * oi.qty) as gmv
		          from checkout.order_items oi
		          join checkout.orders o on o.order_id = oi.order_id
		         where oi.store_id in (select id from directory.stores where seller_id = $1)
		           and o.placed_at >= $3
		           and `+ValidOrderFilter+`
		         group by oi.product_id
		       ) o on o.product_id = p.id
		 where st.seller_id = $1 and p.deleted_at is null
		 order by coalesce(v.views, 0) desc, coalesce(o.orders, 0) desc, p.name`, sellerID, days, Since(days))
	if err != nil {
		return nil, fmt.Errorf("analytics: seller ledger products: %w", err)
	}
	for productRows.Next() {
		var p ProductInsight
		if err := productRows.Scan(&p.ProductID, &p.Name, &p.Category, &p.StoreID, &p.ShopName,
			&p.PricePaisa, &p.PlatformFeePct, &p.Views, &p.Orders, &p.GMVPaisa, &p.FeePaisa); err != nil {
			productRows.Close()
			return nil, fmt.Errorf("analytics: seller ledger product scan: %w", err)
		}
		out.Totals.Views += p.Views
		out.Totals.FeePaisa += p.FeePaisa
		out.Products = append(out.Products, p)
	}
	productRows.Close()
	if err := productRows.Err(); err != nil {
		return nil, fmt.Errorf("analytics: seller ledger products: %w", err)
	}

	salesByDay := map[string]*Point{}
	salesRows, err := r.pool.Query(ctx, `
		select to_char((o.placed_at at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD') as day,
		       count(distinct o.order_id) as orders,
		       coalesce(sum(oi.unit_price_paisa * oi.qty), 0) as gmv
		  from checkout.order_items oi
		  join checkout.orders o on o.order_id = oi.order_id
		 where oi.store_id in (select id from directory.stores where seller_id = $1)
		   and o.placed_at >= $2
		   and `+ValidOrderFilter+`
		 group by 1 order by 1`, sellerID, Since(days))
	if err != nil {
		return nil, fmt.Errorf("analytics: seller ledger series: %w", err)
	}
	for salesRows.Next() {
		var day string
		var orders, gmv int64
		if err := salesRows.Scan(&day, &orders, &gmv); err != nil {
			salesRows.Close()
			return nil, fmt.Errorf("analytics: seller ledger series scan: %w", err)
		}
		salesByDay[day] = &Point{Date: day, Orders: orders, GMVPaisa: gmv}
	}
	salesRows.Close()
	if err := salesRows.Err(); err != nil {
		return nil, fmt.Errorf("analytics: seller ledger series: %w", err)
	}

	viewRows, err := r.pool.Query(ctx, `
		select to_char(viewed_on, 'YYYY-MM-DD'), count(*)
		  from catalog.product_views
		 where seller_id = $1 and viewed_on >= (current_date - ($2::int - 1))
		 group by 1 order by 1`, sellerID, days)
	if err != nil {
		return nil, fmt.Errorf("analytics: seller ledger views: %w", err)
	}
	viewsByDay := map[string]int64{}
	for viewRows.Next() {
		var day string
		var views int64
		if err := viewRows.Scan(&day, &views); err != nil {
			viewRows.Close()
			return nil, fmt.Errorf("analytics: seller ledger views scan: %w", err)
		}
		viewsByDay[day] = views
	}
	viewRows.Close()
	if err := viewRows.Err(); err != nil {
		return nil, fmt.Errorf("analytics: seller ledger views: %w", err)
	}

	seen := map[string]bool{}
	for _, p := range salesByDay {
		if v, ok := viewsByDay[p.Date]; ok {
			p.Views = int(v)
			delete(viewsByDay, p.Date)
		}
		seen[p.Date] = true
		out.Series = append(out.Series, *p)
	}
	for day, views := range viewsByDay {
		if seen[day] {
			continue
		}
		out.Series = append(out.Series, Point{Date: day, Views: int(views)})
	}
	sortPoints(out.Series)
	for _, p := range out.Series {
		out.Totals.Orders += p.Orders
		out.Totals.GMVPaisa += p.GMVPaisa
	}
	out.Totals.NetPaisa = out.Totals.GMVPaisa - out.Totals.FeePaisa
	out.Totals.UniqueDays = len(out.Series)
	return out, nil
}

// ErrSellerNotFound is returned when the seller id has no row in sellers.sellers.
var ErrSellerNotFound = errors.New("analytics: seller not found")

// Traffic reads marketplace-wide product visits for the window: a daily series plus per-store
// visits against the orders those visits produced. Only stores with traffic or orders are listed.
func (r *Repo) Traffic(ctx context.Context, days int) (*TrafficOverview, error) {
	if r.pool == nil {
		return nil, errDisabled
	}
	if days < 1 {
		days = 30
	}
	if days > MaxDays {
		days = MaxDays
	}
	out := &TrafficOverview{Days: days, Daily: []ViewDay{}, Stores: []StoreTraffic{}}

	dailyRows, err := r.pool.Query(ctx, `
		select to_char(viewed_on, 'YYYY-MM-DD'), count(*)
		  from catalog.product_views
		 where viewed_on >= (current_date - ($1::int - 1))
		 group by 1 order by 1`, days)
	if err != nil {
		return nil, fmt.Errorf("analytics: traffic daily: %w", err)
	}
	for dailyRows.Next() {
		var d ViewDay
		if err := dailyRows.Scan(&d.Date, &d.Views); err != nil {
			dailyRows.Close()
			return nil, fmt.Errorf("analytics: traffic daily scan: %w", err)
		}
		out.Totals.Views += d.Views
		out.Daily = append(out.Daily, d)
	}
	dailyRows.Close()
	if err := dailyRows.Err(); err != nil {
		return nil, fmt.Errorf("analytics: traffic daily: %w", err)
	}
	out.Totals.Date = "all"

	storeRows, err := r.pool.Query(ctx, `
		select st.id, st.name, coalesce(st.seller_id, ''),
		       coalesce(v.views, 0), coalesce(p.products, 0),
		       coalesce(o.orders, 0), coalesce(o.gmv, 0)
		  from directory.stores st
		  left join (
		        select store_id, count(*) as views, count(distinct product_id) as products
		          from catalog.product_views
		         where viewed_on >= (current_date - ($1::int - 1))
		         group by store_id
		       ) v on v.store_id = st.id
		  left join (
		        select oi.store_id, count(distinct o.order_id) as orders,
		               sum(oi.unit_price_paisa * oi.qty) as gmv
		          from checkout.order_items oi
		          join checkout.orders o on o.order_id = oi.order_id
		         where o.placed_at >= $2 and `+ValidOrderFilter+`
		         group by oi.store_id
		       ) o on o.store_id = st.id
		 where coalesce(v.views, 0) > 0 or coalesce(o.orders, 0) > 0
		 order by coalesce(v.views, 0) desc, coalesce(o.orders, 0) desc`, days, Since(days))
	if err != nil {
		return nil, fmt.Errorf("analytics: traffic stores: %w", err)
	}
	for storeRows.Next() {
		var s StoreTraffic
		if err := storeRows.Scan(&s.StoreID, &s.ShopName, &s.SellerID, &s.Views, &s.Products, &s.Orders, &s.GMVPaisa); err != nil {
			storeRows.Close()
			return nil, fmt.Errorf("analytics: traffic store scan: %w", err)
		}
		out.Stores = append(out.Stores, s)
	}
	storeRows.Close()
	if err := storeRows.Err(); err != nil {
		return nil, fmt.Errorf("analytics: traffic stores: %w", err)
	}
	return out, nil
}
