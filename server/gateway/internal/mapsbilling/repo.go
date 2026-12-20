package mapsbilling

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/jackc/pgx/v5"
)

// Repo reads/writes the 0257 maps billing tables. A nil pool is a no-op reader that answers
// defaults, so the tracker and cap guard keep working in a test or a cache-only setup.
type Repo struct {
	pool *db.Pool
}

// NewRepo builds the maps billing repo.
func NewRepo(pool *db.Pool) *Repo { return &Repo{pool: pool} }

// LoadSettings returns the single editable settings row, or the 0257 defaults when absent.
func (r *Repo) LoadSettings(ctx context.Context) (Settings, error) {
	if r == nil || r.pool == nil {
		return DefaultSettings(), nil
	}
	var s Settings
	var updatedAt time.Time
	err := r.pool.QueryRow(ctx, `
		select usd_to_inr_rate::float8, gst_percent::float8,
		       monthly_budget_alert_inr::float8, hard_cap_enabled,
		       hard_cap_inr::float8, coalesce(updated_by, ''), updated_at
		  from ops.maps_billing_settings
		 where id = 1`).
		Scan(&s.USDToINR, &s.GSTPercent, &s.MonthlyBudgetAlertINR, &s.HardCapEnabled,
			&s.HardCapINR, &s.UpdatedBy, &updatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return DefaultSettings(), nil
	}
	if err != nil {
		return DefaultSettings(), err
	}
	s.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return s, nil
}

// SaveSettings upserts the single settings row and stamps the updating Super Admin.
func (r *Repo) SaveSettings(ctx context.Context, s Settings, updatedBy string) (Settings, error) {
	if r == nil || r.pool == nil {
		return s, fmt.Errorf("mapsbilling: database not configured")
	}
	if s.USDToINR <= 0 {
		return Settings{}, fmt.Errorf("mapsbilling: usdToInrRate must be positive")
	}
	if s.GSTPercent < 0 || s.GSTPercent > 100 {
		return Settings{}, fmt.Errorf("mapsbilling: gstPercent must be between 0 and 100")
	}
	if s.MonthlyBudgetAlertINR < 0 || s.HardCapINR < 0 {
		return Settings{}, fmt.Errorf("mapsbilling: budget and hard cap must not be negative")
	}
	_, err := r.pool.Exec(ctx, `
		insert into ops.maps_billing_settings
		  (id, usd_to_inr_rate, gst_percent, monthly_budget_alert_inr,
		   hard_cap_enabled, hard_cap_inr, updated_by, updated_at)
		values (1, $1, $2, $3, $4, $5, $6, now())
		on conflict (id) do update
		   set usd_to_inr_rate = excluded.usd_to_inr_rate,
		       gst_percent = excluded.gst_percent,
		       monthly_budget_alert_inr = excluded.monthly_budget_alert_inr,
		       hard_cap_enabled = excluded.hard_cap_enabled,
		       hard_cap_inr = excluded.hard_cap_inr,
		       updated_by = excluded.updated_by,
		       updated_at = now()`,
		s.USDToINR, s.GSTPercent, s.MonthlyBudgetAlertINR, s.HardCapEnabled, s.HardCapINR,
		strings.TrimSpace(updatedBy))
	if err != nil {
		return Settings{}, err
	}
	return r.LoadSettings(ctx)
}

// ListPricing returns the seeded India SKU price list in display order.
func (r *Repo) ListPricing(ctx context.Context) ([]SkuPricing, error) {
	if r == nil || r.pool == nil {
		return nil, fmt.Errorf("mapsbilling: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select sku_key, display_name, coalesce(google_sku_id, ''), category, billable_unit,
		       free_cap, tier1_limit, tier1_usd_per_1k::float8, tier2_usd_per_1k::float8,
		       sort_order
		  from ops.maps_sku_pricing
		 order by sort_order, sku_key`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]SkuPricing, 0)
	for rows.Next() {
		var p SkuPricing
		if err := rows.Scan(&p.SkuKey, &p.DisplayName, &p.GoogleSkuID, &p.Category,
			&p.BillableUnit, &p.FreeCap, &p.Tier1Limit, &p.Tier1USDPer1K,
			&p.Tier2USDPer1K, &p.SortOrder); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// UpdateSkuGoogleID edits the nullable Google SKU id (geocoding / autocomplete are not
// published by Google with a stable id yet).
func (r *Repo) UpdateSkuGoogleID(ctx context.Context, skuKey, googleSkuID string) error {
	if r == nil || r.pool == nil {
		return fmt.Errorf("mapsbilling: database not configured")
	}
	skuKey = strings.TrimSpace(skuKey)
	googleSkuID = strings.TrimSpace(googleSkuID)
	if skuKey == "" {
		return fmt.Errorf("mapsbilling: skuKey is required")
	}
	if len(googleSkuID) > 64 {
		return fmt.Errorf("mapsbilling: googleSkuId is too long")
	}
	tag, err := r.pool.Exec(ctx, `
		update ops.maps_sku_pricing
		   set google_sku_id = nullif($2, ''), updated_at = now()
		 where sku_key = $1`, skuKey, googleSkuID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return fmt.Errorf("mapsbilling: unknown skuKey %q", skuKey)
	}
	return nil
}

// RecordEvent appends the audit row and increments the monthly roll-up in one round trip. The
// caller (Tracker) is already off the request path.
func (r *Repo) RecordEvent(ctx context.Context, e Event, month string) error {
	if r == nil || r.pool == nil {
		return nil
	}
	if e.SKUKey == "" {
		return fmt.Errorf("mapsbilling: skuKey is required")
	}
	if e.Outcome == "" {
		e.Outcome = "billed"
	}
	if e.BillableUnits < 0 {
		e.BillableUnits = 0
	}
	units := int64(0)
	if e.Outcome == "billed" {
		units = e.BillableUnits
	}
	_, err := r.pool.Exec(ctx, `
		insert into ops.maps_usage_events
		  (billing_month, sku_key, event_type, app_surface, order_id, rider_id, zone_id,
		   billable_units, outcome, http_status_or_route_status, is_two_wheeler_enterprise,
		   latency_ms)
		values ($1,$2,$3,$4,nullif($5,''),nullif($6,''),nullif($7,''),$8,$9,
		        nullif($10,''),$11,$12)`,
		month, e.SKUKey, e.EventType, e.AppSurface, e.OrderID, e.RiderID, e.ZoneID,
		units, e.Outcome, e.HTTPStatus, e.IsTwoWheelerEnterprise, e.LatencyMS)
	if err != nil {
		return err
	}
	_, err = r.pool.Exec(ctx, `
		insert into ops.maps_usage_monthly_agg
		  (billing_month, sku_key, app_surface, zone_id, outcome, events_count,
		   destinations_or_elements, updated_at)
		values ($1,$2,$3,coalesce($4,''),$5,1,$6,now())
		on conflict (billing_month, sku_key, app_surface, zone_id, outcome) do update
		   set events_count = ops.maps_usage_monthly_agg.events_count + 1,
		       destinations_or_elements = ops.maps_usage_monthly_agg.destinations_or_elements
		         + excluded.destinations_or_elements,
		       updated_at = now()`,
		month, e.SKUKey, e.AppSurface, e.ZoneID, e.Outcome, units)
	return err
}

// UsageBucket is one rolled-up monthly counter row.
type UsageBucket struct {
	SkuKey      string
	AppSurface  string
	ZoneID      string
	Outcome     string
	Events      int64
	Units       int64
}

// UsageBuckets reads the month's roll-up rows (no PII, small result: SKUs × surfaces × zones).
func (r *Repo) UsageBuckets(ctx context.Context, month string) ([]UsageBucket, error) {
	if r == nil || r.pool == nil {
		return nil, fmt.Errorf("mapsbilling: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select sku_key, app_surface, zone_id, outcome, events_count, destinations_or_elements
		  from ops.maps_usage_monthly_agg
		 where billing_month = $1`, month)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]UsageBucket, 0)
	for rows.Next() {
		var b UsageBucket
		if err := rows.Scan(&b.SkuKey, &b.AppSurface, &b.ZoneID, &b.Outcome, &b.Events, &b.Units); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

// FeatureRow is usage grouped by event_type (dispatch_matrix, offer_leg_distance, ...).
type FeatureRow struct {
	EventType string
	Events    int64
	Units     int64
	Failed    int64
}

// FeatureUsage reads the feature breakdown for the month from the append-only events table.
func (r *Repo) FeatureUsage(ctx context.Context, month string) ([]FeatureRow, error) {
	if r == nil || r.pool == nil {
		return nil, fmt.Errorf("mapsbilling: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select event_type,
		       count(*) filter (where outcome = 'billed'),
		       coalesce(sum(billable_units) filter (where outcome = 'billed'), 0),
		       count(*) filter (where outcome = 'failed_unbilled')
		  from ops.maps_usage_events
		 where billing_month = $1
		 group by event_type
		 order by coalesce(sum(billable_units), 0) desc, event_type`, month)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]FeatureRow, 0)
	for rows.Next() {
		var f FeatureRow
		if err := rows.Scan(&f.EventType, &f.Events, &f.Units, &f.Failed); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// ZoneUsageRow is one zone's billed events for the month (top zones cost table).
type ZoneUsageRow struct {
	ZoneID string
	Events int64
	Units  int64
}

// ZoneUsage ranks the zones spending the most Google Maps units this month.
func (r *Repo) ZoneUsage(ctx context.Context, month string, limit int) ([]ZoneUsageRow, error) {
	if r == nil || r.pool == nil {
		return nil, fmt.Errorf("mapsbilling: database not configured")
	}
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	rows, err := r.pool.Query(ctx, `
		select coalesce(zone_id, ''), count(*), coalesce(sum(billable_units), 0)
		  from ops.maps_usage_events
		 where billing_month = $1 and outcome = 'billed'
		 group by coalesce(zone_id, '')
		 order by coalesce(sum(billable_units), 0) desc
		 limit $2`, month, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]ZoneUsageRow, 0)
	for rows.Next() {
		var z ZoneUsageRow
		if err := rows.Scan(&z.ZoneID, &z.Events, &z.Units); err != nil {
			return nil, err
		}
		out = append(out, z)
	}
	return out, rows.Err()
}

// DailyRow is one day's billable units and estimated USD for the daily chart.
type DailyRow struct {
	Day   string
	Units int64
	USD   float64
}

// DailyUsage reads per-day billable units from the audit log (event timestamps are UTC; the
// query renders the billing-calendar day in America/Los_Angeles).
func (r *Repo) DailyUsage(ctx context.Context, month string) ([]DailyRow, error) {
	if r == nil || r.pool == nil {
		return nil, fmt.Errorf("mapsbilling: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select (created_at at time zone 'America/Los_Angeles')::date::text as day,
		       coalesce(sum(billable_units), 0)
		  from ops.maps_usage_events
		 where billing_month = $1 and outcome = 'billed'
		 group by 1
		 order by 1`, month)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]DailyRow, 0)
	for rows.Next() {
		var d DailyRow
		if err := rows.Scan(&d.Day, &d.Units); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// TopOrderRow is one order's billable units — the runaway retry/double-dispatch signal.
type TopOrderRow struct {
	OrderID string
	Events  int64
	Units   int64
}

// TopOrders ranks the orders burning the most units this month.
func (r *Repo) TopOrders(ctx context.Context, month string, limit int) ([]TopOrderRow, error) {
	if r == nil || r.pool == nil {
		return nil, fmt.Errorf("mapsbilling: database not configured")
	}
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	rows, err := r.pool.Query(ctx, `
		select order_id, count(*), coalesce(sum(billable_units), 0)
		  from ops.maps_usage_events
		 where billing_month = $1 and outcome = 'billed' and order_id is not null
		 group by order_id
		 order by coalesce(sum(billable_units), 0) desc
		 limit $2`, month, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]TopOrderRow, 0)
	for rows.Next() {
		var o TopOrderRow
		if err := rows.Scan(&o.OrderID, &o.Events, &o.Units); err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// ListEvents returns recent audit rows for the CSV reconciliation export.
func (r *Repo) ListEvents(ctx context.Context, month string, limit int) ([]EventRow, error) {
	if r == nil || r.pool == nil {
		return nil, fmt.Errorf("mapsbilling: database not configured")
	}
	if limit <= 0 || limit > 20000 {
		limit = 5000
	}
	rows, err := r.pool.Query(ctx, `
		select billing_month, sku_key, event_type, app_surface, coalesce(order_id, ''),
		       coalesce(rider_id, ''), coalesce(zone_id, ''), billable_units, outcome,
		       coalesce(http_status_or_route_status, ''), is_two_wheeler_enterprise,
		       coalesce(latency_ms, 0), created_at
		  from ops.maps_usage_events
		 where billing_month = $1
		 order by created_at desc
		 limit $2`, month, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]EventRow, 0)
	for rows.Next() {
		var e EventRow
		var created time.Time
		if err := rows.Scan(&e.BillingMonth, &e.SKUKey, &e.EventType, &e.AppSurface,
			&e.OrderID, &e.RiderID, &e.ZoneID, &e.BillableUnits, &e.Outcome,
			&e.HTTPStatus, &e.IsTwoWheelerEnterprise, &e.LatencyMS, &created); err != nil {
			return nil, err
		}
		e.CreatedAt = created.UTC().Format(time.RFC3339)
		out = append(out, e)
	}
	return out, rows.Err()
}

// EventRow is one audit-log row exported to CSV.
type EventRow struct {
	BillingMonth            string `json:"billingMonth"`
	SKUKey                  string `json:"skuKey"`
	EventType               string `json:"eventType"`
	AppSurface              string `json:"appSurface"`
	OrderID                 string `json:"orderId,omitempty"`
	RiderID                 string `json:"riderId,omitempty"`
	ZoneID                  string `json:"zoneId,omitempty"`
	BillableUnits           int64  `json:"billableUnits"`
	Outcome                 string `json:"outcome"`
	HTTPStatus              string `json:"httpStatus,omitempty"`
	IsTwoWheelerEnterprise bool   `json:"isTwoWheelerEnterprise"`
	LatencyMS               int    `json:"latencyMs"`
	CreatedAt               string `json:"createdAt"`
}

// PruneEvents removes audit rows older than the retention window (90 days). Run on the gateway's
// background worker so ops.maps_usage_events stays lean.
func (r *Repo) PruneEvents(ctx context.Context, olderThan time.Duration) (int64, error) {
	if r == nil || r.pool == nil {
		return 0, nil
	}
	if olderThan <= 0 {
		olderThan = 90 * 24 * time.Hour
	}
	days := int(olderThan.Hours() / 24)
	tag, err := r.pool.Exec(ctx, `
		delete from ops.maps_usage_events
		 where created_at < now() - make_interval(days => $1)`, days)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}
