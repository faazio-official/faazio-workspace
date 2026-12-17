package analytics

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// RoutingDay is one IST day of the Routes quota trail (ops.routes_api_usage).
type RoutingDay struct {
	Date        string `json:"date"`
	GoogleCalls int64  `json:"googleCalls"`
	H3Fallbacks int64  `json:"h3Fallbacks"`
	CacheHits   int64  `json:"cacheHits"`
}

// RoutingMetrics is the Super Admin routing telemetry board: the current billing month's Google
// Routes usage against the 70,000 free India Essentials cap, the H3 fallback / quote-lock cache
// counts, the average quoted checkout distance vs the distance the rider actually drove, and
// the last 30 days of the trail.
type RoutingMetrics struct {
	BillingMonth string       `json:"billingMonth"`
	GoogleCalls  int64        `json:"googleCalls"`
	H3Fallbacks  int64        `json:"h3Fallbacks"`
	CacheHits    int64        `json:"cacheHits"`
	MonthlyCap   int64        `json:"monthlyCap"`
	SoftCap      int64        `json:"softCap"`
	AvgQuotedKm  float64      `json:"avgQuotedKm"`
	AvgActualKm  float64      `json:"avgActualKm"`
	Daily        []RoutingDay `json:"daily"`
}

// routingIST is the fixed India Standard Time zone for the billing month / day boundaries.
var routingIST = time.FixedZone("IST", 5*3600+1800)

// routing handles GET /analytics/routing (SUPER_ADMIN): the live Google Routes quota + H3
// fallback + quoted-vs-actual distance telemetry from the durable trail.
func (h *Handler) routing(w http.ResponseWriter, r *http.Request) {
	out, err := h.repo.RoutingMetrics(r.Context(), time.Now())
	if err != nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "analytics_unavailable", "analytics unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

// RoutingMetrics reads the billing month's ops.routes_api_usage sums, the last 30 days of the
// trail and the quoted-vs-actual distance accuracy. No seeded numbers: a month with no rows
// answers zeros.
func (r *Repo) RoutingMetrics(ctx context.Context, now time.Time) (*RoutingMetrics, error) {
	if r.pool == nil {
		return nil, errDisabled
	}
	month := now.In(routingIST).Format("2006-01")
	out := &RoutingMetrics{
		BillingMonth: month,
		MonthlyCap:   70000,
		SoftCap:      68000,
		Daily:        []RoutingDay{},
	}

	if err := r.pool.QueryRow(ctx, `
		select coalesce(sum(google_calls),0), coalesce(sum(h3_fallbacks),0), coalesce(sum(cache_hits),0)
		  from ops.routes_api_usage
		 where billing_month = $1`, month).
		Scan(&out.GoogleCalls, &out.H3Fallbacks, &out.CacheHits); err != nil {
		return nil, fmt.Errorf("analytics: routing usage: %w", err)
	}

	// Quoted vs actual: the quote-locked checkout road distance against the distance the
	// rider's delivery job actually recorded (delivery.delivery_orders.total_distance_meters).
	since := Since(30).In(routingIST).Format("2006-01-02")
	if err := r.pool.QueryRow(ctx, `
		select coalesce(avg(o.quoted_distance_km),0)::float8,
		       coalesce(avg(d.total_distance_meters / 1000.0),0)::float8
		  from checkout.orders o
		  join delivery.delivery_orders d on d.customer_order_id = o.order_id
		 where o.placed_at >= $1::date
		   and o.quoted_distance_km is not null
		   and d.total_distance_meters > 0`, since).
		Scan(&out.AvgQuotedKm, &out.AvgActualKm); err != nil {
		return nil, fmt.Errorf("analytics: routing accuracy: %w", err)
	}

	rows, err := r.pool.Query(ctx, `
		select to_char(usage_date, 'YYYY-MM-DD'), google_calls, h3_fallbacks, cache_hits
		  from ops.routes_api_usage
		 where usage_date >= $1::date
		 order by usage_date asc`, since)
	if err != nil {
		return nil, fmt.Errorf("analytics: routing daily: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var d RoutingDay
		if err := rows.Scan(&d.Date, &d.GoogleCalls, &d.H3Fallbacks, &d.CacheHits); err != nil {
			return nil, fmt.Errorf("analytics: routing daily scan: %w", err)
		}
		out.Daily = append(out.Daily, d)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("analytics: routing daily rows: %w", err)
	}
	return out, nil
}
