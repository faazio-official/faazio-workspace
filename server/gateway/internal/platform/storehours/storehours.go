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

// IsOpen reports whether a shop is taking orders at now. The three seller statements are checked in
// this order, and nowhere else, so a pause, an hours override and the scheduled window can never be
// honoured on one surface and ignored on another:
//
//  1. a manual pause (0199) closes the shop until its own expiry (0213) — an indefinite pause
//     (pausedUntil == nil) never lifts itself;
//  2. a temporary hours override (0213) opens the shop outside open–close, for MART, FOOD and PHARMA;
//  3. otherwise the scheduled window decides.
//
// Kitchen Rush Mode is NOT an open reason: it adds prep time to a shop that is already open, which is
// why a rush window on a closed Food shop cannot resurrect orders.
func IsOpen(manualClosed bool, pausedUntil, openOverrideUntil *time.Time, open, close string, now time.Time) bool {
	if manualClosed && (pausedUntil == nil || pausedUntil.After(now)) {
		return false
	}
	if openOverrideUntil != nil && openOverrideUntil.After(now) {
		return true
	}
	return OpenNow(open, close, now)
}

// RushEnd is the instant Kitchen Rush Mode actually stops at now: the stored rush end, clamped to the
// shop's next scheduled close so a rush never outlives the day's shutter — unless a running hours
// override keeps the shop open past that close, which is the one case the clamp is skipped. nil when
// no rush window is running, so every projection can omit the field rather than publish a stale end.
func RushEnd(rushUntil *time.Time, open, close string, openOverrideUntil *time.Time, now time.Time) *time.Time {
	if rushUntil == nil || !rushUntil.After(now) {
		return nil
	}
	end := *rushUntil
	if closeM, ok := clockMinutes(close); ok {
		// The next close strictly after now; a malformed or all-day window leaves the stored end.
		if openM, okOpen := clockMinutes(open); okOpen && openM != closeM {
			at := nextMinuteOccurrence(closeM, now)
			if at.Before(end) && !(openOverrideUntil != nil && openOverrideUntil.After(at)) {
				end = at
			}
		}
	}
	return &end
}

// RushActive reports whether Kitchen Rush Mode is running for a shop at now.
func RushActive(rushUntil *time.Time, open, close string, openOverrideUntil *time.Time, now time.Time) bool {
	end := RushEnd(rushUntil, open, close, openOverrideUntil, now)
	return end != nil && end.After(now)
}

// PrepBufferMins is the extra prep time Kitchen Rush Mode is adding right now: the shop's stored
// buffer while its rush window runs, and 0 for every other vertical and outside a rush. Checkout locks
// this onto the order at placement and delivery adds it to the rider's ready time, so one number is
// promised, billed and dispatched.
func PrepBufferMins(app string, rushPrepBufferMins int, rushUntil *time.Time, open, close string, openOverrideUntil *time.Time, now time.Time) int {
	if !strings.EqualFold(app, "FOOD") || rushPrepBufferMins <= 0 {
		return 0
	}
	if rushPrepBufferMins > maxPrepBufferMins {
		rushPrepBufferMins = maxPrepBufferMins
	}
	if !RushActive(rushUntil, open, close, openOverrideUntil, now) {
		return 0
	}
	return rushPrepBufferMins
}

// maxPrepBufferMins mirrors the 0213 column check: a prep promise is a surge, never a re-plan.
const maxPrepBufferMins = 60

// IsItemAvailable reports whether an item is sellable at now, plus the label of its next window
// when it is not ("Today, 4:00 PM" / "Tomorrow, 7:00 AM"). The shop's own state comes first — a
// pause, a running hours override or the scheduled window — so an item with no slots inherits it.
// Past that, an item with slots is sellable only inside one of them, and an empty slot list inherits
// the shop window. A malformed window or slot never blocks a sale.
func IsItemAvailable(
	manualClosed bool,
	pausedUntil, openOverrideUntil *time.Time,
	open, close string,
	slots []TimeSlot,
	now time.Time,
) (bool, string) {
	openM, okOpen := clockMinutes(open)
	closeM, okClose := clockMinutes(close)
	storeBounded := okOpen && okClose && openM != closeM
	nowM := minuteOfDay(now)
	overrideOn := openOverrideUntil != nil && openOverrideUntil.After(now)

	// The pause and the override are the shop's answer, and the item inherits it: a paused shop sells
	// nothing, and a running override opens outside hours so the item window cannot close it again.
	if manualClosed && (pausedUntil == nil || pausedUntil.After(now)) {
		return false, nextLabel(openM, closeM, storeBounded, slots, now)
	}
	if !overrideOn && storeBounded && !windowContains(openM, closeM, nowM) {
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

// IsItemAvailableTimed is IsItemAvailable with the item's timing-only flag (0224/0226). A
// timing-only item (e.g. a breakfast dish sold 10:00–17:00, or a Mart/Pharma item with scheduled
// stock) is sold STRICTLY inside its own slots regardless of the store's open–close window: the
// shop's pause still closes it, but a shop that is open outside the item's window does not make the
// item orderable, and a shop whose hours would have closed it does not block it inside the window.
// An item with no (or only malformed) slots inherits the store rule, so a data gap never blocks a
// sale — the same policy as the database evaluator (0226).
func IsItemAvailableTimed(
	manualClosed bool,
	pausedUntil, openOverrideUntil *time.Time,
	open, close string,
	slots []TimeSlot,
	timingOnly bool,
	now time.Time,
) (bool, string) {
	if !timingOnly {
		return IsItemAvailable(manualClosed, pausedUntil, openOverrideUntil, open, close, slots, now)
	}
	openM, okOpen := clockMinutes(open)
	closeM, okClose := clockMinutes(close)
	storeBounded := okOpen && okClose && openM != closeM
	nowM := minuteOfDay(now)
	if manualClosed && (pausedUntil == nil || pausedUntil.After(now)) {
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
		return IsItemAvailable(manualClosed, pausedUntil, openOverrideUntil, open, close, slots, now)
	}
	return false, nextLabel(0, 0, false, valid, now)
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
