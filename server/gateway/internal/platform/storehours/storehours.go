// Package storehours owns the seller active-hours rule (migration 0155) so the two contexts that
// enforce it agree: directory renders it as a card flag, checkout refuses an instant order outside
// it. Shared platform code keeps checkout out of a sibling context.
package storehours

import (
	"strconv"
	"time"
)

// OpenNow reports whether a store is inside its active hours. open/close are local IST clocks
// (HH:MM); a close earlier than open means an overnight window (20:00–02:00). A malformed or
// missing window is treated as open so a data gap never blackholes an order.
func OpenNow(open, close string, now time.Time) bool {
	openM, okOpen := clockMinutes(open)
	closeM, okClose := clockMinutes(close)
	if !okOpen || !okClose || openM == closeM {
		return true
	}
	ist, err := time.LoadLocation("Asia/Kolkata")
	if err != nil {
		ist = time.FixedZone("IST", 5*3600+1800)
	}
	local := now.In(ist)
	nowM := local.Hour()*60 + local.Minute()
	if openM < closeM {
		return nowM >= openM && nowM < closeM
	}
	return nowM >= openM || nowM < closeM
}

func clockMinutes(clock string) (int, bool) {
	if len(clock) != 5 || clock[2] != ':' {
		return 0, false
	}
	h, errH := strconv.Atoi(clock[:2])
	m, errM := strconv.Atoi(clock[3:])
	if errH != nil || errM != nil || h < 0 || h > 23 || m < 0 || m > 59 {
		return 0, false
	}
	return h*60 + m, true
}
