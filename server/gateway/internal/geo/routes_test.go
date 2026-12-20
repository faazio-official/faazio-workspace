package geo

import (
	"context"
	"testing"
	"time"
)

func TestRouteQuoteHashStableAndBindsRoundedFix(t *testing.T) {
	a := RouteQuoteHash(17.3850, 78.4867, 12.9716, 77.5946)
	b := RouteQuoteHash(17.3850, 78.4867, 12.9716, 77.5946)
	if a == "" || a != b {
		t.Fatalf("same pair produced %q then %q", a, b)
	}
	// A sub-centimetre jitter rounds to the same 5-decimal key.
	tiny := RouteQuoteHash(17.3850001, 78.4867001, 12.9716001, 77.5946001)
	if tiny != a {
		t.Fatalf("sub-centimetre jitter changed the quote hash: %q vs %q", tiny, a)
	}
	// A different destination is a different quote.
	far := RouteQuoteHash(17.3850, 78.4867, 13.0827, 80.2707)
	if far == a {
		t.Fatal("different destination produced the same quote hash")
	}
}

func TestQuoteHashForStoreBindsStoreID(t *testing.T) {
	a := QuoteHashForStore("store-1", 17.3850, 78.4867, 12.9716, 77.5946)
	b := QuoteHashForStore("store-2", 17.3850, 78.4867, 12.9716, 77.5946)
	if a == "" || a == b {
		t.Fatalf("two stores at one pin must hash differently: %q vs %q", a, b)
	}
	same := QuoteHashForStore("store-1", 17.3850, 78.4867, 12.9716, 77.5946)
	if same != a {
		t.Fatalf("same store + drop produced %q then %q", a, same)
	}
}

func TestBillingMonthUsesGooglePacificReset(t *testing.T) {
	// 2026-02-01 04:00 UTC is 2026-01-31 20:00 PST → still January; 08:00 UTC is Feb 1 Pacific.
	at := time.Date(2026, 2, 1, 4, 0, 0, 0, time.UTC)
	if got := BillingMonth(at); got != "2026-01" {
		t.Fatalf("BillingMonth = %q, want 2026-01", got)
	}
	if got := BillingMonth(at.Add(4 * time.Hour)); got != "2026-02" {
		t.Fatalf("BillingMonth = %q, want 2026-02", got)
	}
}

func TestPreviewRouteNeverCallsGoogle(t *testing.T) {
	r := PreviewRoute(17.3850, 78.4867, 12.9716, 77.5946)
	if r.Provider != RouteH3Fallback {
		t.Fatalf("preview provider = %q, want %q", r.Provider, RouteH3Fallback)
	}
	want := roundKm(RoadEstimateKm(17.3850, 78.4867, 12.9716, 77.5946))
	if r.DistanceKm != want {
		t.Fatalf("preview distance = %v km, want %v km", r.DistanceKm, want)
	}
	if r.QuoteHash == "" {
		t.Fatal("preview must carry the quote hash")
	}
}

func TestRoutesProviderWithoutKeyFallsBackToH3(t *testing.T) {
	p := NewRoutesProvider("", nil, nil)
	r, err := p.ResolveShortestDriveDistance(context.Background(), 17.3850, 78.4867, 12.9716, 77.5946)
	if err != nil {
		t.Fatalf("missing key must fall back, not error: %v", err)
	}
	if r.Provider != RouteH3Fallback {
		t.Fatalf("provider = %q, want %q", r.Provider, RouteH3Fallback)
	}
	want := roundKm(RoadEstimateKm(17.3850, 78.4867, 12.9716, 77.5946))
	if r.DistanceKm != want {
		t.Fatalf("fallback distance = %v km, want %v km", r.DistanceKm, want)
	}
}

func TestRoutesMonthlySoftCapHoldsUnderFreeTier(t *testing.T) {
	if GoogleMonthlySoftCap != 68000 {
		t.Fatalf("soft cap = %d, want 68000", GoogleMonthlySoftCap)
	}
	if GoogleMonthlyCap != 70000 {
		t.Fatalf("monthly cap = %d, want 70000", GoogleMonthlyCap)
	}
	if !withinRoutesCap(GoogleMonthlySoftCap) {
		t.Fatal("the 68,000th call must still be allowed")
	}
	if withinRoutesCap(GoogleMonthlySoftCap + 1) {
		t.Fatal("the 68,001st call must fall back to H3")
	}
}

func TestParseRouteDurationSeconds(t *testing.T) {
	cases := map[string]int64{"600s": 600, " 45s ": 45, "": 0, "bad": 0}
	for raw, want := range cases {
		if got := parseRouteDurationSeconds(raw); got != want {
			t.Errorf("parseRouteDurationSeconds(%q) = %d, want %d", raw, got, want)
		}
	}
}
