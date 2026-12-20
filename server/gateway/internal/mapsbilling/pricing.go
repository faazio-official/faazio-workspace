// Package mapsbilling tracks Google Maps Platform India-SKU usage and cost.
//
// Billing facts this package encodes:
//   - Google resets every monthly free cap on the 1st at midnight US Pacific Time
//     (America/Los_Angeles), not IST. The billing month is therefore calculated in that zone.
//   - Pricing is incremental per tier: 0..free_cap is $0, free_cap..tier1_limit costs the tier-1
//     rate, and usage above tier1_limit costs the tier-2 rate. Only the units inside a tier pay
//     that tier's rate.
//   - Routes SKU tier is chosen by the request flags: TWO_WHEELER / tolls / large vehicle are
//     Enterprise, traffic-aware / waypoint optimization / >10 waypoints are Pro, everything else
//     is Essentials.
package mapsbilling

import (
	"math"
	"strings"
	"time"
	_ "time/tzdata"
)

// Pacific is Google's billing calendar zone (America/Los_Angeles). time/tzdata is embedded so a
// container without a zoneinfo database still computes the boundary exactly.
var Pacific = loadPacific()

func loadPacific() *time.Location {
	if loc, err := time.LoadLocation("America/Los_Angeles"); err == nil {
		return loc
	}
	// Fixed PST fallback: only used when the embedded tz database is unavailable.
	return time.FixedZone("PST", -8*3600)
}

// BillingMonth returns the YYYY-MM billing month in America/Los_Angeles for t.
func BillingMonth(t time.Time) string {
	return t.In(Pacific).Format("2006-01")
}

// NextBillingMonthReset returns the instant the current billing month rolls over (the 1st of the
// next month at midnight US Pacific Time), used for the console's reset label.
func NextBillingMonthReset(t time.Time) time.Time {
	local := t.In(Pacific)
	y, m, _ := local.Date()
	return time.Date(y, m+1, 1, 0, 0, 0, 0, Pacific)
}

// Settings is the editable ops.maps_billing_settings row.
type Settings struct {
	USDToINR           float64 `json:"usdToInrRate"`
	GSTPercent          float64 `json:"gstPercent"`
	MonthlyBudgetAlertINR float64 `json:"monthlyBudgetAlertInr"`
	HardCapEnabled      bool    `json:"hardCapEnabled"`
	HardCapINR          float64 `json:"hardCapInr"`
	UpdatedBy           string  `json:"updatedBy,omitempty"`
	UpdatedAt           string  `json:"updatedAt,omitempty"`
}

// DefaultSettings matches the 0257 seed row.
func DefaultSettings() Settings {
	return Settings{
		USDToINR:             92.39,
		GSTPercent:            18.00,
		MonthlyBudgetAlertINR: 0,
		HardCapEnabled:        false,
		HardCapINR:            0,
	}
}

// SkuPricing is one ops.maps_sku_pricing row.
type SkuPricing struct {
	SkuKey          string  `json:"skuKey"`
	DisplayName     string  `json:"displayName"`
	GoogleSkuID     string  `json:"googleSkuId,omitempty"`
	Category        string  `json:"category"`
	BillableUnit    string  `json:"billableUnit"`
	FreeCap         int64   `json:"freeCap"`
	Tier1Limit      int64   `json:"tier1Limit"`
	Tier1USDPer1K   float64 `json:"tier1UsdPer1k"`
	Tier2USDPer1K   float64 `json:"tier2UsdPer1k"`
	SortOrder       int     `json:"sortOrder"`
}

// Cost is the priced result for one SKU in one billing month.
type Cost struct {
	BillableUnits  int64   `json:"billableUnits"`
	Tier1Units     int64   `json:"tier1Units"`
	Tier2Units     int64   `json:"tier2Units"`
	CostUSD        float64 `json:"costUsd"`
	CostINRPreTax  float64 `json:"costInrPreTax"`
	CostINRWithGST float64 `json:"costInrWithGst"`
}

// roundUSD keeps four decimals (a tenth of a cent) so accumulated float noise never shows a
// fake fraction of a rupee on the dashboard.
func roundUSD(v float64) float64 {
	return math.Round(v*10000) / 10000
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

// BillableUnits returns the billable units for an event: billable requests contribute 1, a
// Route Matrix contributes origins*destinations, Navigation SDK contributes destinations and
// failed/timeout calls contribute 0 (failed_unbilled).
func BillableUnits(unit string, origins, destinations int) int64 {
	if origins < 1 {
		origins = 1
	}
	if destinations < 1 {
		destinations = 1
	}
	switch unit {
	case "element":
		return int64(origins) * int64(destinations)
	case "destination":
		return int64(destinations)
	default:
		return 1
	}
}

// Price computes Google's incremental per-tier cost for billedUnits under one SKU price row and
// the current settings. It is the single pricing formula shared by the dashboard, the cap guard
// and the unit tests.
func Price(p SkuPricing, s Settings, billedUnits int64) Cost {
	if billedUnits < 0 {
		billedUnits = 0
	}
	freeCap := p.FreeCap
	if freeCap < 0 {
		freeCap = 0
	}
	limit := p.Tier1Limit
	if limit < freeCap {
		limit = freeCap
	}
	billable := billedUnits - freeCap
	if billable < 0 {
		billable = 0
	}
	tier1Capacity := limit - freeCap
	tier1Units := billable
	if tier1Units > tier1Capacity {
		tier1Units = tier1Capacity
	}
	tier2Units := billable - tier1Units

	costUSD := (float64(tier1Units)/1000.0)*p.Tier1USDPer1K +
		(float64(tier2Units)/1000.0)*p.Tier2USDPer1K
	costUSD = roundUSD(costUSD)

	rate := s.USDToINR
	if rate <= 0 {
		rate = DefaultSettings().USDToINR
	}
	gst := s.GSTPercent
	if gst < 0 {
		gst = 0
	}
	preTax := round2(costUSD * rate)
	withGST := round2(preTax * (1 + gst/100))
	return Cost{
		BillableUnits:  billable,
		Tier1Units:     tier1Units,
		Tier2Units:     tier2Units,
		CostUSD:        costUSD,
		CostINRPreTax:  preTax,
		CostINRWithGST: withGST,
	}
}

// SKU keys for the India price list (0257 seed). Zero-cost buckets record avoided spend.
const (
	SkuNavRequestIndia            = "nav_request_india"
	SkuRoutesEssentialsIndia      = "compute_routes_essentials_india"
	SkuRouteMatrixEssentialsIndia = "compute_route_matrix_essentials_india"
	SkuRoutesProIndia             = "compute_routes_pro_india"
	SkuRouteMatrixProIndia        = "compute_route_matrix_pro_india"
	SkuRoutesEnterpriseIndia      = "compute_routes_enterprise_india"
	SkuRouteMatrixEnterpriseIndia = "compute_route_matrix_enterprise_india"
	SkuDynamicMapsIndia           = "dynamic_maps_india"
	SkuGeocodingIndia             = "geocoding_india"
	SkuAutocompleteIndia          = "autocomplete_requests_india"
	SkuExternalDeepLinkNav        = "external_deeplink_nav"
	SkuValkeyRouteCacheHit        = "valkey_route_cache_hit"
	SkuHaversineFallback          = "haversine_fallback"
)

// Route flags that move a call into the Pro or Enterprise SKU. Getting this wrong silently
// bills the wrong tier, which matters most for TWO_WHEELER (Enterprise: ₹4.50/1k instead of
// ₹1.50/1k, and only 7,000 free requests instead of 70,000).
type RouteFlags struct {
	TravelMode       string
	TrafficAware     bool
	OptimizeWaypoints bool
	Waypoints        int
	HasStopover      bool
	HasHeading       bool
	TollsOrLargeVehicle bool
}

func classifyRoute(prefix string, f RouteFlags) string {
	mode := strings.ToUpper(strings.TrimSpace(f.TravelMode))
	enterprise := mode == "TWO_WHEELER" || f.TollsOrLargeVehicle
	if !enterprise && mode == "TRUCK" {
		enterprise = true
	}
	if enterprise {
		return prefix + "_enterprise_india"
	}
	pro := f.TrafficAware || f.OptimizeWaypoints || f.Waypoints > 10 || f.HasStopover || f.HasHeading
	if pro {
		return prefix + "_pro_india"
	}
	return prefix + "_essentials_india"
}

// ClassifyRoutesSKU picks the Compute Routes India SKU for a request's flags.
func ClassifyRoutesSKU(f RouteFlags) string {
	return classifyRoute("compute_routes", f)
}

// ClassifyMatrixSKU picks the Compute Route Matrix India SKU for a request's flags.
func ClassifyMatrixSKU(f RouteFlags) string {
	return classifyRoute("compute_route_matrix", f)
}

// IsZeroCostSKU reports whether a SKU is a ₹0 tracking bucket rather than a Google charge.
func IsZeroCostSKU(skuKey string) bool {
	switch skuKey {
	case SkuExternalDeepLinkNav, SkuValkeyRouteCacheHit, SkuHaversineFallback:
		return true
	default:
		return false
	}
}

// HardCapReached reports whether the estimated month-to-date spend is at or above the configured
// hard cap. A disabled cap or non-positive cap is never reached, and caps always include GST and
// the configured USD→INR rate so the cap compares against the same number the console shows.
func HardCapReached(s Settings, accruedWithGSTINR float64) bool {
	if !s.HardCapEnabled || s.HardCapINR <= 0 {
		return false
	}
	return accruedWithGSTINR >= s.HardCapINR
}
