package delivery

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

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



// TestZoneDispatchFilterAllowsOnlyLiveZones pins the auto-dispatch gate: a rider whose
// hub_zone names a known zone is dispatchable only when that zone is LIVE / SOFT_LAUNCH; a
// DRAFT / PAUSED / ARCHIVED zone is excluded; an empty or free-text hub_zone stays in the
// legacy pool so no rider is silently dropped.
func TestZoneDispatchFilterAllowsOnlyLiveZones(t *testing.T) {
	f := ZoneDispatchFilter{
		live:  map[string]bool{"tch": true, "tnc": true},
		known: map[string]bool{"tch": true, "tnc": true, "tnk": true},
	}
	if !f.Allows("") {
		t.Fatal("a rider with no hub zone must stay in the legacy pool")
	}
	if !f.Allows("TCH") {
		t.Fatal("a LIVE zone must be dispatchable regardless of case")
	}
	if f.Allows("TNK") {
		t.Fatal("a known zone that is not LIVE / SOFT_LAUNCH must not be dispatchable")
	}
	if !f.Allows("Madhapur") {
		t.Fatal("a free-text hub_zone that names no zone must stay in the legacy pool")
	}
}

// TestDecodeZoneAutoGenerate pins the optional body validation of the auto-generate
// endpoints: an empty body and {} are the centroid defaults; a bad resolution, a bad k or a
// 2-point polygon is rejected before any write.
func TestDecodeZoneAutoGenerate(t *testing.T) {
	cases := []struct {
		name string
		body string
		ok   bool
	}{
		{"empty body", "", true},
		{"defaults", "{}", true},
		{"resolution 8", `{"resolution":8,"k":1}`, true},
		{"polygon", `{"polygon":{"outerRing":[[9.9,78.1],[9.9,78.2],[10.0,78.2]]}}`, true},
		{"bad resolution", `{"resolution":9}`, false},
		{"bad k", `{"k":9}`, false},
		{"short ring", `{"polygon":{"outerRing":[[9.9,78.1],[9.9,78.2]]}}`, false},
		{"unknown field", `{"zoneName":"X"}`, false},
	}
	for _, tc := range cases {
		req := httptest.NewRequest(http.MethodPost, "/admin/zones/auto-generate-active",
			strings.NewReader(tc.body))
		if _, ok := decodeZoneAutoGenerate(req); ok != tc.ok {
			t.Errorf("%s: decode ok = %v, want %v", tc.name, ok, tc.ok)
		}
	}
}

// TestAutoGenerateBatchContinuesPastAFailingDistrict pins the bulk fill's resilience: a district
// that fails (no centroid → ErrConflict, or any DB error) is recorded in failedDistricts with its
// reason and the loop still fills every remaining district, so one bad district never drops the
// other districts' cells.
func TestAutoGenerateBatchContinuesPastAFailingDistrict(t *testing.T) {
	codes := []string{"TCH", "TNC", "TCO", "TPP"}
	calls := make([]string, 0, len(codes))
	fill := func(_ context.Context, code string) (ZoneAutoGenerateResult, error) {
		calls = append(calls, code)
		switch code {
		case "TNC":
			return ZoneAutoGenerateResult{DistrictCode: code},
				fmt.Errorf("%w: district has no centroid to generate from", ErrConflict)
		case "TCO":
			return ZoneAutoGenerateResult{DistrictCode: code}, errors.New("db timeout")
		}
		return ZoneAutoGenerateResult{DistrictCode: code, ZoneID: "zone-" + code,
			CellsCreated: 19, SkippedConflicts: 2}, nil
	}
	out := autoGenerateEach(context.Background(), codes, fill)

	if len(calls) != len(codes) {
		t.Fatalf("batch stopped after %v, want every district %v", calls, codes)
	}
	if out.DistrictsProcessed != 2 || out.TotalCellsCreated != 38 || out.SkippedConflicts != 4 {
		t.Fatalf("totals = %+v, want 2 districts / 38 cells / 4 skipped", out)
	}
	if out.FailedCount != 2 || len(out.FailedDistricts) != 2 {
		t.Fatalf("failed = %d/%d, want 2", out.FailedCount, len(out.FailedDistricts))
	}
	if out.FailedDistricts[0].DistrictCode != "TNC" ||
		out.FailedDistricts[0].Reason != "district has no centroid to generate from" {
		t.Fatalf("first failure = %+v, want TNC's centroid reason", out.FailedDistricts[0])
	}
	if out.FailedDistricts[1].DistrictCode != "TCO" || out.FailedDistricts[1].Reason != "db timeout" {
		t.Fatalf("second failure = %+v, want TCO's DB error", out.FailedDistricts[1])
	}
	raw, err := json.Marshal(out)
	if err != nil {
		t.Fatalf("marshal result: %v", err)
	}
	if !strings.Contains(string(raw), `"failedDistricts"`) ||
		!strings.Contains(string(raw), `"failedCount":2`) {
		t.Fatalf("result JSON is missing failedDistricts/failedCount: %s", raw)
	}
}

// TestAutoGenerateBatchDetachesCancellation pins the per-district context: a request cancelled
// right after the first district still lets the next district run (context.WithoutCancel), and
// each district's context carries the 10 s cap.
func TestAutoGenerateBatchDetachesCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	capped := make([]bool, 0, 2)
	var afterCancel error
	out := autoGenerateEach(ctx, []string{"TCH", "TNC"},
		func(districtCtx context.Context, code string) (ZoneAutoGenerateResult, error) {
			deadline, ok := districtCtx.Deadline()
			capped = append(capped, ok && time.Until(deadline) <= autoGenerateDistrictTimeout)
			if code == "TCH" {
				cancel()
			}
			if code == "TNC" {
				afterCancel = districtCtx.Err()
			}
			return ZoneAutoGenerateResult{DistrictCode: code, ZoneID: "zone-" + code,
				CellsCreated: 19}, nil
		})

	if afterCancel != nil {
		t.Fatalf("the district after a cancelled request got %v, want a detached context", afterCancel)
	}
	if out.DistrictsProcessed != 2 || out.TotalCellsCreated != 38 {
		t.Fatalf("cancelled batch = %+v, want 2 districts / 38 cells", out)
	}
	if len(capped) != 2 || !capped[0] || !capped[1] {
		t.Fatalf("per-district 10 s caps = %v, want one on every district", capped)
	}
}
