package mapsbilling

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/faazio/server/gateway/internal/platform/cache"
)

// Event is one Google Maps Platform call (or a zero-cost avoided call). The fields mirror
// ops.maps_usage_events, minus the generated id/timestamp.
type Event struct {
	SKUKey                  string
	EventType               string
	AppSurface              string
	OrderID                 string
	RiderID                 string
	ZoneID                  string
	BillableUnits           int64
	Outcome                 string
	HTTPStatus              string
	IsTwoWheelerEnterprise bool
	LatencyMS               int
}

// Outcomes recorded in maps_usage_monthly_agg / maps_usage_events.
const (
	OutcomeBilled          = "billed"
	OutcomeFailedUnbilled  = "failed_unbilled"
	OutcomeCacheHit        = "cache_hit"
	OutcomeExternalDeepLink = "external_deeplink"
	OutcomeFallback        = "fallback"
)

// App surfaces used by the console breakdown.
const (
	SurfaceCustomerApp  = "customer_app"
	SurfaceRiderApp     = "rider_app"
	SurfaceSellerWeb    = "seller_web"
	SurfaceSuperAdminWeb = "superadmin_web"
	SurfaceGateway      = "gateway"
)

// Tracker is the single wrapper every Google Maps Platform call site goes through:
//   - Before the call, Allowed reports whether a hard cap leaves room for one more billable call
//     (read from Valkey, never a blocking Postgres query).
//   - After the call, Record enqueues the usage event on a buffered channel. The dispatch
//     request never waits on Postgres: the background Run loop drains the buffer into Valkey
//     counters and the 0257 tables.
type Tracker struct {
	cache  *cache.Cache
	repo   *Repo
	logger *slog.Logger
	events chan Event
	now    func() time.Time

	mu       sync.RWMutex
	settings Settings
	pricing  map[string]SkuPricing
	loadedAt time.Time
}

// NewTracker builds the usage tracker. cache and repo may be nil (tests, cache-only setups);
// the tracker then records in memory only.
func NewTracker(c *cache.Cache, r *Repo, loggers ...*slog.Logger) *Tracker {
	logger := slog.Default()
	if len(loggers) > 0 && loggers[0] != nil {
		logger = loggers[0]
	}
	return &Tracker{
		cache:   c,
		repo:    r,
		logger:  logger,
		events:  make(chan Event, 1024),
		now:     time.Now,
		settings: DefaultSettings(),
		pricing: map[string]SkuPricing{},
	}
}

// WithClock overrides the clock (unit tests).
func (t *Tracker) WithClock(now func() time.Time) *Tracker {
	if now != nil {
		t.now = now
	}
	return t
}

// Run drains the buffered events into Valkey counters and the monthly tables, refreshes the
// settings/pricing snapshot and prunes audit rows older than 90 days. It returns when ctx ends.
func (t *Tracker) Run(ctx context.Context) {
	if t == nil {
		return
	}
	t.refreshConfig(ctx)
	prune := time.NewTicker(24 * time.Hour)
	defer prune.Stop()
	refresh := time.NewTicker(5 * time.Minute)
	defer refresh.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-refresh.C:
			t.refreshConfig(ctx)
		case <-prune.C:
			if t.repo != nil {
				if n, err := t.repo.PruneEvents(ctx, 90*24*time.Hour); err != nil {
					t.logger.Warn("mapsbilling: prune failed", "err", err)
				} else if n > 0 {
					t.logger.Info("mapsbilling: pruned old usage events", "rows", n)
				}
			}
		case e := <-t.events:
			t.flush(ctx, e)
		}
	}
}

// refreshConfig loads the settings and SKU price list into memory (Valkey first, Postgres on a
// miss) so Allowed and the spend guard never hit the database on the request path.
func (t *Tracker) refreshConfig(ctx context.Context) {
	settings := DefaultSettings()
	if t.cache != nil && t.cache.GetJSON(ctx, cache.MapsBillingSettings(), &settings) {
		// served from Valkey
	} else if t.repo != nil {
		if s, err := t.repo.LoadSettings(ctx); err == nil {
			settings = s
			if t.cache != nil {
				t.cache.SetJSON(ctx, cache.MapsBillingSettings(), settings, cache.TTLMapsBilling)
			}
		}
	}
	var pricing []SkuPricing
	if t.cache != nil && t.cache.GetJSON(ctx, cache.MapsBillingPricing(), &pricing) {
		// served from Valkey
	} else if t.repo != nil {
		if rows, err := t.repo.ListPricing(ctx); err == nil {
			pricing = rows
			if t.cache != nil {
				t.cache.SetJSON(ctx, cache.MapsBillingPricing(), pricing, cache.TTLMapsBilling)
			}
		}
	}
	byKey := make(map[string]SkuPricing, len(pricing))
	for _, p := range pricing {
		byKey[p.SkuKey] = p
	}
	t.mu.Lock()
	t.settings = settings
	t.pricing = byKey
	t.loadedAt = t.now()
	t.mu.Unlock()
}

// Settings returns the last-loaded settings snapshot.
func (t *Tracker) Settings() Settings {
	t.mu.RLock()
	defer t.mu.RUnlock()
	return t.settings
}

// Allowed reports whether a hard cap leaves room for another billable Google call. A disabled
// cap, a missing snapshot or a disabled cache always allows the call (fail-open: a cap guard
// must never silently break dispatch when Valkey is down).
func (t *Tracker) Allowed(ctx context.Context) bool {
	if t == nil {
		return true
	}
	s := t.Settings()
	if !s.HardCapEnabled || s.HardCapINR <= 0 {
		return true
	}
	if t.cache == nil || !t.cache.Enabled() {
		return true
	}
	month := BillingMonth(t.now())
	micros, ok := t.cache.GetInt(ctx, cache.MapsUsageSpendMicros(month))
	if !ok {
		return true
	}
	return !HardCapReached(s, float64(micros)/1e6)
}

// Record enqueues one usage event without blocking the caller. When the buffer is full the event
// is dropped and logged instead of delaying a dispatch or a quote.
func (t *Tracker) Record(ctx context.Context, e Event) {
	if t == nil {
		return
	}
	e = t.normalize(e)
	select {
	case t.events <- e:
	default:
		t.logger.Warn("mapsbilling: usage buffer full, event dropped",
			"sku", e.SKUKey, "event", e.EventType)
	}
}

// RecordCall is the server-side helper used by the Routes clients after a call returns.
// ok=false (network error, timeout, non-2xx) records failed_unbilled (₹0) so a retry storm is
// visible without inflating the bill.
func (t *Tracker) RecordCall(ctx context.Context, e Event, ok bool, status string, latency time.Duration) {
	if t == nil {
		return
	}
	e.HTTPStatus = status
	e.LatencyMS = int(latency.Milliseconds())
	if ok {
		e.Outcome = OutcomeBilled
	} else {
		e.Outcome = OutcomeFailedUnbilled
		e.BillableUnits = 0
	}
	t.Record(ctx, e)
}

// RecordCacheHit records one API call avoided by a Valkey cache hit (₹0).
func (t *Tracker) RecordCacheHit(ctx context.Context, skuKey, eventType, surface, orderID, zoneID string) {
	if t == nil {
		return
	}
	t.Record(ctx, Event{
		SKUKey: skuKey, EventType: eventType, AppSurface: surface,
		OrderID: orderID, ZoneID: zoneID, Outcome: OutcomeCacheHit,
	})
}

// RecordFallback records one call answered by the Haversine fallback (₹0) because a budget cap
// tripped or the provider failed.
func (t *Tracker) RecordFallback(ctx context.Context, eventType, surface, orderID, zoneID string) {
	if t == nil {
		return
	}
	t.Record(ctx, Event{
		SKUKey: SkuHaversineFallback, EventType: eventType, AppSurface: surface,
		OrderID: orderID, ZoneID: zoneID, Outcome: OutcomeFallback,
	})
}

func (t *Tracker) normalize(e Event) Event {
	e.SKUKey = strings.TrimSpace(e.SKUKey)
	e.EventType = strings.TrimSpace(e.EventType)
	e.Outcome = strings.TrimSpace(e.Outcome)
	if e.EventType == "" {
		e.EventType = "unknown"
	}
	if e.AppSurface == "" {
		e.AppSurface = SurfaceGateway
	}
	switch e.AppSurface {
	case SurfaceCustomerApp, SurfaceRiderApp, SurfaceSellerWeb, SurfaceSuperAdminWeb, SurfaceGateway:
	default:
		e.AppSurface = SurfaceGateway
	}
	if e.Outcome == "" {
		e.Outcome = OutcomeBilled
	}
	switch e.Outcome {
	case OutcomeBilled, OutcomeFailedUnbilled, OutcomeCacheHit, OutcomeExternalDeepLink, OutcomeFallback:
	default:
		e.Outcome = OutcomeBilled
	}
	if e.Outcome == OutcomeFailedUnbilled {
		e.BillableUnits = 0
	}
	if e.Outcome != OutcomeBilled {
		if e.Outcome == OutcomeCacheHit || e.Outcome == OutcomeExternalDeepLink || e.Outcome == OutcomeFallback {
			e.BillableUnits = 0
		}
	}
	if e.BillableUnits < 0 {
		e.BillableUnits = 0
	}
	if e.Outcome == OutcomeBilled && e.BillableUnits == 0 && !IsZeroCostSKU(e.SKUKey) {
		e.BillableUnits = 1
	}
	return e
}

// flush writes one drained event to Valkey counters and Postgres. The call is off the request
// path, so a slow or failed write only logs.
func (t *Tracker) flush(ctx context.Context, e Event) {
	month := BillingMonth(t.now())
	// Valkey counters stay live even when the database write fails, so the cap guard and the
	// dashboard read whatever actually happened.
	if t.cache != nil && t.cache.Enabled() {
		if _, err := t.cache.Incr(ctx, cache.MapsUsageMonthCounter(month, e.SKUKey, e.Outcome),
			cache.TTLMapsUsageCounter); err == nil && e.Outcome == OutcomeBilled && e.BillableUnits > 0 {
			if micros := t.costMicros(e.SKUKey, e.BillableUnits); micros > 0 {
				_, _ = t.cache.IncrBy(ctx, cache.MapsUsageSpendMicros(month), micros,
					cache.TTLMapsUsageCounter)
			}
		}
	}
	if t.repo != nil {
		if err := t.repo.RecordEvent(ctx, e, month); err != nil {
			t.logger.Warn("mapsbilling: record event failed",
				"sku", e.SKUKey, "event", e.EventType, "err", err)
		}
	}
}

// costMicros estimates the USD cost of one event in millionths of a dollar, using the last-loaded
// pricing snapshot (with GST, as the cap is compared including GST).
func (t *Tracker) costMicros(skuKey string, units int64) int64 {
	if IsZeroCostSKU(skuKey) {
		return 0
	}
	t.mu.RLock()
	p, ok := t.pricing[skuKey]
	s := t.settings
	t.mu.RUnlock()
	if !ok {
		return 0
	}
	cost := Price(p, s, units)
	return int64(cost.CostUSD*1e6 + 0.5)
}
