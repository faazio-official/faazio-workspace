package delivery

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/geo"
	"github.com/uber/h3-go/v4"
)

func testCell(t *testing.T, lat, lng float64) string {
	t.Helper()
	cell, err := h3.LatLngToCell(h3.NewLatLng(lat, lng), 7)
	if err != nil {
		t.Fatalf("LatLngToCell: %v", err)
	}
	return cell.String()
}

func TestNormalizeCellsDeduplicates(t *testing.T) {
	a := testCell(t, 9.9252, 78.1198)
	got := normalizeCells([]string{" " + a + " ", a, ""})
	if len(got) != 1 || got[0] != a {
		t.Fatalf("normalizeCells = %v, want [%s]", got, a)
	}
}

func TestConnectedCellsDetectsDisconnectedIsland(t *testing.T) {
	// Two cells on the same ring plus one far away: the island must be rejected.
	center, err := h3.LatLngToCell(h3.NewLatLng(9.9252, 78.1198), 7)
	if err != nil {
		t.Fatal(err)
	}
	ring, err := h3.GridDisk(center, 1)
	if err != nil || len(ring) < 2 {
		t.Fatalf("GridDisk: %v", err)
	}
	connected := []string{center.String(), ring[1].String()}
	if !connectedCells(connected) {
		t.Fatalf("adjacent cells should be connected: %v", connected)
	}
	far := testCell(t, 13.0827, 80.2707)
	if connectedCells([]string{center.String(), far}) {
		t.Fatalf("far cells must not be reported connected")
	}
}

func TestZoneCentroidAndArea(t *testing.T) {
	cell := testCell(t, 9.9252, 78.1198)
	lat, lng, area, ok := zoneCentroidArea([]string{cell}, 7)
	if !ok {
		t.Fatal("zoneCentroidArea returned !ok")
	}
	if lat < 9 || lat > 11 || lng < 77 || lng > 79 {
		t.Fatalf("centroid out of range: %f,%f", lat, lng)
	}
	if area < 5 || area > 6 {
		t.Fatalf("res-7 area = %f, want about 5.16", area)
	}
	if _, _, area8, ok := zoneCentroidArea([]string{cell}, 8); !ok || area8 < 0.7 || area8 > 0.8 {
		t.Fatalf("res-8 area = %f, want about 0.737", area8)
	}
}

// TestApplyZoneGeometryKeepsEveryPolygon pins the admin console wire shape: a zone keeps its
// backward-compatible outer ring in `polygon` and the full multipolygon (holes and islands) in
// `multiPolygon`; a zone with no cells emits neither.
func TestApplyZoneGeometryKeepsEveryPolygon(t *testing.T) {
	near := testCell(t, 9.9252, 78.1198)
	far := testCell(t, 13.0827, 80.2707)
	z := AdminZone{ZoneID: "PY1", H3Cells: []string{near, far}}
	applyZoneGeometry(&z)
	if len(z.Polygon) < 3 {
		t.Fatalf("outer ring has %d vertices, want at least 3", len(z.Polygon))
	}
	if len(z.MultiPolygon) != 2 {
		t.Fatalf("multiPolygon has %d polygons, want 2 disjoint islands", len(z.MultiPolygon))
	}
	raw, err := json.Marshal(z)
	if err != nil {
		t.Fatalf("marshal zone: %v", err)
	}
	if !strings.Contains(string(raw), `"polygon"`) || !strings.Contains(string(raw), `"multiPolygon"`) {
		t.Fatalf("zone JSON is missing polygon/multiPolygon: %s", raw)
	}

	empty := AdminZone{ZoneID: "TNC"}
	applyZoneGeometry(&empty)
	if empty.Polygon != nil || empty.MultiPolygon != nil {
		t.Fatalf("a 0-cell zone invented geometry: %+v", empty)
	}
}

// TestZoneBBoxFilterAndParse pins the optional ?bbox=minLng,minLat,maxLng,maxLat viewport
// filter: a zone overlaps the box when its real H3 geometry does, a 0-cell zone falls back to
// its stored centroid, and a malformed bbox is rejected rather than ignored.
func TestZoneBBoxFilterAndParse(t *testing.T) {
	cell := testCell(t, 9.9252, 78.1198)
	z := AdminZone{ZoneID: "PY1", H3Cells: []string{cell}}
	mp := geo.ZoneBoundaryMultiPolygon(z.H3Cells)
	if !zoneIntersectsBBox(&z, mp, []float64{77, 9, 80, 12}) {
		t.Fatal("a zone around Karaikal must intersect the Karaikal viewport")
	}
	if zoneIntersectsBBox(&z, mp, []float64{68, 6, 72, 10}) {
		t.Fatal("a Karaikal zone must not intersect a Gujarat viewport")
	}

	lat, lng := 9.9, 78.1
	noCells := AdminZone{ZoneID: "TNC", CentroidLat: &lat, CentroidLng: &lng}
	if !zoneIntersectsBBox(&noCells, nil, []float64{77, 9, 80, 12}) {
		t.Fatal("a 0-cell zone must fall back to its stored centroid")
	}
	if zoneIntersectsBBox(&noCells, nil, []float64{68, 6, 72, 8}) {
		t.Fatal("a 0-cell zone outside the viewport must be filtered out")
	}

	if bbox, ok := parseZoneBBox(""); !ok || bbox != nil {
		t.Fatalf("empty bbox = %v,%v want nil,true", bbox, ok)
	}
	if _, ok := parseZoneBBox("77,9,80"); ok {
		t.Fatal("a 3-number bbox must be rejected")
	}
	if _, ok := parseZoneBBox("80,9,77,12"); ok {
		t.Fatal("an inverted bbox must be rejected")
	}
	if _, ok := parseZoneBBox("77,9,east,12"); ok {
		t.Fatal("a non-numeric bbox must be rejected")
	}
	bbox, ok := parseZoneBBox(" 77,9,80,12 ")
	if !ok || len(bbox) != 4 || bbox[0] != 77 || bbox[1] != 9 || bbox[2] != 80 || bbox[3] != 12 {
		t.Fatalf("bbox = %v,%v want [77 9 80 12],true", bbox, ok)
	}
}

func TestCapacityByVehicleIsExact(t *testing.T) {
	cases := map[string]int{VehicleBicycle: 2, VehicleTwoWheeler: 3, VehicleFourWheeler: 4}
	for vehicle, want := range cases {
		got, ok := CapacityForVehicle(vehicle)
		if !ok || got != want {
			t.Fatalf("CapacityForVehicle(%s) = %d,%v want %d,true", vehicle, got, ok, want)
		}
	}
}
