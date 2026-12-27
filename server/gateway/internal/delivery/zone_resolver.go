package delivery

import (
	"context"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"

	"github.com/faazio/server/gateway/internal/geo"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// Zone is one delivery.zones row joined with its district (admins.district_master) and state
// (admins.states) names: the District -> many Zones lookup a live GPS fix resolves against.
// H3Cells are the real resolution-7 cells covering the zone; Latitude/Longitude are the parent
// district centroid (0133), used only as a coarse pre-filter and a last-resort distance.
// Status is the lifecycle status (DRAFT / SOFT_LAUNCH / LIVE / PAUSED / ARCHIVED); only LIVE
// and SOFT_LAUNCH zones are ever returned by the resolver.
type Zone struct {
	ZoneCode     string
	ZoneName     string
	DistrictCode string
	DistrictName string
	StateCode    string
	StateName    string
	H3Cells      []string
	Latitude     *float64
	Longitude    *float64
	Status       string
}

// NearestZone is one tap-to-pick fallback entry: a real DB zone close to the fix. Never free
// text and never a synthesized zone. Polygon is the same ordered outer ring a matched zone
// carries (0245 H3 boundary), so the rider's map draws the nearest boundaries before they pick.
type NearestZone struct {
	ZoneCode     string              `json:"zoneCode"`
	ZoneName     string              `json:"zoneName"`
	DistrictCode string              `json:"districtCode"`
	StateCode    string              `json:"stateCode"`
	DistanceKm   float64             `json:"distanceKm"`
	Polygon      []map[string]float64 `json:"polygon,omitempty"`
}

// ZoneResolution is the GET /delivery/geo/resolve-zone response. Matched is true for an exact H3
// resolution-7 cell match inside a zone polygon; otherwise NearestZones lists the closest active
// DB zones for the rider to pick from.
type ZoneResolution struct {
	Matched      bool               `json:"matched"`
	StateCode    string             `json:"stateCode,omitempty"`
	StateName    string             `json:"stateName,omitempty"`
	DistrictCode string             `json:"districtCode,omitempty"`
	ZoneCode     string             `json:"zoneCode,omitempty"`
	ZoneName     string             `json:"zoneName,omitempty"`
	City         string             `json:"city,omitempty"`
	Status       string             `json:"status,omitempty"`
	Polygon      []map[string]float64 `json:"polygon,omitempty"`
	NearestZones []NearestZone      `json:"nearestZones,omitempty"`
}

const (
	// ZoneNearestLimit is how many real zones the outside-polygon fallback offers the rider.
	ZoneNearestLimit = 5
	// zoneCandidateLimit caps the active zones the SQL pre-filter hands to the resolver. The
	// pre-filter orders by district centroid distance; Go then re-ranks by H3 cell centres.
	zoneCandidateLimit = 40
)

// zoneIndex is the pure, database-free half of the resolver: exact H3 cell membership and the
// nearest real zones by H3 cell centre distance (great-circle over the cell centres — ₹0, no
// geocoding API and no invented zone).
type zoneIndex []Zone

// exactZone returns the zone whose stored H3 resolution-7 cells contain cell.
func (z zoneIndex) exactZone(cell string) (Zone, bool) {
	cell = strings.TrimSpace(cell)
	if cell == "" {
		return Zone{}, false
	}
	for _, zone := range z {
		for _, stored := range zone.H3Cells {
			if strings.TrimSpace(stored) == cell {
				return zone, true
			}
		}
	}
	return Zone{}, false
}

// nearestZones ranks the real zones by the closest of their H3 cell centres and returns the
// first limit. A zone with no stored cells yet falls back to its district centroid; a zone with
// neither is skipped rather than given a guessed distance.
func (z zoneIndex) nearestZones(lat, lng float64, limit int) []NearestZone {
	out := make([]NearestZone, 0, len(z))
	for _, zone := range z {
		km, ok := zoneDistanceKm(zone, lat, lng)
		if !ok {
			continue
		}
		out = append(out, NearestZone{
			ZoneCode:     zone.ZoneCode,
			ZoneName:     zone.ZoneName,
			DistrictCode: zone.DistrictCode,
			StateCode:    zone.StateCode,
			DistanceKm:   math.Round(km*100) / 100,
			Polygon:      zoneOuterRing(zone),
		})
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].DistanceKm != out[j].DistanceKm {
			return out[i].DistanceKm < out[j].DistanceKm
		}
		return out[i].ZoneCode < out[j].ZoneCode
	})
	if limit > 0 && len(out) > limit {
		out = out[:limit]
	}
	return out
}

// zoneDistanceKm is the great-circle distance from the fix to the zone's nearest H3 cell
// centre, falling back to the parent district centroid when the zone has no cells stored yet.
func zoneDistanceKm(zone Zone, lat, lng float64) (float64, bool) {
	best := math.MaxFloat64
	found := false
	for _, id := range zone.H3Cells {
		cLat, cLng, ok := geo.GeoCellCenter(id)
		if !ok {
			continue
		}
		if km := geo.DistanceKm(lat, lng, cLat, cLng); km < best {
			best, found = km, true
		}
	}
	if found {
		return best, true
	}
	if zone.Latitude != nil && zone.Longitude != nil {
		return geo.DistanceKm(lat, lng, *zone.Latitude, *zone.Longitude), true
	}
	return 0, false
}

// zoneMatch projects one exact zone into the wire shape: the zone's state/district codes, the
// district name as the city, and the ordered outer ring of its real H3 polygon (the same
// polygon shape /delivery/me/zone-boundary returns).
func zoneMatch(zone Zone) ZoneResolution {
	return ZoneResolution{
		Matched:      true,
		StateCode:    zone.StateCode,
		StateName:    zone.StateName,
		DistrictCode: zone.DistrictCode,
		ZoneCode:     zone.ZoneCode,
		ZoneName:     zone.ZoneName,
		City:         zone.DistrictName,
		Status:       zone.Status,
		Polygon:      zoneOuterRing(zone),
	}
}

// zoneOuterRing is the zone's largest H3 loop as latitude/longitude points, never an invented
// shape: a zone with no stored cells answers an empty ring rather than a fabricated polygon.
func zoneOuterRing(zone Zone) []map[string]float64 {
	polygon := []map[string]float64{}
	if loops := geo.ZoneBoundaryGeoJSON(zone.H3Cells); len(loops) > 0 {
		for _, p := range loops[0] {
			polygon = append(polygon, map[string]float64{"latitude": p[0], "longitude": p[1]})
		}
	}
	return polygon
}

// resolveZone handles GET /delivery/geo/resolve-zone?lat=&lng=. A live GPS fix becomes an exact
// H3 resolution-7 zone match in delivery.zones (GIN-indexed, ₹0). A fix just outside every
// polygon answers matched=false plus the nearest real DB zones the rider taps from — never free
// text and never a geocoding API call.
func (h *Handler) resolveZone(w http.ResponseWriter, r *http.Request) {
	lat, latErr := strconv.ParseFloat(strings.TrimSpace(r.URL.Query().Get("lat")), 64)
	lng, lngErr := strconv.ParseFloat(strings.TrimSpace(r.URL.Query().Get("lng")), 64)
	if latErr != nil || lngErr != nil || math.IsNaN(lat) || math.IsNaN(lng) ||
		lat < -90 || lat > 90 || lng < -180 || lng > 180 {
		httpx.Fail(w, http.StatusBadRequest, "invalid_coordinates",
			"latitude and longitude are required")
		return
	}
	res, err := h.resolveZoneAt(r.Context(), lat, lng)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, res)
}

// resolveZoneAt runs the two-step lookup: the exact GIN cell match first, then the nearest
// active zones when the fix is outside every polygon.
func (h *Handler) resolveZoneAt(ctx context.Context, lat, lng float64) (ZoneResolution, error) {
	c7, c8 := geo.GeoCellPair(lat, lng)
	if c7 == "" && c8 == "" {
		return ZoneResolution{NearestZones: []NearestZone{}}, nil
	}
	// Hot path cache (0258): a live GPS fix resolves from Valkey in one GET instead of
	// hitting delivery.zone_h3_cells and the H3 polygon builder on every ping. Any zone edit,
	// status change or boundary publish purges the subtree, so the next fix sees the change.
	cells := []string{c7, c8}
	if h.cache != nil {
		for _, cell := range cells {
			if cell == "" {
				continue
			}
			var cached ZoneResolution
			if h.cache.GetJSON(ctx, cache.DeliveryZoneLookup(cell), &cached) && cached.Matched {
				return cached, nil
			}
		}
	}
	// Zones are tiled at resolution 7 or 8; the coordinate's res-7 cell is tried first and the
	// res-8 cell next so either zone tiling resolves exactly.
	for _, cell := range cells {
		if cell == "" {
			continue
		}
		zone, ok, err := h.repo.ZoneByCell(ctx, cell)
		if err != nil {
			return ZoneResolution{}, err
		}
		if !ok {
			continue
		}
		res := zoneMatch(zone)
		if h.cache != nil {
			h.cache.SetJSON(ctx, cache.DeliveryZoneLookup(cell), res, cache.TTLDeliveryZone)
		}
		// A fix inside a PAUSED zone is still waiting demand: record the ping without
		// blocking the response so operators see which towns to open next.
		if res.Status == "PAUSED" {
			h.recordUnservedDemand(ctx, lat, lng, zone.ZoneCode)
		}
		return res, nil
	}
	// Missed demand (0258): a fix outside every zone polygon records a lightweight async
	// demand ping before the nearest-zones fallback answers the rider.
	h.recordUnservedDemand(ctx, lat, lng, "")
	candidates, err := h.repo.NearestZoneCandidates(ctx, lat, lng, zoneCandidateLimit)
	if err != nil {
		return ZoneResolution{}, err
	}
	return ZoneResolution{
		NearestZones: zoneIndex(candidates).nearestZones(lat, lng, ZoneNearestLimit),
	}, nil
}
