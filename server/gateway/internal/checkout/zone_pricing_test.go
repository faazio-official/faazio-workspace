package checkout

import "testing"

// TestZonePricingOverrideHitAppliesAllFields pins a valid full zone override over the base card.
func TestZonePricingOverrideHitAppliesAllFields(t *testing.T) {
	base := DefaultDeliveryFeeSettings()
	raw := []byte(`{"baseDistanceKm":5,"baseFeePaisa":4500,"perExtraKmPaisa":900}`)
	got, ok := applyZonePricingOverride(base, raw, "LIVE")
	if !ok {
		t.Fatal("valid override must apply")
	}
	if got.BaseDistanceKm != 5 || got.BaseFeePaisa != 4500 || got.PerExtraKmPaisa != 900 {
		t.Fatalf("override = %+v, want 5 / 4500 / 900", got)
	}
}

// TestZonePricingOverridePartialKeepsBase pins a partial override: an unset field keeps the
// district/global default instead of zeroing the rest of the card.
func TestZonePricingOverridePartialKeepsBase(t *testing.T) {
	base := DefaultDeliveryFeeSettings()
	raw := []byte(`{"baseFeePaisa":4500}`)
	got, ok := applyZonePricingOverride(base, raw, "SOFT_LAUNCH")
	if !ok {
		t.Fatal("partial override must apply its provided field")
	}
	if got.BaseFeePaisa != 4500 {
		t.Fatalf("base fee = %d, want 4500", got.BaseFeePaisa)
	}
	if got.BaseDistanceKm != base.BaseDistanceKm || got.PerExtraKmPaisa != base.PerExtraKmPaisa {
		t.Fatalf("unset fields changed: %+v, want distance %v and per-km %d",
			got, base.BaseDistanceKm, base.PerExtraKmPaisa)
	}
}

// TestZonePricingOverrideFallsBackOnPausedInvalidOrOutOfBounds pins every fallback path: PAUSED /
// DRAFT zones, empty/null JSON, malformed JSON and an out-of-bounds field all keep the base card.
func TestZonePricingOverrideFallsBackOnPausedInvalidOrOutOfBounds(t *testing.T) {
	base := DefaultDeliveryFeeSettings()
	cases := []struct {
		name   string
		raw    []byte
		status string
	}{
		{name: "paused zone", raw: []byte(`{"baseFeePaisa":4500}`), status: "PAUSED"},
		{name: "draft zone", raw: []byte(`{"baseFeePaisa":4500}`), status: "DRAFT"},
		{name: "null json", raw: []byte(`null`), status: "LIVE"},
		{name: "empty json", raw: nil, status: "LIVE"},
		{name: "malformed json", raw: []byte(`{bad`), status: "LIVE"},
		{name: "negative fee", raw: []byte(`{"baseFeePaisa":-1}`), status: "LIVE"},
		{name: "huge base distance", raw: []byte(`{"baseDistanceKm":500}`), status: "LIVE"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := applyZonePricingOverride(base, tc.raw, tc.status)
			if ok {
				t.Fatalf("override must fall back to base, got applied: %+v", got)
			}
			if got != base {
				t.Fatalf("fallback settings = %+v, want base %+v", got, base)
			}
		})
	}
}
