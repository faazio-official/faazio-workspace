package storehours

import (
	"testing"
	"time"
)

func ist(hour, minute int) time.Time {
	return time.Date(2026, time.December, 5, hour, minute, 0, 0, istLocation())
}

// itemAvailable is IsItemAvailable with no seller statement set — the plain "shop window + item slots"
// read every pre-0213 case below pins.
func itemAvailable(open, close string, slots []TimeSlot, at time.Time) (bool, string) {
	return IsItemAvailable(false, nil, nil, open, close, slots, at)
}

// at returns a pointer to t, for a pause or override instant.
func at(t time.Time) *time.Time { return &t }

func TestOpenNow(t *testing.T) {
	cases := []struct {
		name        string
		open, close string
		at          time.Time
		want        bool
	}{
		{"inside", "09:00", "21:00", ist(10, 0), true},
		{"at open", "09:00", "21:00", ist(9, 0), true},
		{"at close", "09:00", "21:00", ist(21, 0), false},
		{"before open", "09:00", "21:00", ist(8, 59), false},
		{"overnight late", "20:00", "02:00", ist(23, 0), true},
		{"overnight early", "20:00", "02:00", ist(1, 0), true},
		{"overnight midday", "20:00", "02:00", ist(12, 0), false},
		{"all day equal clocks", "00:00", "00:00", ist(3, 0), true},
		{"malformed is open", "9am", "9pm", ist(3, 0), true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := OpenNow(tc.open, tc.close, tc.at); got != tc.want {
				t.Fatalf("OpenNow(%q,%q,%s) = %v, want %v", tc.open, tc.close, tc.at.Format(time.RFC3339), got, tc.want)
			}
		})
	}
}

// The three seller statements are checked in one order everywhere (0213): a pause outranks a running
// hours override, and the override outranks the scheduled window.
func TestIsOpenPauseAndHoursOverride(t *testing.T) {
	open, close := "09:00", "21:00"
	cases := []struct {
		name     string
		manual   bool
		paused   *time.Time
		override *time.Time
		now      time.Time
		want     bool
		why      string
	}{
		{
			name: "indefinite pause is closed inside the hours", manual: true, now: ist(12, 0), want: false,
			why: "an indefinite pause never lifts itself",
		},
		{
			name: "a running pause is closed", manual: true, paused: at(ist(13, 0)), now: ist(12, 0), want: false,
			why: "paused_until is still in the future",
		},
		{
			name: "an expired pause falls back to the hours", manual: true, paused: at(ist(11, 0)), now: ist(12, 0), want: true,
			why: "the auto-resume already lifted the pause",
		},
		{
			name: "a pause outranks a running hours override", manual: true, override: at(ist(23, 0)), now: ist(22, 0), want: false,
			why: "the seller said stop, the override said open",
		},
		{
			name: "an hours override opens outside the window", override: at(ist(23, 0)), now: ist(22, 0), want: true,
			why: "a MART or PHARMA shop stays open late exactly like a FOOD one",
		},
		{
			name: "an expired override falls back to the window", override: at(ist(20, 0)), now: ist(22, 0), want: false,
			why: "the override ended by itself",
		},
		{
			name: "an override that already ran is not a standing open", override: at(ist(9, 0)), now: ist(22, 0), want: false,
			why: "an override is a window, not a permanent switch",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := IsOpen(tc.manual, tc.paused, tc.override, open, close, tc.now)
			if got != tc.want {
				t.Fatalf("%s: IsOpen = %v, want %v", tc.why, got, tc.want)
			}
		})
	}
}

// Kitchen Rush Mode is FOOD-only prep time: it never opens a closed kitchen, it only lengthens the
// promise while the shop is already open, and it stops at the day's shutter.
func TestRushPrepBuffer(t *testing.T) {
	open, close := "09:00", "21:00"
	if got := PrepBufferMins("FOOD", 15, at(ist(22, 0)), open, close, nil, ist(12, 0)); got != 15 {
		t.Fatalf("a running FOOD rush = %d, want 15", got)
	}
	if got := PrepBufferMins("MART", 15, at(ist(22, 0)), open, close, nil, ist(12, 0)); got != 0 {
		t.Fatalf("a MART shop can never carry a rush buffer, got %d", got)
	}
	if got := PrepBufferMins("FOOD", 15, nil, open, close, nil, ist(12, 0)); got != 0 {
		t.Fatalf("no rush window = %d, want 0", got)
	}
	// The rush ends at the shutter: a 30-minute rush started at 20:45 must not outlive the 21:00 close.
	end := RushEnd(at(ist(20, 45).Add(30*time.Minute)), open, close, nil, ist(20, 45))
	if end == nil || !end.Equal(ist(21, 0)) {
		t.Fatalf("rush end = %v, want the 21:00 close", end)
	}
	// A running hours override past the close keeps the rush alive: the shop really is open then.
	end = RushEnd(at(ist(23, 0)), open, close, at(ist(23, 30)), ist(22, 0))
	if end == nil || !end.Equal(ist(23, 0)) {
		t.Fatalf("rush end = %v, want the stored 23:00", end)
	}
	if RushEnd(at(ist(11, 0)), open, close, nil, ist(12, 0)) != nil {
		t.Fatal("an expired rush window must report no end at all")
	}
}

func TestIsItemAvailableInheritsStoreWindow(t *testing.T) {
	open, close := "09:00", "21:00"
	cases := []struct {
		name     string
		at       time.Time
		wantOK   bool
		wantNext string
	}{
		{"open", ist(10, 0), true, ""},
		{"before open", ist(8, 59), false, "Today, 9:00 AM"},
		{"at close", ist(21, 0), false, "Tomorrow, 9:00 AM"},
		{"late night", ist(23, 30), false, "Tomorrow, 9:00 AM"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ok, next := itemAvailable(open, close, nil, tc.at)
			if ok != tc.wantOK || next != tc.wantNext {
				t.Fatalf("IsItemAvailable = (%v,%q), want (%v,%q)", ok, next, tc.wantOK, tc.wantNext)
			}
		})
	}
}

// The cart's `409 item_unavailable` on an hours-override line was this gap: an item with no slots
// inherits the shop's own answer, so a running override makes it sellable outside the window.
func TestIsItemAvailableInheritsPauseAndOverride(t *testing.T) {
	open, close := "09:00", "21:00"
	if ok, _ := IsItemAvailable(false, nil, at(ist(23, 0)), open, close, nil, ist(22, 0)); !ok {
		t.Fatal("an item with no slots must be sellable while an hours override is running")
	}
	if ok, _ := IsItemAvailable(true, nil, nil, open, close, nil, ist(12, 0)); ok {
		t.Fatal("an item with no slots must never be sellable on a paused shop")
	}
	if ok, _ := IsItemAvailable(true, at(ist(11, 0)), nil, open, close, nil, ist(12, 0)); !ok {
		t.Fatal("an expired pause must not keep the item closed")
	}
}

func TestIsItemAvailableSingleSlot(t *testing.T) {
	slots := []TimeSlot{{Start: "12:00", End: "14:00"}}
	open, close := "09:00", "21:00"

	if ok, _ := itemAvailable(open, close, slots, ist(13, 0)); !ok {
		t.Fatal("inside the slot must be available")
	}
	ok, next := itemAvailable(open, close, slots, ist(15, 0))
	if ok || next != "Tomorrow, 12:00 PM" {
		t.Fatalf("after the slot = (%v,%q), want (false,\"Tomorrow, 12:00 PM\")", ok, next)
	}
	ok, next = itemAvailable(open, close, slots, ist(22, 0))
	if ok || next != "Tomorrow, 12:00 PM" {
		t.Fatalf("store closed = (%v,%q), want (false,\"Tomorrow, 12:00 PM\")", ok, next)
	}
}

func TestIsItemAvailableMultiSlots(t *testing.T) {
	slots := []TimeSlot{{Start: "07:00", End: "10:30"}, {Start: "16:00", End: "20:30"}}
	open, close := "06:00", "22:00"

	if ok, _ := itemAvailable(open, close, slots, ist(8, 0)); !ok {
		t.Fatal("first slot window must be available")
	}
	if ok, _ := itemAvailable(open, close, slots, ist(17, 0)); !ok {
		t.Fatal("second slot window must be available")
	}
	ok, next := itemAvailable(open, close, slots, ist(11, 0))
	if ok || next != "Today, 4:00 PM" {
		t.Fatalf("between slots = (%v,%q), want (false,\"Today, 4:00 PM\")", ok, next)
	}
	ok, next = itemAvailable(open, close, slots, ist(5, 0))
	if ok || next != "Today, 7:00 AM" {
		t.Fatalf("before the store opens = (%v,%q), want (false,\"Today, 7:00 AM\")", ok, next)
	}
	ok, next = itemAvailable(open, close, slots, ist(21, 0))
	if ok || next != "Tomorrow, 7:00 AM" {
		t.Fatalf("after the last slot = (%v,%q), want (false,\"Tomorrow, 7:00 AM\")", ok, next)
	}
}

func TestIsItemAvailableOvernightSlot(t *testing.T) {
	slots := []TimeSlot{{Start: "22:00", End: "02:00"}}
	open, close := "00:00", "23:59"

	if ok, _ := itemAvailable(open, close, slots, ist(23, 0)); !ok {
		t.Fatal("late side of an overnight slot must be available")
	}
	if ok, _ := itemAvailable(open, close, slots, ist(1, 0)); !ok {
		t.Fatal("early side of an overnight slot must be available")
	}
	ok, next := itemAvailable(open, close, slots, ist(12, 0))
	if ok || next != "Today, 10:00 PM" {
		t.Fatalf("outside an overnight slot = (%v,%q), want (false,\"Today, 10:00 PM\")", ok, next)
	}
}

func TestIsItemAvailableOvernightStore(t *testing.T) {
	open, close := "20:00", "02:00"
	if ok, _ := itemAvailable(open, close, nil, ist(23, 0)); !ok {
		t.Fatal("late side of an overnight store must be available")
	}
	if ok, _ := itemAvailable(open, close, nil, ist(1, 0)); !ok {
		t.Fatal("early side of an overnight store must be available")
	}
	ok, next := itemAvailable(open, close, nil, ist(12, 0))
	if ok || next != "Today, 8:00 PM" {
		t.Fatalf("midday on an overnight store = (%v,%q), want (false,\"Today, 8:00 PM\")", ok, next)
	}
}

func TestIsItemAvailableAllDayStore(t *testing.T) {
	if ok, next := itemAvailable("00:00", "00:00", nil, ist(3, 0)); !ok || next != "" {
		t.Fatalf("24-hour store = (%v,%q), want (true,\"\")", ok, next)
	}
	if ok, _ := itemAvailable("bad", "data", nil, ist(3, 0)); !ok {
		t.Fatal("a malformed store window must not block the item")
	}
}

func TestIsItemAvailableSlotsOutsideStoreWindow(t *testing.T) {
	slots := []TimeSlot{{Start: "07:00", End: "08:00"}}
	ok, next := itemAvailable("09:00", "21:00", slots, ist(12, 0))
	if ok || next != "Tomorrow, 9:00 AM" {
		t.Fatalf("slot outside store hours = (%v,%q), want (false,\"Tomorrow, 9:00 AM\")", ok, next)
	}
}

func TestIsItemAvailableIgnoresMalformedSlots(t *testing.T) {
	slots := []TimeSlot{{Start: "", End: ""}, {Start: "25:00", End: "26:00"}}
	if ok, next := itemAvailable("09:00", "21:00", slots, ist(12, 0)); !ok || next != "" {
		t.Fatalf("only malformed slots must fall back to the store window, got (%v,%q)", ok, next)
	}
}

// Timing-only items (0224/0226): the item's own window is the whole rule, inside or outside the shop's
// open–close window — but a paused shop still sells nothing.
func TestIsItemAvailableTimed(t *testing.T) {
	var ist = time.FixedZone("IST", 5*3600+1800)
	at := func(h, m int) time.Time { return time.Date(2026, 3, 2, h, m, 0, 0, ist) }
	slot := []TimeSlot{{Start: "10:00", End: "17:00"}}

	if ok, _ := IsItemAvailableTimed(false, nil, nil, "07:00", "23:00", slot, true, at(12, 0)); !ok {
		t.Fatal("12:00 inside a 10:00–17:00 timing-only window must be available even while the shop trades 07:00–23:00 (shop hours do not gate it)")
	}
	if ok, next := IsItemAvailableTimed(false, nil, nil, "07:00", "23:00", slot, true, at(18, 0)); ok {
		t.Fatalf("18:00 is outside 10:00–17:00 and must not be available (next %q)", next)
	}
	if ok, _ := IsItemAvailableTimed(false, nil, nil, "19:00", "21:00", slot, true, at(20, 0)); ok {
		t.Fatal("a shop open only 19:00–21:00 must not sell a timing-only 10:00–17:00 item at 20:00")
	}
	if ok, _ := IsItemAvailableTimed(false, nil, nil, "19:00", "21:00", slot, true, at(12, 0)); !ok {
		t.Fatal("timing-only ignores the shop window: 12:00 inside 10:00–17:00 is orderable")
	}
	if ok, _ := IsItemAvailableTimed(true, nil, nil, "07:00", "23:00", slot, true, at(12, 0)); ok {
		t.Fatal("an indefinite pause closes a timing-only item too")
	}
	if ok, _ := IsItemAvailableTimed(false, nil, nil, "19:00", "21:00", nil, true, at(20, 0)); !ok {
		t.Fatal("timing-only with no slots inherits the store rule (open at 20:00)")
	}
	plain, _ := IsItemAvailable(false, nil, nil, "19:00", "21:00", slot, at(20, 0))
	timed, _ := IsItemAvailableTimed(false, nil, nil, "19:00", "21:00", slot, false, at(20, 0))
	if plain != timed {
		t.Fatal("timing_only=false must behave exactly like IsItemAvailable")
	}
}
