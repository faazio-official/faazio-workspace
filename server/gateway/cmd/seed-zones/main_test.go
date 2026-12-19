package main

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func tnDistricts() []districtRow {
	return []districtRow{
		{Code: "600", Name: "Tiruchirappalli", StateCode: "TN", StateName: "Tamil Nadu"},
		{Code: "601", Name: "Thanjavur", StateCode: "TN", StateName: "Tamil Nadu"},
		{Code: "603", Name: "Puducherry", StateCode: "PY", StateName: "Puducherry"},
	}
}

// tnBox is a closed [lng,lat] ring just east of Tiruchirappalli city centre, about 2 km
// across, big enough to cover a resolution-8 cell centre.
func tnBox() [][2]float64 {
	return [][2]float64{
		{78.68, 10.79},
		{78.70, 10.79},
		{78.70, 10.81},
		{78.68, 10.81},
		{78.68, 10.79},
	}
}

func polygonFeature(props map[string]any, ring [][2]float64) geoFeature {
	coords, _ := json.Marshal([][][2]float64{ring})
	return geoFeature{Properties: props, Geometry: geojsonGeom{Type: "Polygon", Coordinates: coords}}
}

func TestParseStates(t *testing.T) {
	got := parseStates(" tn , py,, ")
	want := []string{"TN", "PY"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("parseStates = %v, want %v", got, want)
	}
}

func TestZoneCodeFor(t *testing.T) {
	if got := zoneCodeFor("600", "Lalgudi"); got != "zn_600_lalgudi" {
		t.Fatalf("zoneCodeFor = %q, want zn_600_lalgudi", got)
	}
	// A name that slugs to nothing still yields a usable code.
	if got := zoneCodeFor("600", "—"); got != "zn_600_taluk" {
		t.Fatalf("zoneCodeFor fallback = %q, want zn_600_taluk", got)
	}
}

func TestAssignZoneCodesDeterministic(t *testing.T) {
	plans := []talukPlan{
		{Name: "B", ZoneCode: "zn_600_x", ZoneID: "zn_600_x", Cells: []string{"c1"}},
		{Name: "A", ZoneCode: "zn_600_x", ZoneID: "zn_600_x", Cells: []string{"c2"}},
		{Name: "A", ZoneCode: "zn_600_x", ZoneID: "zn_600_x", Cells: []string{"c0"}},
	}
	assignZoneCodes(plans)
	byKey := map[string]string{}
	for _, p := range plans {
		byKey[p.Name+"/"+firstCell(p.Cells)] = p.ZoneCode
	}
	want := map[string]string{
		"A/c0": "zn_600_x",
		"A/c2": "zn_600_x_2",
		"B/c1": "zn_600_x_3",
	}
	if !reflect.DeepEqual(byKey, want) {
		t.Fatalf("assignZoneCodes = %v, want %v", byKey, want)
	}
	for _, p := range plans {
		if p.ZoneID != p.ZoneCode {
			t.Fatalf("zone id %q does not follow code %q", p.ZoneID, p.ZoneCode)
		}
	}
}

func TestAssignZoneCodesAvoidsTakenSuffix(t *testing.T) {
	plans := []talukPlan{
		{Name: "X", ZoneCode: "zn_600_x", ZoneID: "zn_600_x", Cells: []string{"c1"}},
		{Name: "X", ZoneCode: "zn_600_x", ZoneID: "zn_600_x", Cells: []string{"c2"}},
		{Name: "X 2", ZoneCode: "zn_600_x_2", ZoneID: "zn_600_x_2", Cells: []string{"c3"}},
	}
	assignZoneCodes(plans)
	seen := map[string]bool{}
	for _, p := range plans {
		if seen[p.ZoneCode] {
			t.Fatalf("duplicate zone code %q: %+v", p.ZoneCode, plans)
		}
		seen[p.ZoneCode] = true
	}
	if plans[0].ZoneCode != "zn_600_x" || plans[1].ZoneCode != "zn_600_x_2" || plans[2].ZoneCode != "zn_600_x_2_2" {
		t.Fatalf("codes = %q, %q, %q", plans[0].ZoneCode, plans[1].ZoneCode, plans[2].ZoneCode)
	}
}

func TestIsUnnamedTaluk(t *testing.T) {
	named := []string{"Lalgudi", "Nagapattinam", "Namakkal", "Nagercoil", "NA界"}
	for _, name := range named {
		if isUnnamedTaluk(name) {
			t.Fatalf("isUnnamedTaluk(%q) = true, want false", name)
		}
	}
	unnamed := []string{"", "  ", "NA", "n.a.(2304)", "n.a.(1)", "na"}
	for _, name := range unnamed {
		if !isUnnamedTaluk(name) {
			t.Fatalf("isUnnamedTaluk(%q) = false, want true", name)
		}
	}
}

func TestPolygonsOfMultiPolygonOrder(t *testing.T) {
	raw := json.RawMessage(`[[[[78.68,10.79],[78.70,10.79],[78.70,10.81],[78.68,10.79]]]]`)
	polys, err := polygonsOf(geojsonGeom{Type: "MultiPolygon", Coordinates: raw})
	if err != nil {
		t.Fatalf("polygonsOf: %v", err)
	}
	if len(polys) != 1 || len(polys[0]) != 1 {
		t.Fatalf("polygonsOf shape = %d polygons, want 1", len(polys))
	}
	if got := polys[0][0][0]; got != [2]float64{10.79, 78.68} {
		t.Fatalf("first point = %v, want [10.79 78.68] (lat,lng)", got)
	}
	if _, err := polygonsOf(geojsonGeom{Type: "Point", Coordinates: json.RawMessage(`[1,2]`)}); err == nil {
		t.Fatal("polygonsOf(Point) = nil error, want unsupported geometry")
	}
}

func TestPlanTaluksMatchesSkipsAndIgnores(t *testing.T) {
	fc := featureCollection{Features: []geoFeature{
		polygonFeature(map[string]any{
			"NAME_1": "TamilNadu", "NAME_2": "Tiruchirappalli", "NAME_3": "Lalgudi",
		}, tnBox()),
		polygonFeature(map[string]any{
			"NAME_1": "TamilNadu", "NAME_2": "Tiruchirappalli", "NAME_3": "n.a.(2304)",
		}, tnBox()),
		polygonFeature(map[string]any{
			"NAME_1": "TamilNadu", "NAME_2": "Nowhere", "NAME_3": "Ghost",
		}, tnBox()),
		polygonFeature(map[string]any{
			"NAME_1": "Kerala", "NAME_2": "Ernakulam", "NAME_3": "Kochi",
		}, tnBox()),
	}}
	plans, unmatched, skipped, ignored := planTaluks(fc, tnDistricts(), []string{"TN", "PY"}, 8)
	if len(plans) != 1 {
		t.Fatalf("plans = %d, want 1: %+v", len(plans), plans)
	}
	p := plans[0]
	if p.ZoneCode != "zn_600_lalgudi" || p.ZoneID != p.ZoneCode {
		t.Fatalf("zone code = %q / %q, want zn_600_lalgudi", p.ZoneCode, p.ZoneID)
	}
	if p.District.Code != "600" {
		t.Fatalf("district = %q, want 600", p.District.Code)
	}
	if len(p.Cells) == 0 {
		t.Fatal("Lalgudi polygon produced no H3 cells")
	}
	if len(unmatched) != 1 || !strings.Contains(unmatched[0], "Ghost") {
		t.Fatalf("unmatched = %v, want the Nowhere/Ghost feature", unmatched)
	}
	if len(skipped) != 1 || !strings.Contains(skipped[0], "unnamed") {
		t.Fatalf("skipped = %v, want the unnamed taluk", skipped)
	}
	if ignored != 1 {
		t.Fatalf("ignored = %d, want 1 (Kerala)", ignored)
	}
}

func TestCellsForPolygonsResolution8(t *testing.T) {
	ring := tnBox()
	latLng := make([][2]float64, 0, len(ring))
	for _, p := range ring {
		latLng = append(latLng, [2]float64{p[1], p[0]}) // [lng,lat] -> [lat,lng]
	}
	cells := cellsForPolygons([][][][2]float64{{latLng}}, 8)
	if len(cells) == 0 {
		t.Fatal("cellsForPolygons returned no cells for a 2 km TN box at resolution 8")
	}
	for _, cell := range cells {
		if !strings.HasPrefix(cell, "88") {
			t.Fatalf("cell %q is not a resolution-8 H3 cell", cell)
		}
	}
	if len(cellsForPolygons(nil, 8)) != 0 {
		t.Fatal("cellsForPolygons(nil) returned cells")
	}
}
