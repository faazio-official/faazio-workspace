package delivery

import (
	"testing"
	"time"
)

// TestZoneDispatchOrderHomeFirstThenSpillover pins the zone-first candidate ring: the store's
// home zone comes first, explicit spilled-over neighbours follow, and PAUSED neighbours stay
// eligible (307 of 308 TN/PY town zones are paused until merchants go live there). DRAFT and
// ARCHIVED neighbours are dropped and duplicate ids appear once.
func TestZoneDispatchOrderHomeFirstThenSpillover(t *testing.T) {
	home := DispatchZone{
		ZoneID: "zone-lalgudi", ZoneCode: "LALGUDI", Status: "LIVE",
		SpilloverEnabled: true,
		NeighborZoneIDs:  []string{"zone-thanjavur", "zone-paused", "zone-draft", "zone-archived", "zone-lalgudi", "zone-missing"},
	}
	zones := map[string]DispatchZone{
		"zone-thanjavur": {ZoneID: "zone-thanjavur", Status: "LIVE"},
		"zone-paused":    {ZoneID: "zone-paused", Status: "PAUSED"},
		"zone-draft":     {ZoneID: "zone-draft", Status: "DRAFT"},
		"zone-archived":  {ZoneID: "zone-archived", Status: "ARCHIVED"},
	}
	got := zoneDispatchOrder(home, zones)
	want := []string{"zone-lalgudi", "zone-thanjavur", "zone-paused"}
	if len(got) != len(want) {
		t.Fatalf("zone ring = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("zone ring = %v, want %v", got, want)
		}
	}
}

// TestZoneDispatchOrderHomePausedStillMatchesItsOwnZone pins that a store inside a PAUSED home
// zone keeps its own zone's riders first (the home zone is never filtered out by status).
func TestZoneDispatchOrderHomePausedStillMatchesItsOwnZone(t *testing.T) {
	home := DispatchZone{ZoneID: "zone-home", Status: "PAUSED", SpilloverEnabled: false}
	got := zoneDispatchOrder(home, nil)
	if len(got) != 1 || got[0] != "zone-home" {
		t.Fatalf("zone ring = %v, want [zone-home]", got)
	}
}

// TestSpilloverEligible pins which lifecycle states still receive spillover offers.
func TestSpilloverEligible(t *testing.T) {
	cases := map[string]bool{
		"LIVE": true, "SOFT_LAUNCH": true, "PAUSED": true,
		"DRAFT": false, "ARCHIVED": false, "": false,
	}
	for status, want := range cases {
		if got := spilloverEligible(status); got != want {
			t.Errorf("spilloverEligible(%q) = %v, want %v", status, got, want)
		}
	}
}

// TestNextRejectPause pins the gentle 3-skip / 5-minute cooldown: 1st and 2nd declines do not
// pause, the 3rd pauses for exactly 5 minutes, and zero rupees are involved.
func TestNextRejectPause(t *testing.T) {
	now := time.Date(2026, 12, 1, 22, 0, 0, 0, time.UTC)
	if _, paused := NextRejectPause(1, now); paused {
		t.Fatal("1st decline must not pause offers")
	}
	if _, paused := NextRejectPause(2, now); paused {
		t.Fatal("2nd decline must not pause offers")
	}
	until, paused := NextRejectPause(3, now)
	if !paused {
		t.Fatal("3rd consecutive decline must pause offers")
	}
	if got := until.Sub(now); got != 5*time.Minute {
		t.Fatalf("pause window = %s, want 5m", got)
	}
}
