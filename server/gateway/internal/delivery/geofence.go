package delivery

import (
	"context"
	"fmt"

	"github.com/faazio/server/gateway/internal/platform/cache"
)

// DefaultGeofenceMaxMeters is the arrival/completion radius applied when
// DELIVERY_GEOFENCE_MAX_METERS is unset. A non-positive configured limit disables the gate.
const DefaultGeofenceMaxMeters = 250

// GeofenceError is the domain refusal for a stop arrival or completion that the rider's own
// heartbeat does not place within reach of the stop coordinates.
type GeofenceError struct {
	StopID   string
	Distance float64
	Limit    float64
}

func (e *GeofenceError) Error() string {
	return fmt.Sprintf("you are %.0f m from the stop; move within %.0f m of it before marking it", e.Distance, e.Limit)
}

// WithGeofenceMaxMeters overrides the arrival/completion radius in meters. Zero or negative
// disables the check.
func (h *Handler) WithGeofenceMaxMeters(maxMeters float64) *Handler {
	h.geofenceMaxMeters = maxMeters
	return h
}

// geofenceViolation reports the refusal when the rider's last known position is further than limit
// from the stop, and nil otherwise. A stop without coordinates, a missing heartbeat, or a disabled
// limit cannot be judged and is allowed: the gate only rejects what the data proves.
func geofenceViolation(hb *Heartbeat, stop *Stop, limit float64) *GeofenceError {
	if hb == nil || stop == nil || limit <= 0 {
		return nil
	}
	if stop.Latitude == nil || stop.Longitude == nil {
		return nil
	}
	distance := haversineMeters(hb.Latitude, hb.Longitude, *stop.Latitude, *stop.Longitude)
	if distance <= limit {
		return nil
	}
	return &GeofenceError{StopID: stop.StopID, Distance: distance, Limit: limit}
}

// checkGeofence compares the rider's live heartbeat with the stop coordinates the gateway already
// holds for that rider's open stops. A missing heartbeat is not a refusal — a rider with no fix
// cannot be placed — but a failed read is returned so a broken lookup fails loudly instead of
// silently skipping the check. A stop outside the rider's open set is left to the repo to refuse.
func (h *Handler) checkGeofence(ctx context.Context, riderID, stopID string) error {
	if h.geofenceMaxMeters <= 0 || riderID == "" || stopID == "" {
		return nil
	}
	var hb Heartbeat
	if !h.cache.GetJSON(ctx, cache.DeliveryRiderLocation(riderID), &hb) {
		return nil
	}
	stops, err := h.repo.ActiveStopsByRider(ctx, []string{riderID})
	if err != nil {
		return err
	}
	for _, stop := range stops[riderID] {
		if stop.StopID == stopID {
			if violation := geofenceViolation(&hb, &stop, h.geofenceMaxMeters); violation != nil {
				return violation
			}
			return nil
		}
	}
	return nil
}
