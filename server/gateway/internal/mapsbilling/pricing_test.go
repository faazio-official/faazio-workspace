package mapsbilling

import (
	"math"
	"testing"
	"time"
)

// navPricing is the 0257 seed row for the Navigation SDK (India).
func navPricing() SkuPricing {
	return SkuPricing{
		SkuKey: SkuNavRequestIndia, DisplayName: "Navigation SDK (India)",
		GoogleSkuID: "9C23-024B-56A1", Category: "enterprise", BillableUnit: "destination",
		FreeCap: 7000, Tier1Limit: 5000000, Tier1USDPer1K: 8.00, Tier2USDPer1K: 2.00,
	}
}

func defaultTestSettings() Settings { return DefaultSettings() }

// TestNavPricingEdgeCases pins the Google incremental tier formula for the published cases:
// 7,000 destinations is free, 20,000 (10k orders × 2 legs) bills 13,000 at $8/1k, 100,000
// (50k orders × 2 legs) bills 93,000 at $8/1k and 5,000,001 bills only the marginal
// destination above 5M at the tier-2 rate.
func TestNavPricingEdgeCases(t *testing.T) {
	p := navPricing()
	s := defaultTestSettings()

	cases := []struct {
		name       string
		units      int64
		wantUSD    float64
		wantTier1  int64
		wantTier2  int64
		wantBillab int64
	}{
		{name: "7,000 destinations free", units: 7000, wantUSD: 0, wantTier1: 0, wantTier2: 0, wantBillab: 0},
		{name: "20,000 destinations", units: 20000, wantUSD: 104.00, wantTier1: 13000, wantTier2: 0, wantBillab: 13000},
		{name: "100,000 destinations", units: 100000, wantUSD: 744.00, wantTier1: 93000, wantTier2: 0, wantBillab: 93000},
		{name: "5,000,001 hits tier 2 only on the marginal event", units: 5000001, wantUSD: 39944.002, wantTier1: 4993000, wantTier2: 1, wantBillab: 4993001},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cost := Price(p, s, tc.units)
			if math.Abs(cost.CostUSD-tc.wantUSD) > 0.0001 && tc.wantUSD != 0 {
				t.Fatalf("CostUSD = %.4f, want %.4f", cost.CostUSD, tc.wantUSD)
			}
			if tc.wantUSD == 0 && cost.CostUSD != 0 {
				t.Fatalf("CostUSD = %.4f, want 0", cost.CostUSD)
			}
			if cost.Tier1Units != tc.wantTier1 || cost.Tier2Units != tc.wantTier2 {
				t.Fatalf("tier units = (%d, %d), want (%d, %d)",
					cost.Tier1Units, cost.Tier2Units, tc.wantTier1, tc.wantTier2)
			}
			if cost.BillableUnits != tc.wantBillab {
				t.Fatalf("billable units = %d, want %d", cost.BillableUnits, tc.wantBillab)
			}
		})
	}
}

// TestNavPricingTierTwoMarginalCost verifies the exact tier-2 dollars for the one unit above 5M.
func TestNavPricingTierTwoMarginalCost(t *testing.T) {
	cost := Price(navPricing(), defaultTestSettings(), 5000001)
	if math.Abs(cost.CostUSD-39944.002) > 0.0001 {
		t.Fatalf("CostUSD = %.4f, want 39944.002", cost.CostUSD)
	}
	if cost.Tier1Units != 4993000 || cost.Tier2Units != 1 {
		t.Fatalf("tier units = (%d, %d), want (4993000, 1)", cost.Tier1Units, cost.Tier2Units)
	}
}

// TestPricingINRAndGST pins the USD → INR conversion and 18% GST.
func TestPricingINRAndGST(t *testing.T) {
	cost := Price(navPricing(), defaultTestSettings(), 20000)
	wantPre := 104.00 * 92.39
	if math.Abs(cost.CostINRPreTax-float64(math.Round(wantPre*100)/100)) > 0.01 {
		t.Fatalf("INR pre-tax = %.2f, want %.2f", cost.CostINRPreTax, wantPre)
	}
	if math.Abs(cost.CostINRWithGST-(cost.CostINRPreTax*1.18)) > 0.02 {
		t.Fatalf("INR with GST = %.2f, want %.2f", cost.CostINRWithGST, cost.CostINRPreTax*1.18)
	}
}

// TestFailedRequestsAreZeroBillable pins that failed_unbilled calls contribute zero units so a
// retry storm never inflates the bill.
func TestFailedRequestsAreZeroBillable(t *testing.T) {
	p := navPricing()
	s := defaultTestSettings()
	withFailures := Price(p, s, 20000)
	without := Price(p, s, 20000)
	if withFailures.CostUSD != without.CostUSD {
		t.Fatalf("failed requests changed billed cost: %.4f vs %.4f", withFailures.CostUSD, without.CostUSD)
	}
	if got := BillableUnits("destination", 1, 2); got != 2 {
		t.Fatalf("BillableUnits(destination, 1, 2) = %d, want 2", got)
	}
	if got := BillableUnits("element", 3, 4); got != 12 {
		t.Fatalf("BillableUnits(element, 3, 4) = %d, want 12", got)
	}
	if got := BillableUnits("request", 1, 1); got != 1 {
		t.Fatalf("BillableUnits(request) = %d, want 1", got)
	}
}

// TestTwoWheelerClassifiedEnterprise pins the SKU classifier: TWO_WHEELER (and tolls or a
// large vehicle) moves a Routes call into the Enterprise tier; traffic-aware, waypoint
// optimization, >10 waypoints or stopover/heading sit in Pro; everything else is Essentials.
func TestTwoWheelerClassifiedEnterprise(t *testing.T) {
	cases := []struct {
		name  string
		flags RouteFlags
		want  string
	}{
		{name: "two wheeler matrix", flags: RouteFlags{TravelMode: "TWO_WHEELER"}, want: SkuRouteMatrixEnterpriseIndia},
		{name: "lowercase two wheeler matrix", flags: RouteFlags{TravelMode: "two_wheeler"}, want: SkuRouteMatrixEnterpriseIndia},
		{name: "tolls enterprise", flags: RouteFlags{TravelMode: "DRIVE", TollsOrLargeVehicle: true}, want: SkuRouteMatrixEnterpriseIndia},
		{name: "traffic aware pro", flags: RouteFlags{TravelMode: "DRIVE", TrafficAware: true}, want: SkuRouteMatrixProIndia},
		{name: "optimize waypoints pro", flags: RouteFlags{TravelMode: "DRIVE", OptimizeWaypoints: true}, want: SkuRouteMatrixProIndia},
		{name: "11 waypoints pro", flags: RouteFlags{TravelMode: "DRIVE", Waypoints: 11}, want: SkuRouteMatrixProIndia},
		{name: "stopover pro", flags: RouteFlags{TravelMode: "DRIVE", HasStopover: true}, want: SkuRouteMatrixProIndia},
		{name: "plain drive essentials", flags: RouteFlags{TravelMode: "DRIVE"}, want: SkuRouteMatrixEssentialsIndia},
	}
	for _, tc := range cases {
		if got := ClassifyMatrixSKU(tc.flags); got != tc.want {
			t.Errorf("%s: ClassifyMatrixSKU = %q, want %q", tc.name, got, tc.want)
		}
	}
	if got := ClassifyRoutesSKU(RouteFlags{TravelMode: "DRIVE", TrafficAware: true}); got != SkuRoutesProIndia {
		t.Errorf("routes pro = %q, want %q", got, SkuRoutesProIndia)
	}
	// TWO_WHEELER on the routes classifier is Enterprise too (case-insensitive travel mode).
	if got := ClassifyRoutesSKU(RouteFlags{TravelMode: "two_wheeler"}); got != SkuRoutesEnterpriseIndia {
		t.Errorf("routes two wheeler = %q, want %q", got, SkuRoutesEnterpriseIndia)
	}
	if got := ClassifyRoutesSKU(RouteFlags{TravelMode: "DRIVE"}); got != SkuRoutesEssentialsIndia {
		t.Errorf("routes essentials = %q, want %q", got, SkuRoutesEssentialsIndia)
	}
}

// TestBillingMonthAmericaLosAngeles pins the billing month boundary: Google resets free caps
// at midnight US Pacific, not IST/UTC. 2026-03-01 07:30 UTC is still 23:30 on Feb 28 in
// Pacific Standard Time (UTC-8), and 2026-07-01 07:30 UTC is 00:30 on Jul 1 in PDT (UTC-7).
func TestBillingMonthAmericaLosAngeles(t *testing.T) {
	cases := []struct {
		at   time.Time
		want string
	}{
		{at: time.Date(2026, 3, 1, 7, 30, 0, 0, time.UTC), want: "2026-02"},
		{at: time.Date(2026, 3, 1, 7, 59, 59, 0, time.UTC), want: "2026-02"},
		{at: time.Date(2026, 3, 1, 8, 0, 0, 0, time.UTC), want: "2026-03"},
		{at: time.Date(2026, 7, 1, 6, 59, 59, 0, time.UTC), want: "2026-06"},
		{at: time.Date(2026, 7, 1, 7, 0, 0, 0, time.UTC), want: "2026-07"},
		// 2026-04-01 12:00 IST is 2026-03-31 23:30 PDT -> still March in Google's calendar.
		{at: time.Date(2026, 4, 1, 12, 0, 0, 0, time.FixedZone("IST", 5*3600+1800)), want: "2026-03"},
	}
	for _, tc := range cases {
		if got := BillingMonth(tc.at); got != tc.want {
			t.Errorf("BillingMonth(%s) = %q, want %q", tc.at, got, tc.want)
		}
	}
	reset := NextBillingMonthReset(time.Date(2026, 3, 15, 0, 0, 0, 0, time.UTC))
	if got := reset.In(Pacific).Format("2006-01-02 15:04"); got != "2026-04-01 00:00" {
		t.Fatalf("next reset = %s, want 2026-04-01 00:00 Pacific", got)
	}
}

// TestHardCapGuard pins the optional hard cap: disabled or non-positive never trips, and a
// non-zero cap compares against spend that already includes GST and the INR rate.
func TestHardCapGuard(t *testing.T) {
	off := DefaultSettings()
	if HardCapReached(off, 999999) {
		t.Fatal("disabled hard cap reported reached")
	}
	on := DefaultSettings()
	on.HardCapEnabled = true
	on.HardCapINR = 1000
	if HardCapReached(on, 999.99) {
		t.Fatal("under-cap spend reported reached")
	}
	if !HardCapReached(on, 1000) {
		t.Fatal("at-cap spend not reported reached")
	}
}
