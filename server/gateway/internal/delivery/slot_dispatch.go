package delivery

import (
	"context"
	"sort"
	"time"
)

// BookedSlotRiderZones returns rider_id -> zone_id for riders holding a BOOKED hourly slot at now
// (IST calendar day and hour). Used only as a soft dispatch preference.
func (r *Repo) BookedSlotRiderZones(ctx context.Context, now time.Time) (map[string]string, error) {
	out := map[string]string{}
	if err := r.ready(); err != nil {
		return out, err
	}
	ist := istNow(now)
	rows, err := r.pool.Query(ctx, `
		select rider_id, zone_id from delivery.rider_slot_bookings
		 where status = 'BOOKED' and slot_date = $1::date and slot_hour = $2`,
		ist.Format("2006-01-02"), ist.Hour())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var riderID, zoneID string
		if err := rows.Scan(&riderID, &zoneID); err != nil {
			return nil, err
		}
		out[riderID] = zoneID
	}
	return out, rows.Err()
}

// orderByBookedSlot moves candidates holding a current booked slot in their own zone ahead of the
// rest, preserving the existing order inside each group (stable). Pure for unit tests.
func orderByBookedSlot(candidates []RiderLocation, booked map[string]string) []RiderLocation {
	if len(candidates) < 2 || len(booked) == 0 {
		return candidates
	}
	out := make([]RiderLocation, len(candidates))
	copy(out, candidates)
	sort.SliceStable(out, func(i, j int) bool {
		bi := isBookedForZone(booked, out[i].Rider.RiderID, out[i].Rider.HubZone)
		bj := isBookedForZone(booked, out[j].Rider.RiderID, out[j].Rider.HubZone)
		return bi && !bj
	})
	return out
}

func isBookedForZone(booked map[string]string, riderID, hubZone string) bool {
	z, ok := booked[riderID]
	return ok && z != "" && z == hubZone
}

func (h *Handler) preferBookedSlotRiders(ctx context.Context, candidates []RiderLocation, now time.Time) ([]RiderLocation, error) {
	booked, err := h.repo.BookedSlotRiderZones(ctx, now)
	if err != nil {
		return nil, err
	}
	return orderByBookedSlot(candidates, booked), nil
}
