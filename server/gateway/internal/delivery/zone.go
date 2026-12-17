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
// stale admins.district_master.h3_cells copy) plus the ordered polygon outer ring
// (h3.CellsToMultiPolygon) the rider map draws, and whether the latest heartbeat sits in
// the zone or its 1-ring GridDisk hysteresis buffer. With no stored cells, the cell containing
// the rider's latest heartbeat is the zone, so the polygon is always a real H3 cell outline
// (never a fabricated polygon and never an error the rider map cannot draw).
func (h *Handler) zoneBoundary(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	zoneCode, cells, err := h.repo.ZoneCells(r.Context(), rider.StateCode, rider.HubZone)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	lat, lng, haveFix := h.latestRiderCoordinate(r.Context(), rider.RiderID)
	fallback := false
	if len(cells) == 0 && haveFix {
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
	inZone, inBuffer := false, false
	if haveFix {
		inZone, inBuffer = geo.IsInZoneWithBuffer(lat, lng, cells)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"zoneCode":  zoneCode,
		"h3Cells":   cells,
		"polygon":   polygon,
		"inZone":    inZone,
		"inBuffer":  inBuffer,
		"fallback":  fallback,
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
