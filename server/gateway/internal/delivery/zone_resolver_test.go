package delivery

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/geo"
)

// karaikalZone and karaikalNorthZone are two real zones of ONE district (PY1 = Karaikal): the
// District -> many Zones shape delivery.zones (0245) exists for.
func karaikalZones() zoneIndex {
	return zoneIndex{
		{
			ZoneCode: "PY1", ZoneName: "Karaikal", DistrictCode: "PY1", DistrictName: "Karaikal",
			StateCode: "PY", StateName: "Puducherry (UT)",
			H3Cells:   []string{geo.GeoCell(10.9254, 79.8380)},
		},
		{
			ZoneCode: "PY1-N", ZoneName: "Karaikal North", DistrictCode: "PY1",
			DistrictName: "Karaikal", StateCode: "PY", StateName: "Puducherry (UT)",
			H3Cells:   []string{geo.GeoCell(10.9550, 79.8400)},
		},
		{
			ZoneCode: "TTC", ZoneName: "Tiruchirappalli", DistrictCode: "TTC",
			DistrictName: "Tiruchirappalli", StateCode: "TN", StateName: "Tamil Nadu",
			H3Cells:   []string{geo.GeoCell(10.7905, 78.7047)},
		},
	}
}

// TestZoneExactMatchPicksTheRightZoneInAMultiZoneDistrict pins that an exact H3
// resolution-7 cell match returns the right state / district / zone codes when a district
// carries several zones.
func TestZoneExactMatchPicksTheRightZoneInAMultiZoneDistrict(t *testing.T) {
	zones := karaikalZones()
	south := geo.GeoCell(10.9254, 79.8380)
	north := geo.GeoCell(10.9550, 79.8400)
	if south == north {
		t.Fatalf("the two Karaikal zones collapsed into one cell %q", south)
	}

	for _, c := range []struct {
		lat, lng                       float64
		state, district, zone, zoneNm string
	}{
		{10.9254, 79.8380, "PY", "PY1", "PY1", "Karaikal"},
		{10.9550, 79.8400, "PY", "PY1", "PY1-N", "Karaikal North"},
		{10.7905, 78.7047, "TN", "TTC", "TTC", "Tiruchirappalli"},
	} {
		zone, ok := zones.exactZone(geo.GeoCell(c.lat, c.lng))
		if !ok {
			t.Fatalf("fix %v,%v matched no zone", c.lat, c.lng)
		}
		match := zoneMatch(zone)
		if !match.Matched {
			t.Fatalf("fix %v,%v must report matched=true", c.lat, c.lng)
		}
		if match.StateCode != c.state || match.DistrictCode != c.district ||
			match.ZoneCode != c.zone || match.ZoneName != c.zoneNm {
			t.Fatalf("fix %v,%v resolved %+v, want %s/%s/%s", c.lat, c.lng,
				match, c.state, c.district, c.zone)
		}
		if match.City != zone.DistrictName {
			t.Fatalf("city = %q, want the district name %q", match.City, zone.DistrictName)
		}
		// The polygon is a real outer ring of the zone's stored H3 cells, never invented.
		if len(match.Polygon) < 3 {
			t.Fatalf("fix %v,%v polygon has %d vertices", c.lat, c.lng, len(match.Polygon))
		}
		if _, ok := match.Polygon[0]["latitude"]; !ok {
			t.Fatalf("polygon point shape = %v, want latitude/longitude", match.Polygon[0])
		}
	}

	// An empty cell or a cell outside every zone never matches.
	if _, ok := zones.exactZone(""); ok {
		t.Fatal("an empty cell must not match")
	}
	if _, ok := zones.exactZone(geo.GeoCell(13.0827, 80.2707)); ok {
		t.Fatal("a Chennai cell must not match a Karaikal or Trichy zone")
	}
}

// TestZoneOutsidePolygonAnswersWithNearestZones pins the outside-polygon path: matched=false
// plus the real DB zones closest to the fix, so the rider taps a real zone instead of typing.
func TestZoneOutsidePolygonAnswersWithNearestZones(t *testing.T) {
	zones := karaikalZones()
	// ~9 km east of Karaikal: just outside the zone polygon (different H3 cell).
	lat, lng := 10.9254, 79.8380+0.08
	cell := geo.GeoCell(lat, lng)
	if cell == geo.GeoCell(10.9254, 79.8380) {
		t.Fatalf("the outside fix resolved to the same cell %q", cell)
	}
	if _, ok := zones.exactZone(cell); ok {
		t.Fatal("an outside cell must not match exactly")
	}

	nearest := zones.nearestZones(lat, lng, ZoneNearestLimit)
	if len(nearest) != len(zones) {
		t.Fatalf("nearest zones = %d, want all %d real zones", len(nearest), len(zones))
	}
	known := map[string]bool{}
	for _, z := range zones {
		known[z.ZoneCode] = true
	}
	for i, n := range nearest {
		if !known[n.ZoneCode] {
			t.Fatalf("nearest zone %q is not a real DB zone", n.ZoneCode)
		}
		if n.DistanceKm <= 0 {
			t.Fatalf("zone %q distance = %v km, want a measured distance", n.ZoneCode, n.DistanceKm)
		}
		if i > 0 && nearest[i-1].DistanceKm > n.DistanceKm {
			t.Fatalf("nearest zones are not sorted: %+v", nearest)
		}
	}
	// Karaikal is the closest real zone to a fix 9 km east of Karaikal.
	if nearest[0].ZoneCode != "PY1" && nearest[0].ZoneCode != "PY1-N" {
		t.Fatalf("closest zone = %q, want a Karaikal zone", nearest[0].ZoneCode)
	}
	if nearest[0].DistanceKm > 12 {
		t.Fatalf("closest zone is %v km away, want a Karaikal zone", nearest[0].DistanceKm)
	}

	// The fallback response carries matched=false and no top-level zoneCode, so the client can
	// never mistake a nearest-zone option for a resolved zone.
	raw, err := json.Marshal(ZoneResolution{NearestZones: nearest})
	if err != nil {
		t.Fatalf("marshal fallback: %v", err)
	}
	var wire map[string]any
	if err := json.Unmarshal(raw, &wire); err != nil {
		t.Fatalf("decode fallback: %v", err)
	}
	if wire["matched"] != false {
		t.Fatalf("fallback must report matched=false: %s", raw)
	}
	if _, resolved := wire["zoneCode"]; resolved {
		t.Fatalf("fallback must not carry a resolved zoneCode: %s", raw)
	}
	if _, resolved := wire["stateCode"]; resolved {
		t.Fatalf("fallback must not carry a resolved stateCode: %s", raw)
	}
	if !strings.Contains(string(raw), `"nearestZones"`) {
		t.Fatalf("fallback must carry nearestZones: %s", raw)
	}
}

// TestZoneNearestZonesBoundsAndFallbacks pins the limit, the district-centroid fallback for a
// zone with no stored cells yet, and that a zone with neither is skipped rather than guessed.
func TestZoneNearestZonesBoundsAndFallbacks(t *testing.T) {
	lat, lng := 10.9254, 79.8380
	// More real zones than the fallback offers: only ZoneNearestLimit come back.
	many := make(zoneIndex, 0, 8)
	for i := 0; i < ZoneNearestLimit+3; i++ {
		many = append(many, Zone{ZoneCode: zoneCodeFor(i), ZoneName: "Zone", DistrictCode: zoneCodeFor(i),
			StateCode: "TN", H3Cells: []string{geo.GeoCell(10.9+float64(i)*0.05, 79.8)}})
	}
	if got := many.nearestZones(lat, lng, ZoneNearestLimit); len(got) != ZoneNearestLimit {
		t.Fatalf("nearest zones = %d, want %d", len(got), ZoneNearestLimit)
	}

	// A zone with no cells yet falls back to its parent district centroid.
	centroidLat, centroidLng := lat, lng
	noCells := zoneIndex{{ZoneCode: "PY1", ZoneName: "Karaikal", DistrictCode: "PY1",
		StateCode: "PY", Latitude: &centroidLat, Longitude: &centroidLng}}
	got := noCells.nearestZones(lat+0.02, lng, ZoneNearestLimit)
	if len(got) != 1 || got[0].DistanceKm > 5 {
		t.Fatalf("district centroid fallback = %+v, want one zone ~2 km away", got)
	}

	// A zone with no cells and no centroid is skipped, never given a guessed distance.
	none := zoneIndex{{ZoneCode: "PY1", ZoneName: "Karaikal", DistrictCode: "PY1", StateCode: "PY"}}
	if got := none.nearestZones(lat, lng, ZoneNearestLimit); len(got) != 0 {
		t.Fatalf("a zone with no geography produced %+v", got)
	}
}

// zoneCodeFor builds a plausible zone code for the bounds test.
func zoneCodeFor(i int) string {
	return "Z" + string(rune('A'+i))
}
