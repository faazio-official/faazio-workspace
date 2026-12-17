package geo

import "testing"

func TestGeoCellIsStableAndLocal(t *testing.T) {
	// Hyderabad: same fix must always resolve to the same H3 zone cell.
	a := GeoCell(17.3850, 78.4867)
	b := GeoCell(17.3850, 78.4867)
	if a == "" || a != b {
		t.Fatalf("same coordinate produced %q then %q", a, b)
	}

	// A ~7 km move must cross a resolution-7 H3 cell boundary.
	far := GeoCell(17.3850, 78.5500)
	if a == far {
		t.Fatalf("7 km apart resolved to the same cell %q", a)
	}

	if got := GeoCell(95, 78); got != "" {
		t.Fatalf("out-of-range coordinate produced %q, want empty", got)
	}
}

func TestGeoCellCenterRoundTrips(t *testing.T) {
	cases := [][2]float64{
		{17.3850, 78.4867},
		{12.9716, 77.5946},
		{28.6139, 77.2090},
		{19.0760, 72.8777},
	}
	for _, c := range cases {
		cell := GeoCell(c[0], c[1])
		lat, lng, ok := GeoCellCenter(cell)
		if !ok {
			t.Fatalf("centre of valid cell %q was rejected", cell)
		}
		if got := GeoCell(lat, lng); got != cell {
			t.Errorf("centre of %q resolved to %q", cell, got)
		}
	}
}

func TestGeoCellCenterRejectsGarbage(t *testing.T) {
	lat, lng, ok := GeoCellCenter("not-a-cell")
	if ok || lat != 0 || lng != 0 {
		t.Fatalf("garbage cell centre = %v,%v ok=%v, want 0,0 false", lat, lng, ok)
	}
}

func TestRoadEstimateScalesGreatCircle(t *testing.T) {
	straight := DistanceKm(17.385, 78.4867, 13.0827, 80.2707)
	road := RoadEstimateKm(17.385, 78.4867, 13.0827, 80.2707)
	if road < straight*1.30 || road > straight*1.34 {
		t.Fatalf("road estimate = %v km, want straight %v km × 1.32", road, straight)
	}
}

func TestZoneBoundaryFromRealCells(t *testing.T) {
	cell := GeoCell(17.3850, 78.4867)
	polys := ZoneBoundaryGeoJSON([]string{cell})
	if len(polys) == 0 || len(polys[0]) == 0 {
		t.Fatalf("zone boundary for %q was empty", cell)
	}
	// An H3 cell's outline is a real closed ring: at least 3 distinct vertices.
	if len(polys[0][0]) < 3 {
		t.Fatalf("outer ring for %q has %d vertices, want at least 3", cell, len(polys[0][0]))
	}
	if got := ZoneBoundaryGeoJSON(nil); got != nil {
		t.Fatalf("empty zone cells produced a polygon: %v", got)
	}
	if got := ZoneBoundaryGeoJSON([]string{"not-a-cell"}); got != nil {
		t.Fatalf("invalid zone cells produced a polygon: %v", got)
	}
}

func TestIsInZoneWithBuffer(t *testing.T) {
	cell := GeoCell(17.3850, 78.4867)
	lat, lng, ok := GeoCellCenter(cell)
	if !ok {
		t.Fatal("valid cell center was rejected")
	}
	inZone, inBuffer := IsInZoneWithBuffer(lat, lng, []string{cell})
	if !inZone || inBuffer {
		t.Fatalf("centre of assigned cell = inZone %v inBuffer %v, want true false", inZone, inBuffer)
	}

	distant := GeoCell(13.0827, 80.2707)
	inZone, inBuffer = IsInZoneWithBuffer(13.0827, 80.2707, []string{cell})
	if inZone || inBuffer {
		t.Fatalf("distant fix = inZone %v inBuffer %v, want false false", inZone, inBuffer)
	}
	inZone, inBuffer = IsInZoneWithBuffer(13.0827, 80.2707, []string{distant})
	if !inZone {
		t.Fatalf("fix in its own cell = inZone %v, want true", inZone)
	}

	if inZone, inBuffer = IsInZoneWithBuffer(lat, lng, nil); inZone || inBuffer {
		t.Fatalf("no assigned cells = inZone %v inBuffer %v, want false false", inZone, inBuffer)
	}
}

func TestDistanceKm(t *testing.T) {
	// Hyderabad → Chennai ~525 km great-circle.
	if d := DistanceKm(17.385, 78.4867, 13.0827, 80.2707); d < 450 || d > 600 {
		t.Fatalf("Hyderabad→Chennai = %v km, want ~525", d)
	}
	if d := DistanceKm(12.5, 77.5, 12.5, 77.5); d != 0 {
		t.Fatalf("same point must be 0 km: %v", d)
	}
}
