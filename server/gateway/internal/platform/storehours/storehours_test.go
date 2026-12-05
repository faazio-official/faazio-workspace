package storehours

import (
	"testing"
	"time"
)

func ist(hour, minute int) time.Time {
	return time.Date(2026, time.December, 5, hour, minute, 0, 0, istLocation())
}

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
			ok, next := IsItemAvailable(open, close, nil, tc.at)
			if ok != tc.wantOK || next != tc.wantNext {
				t.Fatalf("IsItemAvailable = (%v,%q), want (%v,%q)", ok, next, tc.wantOK, tc.wantNext)
			}
		})
	}
}

func TestIsItemAvailableSingleSlot(t *testing.T) {
	slots := []TimeSlot{{Start: "12:00", End: "14:00"}}
	open, close := "09:00", "21:00"

	if ok, _ := IsItemAvailable(open, close, slots, ist(13, 0)); !ok {
		t.Fatal("inside the slot must be available")
	}
	ok, next := IsItemAvailable(open, close, slots, ist(15, 0))
	if ok || next != "Tomorrow, 12:00 PM" {
		t.Fatalf("after the slot = (%v,%q), want (false,\"Tomorrow, 12:00 PM\")", ok, next)
	}
	ok, next = IsItemAvailable(open, close, slots, ist(22, 0))
	if ok || next != "Tomorrow, 12:00 PM" {
		t.Fatalf("store closed = (%v,%q), want (false,\"Tomorrow, 12:00 PM\")", ok, next)
	}
}

func TestIsItemAvailableMultiSlots(t *testing.T) {
	slots := []TimeSlot{{Start: "07:00", End: "10:30"}, {Start: "16:00", End: "20:30"}}
	open, close := "06:00", "22:00"

	if ok, _ := IsItemAvailable(open, close, slots, ist(8, 0)); !ok {
		t.Fatal("first slot window must be available")
	}
	if ok, _ := IsItemAvailable(open, close, slots, ist(17, 0)); !ok {
		t.Fatal("second slot window must be available")
	}
	ok, next := IsItemAvailable(open, close, slots, ist(11, 0))
	if ok || next != "Today, 4:00 PM" {
		t.Fatalf("between slots = (%v,%q), want (false,\"Today, 4:00 PM\")", ok, next)
	}
	ok, next = IsItemAvailable(open, close, slots, ist(5, 0))
	if ok || next != "Today, 7:00 AM" {
		t.Fatalf("before the store opens = (%v,%q), want (false,\"Today, 7:00 AM\")", ok, next)
	}
	ok, next = IsItemAvailable(open, close, slots, ist(21, 0))
	if ok || next != "Tomorrow, 7:00 AM" {
		t.Fatalf("after the last slot = (%v,%q), want (false,\"Tomorrow, 7:00 AM\")", ok, next)
	}
}

func TestIsItemAvailableOvernightSlot(t *testing.T) {
	slots := []TimeSlot{{Start: "22:00", End: "02:00"}}
	open, close := "00:00", "23:59"

	if ok, _ := IsItemAvailable(open, close, slots, ist(23, 0)); !ok {
		t.Fatal("late side of an overnight slot must be available")
	}
	if ok, _ := IsItemAvailable(open, close, slots, ist(1, 0)); !ok {
		t.Fatal("early side of an overnight slot must be available")
	}
	ok, next := IsItemAvailable(open, close, slots, ist(12, 0))
	if ok || next != "Today, 10:00 PM" {
		t.Fatalf("outside an overnight slot = (%v,%q), want (false,\"Today, 10:00 PM\")", ok, next)
	}
}

func TestIsItemAvailableOvernightStore(t *testing.T) {
	open, close := "20:00", "02:00"
	if ok, _ := IsItemAvailable(open, close, nil, ist(23, 0)); !ok {
		t.Fatal("late side of an overnight store must be available")
	}
	if ok, _ := IsItemAvailable(open, close, nil, ist(1, 0)); !ok {
		t.Fatal("early side of an overnight store must be available")
	}
	ok, next := IsItemAvailable(open, close, nil, ist(12, 0))
	if ok || next != "Today, 8:00 PM" {
		t.Fatalf("midday on an overnight store = (%v,%q), want (false,\"Today, 8:00 PM\")", ok, next)
	}
}

func TestIsItemAvailableAllDayStore(t *testing.T) {
	if ok, next := IsItemAvailable("00:00", "00:00", nil, ist(3, 0)); !ok || next != "" {
		t.Fatalf("24-hour store = (%v,%q), want (true,\"\")", ok, next)
	}
	if ok, _ := IsItemAvailable("bad", "data", nil, ist(3, 0)); !ok {
		t.Fatal("a malformed store window must not block the item")
	}
}

func TestIsItemAvailableSlotsOutsideStoreWindow(t *testing.T) {
	slots := []TimeSlot{{Start: "07:00", End: "08:00"}}
	ok, next := IsItemAvailable("09:00", "21:00", slots, ist(12, 0))
	if ok || next != "Tomorrow, 9:00 AM" {
		t.Fatalf("slot outside store hours = (%v,%q), want (false,\"Tomorrow, 9:00 AM\")", ok, next)
	}
}

func TestIsItemAvailableIgnoresMalformedSlots(t *testing.T) {
	slots := []TimeSlot{{Start: "", End: ""}, {Start: "25:00", End: "26:00"}}
	if ok, next := IsItemAvailable("09:00", "21:00", slots, ist(12, 0)); !ok || next != "" {
		t.Fatalf("only malformed slots must fall back to the store window, got (%v,%q)", ok, next)
	}
}
