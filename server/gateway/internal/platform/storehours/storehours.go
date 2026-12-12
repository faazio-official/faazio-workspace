// Package storehours owns the seller active-hours rule (migration 0155) and the per-item selling
// windows layered on it (migration 0195) so every context that enforces them agrees: directory
// renders the flags, the cart refuses the line and checkout refuses the order.
package storehours

import (
	"errors"
	"strconv"
	"strings"
	"time"
)

// TimeSlot is one IST selling window of an item. Both clocks are HH:MM; an end earlier than the
// start is an overnight window (22:00–02:00).
type TimeSlot struct {
	Start string `json:"start" bson:"start"`
	End   string `json:"end" bson:"end"`
}

// NormalizeSlots validates a seller's IST selling windows (migration 0195): at most 8, HH:MM clocks,
// distinct start and end per slot, no duplicate slot. A nil input means "leave the stored windows
// alone" on an edit; an empty (non-nil) slice clears them back to the store window.
func NormalizeSlots(in *[]TimeSlot) (*[]TimeSlot, error) {
	if in == nil {
		return nil, nil
	}
	slots := *in
	if len(slots) > 8 {
		return nil, errors.New("at most 8 time slots")
	}
	seen := make(map[string]bool, len(slots))
	out := make([]TimeSlot, 0, len(slots))
	for _, s := range slots {
		start := strings.TrimSpace(s.Start)
		end := strings.TrimSpace(s.End)
		if !validClock(start) || !validClock(end) {
			return nil, errors.New("slot times must be HH:MM (24-hour)")
		}
		if start == end {
			return nil, errors.New("slot start and end must differ")
		}
		key := start + "-" + end
		if seen[key] {
			return nil, errors.New("duplicate time slot")
		}
		seen[key] = true
		out = append(out, TimeSlot{Start: start, End: end})
	}
	return &out, nil
}

func validClock(clock string) bool {
	if len(clock) != 5 || clock[2] != ':' {
		return false
	}
	h, errH := strconv.Atoi(clock[:2])
	m, errM := strconv.Atoi(clock[3:])
	return errH == nil && errM == nil && h >= 0 && h <= 23 && m >= 0 && m <= 59
}

// OpenNow reports whether a store is inside its active hours. open/close are IST clocks (HH:MM);
// a close earlier than open means an overnight window (20:00–02:00). A malformed or missing window
// is treated as open so a data gap never blackholes an order.
func OpenNow(open, close string, now time.Time) bool {
	openM, okOpen := clockMinutes(open)
	closeM, okClose := clockMinutes(close)
	if !okOpen || !okClose || openM == closeM {
		return true
	}
	return windowContains(openM, closeM, minuteOfDay(now))
}

// IsOpen reports whether a shop is taking orders at now. The seller's manual switch (0199) outranks
// everything: a paused shop is closed even inside its hours. A running rush window keeps it orderable
// outside those hours. This is the ONE rule directory cards, the cart and checkout share, so a pause
// can never be honoured on one surface and ignored on another.
func IsOpen(manualClosed bool, rushUntil *time.Time, open, close string, now time.Time) bool {
	if manualClosed {
		return false
	}
	if rushUntil != nil && rushUntil.After(now) {
		return true
	}
	return OpenNow(open, close, now)
}

// IsItemAvailable reports whether an item is sellable at now, plus the label of its next window
// when it is not ("Today, 4:00 PM" / "Tomorrow, 7:00 AM"). The store window gates every item; an
// item with slots is sellable only inside one of them, and an empty slot list inherits the store
// window. A malformed window or slot never blocks a sale.
func IsItemAvailable(open, close string, slots []TimeSlot, now time.Time) (bool, string) {
	openM, okOpen := clockMinutes(open)
	closeM, okClose := clockMinutes(close)
	storeBounded := okOpen && okClose && openM != closeM
	nowM := minuteOfDay(now)

	if storeBounded && !windowContains(openM, closeM, nowM) {
		return false, nextLabel(openM, closeM, storeBounded, slots, now)
	}

	valid := make([]TimeSlot, 0, len(slots))
	for _, s := range slots {
		startM, okS := clockMinutes(s.Start)
		endM, okE := clockMinutes(s.End)
		if !okS || !okE || startM == endM {
			continue
		}
		valid = append(valid, s)
		if windowContains(startM, endM, nowM) {
			return true, ""
		}
	}
	if len(valid) == 0 {
		return true, ""
	}
	return false, nextLabel(openM, closeM, storeBounded, valid, now)
}

// nextLabel finds the earliest instant after now at which the item is sellable: an item slot start
// that lands inside the store window, or — for an item that inherits the store window — the store's
// next opening. Slot starts outside the store window are skipped so the label never promises a
// moment the item cannot actually be sold.
func nextLabel(openM, closeM int, storeBounded bool, slots []TimeSlot, now time.Time) string {
	var best time.Time
	consider := func(minute int) {
		if storeBounded && !windowContains(openM, closeM, minute) {
			return
		}
		at := nextMinuteOccurrence(minute, now)
		if best.IsZero() || at.Before(best) {
			best = at
		}
	}
	for _, s := range slots {
		if startM, ok := clockMinutes(s.Start); ok {
			consider(startM)
		}
	}
	if best.IsZero() && storeBounded {
		consider(openM)
	}
	if best.IsZero() {
		return ""
	}
	return formatWhen(best, now)
}

// nextMinuteOccurrence returns the next moment (today or tomorrow, IST) at the given minute of day,
// always strictly after now.
func nextMinuteOccurrence(minute int, now time.Time) time.Time {
	ist := istLocation()
	local := now.In(ist)
	at := time.Date(local.Year(), local.Month(), local.Day(), minute/60, minute%60, 0, 0, ist)
	for !at.After(local) {
		at = at.AddDate(0, 0, 1)
	}
	return at
}

func formatWhen(at, now time.Time) string {
	ist := istLocation()
	atLocal := at.In(ist)
	clock := atLocal.Format("3:04 PM")
	switch daysBetween(now.In(ist), atLocal) {
	case 0:
		return "Today, " + clock
	case 1:
		return "Tomorrow, " + clock
	default:
		return atLocal.Format("Mon, 3:04 PM")
	}
}

func daysBetween(from, to time.Time) int {
	f := time.Date(from.Year(), from.Month(), from.Day(), 0, 0, 0, 0, from.Location())
	t := time.Date(to.Year(), to.Month(), to.Day(), 0, 0, 0, 0, to.Location())
	return int(t.Sub(f).Hours() / 24)
}

// windowContains applies the shared wrap rule: equal clocks mean all day, end < start runs past
// midnight.
func windowContains(startM, endM, nowM int) bool {
	if startM == endM {
		return true
	}
	if startM < endM {
		return nowM >= startM && nowM < endM
	}
	return nowM >= startM || nowM < endM
}

func minuteOfDay(now time.Time) int {
	local := now.In(istLocation())
	return local.Hour()*60 + local.Minute()
}

func istLocation() *time.Location {
	loc, err := time.LoadLocation("Asia/Kolkata")
	if err != nil {
		return time.FixedZone("IST", 5*3600+1800)
	}
	return loc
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
