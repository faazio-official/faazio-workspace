// User 360 (PART 2.4): everything a Super Admin needs about one customer on one screen — joins,
// orders, payment mix, vertical mix, coins, streak milestones, search keywords and the order ledger.
// Reads only; nothing here mutates a customer.
package users

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// Repo is the Postgres read model for the Customer 360 view.
type Repo struct{ pool *db.Pool }

// NewRepo builds the repo.
func NewRepo(pool *db.Pool) *Repo { return &Repo{pool: pool} }

// Handler serves /admin/users/{id}/360.
type Handler struct{ repo *Repo }

// NewHandler builds the handler.
func NewHandler(repo *Repo) *Handler { return &Handler{repo: repo} }

// Register mounts the admin route.
func (h *Handler) Register(r chi.Router) {
	r.Group(func(r chi.Router) {
		r.Use(auth.Require)
		r.Get("/admin/users/{id}/360", h.threeSixty)
	})
}

// Summary is the top strip.
type Summary struct {
	UserID          string `json:"userId"`
	Name            string `json:"name"`
	Phone           string `json:"phone"`
	Email           string `json:"email"`
	JoinedAt        string `json:"joinedAt"`
	TotalOrders     int64  `json:"totalOrders"`
	PaidOrders      int64  `json:"paidOrders"`
	CancelledOrders int64  `json:"cancelledOrders"`
	TotalPaidPaisa  int64  `json:"totalPaidPaisa"`
}

// PaymentSplit is the Online / COD-cash / COD-GPay mix.
type PaymentSplit struct {
	UPIPaisa    int64 `json:"upiPaisa"`
	CODCashPaisa int64 `json:"codCashPaisa"`
	CODUPIPaisa int64 `json:"codUpiPaisa"`
}

// VerticalMix is Mart / Food / Pharma order counts.
type VerticalMix struct {
	MART   int64 `json:"mart"`
	FOOD   int64 `json:"food"`
	PHARMA int64 `json:"pharma"`
	OTHER  int64 `json:"other"`
}

// Loyalty is the coins + streak card. Achievement counts come from rewards.ledger STREAK rows
// (streak_day 6 / >=7); discount-usage counts are the REDEEM rows a customer made after each
// milestone, which is the only honest signal the ledger records.
type Loyalty struct {
	Coins                       int64 `json:"coins"`
	Streak                      int64 `json:"streak"`
	StreakTarget                int64 `json:"streakTarget"`
	Streak6AchievedCount        int64 `json:"streak6AchievedCount"`
	Streak7AchievedCount        int64 `json:"streak7AchievedCount"`
	Streak6DiscountUsedCount    int64 `json:"streak6DiscountUsedCount"`
	Streak7DiscountUsedCount    int64 `json:"streak7DiscountUsedCount"`
}

// Keyword is one search term with its frequency.
type Keyword struct {
	Query string `json:"query"`
	Count int64  `json:"count"`
}

// KeywordGroups is the three-column keyword card.
type KeywordGroups struct {
	MART   []Keyword `json:"mart"`
	FOOD   []Keyword `json:"food"`
	PHARMA []Keyword `json:"pharma"`
}

// OrderRow is one row of the unified order ledger.
type OrderRow struct {
	OrderID         string `json:"orderId"`
	PlacedAt        string `json:"placedAt"`
	Status          string `json:"status"`
	PaymentMode     string `json:"paymentMode"`
	TotalChargedPaisa int64 `json:"totalChargedPaisa"`
	CouponCode      string `json:"couponCode"`
	TipPaisa        int64  `json:"tipPaisa"`
}

// View is the whole 360 payload.
type View struct {
	Summary        Summary       `json:"summary"`
	Payments       PaymentSplit  `json:"payments"`
	Verticals      VerticalMix   `json:"verticals"`
	Loyalty        Loyalty       `json:"loyalty"`
	Keywords       KeywordGroups `json:"keywords"`
	UsedCoupons    []string      `json:"usedCoupons"`
	Orders         []OrderRow    `json:"orders"`
}

// ThreeSixty assembles the view in one pass of small reads.
func (r *Repo) ThreeSixty(ctx context.Context, userID string) (View, error) {
	if r.pool == nil {
		return View{}, fmt.Errorf("users: database not configured")
	}
	var v View
	if err := r.pool.QueryRow(ctx, `
		select user_id, name, email, phone, created_at from checkout.users where user_id = $1`,
		userID).Scan(&v.Summary.UserID, &v.Summary.Name, &v.Summary.Email, &v.Summary.Phone, &v.Summary.JoinedAt); err != nil {
		return View{}, err
	}
	if err := r.pool.QueryRow(ctx, `
		select count(*),
		       count(*) filter (where status::text not in ('Cancelled', 'REJECTED', 'RETURNED')),
		       count(*) filter (where status::text in ('Cancelled', 'REJECTED', 'RETURNED')),
		       coalesce(sum(total_charged_paisa) filter (where status::text not in ('Cancelled', 'REJECTED', 'RETURNED')), 0),
		       coalesce(sum(total_charged_paisa) filter (where payment_mode::text = 'UPI'), 0),
		       coalesce(sum(total_charged_paisa) filter (where payment_mode::text = 'COD_CASH'), 0),
		       coalesce(sum(total_charged_paisa) filter (where payment_mode::text = 'COD_UPI'), 0)
		  from checkout.orders where user_id = $1`, userID).
		Scan(&v.Summary.TotalOrders, &v.Summary.PaidOrders, &v.Summary.CancelledOrders, &v.Summary.TotalPaidPaisa,
			&v.Payments.UPIPaisa, &v.Payments.CODCashPaisa, &v.Payments.CODUPIPaisa); err != nil {
		return View{}, err
	}
	if err := r.pool.QueryRow(ctx, `
		select count(distinct o.order_id) filter (where p.app::text = 'mart'),
		       count(distinct o.order_id) filter (where p.app::text = 'food'),
		       count(distinct o.order_id) filter (where p.app::text = 'pharma'),
		       count(distinct o.order_id) filter (where p.app::text not in ('mart', 'food', 'pharma'))
		  from checkout.orders o
		  join checkout.order_items oi on oi.order_id = o.order_id
		  join catalog.products p on p.id = oi.product_id
		 where o.user_id = $1`, userID).
		Scan(&v.Verticals.MART, &v.Verticals.FOOD, &v.Verticals.PHARMA, &v.Verticals.OTHER); err != nil {
		return View{}, err
	}
	if err := r.pool.QueryRow(ctx, `
		select coalesce(b.coins, 0), coalesce(b.streak, 0),
		       (select count(*) from rewards.ledger l where l.user_id = $1 and l.type = 'STREAK' and l.streak_day = 6),
		       (select count(*) from rewards.ledger l where l.user_id = $1 and l.type = 'STREAK' and l.streak_day >= 7),
		       (select count(*) from rewards.ledger l
		         where l.user_id = $1 and l.type = 'REDEEM'
		           and exists (select 1 from rewards.ledger s where s.user_id = $1 and s.type = 'STREAK'
		                        and s.streak_day = 6 and s.created_at < l.created_at)),
		       (select count(*) from rewards.ledger l
		         where l.user_id = $1 and l.type = 'REDEEM'
		           and exists (select 1 from rewards.ledger s where s.user_id = $1 and s.type = 'STREAK'
		                        and s.streak_day >= 7 and s.created_at < l.created_at))
		  from rewards.balances b where b.user_id = $1`, userID).
		Scan(&v.Loyalty.Coins, &v.Loyalty.Streak, &v.Loyalty.Streak6AchievedCount, &v.Loyalty.Streak7AchievedCount,
			&v.Loyalty.Streak6DiscountUsedCount, &v.Loyalty.Streak7DiscountUsedCount); err != nil {
		// A customer with no rewards row still has a valid 360 (zeroed loyalty card).
		v.Loyalty = Loyalty{StreakTarget: 7}
	}
	v.Loyalty.StreakTarget = 7

	kw, err := r.keywords(ctx, userID)
	if err != nil {
		return View{}, err
	}
	v.Keywords = kw

	rows, err := r.pool.Query(ctx, `
		select distinct coalesce(nullif(cp.coupon_code, ''), cr.coupon_id)
		  from promo.coupon_redemptions cr
		  left join promo.coupons cp on cp.coupon_id = cr.coupon_id
		 where cr.user_id = $1 order by 1`, userID)
	if err != nil {
		return View{}, err
	}
	v.UsedCoupons = []string{}
	for rows.Next() {
		var code string
		if err := rows.Scan(&code); err != nil {
			rows.Close()
			return View{}, err
		}
		v.UsedCoupons = append(v.UsedCoupons, code)
	}
	rows.Close()

	orders, err := r.pool.Query(ctx, `
		select order_id, placed_at::text, status::text, payment_mode::text,
		       total_charged_paisa, coalesce(coupon_code, ''), tip_paisa
		  from checkout.orders where user_id = $1 order by placed_at desc limit 50`, userID)
	if err != nil {
		return View{}, err
	}
	defer orders.Close()
	v.Orders = []OrderRow{}
	for orders.Next() {
		var o OrderRow
		if err := orders.Scan(&o.OrderID, &o.PlacedAt, &o.Status, &o.PaymentMode,
			&o.TotalChargedPaisa, &o.CouponCode, &o.TipPaisa); err != nil {
			return View{}, err
		}
		v.Orders = append(v.Orders, o)
	}
	return v, orders.Err()
}

// keywords groups the customer's top search terms per vertical (analytics.user_search_logs, 0223).
func (r *Repo) keywords(ctx context.Context, userID string) (KeywordGroups, error) {
	out := KeywordGroups{MART: []Keyword{}, FOOD: []Keyword{}, PHARMA: []Keyword{}}
	rows, err := r.pool.Query(ctx, `
		select vertical, query_norm, count(*) as n
		  from analytics.user_search_logs
		 where user_id = $1 and vertical in ('MART', 'FOOD', 'PHARMA')
		 group by 1, 2
		 order by n desc limit 150`, userID)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var vertical string
		var k Keyword
		if err := rows.Scan(&vertical, &k.Query, &k.Count); err != nil {
			return out, err
		}
		switch vertical {
		case "MART":
			if len(out.MART) < 10 {
				out.MART = append(out.MART, k)
			}
		case "FOOD":
			if len(out.FOOD) < 10 {
				out.FOOD = append(out.FOOD, k)
			}
		case "PHARMA":
			if len(out.PHARMA) < 10 {
				out.PHARMA = append(out.PHARMA, k)
			}
		}
	}
	return out, rows.Err()
}

func (h *Handler) threeSixty(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	if id == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "user id is required")
		return
	}
	v, err := h.repo.ThreeSixty(r.Context(), id)
	if err != nil {
		httpx.Fail(w, http.StatusNotFound, "user_not_found", "no such customer")
		return
	}
	httpx.JSON(w, http.StatusOK, v)
}
