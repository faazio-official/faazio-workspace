package delivery

import (
	"testing"
	"time"

	"github.com/uber/h3-go/v4"
)

func TestEvalGoOnlineGatePrecedence(t *testing.T) {
	ready := goOnlineGateInput{
		RiderStatus: StatusActive, HasActiveGig: true, HasFix: true, InsideGeofence: true,
	}
	if s, _ := evalGoOnlineGate(ready); s != GoOnlineReady {
		t.Fatalf("ready input: got %s, want READY", s)
	}
	cases := []struct {
		name string
		mod  func(*goOnlineGateInput)
		want string
	}{
		// Every later failure is masked by an earlier one, proving strict precedence.
		{"suspended beats no gig", func(in *goOnlineGateInput) {
			in.RiderStatus = "SUSPENDED"
			in.HasActiveGig = false
			in.InsideGeofence = false
			in.FaceCheckRequired = true
		}, GoOnlineSuspended},
		{"no gig beats geofence", func(in *goOnlineGateInput) {
			in.HasActiveGig = false
			in.InsideGeofence = false
			in.FaceCheckRequired = true
		}, GoOnlineNoActiveGig},
		{"geofence beats face", func(in *goOnlineGateInput) {
			in.InsideGeofence = false
			in.FaceCheckRequired = true
		}, GoOnlineOutsideGeofence},
		{"missing fix is outside geofence", func(in *goOnlineGateInput) {
			in.HasFix = false
		}, GoOnlineOutsideGeofence},
		{"face last", func(in *goOnlineGateInput) {
			in.FaceCheckRequired = true
		}, GoOnlineFaceCheckRequired},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			in := ready
			tc.mod(&in)
			if got, _ := evalGoOnlineGate(in); got != tc.want {
				t.Fatalf("got %s, want %s", got, tc.want)
			}
		})
	}
}

func TestGeofenceInsideDistanceAndH3(t *testing.T) {
	lat, lng := 12.9716, 77.5946
	storeLat, storeLng := lat+0.001, lng // ~111 m north
	z := gateZone{StoreLat: &storeLat, StoreLng: &storeLng, LoginRadiusM: 250}
	inside, dist := geofenceInside(z, lat, lng, true)
	if !inside || dist == nil || *dist < 90 || *dist > 130 {
		t.Fatalf("inside=%v dist=%v, want inside ~111m", inside, dist)
	}
	z.LoginRadiusM = 50
	if inside, _ := geofenceInside(z, lat, lng, true); inside {
		t.Fatalf("outside radius should refuse")
	}
	// Without store coordinates, H3 cell membership decides.
	cell := gateZone{H3Cells: nil}
	_ = cell
	hz := gateZone{}
	insideH3, _ := geofenceInside(hz, lat, lng, true)
	if insideH3 {
		t.Fatalf("zone with no store coords and no h3 cells must be outside")
	}
	if inside, d := geofenceInside(z, 0, 0, false); inside || d != nil {
		t.Fatalf("missing fix must be outside with nil distance")
	}
	// Zones can be tiled at resolution 8 (seed-india-h3-zones): H3 membership must match a
	// res-8 zone cell as well as a res-7 one.
	c8, err := h3.LatLngToCell(h3.NewLatLng(lat, lng), 8)
	if err != nil {
		t.Fatalf("res-8 cell: %v", err)
	}
	z8 := gateZone{H3Cells: []string{c8.String()}}
	if inside, _ := geofenceInside(z8, lat, lng, true); !inside {
		t.Fatalf("res-8 zone cell must match the fix")
	}
	c7, err := h3.LatLngToCell(h3.NewLatLng(lat, lng), 7)
	if err != nil {
		t.Fatalf("res-7 cell: %v", err)
	}
	z7 := gateZone{H3Cells: []string{c7.String()}}
	if inside, _ := geofenceInside(z7, lat, lng, true); !inside {
		t.Fatalf("res-7 zone cell must match the fix")
	}
	other, _ := h3.LatLngToCell(h3.NewLatLng(lat+0.2, lng), 8)
	if inside, _ := geofenceInside(gateZone{H3Cells: []string{other.String()}}, lat, lng, true); inside {
		t.Fatalf("unrelated zone cell must not match")
	}
}

func TestBookedActiveNowUsesIST(t *testing.T) {
	// 2026-12-24 12:30 UTC == 18:00 IST -> hour 18 on the IST date.
	now := time.Date(2026, 12, 24, 12, 30, 0, 0, time.UTC)
	if !bookedActiveNow(now, []slotRef{{Date: "2026-12-24", Hour: 18}}) {
		t.Fatalf("current IST hour must be active")
	}
	if bookedActiveNow(now, []slotRef{{Date: "2026-12-24", Hour: 19}}) {
		t.Fatalf("different hour must not be active")
	}
	// 2026-12-24 20:00 UTC == 2026-12-25 01:30 IST (next IST day).
	late := time.Date(2026, 12, 24, 20, 0, 0, 0, time.UTC)
	if !bookedActiveNow(late, []slotRef{{Date: "2026-12-25", Hour: 1}}) {
		t.Fatalf("IST day rollover must be respected")
	}
	if bookedActiveNow(late, []slotRef{{Date: "2026-12-24", Hour: 20}}) {
		t.Fatalf("UTC date/hour must not match IST slot")
	}
}

func TestEarningsPeriodRangeIST(t *testing.T) {
	loc := ist
	now := time.Date(2026, 12, 24, 18, 30, 0, 0, loc)
	// Day
	w, err := earningsPeriodRange("day", "2026-12-24", now, loc)
	if err != nil || w.FromDate != "2026-12-24" || w.ToDate != "2026-12-24" || len(w.Buckets) != 1 ||
		w.PrevAnchor != "2026-12-23" || w.NextAnchor != "2026-12-25" {
		t.Fatalf("day window wrong: %+v err=%v", w, err)
	}
	// Week: 2026-12-24 is a Thursday -> Mon 21 .. Sun 27.
	w, err = earningsPeriodRange("week", "2026-12-24", now, loc)
	if err != nil || w.FromDate != "2026-12-21" || w.ToDate != "2026-12-27" || len(w.Buckets) != 7 {
		t.Fatalf("week window wrong: %+v err=%v", w, err)
	}
	if w.PrevAnchor != "2026-12-17" || w.NextAnchor != "2026-12-31" {
		t.Fatalf("week prev/next wrong: %+v", w)
	}
	// Month: December buckets 1-6, 7-13, 14-20, 21-27, 28-31.
	w, err = earningsPeriodRange("month", "2026-12-24", now, loc)
	if err != nil || w.FromDate != "2026-12-01" || w.ToDate != "2026-12-31" || len(w.Buckets) != 5 {
		t.Fatalf("month window wrong: %+v err=%v", w, err)
	}
	if w.Buckets[0].Label != "1-6" || w.Buckets[4].Label != "28-31" || len(w.Buckets[4].Dates) != 4 {
		t.Fatalf("month buckets wrong: %+v", w.Buckets)
	}
	// February clips to 28 (2026 is not a leap year).
	w, err = earningsPeriodRange("month", "2026-02-10", now, loc)
	if err != nil || len(w.Buckets) != 5 || len(w.Buckets[4].Dates) != 1 {
		t.Fatalf("feb buckets wrong: %+v err=%v", w.Buckets, err)
	}
	if _, err := earningsPeriodRange("year", "", now, loc); err == nil {
		t.Fatalf("invalid period must error")
	}
	// 90+ days history is accepted, not clamped.
	w, err = earningsPeriodRange("day", "2020-01-01", now, loc)
	if err != nil || w.FromDate != "2020-01-01" {
		t.Fatalf("historical anchor must be accepted: %+v err=%v", w, err)
	}
}

func TestBuildEarningsReconcilesInvariant(t *testing.T) {
	loc := ist
	now := time.Date(2026, 12, 24, 18, 30, 0, 0, loc)
	w, _ := earningsPeriodRange("week", "2026-12-24", now, loc)
	daily := map[string]dailyEarnings{
		"2026-12-22": {OrderPaisa: 12000, IncentivePaisa: 5000, OtherPaisa: 1000, DeductionPaisa: 2500, Orders: 3, LoginSeconds: 7200},
		"2026-12-24": {OrderPaisa: 8000, DeductionPaisa: 500, Orders: 2, LoginSeconds: 3600},
	}
	got := buildEarnings(w, daily)
	if got.OrderEarningPaisa != 20000 || got.IncentivePaisa != 5000 || got.OtherEarningsPaisa != 1000 || got.DeductionsPaisa != 3000 {
		t.Fatalf("components wrong: %+v", got)
	}
	if got.TotalNetPaisa != 23000 {
		t.Fatalf("total net = %d, want 23000", got.TotalNetPaisa)
	}
	if got.OrderEarningPaisa+got.IncentivePaisa+got.OtherEarningsPaisa-got.DeductionsPaisa != got.TotalNetPaisa {
		t.Fatalf("reconciliation invariant broken")
	}
	var sumBuckets int64
	for _, b := range got.Buckets {
		sumBuckets += b.TotalPaisa
	}
	if sumBuckets != got.TotalNetPaisa {
		t.Fatalf("bucket sum %d != total %d", sumBuckets, got.TotalNetPaisa)
	}
	if got.KPIs.Orders != 5 || got.KPIs.LoginHours != 3 {
		t.Fatalf("kpis wrong: %+v", got.KPIs)
	}
	// 23000 paisa over 3h = 7666.67 -> 7667 paisa/hour.
	if got.KPIs.EarningsPerHourPaisa != 7667 {
		t.Fatalf("earnings per hour = %d, want 7667", got.KPIs.EarningsPerHourPaisa)
	}
	// Zero-login hours must not divide by zero.
	empty := buildEarnings(w, map[string]dailyEarnings{})
	if empty.TotalNetPaisa != 0 || empty.KPIs.EarningsPerHourPaisa != 0 {
		t.Fatalf("empty earnings wrong: %+v", empty)
	}
}

func TestWithdrawEligibilityThreshold(t *testing.T) {
	if ok, reason := withdrawEligibility(false, true, 50000, 10000, StatusActive); ok || reason != "withdrawals_not_enabled" {
		t.Fatalf("disabled benefit must refuse: ok=%v reason=%s", ok, reason)
	}
	if ok, reason := withdrawEligibility(true, false, 50000, 10000, StatusActive); ok || reason != "withdrawals_not_enabled" {
		t.Fatalf("disabled setting must refuse: ok=%v reason=%s", ok, reason)
	}
	if ok, reason := withdrawEligibility(true, true, 50000, 10000, "SUSPENDED"); ok || reason != "rider_is_not_active" {
		t.Fatalf("suspended rider must refuse: ok=%v reason=%s", ok, reason)
	}
	if ok, reason := withdrawEligibility(true, true, 9999, 10000, StatusActive); ok || reason != "below_minimum" {
		t.Fatalf("below threshold must refuse: ok=%v reason=%s", ok, reason)
	}
	if ok, reason := withdrawEligibility(true, true, 10000, 10000, StatusActive); !ok || reason != "" {
		t.Fatalf("exact threshold must be eligible: ok=%v reason=%s", ok, reason)
	}
}

func TestValidateSupportTicketAndAvatarURL(t *testing.T) {
	if _, ok := validateSupportTicket(riderSupportTicketRequest{Subject: "  ", Body: "x"}); ok {
		t.Fatalf("blank subject must be rejected")
	}
	if _, ok := validateSupportTicket(riderSupportTicketRequest{Subject: "Payout issue", Body: "never arrived"}); !ok {
		t.Fatalf("valid ticket must pass")
	}
	long := make([]byte, 2001)
	for i := range long {
		long[i] = 'a'
	}
	if _, ok := validateSupportTicket(riderSupportTicketRequest{Subject: "x", Body: string(long)}); ok {
		t.Fatalf("body over 2000 chars must be rejected")
	}
	if !validateAvatarURL("") || !validateAvatarURL("https://cdn.faazio.com/rider/a.jpg") {
		t.Fatalf("empty and https avatar URLs must pass")
	}
	if validateAvatarURL("http://cdn.faazio.com/a.jpg") || validateAvatarURL("javascript:alert(1)") {
		t.Fatalf("non-https avatar URLs must be rejected")
	}
}
