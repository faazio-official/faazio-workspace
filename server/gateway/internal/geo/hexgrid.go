// Package geo resolves server-trusted delivery zones with Uber H3 (github.com/uber/h3-go/v4).
//
// A zone is a deterministic H3 resolution-7 cell (~1.4 km edge, ~5.16 km²) computed by the
// pure-Go h3-go binding. The app never computes its own zone — checkout, the delivery-fee quote
// and the rider map resolve it server-side from the customer / rider fix.
//
// ZoneBoundaryGeoJSON turns a zone's stored H3 cell ids into the ordered polygon rings the
// rider map draws (h3.CellsToMultiPolygon), and IsInZoneWithBuffer adds a 1-ring GridDisk
// hysteresis buffer around the exact resolution-7 membership test.
package geo

import (
	"math"
	"strings"

	"github.com/uber/h3-go/v4"
)

// ZoneResolution is the H3 resolution shared by delivery zones, rider zone cells and the
// weather/festival zone lookup (resolution 7: ~1.4 km edge, ~5.16 km²).
const ZoneResolution = 7

// RoadWindingFactor is the conservative urban winding factor for Tamil Nadu: a straight-line
// distance under-estimates the road distance, so the H3 fallback (and the free Stage-1 preview
// quote) multiplies the great-circle distance by this factor.
const RoadWindingFactor = 1.32

// GeoCell returns the H3 resolution-7 zone id for a coordinate. An out-of-range coordinate
// yields "" rather than a fabricated cell.
func GeoCell(lat, lng float64) string {
	if math.IsNaN(lat) || math.IsNaN(lng) || math.IsInf(lat, 0) || math.IsInf(lng, 0) ||
		lat < -90 || lat > 90 || lng < -180 || lng > 180 {
		return ""
	}
	cell, err := h3.LatLngToCell(h3.NewLatLng(lat, lng), ZoneResolution)
	if err != nil {
		return ""
	}
	return cell.String()
}

// GeoCellCenter returns the centre coordinate of an H3 cell id. An unparseable or invalid id
// yields ok=false (never a guessed coordinate).
func GeoCellCenter(cellID string) (lat, lng float64, ok bool) {
	var cell h3.Cell
	if err := cell.UnmarshalText([]byte(strings.TrimSpace(cellID))); err != nil {
		return 0, 0, false
	}
	center, err := h3.CellToLatLng(cell)
	if err != nil {
		return 0, 0, false
	}
	return center.Lat, center.Lng, true
}

// DistanceKm is the great-circle distance between two coordinates (km).
func DistanceKm(lat1, lng1, lat2, lng2 float64) float64 {
	const earthRadius = 6371.0088
	rad := math.Pi / 180
	dLat := (lat2 - lat1) * rad
	dLng := (lng2 - lng1) * rad
	a := math.Sin(dLat/2)*math.Sin(dLat/2) +
		math.Cos(lat1*rad)*math.Cos(lat2*rad)*math.Sin(dLng/2)*math.Sin(dLng/2)
	return 2 * earthRadius * math.Atan2(math.Sqrt(a), math.Sqrt(1-a))
}

// RoadEstimateKm is the conservative road-distance estimate used for Stage-1 browsing and the
// H3 fallback: the great-circle distance scaled by the urban winding factor.
func RoadEstimateKm(lat1, lng1, lat2, lng2 float64) float64 {
	return DistanceKm(lat1, lng1, lat2, lng2) * RoadWindingFactor
}

// parseZoneCells keeps only the valid H3 cell ids from a stored zone cell list.
func parseZoneCells(cellIDs []string) []h3.Cell {
	out := make([]h3.Cell, 0, len(cellIDs))
	for _, raw := range cellIDs {
		var cell h3.Cell
		if err := cell.UnmarshalText([]byte(strings.TrimSpace(raw))); err != nil {
			continue
		}
		out = append(out, cell)
	}
	return out
}

// ZoneBoundaryGeoJSON converts a zone's H3 cell ids into ordered polygon rings:
// [polygon][loop][latitude, longitude]. Each polygon's outer ring comes first, followed by any
// holes, and H3 orders polygons by decreasing outer loop area. An empty or fully invalid cell
// list returns nil — never a fabricated polygon.
func ZoneBoundaryGeoJSON(h3Cells []string) [][][2]float64 {
	cells := parseZoneCells(h3Cells)
	if len(cells) == 0 {
		return nil
	}
	polys, err := h3.CellsToMultiPolygon(cells)
	if err != nil || len(polys) == 0 {
		return nil
	}
	out := make([][][2]float64, 0, len(polys))
	for _, poly := range polys {
		loops := make([][2]float64, 0, 1+len(poly.Holes))
		outer := make([][2]float64, 0, len(poly.GeoLoop))
		for _, p := range poly.GeoLoop {
			outer = append(outer, [2]float64{p.Lat, p.Lng})
		}
		loops = append(loops, outer)
		for _, hole := range poly.Holes {
			ring := make([][2]float64, 0, len(hole))
			for _, p := range hole {
				ring = append(ring, [2]float64{p.Lat, p.Lng})
			}
			loops = append(loops, ring)
		}
		out = append(out, loops)
	}
	return out
}

// IsInZoneWithBuffer checks exact H3 resolution-7 membership in the assigned zone cells and,
// when the fix is outside it, whether the rider's cell is within the 1-ring GridDisk hysteresis
// buffer (so a fix at the border does not flicker between inside and outside). inZone is exact
// membership; inBuffer is true only for a 1-ring neighbour outside the exact set.
func IsInZoneWithBuffer(lat, lng float64, assignedCells []string) (inZone bool, inBuffer bool) {
	assigned := parseZoneCells(assignedCells)
	if len(assigned) == 0 {
		return false, false
	}
	cellID := GeoCell(lat, lng)
	if cellID == "" {
		return false, false
	}
	cell := h3.Cell(h3.IndexFromString(cellID))
	if !cell.IsValid() {
		return false, false
	}
	for _, a := range assigned {
		if a == cell {
			return true, false
		}
	}
	ring, err := h3.GridDisk(cell, 1)
	if err != nil {
		return false, false
	}
	for _, neighbour := range ring {
		for _, a := range assigned {
			if a == neighbour {
				return false, true
			}
		}
	}
	return false, false
}
