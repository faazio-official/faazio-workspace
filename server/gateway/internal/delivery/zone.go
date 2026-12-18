package delivery

import (
	"context"
	"net/http"

	"github.com/faazio/server/gateway/internal/geo"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// zoneBoundary handles GET /delivery/me/zone-boundary. It returns the rider's assigned zone as
// real H3 resolution-7 cells (delivery.zone_h3_cells — the single boundary store, never the
// stale admins.district_master.h3_cells copy), the lifecycle status, the ordered polygon outer
// ring and the full multipolygon (h3.CellsToMultiPolygon, islands and holes included) the
// rider map draws, and whether the latest heartbeat sits in the zone or its 1-ring GridDisk
// hysteresis buffer. Only a LIVE / SOFT_LAUNCH zone is live: a DRAFT / PAUSED / ARCHIVED zone
// reports its status with no border and never a fabricated single-cell polygon. With no zone
// row at all, the cell containing the rider's latest heartbeat is the last-resort outline.
func (h *Handler) zoneBoundary(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	zoneCode, status, cells, err := h.repo.ZoneCells(r.Context(), rider.StateCode, rider.HubZone)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if status == "" {
		// Not a live zone: say what the rider's assigned zone actually is (DRAFT / PAUSED /
		// ARCHIVED) so the app never draws it as a live border.
		code, st, ok, err := h.repo.ZoneRowStatus(r.Context(), rider.StateCode, rider.HubZone)
		if err != nil {
			h.writeErr(w, err)
			return
		}
		if ok {
			zoneCode, status = code, st
		}
	}
	lat, lng, haveFix := h.latestRiderCoordinate(r.Context(), rider.RiderID)
	fallback := false
	// The heartbeat single-cell outline is only the last resort for a rider whose hub_zone
	// names no zone at all. A DRAFT / PAUSED / ARCHIVED zone has no live border, so it stays
	// empty instead of being fabricated from the heartbeat cell.
	if len(cells) == 0 && haveFix && (status == "" || status == "LIVE" || status == "SOFT_LAUNCH") {
		if cell := geo.GeoCell(lat, lng); cell != "" {
			cells = []string{cell}
			zoneCode = cell
			fallback = true
		}
	}
	loops := geo.ZoneBoundaryGeoJSON(cells)
	outer := [][2]float64{}
	if len(loops) > 0 {
		outer = loops[0]
	}
	polygon := make([]map[string]float64, 0, len(outer))
	for _, p := range outer {
		polygon = append(polygon, map[string]float64{"latitude": p[0], "longitude": p[1]})
	}
	multi := geo.ZoneBoundaryMultiPolygon(cells)
	multiPolygon := make([][][]map[string]float64, 0, len(multi))
	for _, poly := range multi {
		ringLoops := make([][]map[string]float64, 0, len(poly))
		for _, loop := range poly {
			points := make([]map[string]float64, 0, len(loop))
			for _, p := range loop {
				points = append(points, map[string]float64{"latitude": p[0], "longitude": p[1]})
			}
			ringLoops = append(ringLoops, points)
		}
		multiPolygon = append(multiPolygon, ringLoops)
	}
	inZone, inBuffer := false, false
	if haveFix {
		inZone, inBuffer = geo.IsInZoneWithBuffer(lat, lng, cells)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"zoneCode":     zoneCode,
		"status":       status,
		"h3Cells":      cells,
		"polygon":      polygon,
		"multiPolygon": multiPolygon,
		"inZone":       inZone,
		"inBuffer":     inBuffer,
		"fallback":     fallback,
	})
}

// latestRiderCoordinate reads the rider's live coordinate: the Valkey heartbeat first (the
// dispatch source of truth) and the low-frequency Postgres mirror when the key expired.
func (h *Handler) latestRiderCoordinate(ctx context.Context, riderID string) (lat, lng float64, ok bool) {
	var hb Heartbeat
	if h.cache.GetJSON(ctx, cache.DeliveryRiderLocation(riderID), &hb) {
		return hb.Latitude, hb.Longitude, true
	}
	lat, lng, _, ok = h.repo.HeartbeatLocation(ctx, riderID)
	return lat, lng, ok
}
