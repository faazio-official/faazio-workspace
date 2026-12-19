package main

import (
	"encoding/json"
	"testing"
)

func TestSlugify(t *testing.T) {
	cases := map[string]string{
		"Lalgudi":         "LALGUDI",
		"Thillai Nagar":   "THILLAI-NAGAR",
		"  Mahe  ":        "MAHE",
		"Sri Permathurai": "SRI-PERMATHURAI",
	}
	for in, want := range cases {
		if got := slugify(in); got != want {
			t.Fatalf("slugify(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestMatchDistrictAliases(t *testing.T) {
	districts := []districtRow{
		{Code: "TTC", Name: "Tiruchirappalli", StateCode: "TN"},
		{Code: "TTT", Name: "Thoothukudi", StateCode: "TN"},
		{Code: "TKK", Name: "Kanyakumari", StateCode: "TN"},
		{Code: "TNG", Name: "Nilgiris", StateCode: "TN"},
		{Code: "TLV", Name: "Tiruvallur", StateCode: "TN"},
		{Code: "TVR", Name: "Tiruvarur", StateCode: "TN"},
		{Code: "PY0", Name: "Puducherry", StateCode: "PY"},
		{Code: "PY2", Name: "Mahé", StateCode: "PY"},
	}
	cases := []struct {
		state, name, want string
	}{
		{"TAMIL NADU", "Tiruchirappalli", "TTC"},
		{"TAMIL NADU", "Tuticorin", "TTT"},
		{"TAMIL NADU", "Kanniyakumari", "TKK"},
		{"TAMIL NADU", "The Nilgiris", "TNG"},
		{"TAMIL NADU", "Thiruvallur", "TLV"},
		{"TAMIL NADU", "Thiruvarur", "TVR"},
		{"PUDUCHERRY", "Pondicherry", "PY0"},
		{"PUDUCHERRY", "Mahe", "PY2"},
	}
	for _, tc := range cases {
		got, ok := matchDistrict(districts, tc.state, tc.name)
		if !ok || got.Code != tc.want {
			t.Fatalf("matchDistrict(%q, %q) = %+v ok=%v, want %s", tc.state, tc.name, got, ok, tc.want)
		}
	}
}

func lalgudiFeature(name string, geometry geojsonGeom) geoFeature {
	return geoFeature{
		Properties: map[string]any{
			"stname":  "TAMIL NADU",
			"dtname":  "Tiruchirappalli",
			"sdtname": name,
		},
		Geometry: geometry,
	}
}

func squareGeometry(t *testing.T) geojsonGeom {
	t.Helper()
	// ~2 km square around Lalgudi (GeoJSON stores [lng, lat]).
	coords := [][][2]float64{
		{
			{78.82, 10.86}, {78.84, 10.86}, {78.84, 10.88},
			{78.82, 10.88}, {78.82, 10.86},
		},
	}
	raw, err := json.Marshal(coords)
	if err != nil {
		t.Fatal(err)
	}
	return geojsonGeom{Type: "Polygon", Coordinates: raw}
}

func TestBuildPlansLalgudiZoneCode(t *testing.T) {
	districts := []districtRow{{Code: "TTC", Name: "Tiruchirappalli", StateCode: "TN", Active: true}}
	res := buildPlans([]geoFeature{lalgudiFeature("Lalgudi", squareGeometry(t))}, districts)
	if len(res.Errors) != 0 {
		t.Fatalf("unexpected errors: %v", res.Errors)
	}
	if len(res.Plans) != 1 {
		t.Fatalf("plans = %d, want 1", len(res.Plans))
	}
	p := res.Plans[0]
	if p.ZoneCode != "TN-TRY-LALGUDI" || p.ZoneID != "zn_tn_try_lalgudi" {
		t.Fatalf("zone = %s / %s, want TN-TRY-LALGUDI / zn_tn_try_lalgudi", p.ZoneCode, p.ZoneID)
	}
	if p.ZoneName != "Lalgudi" || len(p.Cells) == 0 {
		t.Fatalf("zone name/cells = %q / %d, want Lalgudi with cells", p.ZoneName, len(p.Cells))
	}
	if res.OverlapCells != 0 {
		t.Fatalf("unexpected overlap cells: %d", res.OverlapCells)
	}
}

func TestBuildPlansReportsOverlap(t *testing.T) {
	districts := []districtRow{{Code: "TTC", Name: "Tiruchirappalli", StateCode: "TN", Active: true}}
	geom := squareGeometry(t)
	res := buildPlans([]geoFeature{
		lalgudiFeature("Lalgudi", geom),
		lalgudiFeature("Srirangam", geom),
	}, districts)
	if len(res.Errors) != 0 {
		t.Fatalf("unexpected errors: %v", res.Errors)
	}
	if len(res.Plans) != 2 {
		t.Fatalf("plans = %d, want 2", len(res.Plans))
	}
	if res.OverlapCells == 0 {
		t.Fatal("expected overlapping cells for identical polygons")
	}
}
