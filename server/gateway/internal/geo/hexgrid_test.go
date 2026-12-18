package geo

import (
	"testing"

	"github.com/uber/h3-go/v4"
)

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
	loops := ZoneBoundaryGeoJSON([]string{cell})
	if len(loops) == 0 || len(loops[0]) == 0 {
		t.Fatalf("zone boundary for %q was empty", cell)
	}
	// An H3 cell's outline is a real closed ring: at least 3 distinct vertices.
	if len(loops[0]) < 3 {
		t.Fatalf("outer ring for %q has %d vertices, want at least 3", cell, len(loops[0]))
	}
	if got := ZoneBoundaryGeoJSON(nil); got != nil {
		t.Fatalf("empty zone cells produced a polygon: %v", got)
	}
	if got := ZoneBoundaryGeoJSON([]string{"not-a-cell"}); got != nil {
		t.Fatalf("invalid zone cells produced a polygon: %v", got)
	}
}

// TestZoneBoundaryMultiPolygonKeepsHolesAndIslands pins that the admin console gets the full
// multipolygon: a ring of cells around an unpainted centre keeps its inner hole, and a
// disjoint cluster stays a second polygon instead of being dropped.
func TestZoneBoundaryMultiPolygonKeepsHolesAndIslands(t *testing.T) {
	center := GeoCell(17.3850, 78.4867)
	var c h3.Cell
	if err := c.UnmarshalText([]byte(center)); err != nil {
		t.Fatalf("parse cell %q: %v", center, err)
	}
	disk, err := h3.GridDisk(c, 1)
	if err != nil {
		t.Fatalf("GridDisk: %v", err)
	}
	donut := make([]string, 0, len(disk))
	for _, cell := range disk {
		if cell != c {
			donut = append(donut, cell.String())
		}
	}
	mp := ZoneBoundaryMultiPolygon(donut)
	if len(mp) != 1 {
		t.Fatalf("donut multipolygon has %d polygons, want 1", len(mp))
	}
	if len(mp[0]) != 2 {
		t.Fatalf("donut polygon has %d loops, want outer ring + inner hole", len(mp[0]))
	}
	if got := ZoneBoundaryGeoJSON(donut); len(got) != 2 {
		t.Fatalf("single-polygon view has %d loops, want 2", len(got))
	}

	island := ZoneBoundaryMultiPolygon([]string{center, GeoCell(13.0827, 80.2707)})
	if len(island) != 2 {
		t.Fatalf("two disjoint cells produced %d polygons, want 2 islands", len(island))
	}

	minLat, maxLat, minLng, maxLng, ok := MultiPolygonBounds(island)
	if !ok || minLat >= maxLat || minLng >= maxLng {
		t.Fatalf("island bounds = %v..%v, %v..%v ok=%v", minLat, maxLat, minLng, maxLng, ok)
	}
	if _, _, _, _, ok := MultiPolygonBounds(nil); ok {
		t.Fatal("an empty multipolygon must report ok=false")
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



func TestCellsForPolygon(t *testing.T) {
	lat, lng := 17.3850, 78.4867
	// ~2 km square around Hyderabad: its centre cell must be included and every returned cell
	// must be a valid resolution-7 cell id.
	ring := [][2]float64{
		{lat - 0.02, lng - 0.02},
		{lat - 0.02, lng + 0.02},
		{lat + 0.02, lng + 0.02},
		{lat + 0.02, lng - 0.02},
	}
	cells := CellsForPolygon(ring, nil, 0)
	if len(cells) == 0 {
		t.Fatal("a real polygon produced no cells")
	}
	if !containsTestCell(cells, GeoCell(lat, lng)) {
		t.Fatalf("polygon cells %v do not contain the centre cell %q", cells, GeoCell(lat, lng))
	}
	for _, id := range cells {
		var c h3.Cell
		if err := c.UnmarshalText([]byte(id)); err != nil || !c.IsValid() {
			t.Fatalf("polygon returned invalid cell %q: %v", id, err)
		}
		if c.Resolution() != ZoneResolution {
			t.Fatalf("cell %q has resolution %d, want %d", id, c.Resolution(), ZoneResolution)
		}
	}
	if len(CellsForPolygon(ring, nil, 8)) == 0 {
		t.Fatal("resolution 8 polygon produced no cells")
	}
	if got := CellsForPolygon(ring[:2], nil, 0); got != nil {
		t.Fatalf("a 2-point ring produced %v, want nil", got)
	}
	if got := CellsForPolygon(nil, nil, 0); got != nil {
		t.Fatalf("an empty ring produced %v, want nil", got)
	}
}

func TestFallbackCellsForCentroid(t *testing.T) {
	lat, lng := 17.3850, 78.4867
	cells := FallbackCellsForCentroid(lat, lng, 0, 0)
	// k defaults to 2: the centre cell plus its two rings (1 + 6 + 12 = 19 clean hexes).
	if len(cells) != 19 {
		t.Fatalf("fallback patch has %d cells, want 19", len(cells))
	}
	if !containsTestCell(cells, GeoCell(lat, lng)) {
		t.Fatalf("fallback patch %v does not contain the centroid cell %q", cells, GeoCell(lat, lng))
	}
	if got := FallbackCellsForCentroid(lat, lng, 0, 1); len(got) != 7 {
		t.Fatalf("k=1 patch has %d cells, want 7", len(got))
	}
	res8 := FallbackCellsForCentroid(lat, lng, 8, 0)
	if len(res8) == 0 {
		t.Fatal("resolution 8 fallback patch was empty")
	}
	for _, id := range res8 {
		var c h3.Cell
		if err := c.UnmarshalText([]byte(id)); err != nil || c.Resolution() != 8 {
			t.Fatalf("fallback cell %q is not resolution 8: %v", id, err)
		}
	}
	if got := FallbackCellsForCentroid(95, 78, 0, 0); got != nil {
		t.Fatalf("out-of-range coordinate produced %v, want nil", got)
	}
}

func containsTestCell(cells []string, want string) bool {
	for _, c := range cells {
		if c == want {
			return true
		}
	}
	return false
}
