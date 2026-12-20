// Google Routes Essentials client + 15-minute checkout quote lock.
//
// Billing lock (India Essentials SKU, 70,000 free calls/month): every request is travelMode
// DRIVE + routingPreference TRAFFIC_UNAWARE + requestedReferenceRoutes SHORTER_DISTANCE. Never
// TWO_WHEELER and never a traffic-aware modifier. The gateway hard-stops at GoogleMonthlySoftCap
// (68,000) and falls back to the H3 road estimate, so a billing month can never leave the free tier.
package geo

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/mapsbilling"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/db"
)

const (
	// RouteGoogle names a road distance resolved by the Google Routes API.
	RouteGoogle = "google"
	// RouteH3Fallback names the conservative H3 road estimate (no Google call).
	RouteH3Fallback = "h3_fallback"

	// GoogleMonthlyCap is the India Essentials free-tier monthly cap shown on the dashboard.
	GoogleMonthlyCap int64 = 70000
	// GoogleMonthlySoftCap is the gateway's hard stop, leaving 2,000 calls of headroom under
	// the 70,000 free cap so a billing month can never incur a charge.
	GoogleMonthlySoftCap int64 = 68000

	routesDirectionsURL = "https://routes.googleapis.com/directions/v2:computeRoutes"
	routesFieldMask     = "routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.routeLabels"
	routesTimeout       = 1500 * time.Millisecond
)

// RoutesIST is the fixed India Standard Time zone for daily usage-trail day boundaries.
var RoutesIST = time.FixedZone("IST", 5*3600+1800)

// RouteResult is the resolved road distance for one origin → destination pair.
type RouteResult struct {
	DistanceKm      float64 `json:"distanceKm"`
	DurationSec     int64   `json:"durationSec,omitempty"`
	EncodedPolyline string  `json:"encodedPolyline,omitempty"`
	Provider        string  `json:"provider"`
	QuoteHash       string  `json:"quoteHash"`
}

// BillingMonth returns the Google billing month (YYYY-MM, America/Los_Angeles) for a time, so the
// 68,000 hard stop resets on the same instant as Google's 70,000 free-tier reset.
func BillingMonth(at time.Time) string {
	return mapsbilling.BillingMonth(at)
}

// RouteQuoteHash binds the rounded origin (store pin) + rounded destination (customer fix) to
// 5 decimal places (~1.1 m). The same pair always produces the same checkout quote key.
func RouteQuoteHash(originLat, originLng, destLat, destLng float64) string {
	return shortHash(fmt.Sprintf("%.5f,%.5f:%.5f,%.5f",
		round5(originLat), round5(originLng), round5(destLat), round5(destLng)))
}

// QuoteHashForStore binds one order's quote snapshot: the store id plus the rounded pinned
// store coordinates and the rounded customer drop fix (5 dp). The same store + drop always
// produces the same checkout.quote_hash.
func QuoteHashForStore(storeID string, originLat, originLng, destLat, destLng float64) string {
	return shortHash(fmt.Sprintf("%s:%.5f,%.5f:%.5f,%.5f",
		strings.TrimSpace(storeID), round5(originLat), round5(originLng),
		round5(destLat), round5(destLng)))
}

func shortHash(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:16])
}

func round5(v float64) float64 {
	return math.Round(v*1e5) / 1e5
}

func roundKm(km float64) float64 {
	if km < 0 || math.IsNaN(km) {
		return 0
	}
	return math.Round(km*100) / 100
}

// withinRoutesCap reports whether the monthly counter's new value still leaves room for one
// Google Routes call under the 68,000 hard stop (2,000 below the 70,000 free cap).
func withinRoutesCap(used int64) bool {
	return used <= GoogleMonthlySoftCap
}

// PreviewRoute is the free Stage-1 road estimate (click-free browsing / H3 fallback): the
// straight-line great-circle distance scaled by the urban winding factor. It never calls Google.
func PreviewRoute(originLat, originLng, destLat, destLng float64) RouteResult {
	return RouteResult{
		DistanceKm: roundKm(RoadEstimateKm(originLat, originLng, destLat, destLng)),
		Provider:   RouteH3Fallback,
		QuoteHash:  RouteQuoteHash(originLat, originLng, destLat, destLng),
	}
}

// UsageRepo is the durable daily trail for ops.routes_api_usage (mirrors ops.weather_api_usage).
type UsageRepo struct {
	pool *db.Pool
}

// NewUsageRepo builds the routes usage repo. A nil pool is a no-op writer.
func NewUsageRepo(pool *db.Pool) *UsageRepo { return &UsageRepo{pool: pool} }

// Add increments one day's counters (insert on first use, += afterwards).
func (r *UsageRepo) Add(ctx context.Context, at time.Time, month string, googleDelta, h3Delta, cacheDelta int64) error {
	if r == nil || r.pool == nil {
		return nil
	}
	_, err := r.pool.Exec(ctx, `
		insert into ops.routes_api_usage (usage_date, billing_month, google_calls, h3_fallbacks, cache_hits)
		values ($1::date, $2, $3, $4, $5)
		on conflict (usage_date, billing_month) do update
		   set google_calls = ops.routes_api_usage.google_calls + excluded.google_calls,
		       h3_fallbacks = ops.routes_api_usage.h3_fallbacks + excluded.h3_fallbacks,
		       cache_hits = ops.routes_api_usage.cache_hits + excluded.cache_hits,
		       updated_at = now()`,
		at.In(RoutesIST).Format("2006-01-02"), month, googleDelta, h3Delta, cacheDelta)
	return err
}

// RoutesProvider resolves the quote-locked checkout road distance. It is the only Google
// Routes caller on the customer pricing path: the H3 preview quote and the H3 fallback never
// call Google.
type RoutesProvider struct {
	apiKey string
	cache  *cache.Cache
	usage  *UsageRepo
	client *http.Client
	logger *slog.Logger
	now    func() time.Time
	// mapsUsage records every checkout Routes call (and cache hit / fallback) for the India
	// SKU cost dashboard. Nil is a no-op (unit tests).
	mapsUsage *mapsbilling.Tracker
}

// WithMapsUsage attaches the Google Maps usage tracker to the checkout Routes provider.
func (p *RoutesProvider) WithMapsUsage(t *mapsbilling.Tracker) *RoutesProvider {
	p.mapsUsage = t
	return p
}

// NewRoutesProvider builds the checkout Routes client. An empty key keeps every call on the H3
// fallback (never a fabricated Google route). cache/usage may be nil (unit test contexts).
func NewRoutesProvider(apiKey string, c *cache.Cache, usage *UsageRepo, loggers ...*slog.Logger) *RoutesProvider {
	logger := slog.Default()
	if len(loggers) > 0 && loggers[0] != nil {
		logger = loggers[0]
	}
	return &RoutesProvider{
		apiKey: strings.TrimSpace(apiKey),
		cache:  c,
		usage:  usage,
		client: &http.Client{Timeout: routesTimeout},
		logger: logger,
		now:    time.Now,
	}
}

// ResolveShortestDriveDistance returns the SHORTER_DISTANCE road leg:
//  1. a live 15-minute checkout quote lock hit (same store pin + rounded drop fix) → no Google
//     call, the locked distance is returned;
//  2. otherwise, while the Valkey monthly counter is under GoogleMonthlySoftCap, one
//     computeRoutes call with DRIVE + TRAFFIC_UNAWARE + SHORTER_DISTANCE, cached 15 minutes;
//  3. a missing key, a reached cap, a Valkey error, a timeout or a provider error → the H3
//     road estimate, flagged h3_fallback (never an error, never a fabricated road leg).
func (p *RoutesProvider) ResolveShortestDriveDistance(ctx context.Context, originLat, originLng, destLat, destLng float64) (RouteResult, error) {
	at := p.now()
	month := BillingMonth(at)
	hash := RouteQuoteHash(originLat, originLng, destLat, destLng)

	if p.cache != nil && p.cache.Enabled() {
		var locked RouteResult
		if p.cache.GetJSON(ctx, cache.CheckoutRouteQuote(hash), &locked) && locked.DistanceKm > 0 {
			locked.Provider = RouteGoogle
			locked.QuoteHash = hash
			p.mapsUsage.RecordCacheHit(ctx, mapsbilling.SkuValkeyRouteCacheHit,
				"checkout_route", mapsbilling.SurfaceGateway, "", "")
			p.record(ctx, at, month, 0, 0, 1)
			return locked, nil
		}
	}

	// Optional hard cap guard: when the monthly spend has reached the configured cap, one
	// more Google call is skipped and the ₹0 H3 road estimate answers the quote instead.
	if p.apiKey != "" && p.cache != nil && p.cache.Enabled() && p.mapsUsage.Allowed(ctx) {
		used, err := p.cache.Incr(ctx, cache.RoutesCalls(month), cache.TTLRoutesCalls)
		if err == nil && withinRoutesCap(used) {
			start := time.Now()
			result, callErr := p.callRoutes(ctx, originLat, originLng, destLat, destLng)
			elapsed := time.Since(start)
			sku := mapsbilling.ClassifyRoutesSKU(mapsbilling.RouteFlags{
				TravelMode:   "DRIVE",
				TrafficAware: false,
			})
			if callErr == nil {
				result.Provider = RouteGoogle
				result.QuoteHash = hash
				p.mapsUsage.RecordCall(ctx, mapsbilling.Event{
					SKUKey: sku, EventType: "checkout_route", AppSurface: mapsbilling.SurfaceGateway,
					BillableUnits: 1,
				}, true, "200", elapsed)
				p.record(ctx, at, month, 1, 0, 0)
				p.cache.SetJSON(ctx, cache.CheckoutRouteQuote(hash), result, cache.TTLCheckoutRouteQuote)
				return result, nil
			}
			p.mapsUsage.RecordCall(ctx, mapsbilling.Event{
				SKUKey: sku, EventType: "checkout_route", AppSurface: mapsbilling.SurfaceGateway,
				BillableUnits: 1,
			}, false, callErr.Error(), elapsed)
			p.logger.Warn("google_routes_unavailable",
				"source", "checkout", "provider", RouteGoogle, "detail", callErr.Error())
		}
	}

	p.mapsUsage.RecordFallback(ctx, "checkout_route", mapsbilling.SurfaceGateway, "", "")
	p.record(ctx, at, month, 0, 1, 0)
	return RouteResult{
		DistanceKm: roundKm(RoadEstimateKm(originLat, originLng, destLat, destLng)),
		Provider:   RouteH3Fallback,
		QuoteHash:  hash,
	}, nil
}

// record writes the best-effort telemetry trail: the Valkey fallback counter (H3 fallbacks
// only) and one upsert into ops.routes_api_usage. A failed write never blocks a quote.
func (p *RoutesProvider) record(ctx context.Context, at time.Time, month string, googleDelta, h3Delta, cacheDelta int64) {
	if h3Delta > 0 && p.cache != nil && p.cache.Enabled() {
		_, _ = p.cache.Incr(ctx, cache.RoutesFallbacks(month), cache.TTLRoutesFallbacks)
	}
	if p.usage != nil {
		_ = p.usage.Add(ctx, at, month, googleDelta, h3Delta, cacheDelta)
	}
}

type routesResponse struct {
	Routes []struct {
		DistanceMeters int64  `json:"distanceMeters"`
		Duration       string `json:"duration"`
		Polyline       struct {
			EncodedPolyline string `json:"encodedPolyline"`
		} `json:"polyline"`
		RouteLabels []string `json:"routeLabels"`
	} `json:"routes"`
}

// callRoutes performs the one Google Routes call under the billing lock (DRIVE +
// TRAFFIC_UNAWARE + requestedReferenceRoutes SHORTER_DISTANCE).
func (p *RoutesProvider) callRoutes(ctx context.Context, originLat, originLng, destLat, destLng float64) (RouteResult, error) {
	body, err := json.Marshal(map[string]any{
		"origin": map[string]any{
			"location": map[string]any{
				"latLng": map[string]float64{"latitude": originLat, "longitude": originLng},
			},
		},
		"destination": map[string]any{
			"location": map[string]any{
				"latLng": map[string]float64{"latitude": destLat, "longitude": destLng},
			},
		},
		"travelMode":                "DRIVE",
		"routingPreference":         "TRAFFIC_UNAWARE",
		"requestedReferenceRoutes": []string{"SHORTER_DISTANCE"},
	})
	if err != nil {
		return RouteResult{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, routesDirectionsURL, bytes.NewReader(body))
	if err != nil {
		return RouteResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Goog-Api-Key", p.apiKey)
	req.Header.Set("X-Goog-FieldMask", routesFieldMask)

	res, err := p.client.Do(req)
	if err != nil {
		return RouteResult{}, err
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return RouteResult{}, fmt.Errorf("routes directions HTTP %d", res.StatusCode)
	}
	var out routesResponse
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		return RouteResult{}, err
	}
	best := -1
	defaultIdx := -1
	for i := range out.Routes {
		if out.Routes[i].DistanceMeters <= 0 {
			continue
		}
		if hasRouteLabel(out.Routes[i].RouteLabels, "SHORTER_DISTANCE") {
			best = i
			break
		}
		if defaultIdx < 0 && hasRouteLabel(out.Routes[i].RouteLabels, "DEFAULT_ROUTE") {
			defaultIdx = i
		}
	}
	if best < 0 {
		best = defaultIdx
	}
	if best < 0 {
		return RouteResult{}, fmt.Errorf("no usable route in the response")
	}
	route := out.Routes[best]
	return RouteResult{
		DistanceKm:      roundKm(float64(route.DistanceMeters) / 1000.0),
		DurationSec:     parseRouteDurationSeconds(route.Duration),
		EncodedPolyline: route.Polyline.EncodedPolyline,
	}, nil
}

func hasRouteLabel(labels []string, want string) bool {
	for _, label := range labels {
		if strings.EqualFold(strings.TrimSpace(label), want) {
			return true
		}
	}
	return false
}

func parseRouteDurationSeconds(raw string) int64 {
	s := strings.TrimSuffix(strings.TrimSpace(raw), "s")
	if s == "" {
		return 0
	}
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return 0
	}
	return n
}
