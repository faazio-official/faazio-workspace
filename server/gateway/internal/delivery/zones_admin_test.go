package delivery

import (
	"testing"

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
	center, err := h3.LatLngToCell(h3.NewLatLng(h3.NewLatLng(9.9252, 78.1198)), 7)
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

func TestCapacityByVehicleIsExact(t *testing.T) {
	cases := map[string]int{VehicleBicycle: 2, VehicleTwoWheeler: 3, VehicleFourWheeler: 4}
	for vehicle, want := range cases {
		got, ok := CapacityForVehicle(vehicle)
		if !ok || got != want {
			t.Fatalf("CapacityForVehicle(%s) = %d,%v want %d,true", vehicle, got, ok, want)
		}
	}
}
