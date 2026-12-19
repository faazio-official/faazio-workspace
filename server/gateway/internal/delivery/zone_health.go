package delivery

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

// The health read looks back two hours: long enough to average the four stages over a real shift
// (O2A, KPT, FM, LM) and short enough that a rider change is visible the same hour.
const (
	zoneHealthWindowMinutes = 120
	// Cancellations are bucketed at 15 minutes across the window, so the trend strip shows 8 bars
	// and never invents an interval: a bucket with no cancellation is a real 0.
	zoneHealthBucketMinutes = 15
	zoneHealthMaxBuckets    = zoneHealthWindowMinutes / zoneHealthBucketMinutes
	zoneHealthHistoryLimit  = 20
	zoneHealthMaxRiders     = 200
	// The orders/hr figure is a rolling 60-minute count of orders placed in the zone, so it
	// measures current demand (unlike liveOrders, which counts jobs still open right now).
	zoneOrdersPerHourWindowMinutes = 60
)

// ZoneHealth is one zone's live operations read (GET /admin/zones/{zoneId}/health). Every field
// is derived from columns that already exist — no estimate is invented: a stage average with no
// sample in the window is null (the portal renders "—"), and a count with no rows is a real 0.
//
// KPT is approximate: checkout.orders keeps a single status_date that every transition rewrites,
// so `status_date - accepted_at` only equals the pack time while the order is still PACKED. A
// dedicated packed_at column would make it exact (see the migration note in the audit report).
type ZoneHealth struct {
	ZoneID              string            `json:"zoneId"`
	ZoneCode            string            `json:"zoneCode"`
	ZoneName            string            `json:"zoneName"`
	Status              string            `json:"status"`
	DistrictCode        string            `json:"districtCode"`
	StateCode           string            `json:"stateCode"`
	WindowMinutes       int               `json:"windowMinutes"`
	LiveOrders          int               `json:"liveOrders"`
	OrdersPerHour       int               `json:"ordersPerHour"`
	UnassignedOrders    int               `json:"unassignedOrders"`
	FreeRiders          int               `json:"freeRiders"`
	BusyRiders          int               `json:"busyRiders"`
	O2AMinutes          *float64          `json:"o2aMinutes"`
	KPTMinutes          *float64          `json:"kptMinutes"`
	FMMinutes           *float64          `json:"fmMinutes"`
	LMMinutes           *float64          `json:"lmMinutes"`
	KPTApproximate      bool              `json:"kptApproximate"`
	Cancellations       int               `json:"cancellations"`
	CancellationBucket  int               `json:"cancellationBucketMinutes"`
	CancellationTrend   []int             `json:"cancellationTrend"`
	CODCollectedPaisa   int64             `json:"codCollectedPaisa"`
	CODHandoverPending  bool              `json:"codHandoverLedgerPending"`
	CODByRider          []ZoneCODRow       `json:"codByRider"`
	Riders              []ZoneRiderHealth `json:"riders"`
	History             []ZoneAuditRow    `json:"history"`
	GeneratedAt         string            `json:"generatedAt"`
}

// ZoneRiderHealth is one rider of the zone in the Riders & Cash list: their live load, the job
// they are carrying, the age of their last GPS fix and the cash they have collected in this zone.
type ZoneRiderHealth struct {
	RiderID           string `json:"riderId"`
	FullName          string `json:"fullName"`
	Status            string `json:"status"`
	IsAvailable       bool   `json:"isAvailable"`
	CurrentLoad       int    `json:"currentLoad"`
	MaxCapacity       int    `json:"maxCapacity"`
	HubZone           string `json:"hubZone,omitempty"`
	ActiveOrderID     string `json:"activeOrderId,omitempty"`
	GPSAgeSeconds     *int64 `json:"gpsAgeSeconds"`
	CODCollectedPaisa int64  `json:"codCollectedPaisa"`
}

// ZoneCODRow is one rider's collected COD cash in this zone. There is no cash-handover ledger
// yet, so this is what the rider took at the door, not what has been handed back.
type ZoneCODRow struct {
	RiderID           string `json:"riderId"`
	FullName          string `json:"fullName"`
	CODCollectedPaisa int64  `json:"codCollectedPaisa"`
}

// ZoneAuditRow is one zone edit from admins.audit_logs: a status change, a surge/controls save, a
// boundary edit or a create. Detail is the stored `after` snapshot trimmed for display.
type ZoneAuditRow struct {
	Action    string `json:"action"`
	ActorID   string `json:"actorId,omitempty"`
	ActorRole string `json:"actorRole,omitempty"`
	Detail    string `json:"detail,omitempty"`
	CreatedAt string `json:"createdAt,omitempty"`
}

// openJobFilter is the "job still open" predicate on delivery.delivery_orders.status. The
// delivery_order_status enum (0042, extended by 0194) is ASSIGNED, ACCEPTED, REJECTED,
// ROUTE_COMPLETE, CANCELLED, RTO — there is no DELIVERED value, so a `not in ('DELIVERED', …)`
// list made Postgres fail the enum cast and every zone live-orders count read 0. The three
// closing values are the only ones to exclude.
const openJobFilter = `d.status not in ('CANCELLED','ROUTE_COMPLETE','RTO')`

// zoneOrdersCTE scopes orders to one zone: a job stamped with the zone (0246) or an order whose
// priced H3 cell belongs to the zone. checkout.orders.delivery_zone_id holds the cell, so the
// cell → zone hop goes through delivery.zone_h3_cells. The predicate is an IN subquery on
// purpose: `= ANY (select cells …)` compares the text column with the array row (`text = text[]`)
// and Postgres has no such operator.
const zoneOrdersCTE = `
	with zone_orders as (
	  select co.order_id, co.placed_at, co.accepted_at, co.status_date, co.status::text as status
	    from checkout.orders co
	   where co.delivery_zone_id in (
	           select h3_cell from delivery.zone_h3_cells where zone_id = $1)
	      or exists (
	        select 1 from delivery.delivery_orders d
	         where d.customer_order_id = co.order_id and d.zone_id = $1)
	)`

// newZoneHealth is the empty shell for a zone read: honest zeroes and an 8-slot zeroed trend, so
// a zone with no data answers 0/`null` rather than missing fields.
func newZoneHealth(zone AdminZone, windowMinutes int) ZoneHealth {
	return ZoneHealth{
		ZoneID: zone.ZoneID, ZoneCode: zone.ZoneCode, ZoneName: zone.ZoneName,
		Status: zone.Status, DistrictCode: zone.DistrictCode, StateCode: zone.StateCode,
		WindowMinutes:      windowMinutes,
		KPTApproximate:     true,
		CancellationBucket: zoneHealthBucketMinutes,
		CancellationTrend:  make([]int, zoneHealthMaxBuckets),
		CODByRider:         []ZoneCODRow{},
		Riders:             []ZoneRiderHealth{},
		History:            []ZoneAuditRow{},
		GeneratedAt:        time.Now().UTC().Format(time.RFC3339),
	}
}

// zoneHealthCounts is the live half of the health read: one row of counters, never an aggregate
// over rows the portal could compute itself.
type zoneHealthCounts struct {
	LiveOrders       int
	UnassignedOrders int
	FreeRiders       int
	BusyRiders       int
	Cancellations    int
}

// stageAverage averages one stage's samples (in minutes) across the window. No sample at all is
// nil — the portal renders "—" rather than a misleading 0m — and a negative sample is clock skew
// between two writers, clamped to 0 so the strip can never show a negative duration.
func stageAverage(samples []float64) *float64 {
	if len(samples) == 0 {
		return nil
	}
	var sum float64
	for _, v := range samples {
		if v > 0 {
			sum += v
		}
	}
	avg := sum / float64(len(samples))
	return &avg
}

// zoneHealthStageIndex maps a stage sample row to its slot in [o2a, kpt, fm, lm].
func zoneHealthStageIndex(stage string) int {
	switch stage {
	case "O2A":
		return 0
	case "KPT":
		return 1
	case "FM":
		return 2
	case "LM":
		return 3
	default:
		return -1
	}
}

// zoneHealthTrendIndex maps "minutes-ago bucket" to a slot in the oldest-first trend slice: the
// index 0 slot is the furthest bucket back, the last slot is the most recent 15 minutes.
func zoneHealthTrendIndex(bucketAgo int) int {
	if bucketAgo < 0 {
		bucketAgo = 0
	}
	index := zoneHealthMaxBuckets - 1 - bucketAgo
	if index < 0 || index >= zoneHealthMaxBuckets {
		return -1
	}
	return index
}

// ZoneHealth computes one zone's live operations read. windowMinutes is the lookback (clamped to
// two hours by default, at most a day); the SQL never reads a clock of its own beyond the window
// edge, so a test can pin it.
func (r *Repo) ZoneHealth(ctx context.Context, zone AdminZone, windowMinutes int) (ZoneHealth, error) {
	if err := r.ready(); err != nil {
		return ZoneHealth{}, err
	}
	if windowMinutes <= 0 || windowMinutes > 24*60 {
		windowMinutes = zoneHealthWindowMinutes
	}
	since := time.Now().UTC().Add(-time.Duration(windowMinutes) * time.Minute)
	out := newZoneHealth(zone, windowMinutes)
	counts, err := r.zoneHealthCounts(ctx, zone.ZoneID, since)
	if err != nil {
		return ZoneHealth{}, err
	}
	out.LiveOrders = counts.LiveOrders
	perHour, err := r.zoneOrdersPerHour(ctx, zone.ZoneID)
	if err != nil {
		return ZoneHealth{}, err
	}
	out.OrdersPerHour = perHour
	out.UnassignedOrders = counts.UnassignedOrders
	out.FreeRiders = counts.FreeRiders
	out.BusyRiders = counts.BusyRiders
	out.Cancellations = counts.Cancellations

	samples, err := r.zoneStageSamples(ctx, zone.ZoneID, since)
	if err != nil {
		return ZoneHealth{}, err
	}
	out.O2AMinutes = stageAverage(samples[0])
	out.KPTMinutes = stageAverage(samples[1])
	out.FMMinutes = stageAverage(samples[2])
	out.LMMinutes = stageAverage(samples[3])

	trend, err := r.zoneCancellationTrend(ctx, zone.ZoneID, since)
	if err != nil {
		return ZoneHealth{}, err
	}
	for i, n := range trend {
		if i < len(out.CancellationTrend) {
			out.CancellationTrend[i] = n
		}
	}

	riders, cod, err := r.zoneRiderHealth(ctx, zone.ZoneID)
	if err != nil {
		return ZoneHealth{}, err
	}
	out.Riders = riders
	out.CODByRider = cod
	for _, row := range cod {
		out.CODCollectedPaisa += row.CODCollectedPaisa
	}
	// No cash-handover ledger exists yet, so every rupee above is collected, not settled.
	out.CODHandoverPending = true
	history, err := r.ZoneAuditLog(ctx, zone.ZoneID, zoneHealthHistoryLimit)
	if err != nil {
		return ZoneHealth{}, err
	}
	out.History = history
	return out, nil
}

// zoneOrdersPerHour is the zone's rolling 60-minute order rate: the orders placed in the zone
// over the last hour, cancelled ones excluded, so orders/hr reflects live demand instead of the
// jobs still open right now. It uses the same zone scope (zoneOrdersCTE) as the health read,
// so a zone's rate and its stage averages always describe the same set of orders.
//
// The read error is returned rather than swallowed: a discarded QueryRow error rendered a
// database outage as 0 orders/hr, indistinguishable from a quiet zone (the audit's §6 #2).
func (r *Repo) zoneOrdersPerHour(ctx context.Context, zoneID string) (int, error) {
	if r.pool == nil || zoneID == "" {
		return 0, nil
	}
	since := time.Now().UTC().Add(-time.Duration(zoneOrdersPerHourWindowMinutes) * time.Minute)
	var n int
	if err := r.pool.QueryRow(ctx, zoneOrdersCTE+`
		select count(*) from zone_orders
		 where placed_at >= $2::timestamptz and status <> 'Cancelled'`, zoneID, since).Scan(&n); err != nil {
		return 0, fmt.Errorf("delivery: zone orders per hour %s: %w", zoneID, err)
	}
	return n, nil
}

// zoneHealthCounts runs the five counters in one row: live jobs stamped with the zone,
// unassigned PACKED orders in the zone, free and busy riders, and the window's cancellations.
func (r *Repo) zoneHealthCounts(ctx context.Context, zoneID string, since time.Time) (zoneHealthCounts, error) {
	var c zoneHealthCounts
	err := r.pool.QueryRow(ctx, zoneOrdersCTE+`
		select
		  (select count(*) from delivery.delivery_orders d
		    where d.zone_id = $1
		      and `+openJobFilter+`),
		  (select count(*) from zone_orders o
		    where o.status = 'PACKED'
		      and not exists (select 1 from delivery.delivery_orders d
		                       where d.customer_order_id = o.order_id
		                         and d.status <> 'CANCELLED')),
		  (select count(*) from delivery.delivery_boys b
		    where b.zone_id = $1 and b.status = 'ACTIVE' and b.is_available and b.current_load = 0),
		  (select count(*) from delivery.delivery_boys b
		    where b.zone_id = $1 and b.status = 'ACTIVE'
		      and (not b.is_available or b.current_load > 0)),
		  (select count(*) from zone_orders o
		    where o.status = 'Cancelled' and o.status_date >= $2::timestamptz)`,
		zoneID, since).
		Scan(&c.LiveOrders, &c.UnassignedOrders, &c.FreeRiders, &c.BusyRiders, &c.Cancellations)
	return c, err
}

// zoneStageSamples returns the four stages' samples in minutes (one row per order/stop pair) so
// the averaging stays in Go and a stage with no sample is a true nil, not a 0.
func (r *Repo) zoneStageSamples(ctx context.Context, zoneID string, since time.Time) ([4][]float64, error) {
	var out [4][]float64
	rows, err := r.pool.Query(ctx, zoneOrdersCTE+`
		select * from (
		  select 'O2A' as stage,
		         extract(epoch from (o.accepted_at - o.placed_at)) / 60.0 as minutes
		    from zone_orders o
		   where o.accepted_at is not null and o.placed_at >= $2::timestamptz
		  union all
		  select 'KPT', extract(epoch from (o.status_date - o.accepted_at)) / 60.0
		    from zone_orders o
		   where o.status = 'PACKED' and o.accepted_at is not null
		     and o.status_date >= $2::timestamptz
		  union all
		  select 'FM', extract(epoch from (s.arrived_at - d.accepted_at)) / 60.0
		    from delivery.delivery_orders d
		    join delivery.delivery_stops s
		      on s.delivery_order_id = d.order_id and s.stop_type = 'PICKUP'
		   where d.zone_id = $1 and d.accepted_at is not null and s.arrived_at is not null
		     and s.arrived_at >= $2::timestamptz
		  union all
		  select 'LM', extract(epoch from (d.completed_at - s.completed_at)) / 60.0
		    from delivery.delivery_orders d
		    join delivery.delivery_stops s
		      on s.delivery_order_id = d.order_id and s.stop_type = 'PICKUP'
		   where d.zone_id = $1 and d.completed_at is not null and s.completed_at is not null
		     and d.completed_at >= $2::timestamptz
		) samples`, zoneID, since)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var (
			stage   string
			minutes *float64
		)
		if err := rows.Scan(&stage, &minutes); err != nil {
			return out, err
		}
		index := zoneHealthStageIndex(stage)
		if index < 0 || minutes == nil {
			continue
		}
		out[index] = append(out[index], *minutes)
	}
	return out, rows.Err()
}

// zoneCancellationTrend counts cancelled orders per bucket across the window, leftover-first (index
// 0 is the oldest bucket) so the caller renders left → right as time moves forward.
func (r *Repo) zoneCancellationTrend(ctx context.Context, zoneID string, since time.Time) ([]int, error) {
	trend := make([]int, zoneHealthMaxBuckets)
	rows, err := r.pool.Query(ctx, zoneOrdersCTE+`
		select (floor(extract(epoch from ($2::timestamptz - o.status_date)) / 900))::int as bucket_ago,
		       count(*)
		  from zone_orders o
		 where o.status = 'Cancelled' and o.status_date >= $2::timestamptz
		 group by 1`, zoneID, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var bucketAgo, n int
		if err := rows.Scan(&bucketAgo, &n); err != nil {
			return nil, err
		}
		if index := zoneHealthTrendIndex(bucketAgo); index >= 0 {
			trend[index] += n
		}
	}
	return trend, rows.Err()
}

// zoneRiderHealth lists the zone's riders with their live load, the job they are carrying, the
// mirrored heartbeat time and the COD cash they collected in this zone. The live (Valkey) fix is
// preferred by the handler; last_seen is only the low-frequency mirror and may be older. The
// active-order lateral uses openJobFilter: delivery_order_status has no DELIVERED value, so the
// old `not in ('DELIVERED', …)` list failed the enum cast and the whole read errored.
func (r *Repo) zoneRiderHealth(ctx context.Context, zoneID string) ([]ZoneRiderHealth, []ZoneCODRow, error) {
	rows, err := r.pool.Query(ctx, `
		select b.rider_id, b.full_name, b.status::text, b.is_available, b.current_load,
		       b.max_capacity, coalesce(b.hub_zone,''), coalesce(ao.order_id,''),
		       hb.last_seen, coalesce(cod.paisa, 0)
		  from delivery.delivery_boys b
		  left join lateral (
		    select d.order_id
		      from delivery.delivery_orders d
		     where d.rider_id = b.rider_id
		       and `+openJobFilter+`
		     order by d.assigned_at desc
		     limit 1
		  ) ao on true
		  left join delivery.rider_heartbeats hb on hb.rider_id = b.rider_id
		  left join lateral (
		    select sum(d.collected_amount_paisa)::int8 as paisa
		      from delivery.delivery_orders d
		     where d.rider_id = b.rider_id and d.zone_id = $1
		       and d.payment_mode = 'COD_CASH' and d.collected_amount_paisa > 0
		  ) cod on true
		 where b.zone_id = $1
		 order by b.current_load desc, b.full_name
		 limit $2`, zoneID, zoneHealthMaxRiders)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	riders := []ZoneRiderHealth{}
	cod := []ZoneCODRow{}
	for rows.Next() {
		var row ZoneRiderHealth
		var lastSeen *time.Time
		if err := rows.Scan(&row.RiderID, &row.FullName, &row.Status, &row.IsAvailable,
			&row.CurrentLoad, &row.MaxCapacity, &row.HubZone, &row.ActiveOrderID,
			&lastSeen, &row.CODCollectedPaisa); err != nil {
			return nil, nil, err
		}
		if lastSeen != nil {
			age := int64(math.Max(0, time.Since(*lastSeen).Seconds()))
			row.GPSAgeSeconds = &age
		}
		riders = append(riders, row)
		if row.CODCollectedPaisa > 0 {
			cod = append(cod, ZoneCODRow{
				RiderID: row.RiderID, FullName: row.FullName,
				CODCollectedPaisa: row.CODCollectedPaisa,
			})
		}
	}
	return riders, cod, rows.Err()
}

// ZoneAuditLog reads the zone's edit history from admins.audit_logs: status changes, surge and
// other control saves, boundary edits, creates and auto-generates. Matching on the action prefix
// (not only the entity) keeps rows written before the entity was corrected visible.
func (r *Repo) ZoneAuditLog(ctx context.Context, zoneID string, limit int) ([]ZoneAuditRow, error) {
	if limit <= 0 || limit > 100 {
		limit = zoneHealthHistoryLimit
	}
	rows, err := r.pool.Query(ctx, `
		select action, coalesce(actor_id,''), coalesce(actor_role,''),
		       coalesce(left("after"::text, 240), ''), created_at
		  from admins.audit_logs
		 where entity_id = $1 and action like 'DELIVERY_ZONE_%'
		 order by created_at desc
		 limit $2`, zoneID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ZoneAuditRow{}
	for rows.Next() {
		var row ZoneAuditRow
		var created *time.Time
		if err := rows.Scan(&row.Action, &row.ActorID, &row.ActorRole, &row.Detail, &created); err != nil {
			return nil, err
		}
		row.CreatedAt = iso(created)
		out = append(out, row)
	}
	return out, rows.Err()
}

// adminZoneHealth handles GET /admin/zones/{zoneId}/health. The window is fixed at two hours
// (?windowMinutes may narrow it, never widen past a day), and a district admin reads only their
// own district's zone, exactly like GET /admin/zones/{zoneId}.
func (h *Handler) adminZoneHealth(w http.ResponseWriter, r *http.Request) {
	zone, err := h.repo.AdminZoneByID(r.Context(), chi.URLParam(r, "zoneId"))
	if errors.Is(err, ErrNotFound) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "zone not found")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !auth.CanActForDistrict(r.Context(), zone.DistrictCode, zone.StateCode) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "zone is outside your district")
		return
	}
	window := zoneHealthWindowMinutes
	if raw := strings.TrimSpace(r.URL.Query().Get("windowMinutes")); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v > 0 && v <= 24*60 {
			window = v
		}
	}
	health, err := h.repo.ZoneHealth(r.Context(), zone, window)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	// The GPS pill reads the live Valkey fix first: the mirror is a low-frequency copy and would
	// make a rider who just pinged look stale.
	for i := range health.Riders {
		var hb Heartbeat
		if h.cache != nil &&
			h.cache.GetJSON(r.Context(), cache.DeliveryRiderLocation(health.Riders[i].RiderID), &hb) &&
			hb.UpdatedAt != "" {
			if at, err := time.Parse(time.RFC3339, hb.UpdatedAt); err == nil {
				age := int64(math.Max(0, time.Since(at).Seconds()))
				health.Riders[i].GPSAgeSeconds = &age
			}
		}
	}
	httpx.JSON(w, http.StatusOK, health)
}


// RiderZoneInfo is the zone a rider is parked in. Empty ZoneID means the rider has no zone
// (a legacy row), which the allocation gate treats as "not gated".
type RiderZoneInfo struct {
	RiderID    string `json:"riderId"`
	ZoneID     string `json:"zoneId,omitempty"`
	ZoneCode   string `json:"zoneCode,omitempty"`
	ZoneStatus string `json:"zoneStatus,omitempty"`
}

// zoneStatusAllowsAllocation reports whether a zone may take manual allocations without an
// override: only a zone the platform has actually opened (LIVE or SOFT_LAUNCH). A DRAFT, PAUSED
// or ARCHIVED zone (or no zone at all) needs allowInactiveZone.
func zoneStatusAllowsAllocation(status string) bool {
	switch strings.ToUpper(strings.TrimSpace(status)) {
	case "LIVE", "SOFT_LAUNCH":
		return true
	default:
		return false
	}
}

// RiderZone resolves the zone a rider is parked in. A rider with no zone_id, or whose zone row
// is gone, answers ErrNotFound so the allocation gate can skip it instead of blocking.
func (r *Repo) RiderZone(ctx context.Context, riderID string) (zoneID, zoneCode, status string, err error) {
	if err := r.ready(); err != nil {
		return "", "", "", err
	}
	err = r.pool.QueryRow(ctx, `
		select coalesce(z.zone_id, ''), coalesce(z.zone_code, ''), coalesce(z.status::text, '')
		  from delivery.delivery_boys b
		  join delivery.zones z on z.zone_id = b.zone_id
		 where b.rider_id = $1
		 limit 1`, riderID).Scan(&zoneID, &zoneCode, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", "", ErrNotFound
	}
	return zoneID, zoneCode, status, err
}

// RiderZones resolves the zone of every listed rider in one roundtrip, for the manual-allocation
// picker: a candidate in a zone that is not live carries a warning badge, so the operator sees
// why the allocation will ask for an override.
func (r *Repo) RiderZones(ctx context.Context, riderIDs []string) (map[string]RiderZoneInfo, error) {
	out := make(map[string]RiderZoneInfo, len(riderIDs))
	if len(riderIDs) == 0 {
		return out, nil
	}
	if err := r.ready(); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `
		select b.rider_id, coalesce(z.zone_id, ''), coalesce(z.zone_code, ''),
		       coalesce(z.status::text, '')
		  from delivery.delivery_boys b
		  left join delivery.zones z on z.zone_id = b.zone_id
		 where b.rider_id = any($1::text[])`, riderIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var info RiderZoneInfo
		if err := rows.Scan(&info.RiderID, &info.ZoneID, &info.ZoneCode, &info.ZoneStatus); err != nil {
			return nil, err
		}
		out[info.RiderID] = info
	}
	return out, rows.Err()
}
