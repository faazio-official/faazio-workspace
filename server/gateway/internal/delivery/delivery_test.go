package delivery

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/httpx"
)

func TestNormalizePhone(t *testing.T) {
	cases := []struct {
		in   string
		want string
		ok   bool
	}{
		{"9876543210", "+919876543210", true},
		{"+91 98765 43210", "+919876543210", true},
		{"919876543210", "+919876543210", true},
		{"12345", "", false},
		{"5123456789", "", false},
		{"", "", false},
	}
	for _, c := range cases {
		got, ok := NormalizePhone(c.in)
		if ok != c.ok || got != c.want {
			t.Fatalf("NormalizePhone(%q) = (%q,%v), want (%q,%v)", c.in, got, ok, c.want, c.ok)
		}
	}
}

// TestCapacityForVehicle pins the exact 2 / 3 / 4 caps: bicycle 2, two-wheeler 3,
// four-wheeler 4. The same map gates registration, profile edit and order acceptance.
func TestCapacityForVehicle(t *testing.T) {
	want := map[string]int{VehicleBicycle: 2, VehicleTwoWheeler: 3, VehicleFourWheeler: 4}
	for vehicle, capacity := range want {
		got, ok := CapacityForVehicle(vehicle)
		if !ok || got != capacity {
			t.Fatalf("CapacityForVehicle(%q) = (%d,%v), want (%d,true)", vehicle, got, ok, capacity)
		}
	}
	if _, ok := CapacityForVehicle("TRUCK"); ok {
		t.Fatal("unknown vehicle must be rejected")
	}
	// An order may only be accepted while the rider still has headroom under the exact cap:
	// 2 of 2 on a bicycle is full, 2 of 3 on a two-wheeler is not.
	caps := map[string]struct{ full, room int }{
		VehicleBicycle:     {full: 2, room: 1},
		VehicleTwoWheeler:  {full: 3, room: 2},
		VehicleFourWheeler: {full: 4, room: 3},
	}
	for vehicle, load := range caps {
		limit, _ := CapacityForVehicle(vehicle)
		if load.full != limit {
			t.Fatalf("%s full load = %d, want %d", vehicle, load.full, limit)
		}
		if HasCapacity(Rider{MaxCapacity: limit, CurrentLoad: load.full}) {
			t.Fatalf("%s rider at %d of %d must be full", vehicle, load.full, limit)
		}
		if !HasCapacity(Rider{MaxCapacity: limit, CurrentLoad: load.room}) {
			t.Fatalf("%s rider at %d of %d must still accept", vehicle, load.room, limit)
		}
	}
}

func TestValidStopTransition(t *testing.T) {
	allowed := []struct{ stopType, from, to string }{
		{"PICKUP", StopPending, StopAtPickup},
		{"PICKUP", StopAtPickup, StopPickedUp},
		{"PICKUP", StopPending, StopFailed},
		{"PICKUP", StopAtPickup, StopFailed},
		{"DROP", StopPending, StopAtCustomer},
		{"DROP", StopAtCustomer, StopDelivered},
		{"DROP", StopPending, StopFailed},
		{"DROP", StopAtCustomer, StopFailed},
		{"DROP", StopAtCustomer, StopAtCustomer},
	}
	for _, c := range allowed {
		if err := validStopTransition(c.stopType, c.from, c.to); err != nil {
			t.Fatalf("expected %s %s -> %s to be allowed: %v", c.stopType, c.from, c.to, err)
		}
	}
	denied := []struct{ stopType, from, to string }{
		{"PICKUP", StopPending, StopPickedUp},
		{"PICKUP", StopPickedUp, StopAtPickup},
		{"PICKUP", StopAtPickup, StopDelivered},
		{"DROP", StopPending, StopDelivered},
		{"DROP", StopPending, StopPickedUp},
		{"DROP", StopAtCustomer, StopAtPickup},
		{"DROP", StopDelivered, StopAtCustomer},
		{"DROP", StopFailed, StopDelivered},
	}
	for _, c := range denied {
		if err := validStopTransition(c.stopType, c.from, c.to); !errors.Is(err, ErrConflict) {
			t.Fatalf("expected %s %s -> %s to conflict, got %v", c.stopType, c.from, c.to, err)
		}
	}
}

func TestValidateApplicationRequiresVehicleDocuments(t *testing.T) {
	base := ApplyRequest{
		FullName:         "Ravi Kumar",
		Email:            "ravi@example.com",
		StateCode:        "ts",
		HubZone:          "Madhapur",
		Address:          "12-34, Hitec City Road",
		City:             "Hyderabad",
		Pincode:          "500081",
		EmergencyContact: "9876500000",
		DLNumber:         "TS0920110001234",
		RCNumber:         "TS09AB1234",
		Bank: BankInput{
			AccountName:   "Ravi Kumar",
			AccountNumber: "123456789012",
			IFSC:          "HDFC0001234",
		},
	}
	bike := base
	bike.VehicleType = VehicleBicycle
	bike.MaxCapacity = 2 // the bicycle cap: 2 orders at once
	bike.Documents = []DocumentInput{
		{DocType: "aadhaar", FileKey: " kyc/a "},
		{DocType: "AADHAAR_BACK", FileKey: "kyc/a2"},
		{DocType: "PAN", FileKey: "kyc/p"},
		{DocType: "PAN_BACK", FileKey: "kyc/p2"},
		{DocType: "SELFIE", FileKey: "kyc/s"},
	}
	if msg, ok := validateApplication(&bike); !ok {
		t.Fatalf("bicycle application rejected: %s", msg)
	}
	if bike.StateCode != "TS" {
		t.Fatalf("state code not normalized: %q", bike.StateCode)
	}
	if bike.Documents[0].DocType != "AADHAAR" || bike.Documents[0].FileKey != "kyc/a" {
		t.Fatalf("document fields not normalized: %+v", bike.Documents[0])
	}
	if bike.EmergencyContact != "9876500000" {
		t.Fatalf("emergency contact not normalized: %q", bike.EmergencyContact)
	}

	car := base
	car.VehicleType = VehicleFourWheeler
	car.MaxCapacity = 5 // over the four-wheeler cap of 4
	car.Documents = bike.Documents
	if _, ok := validateApplication(&car); ok {
		t.Fatal("capacity above the vehicle cap must be rejected")
	}

	car.MaxCapacity = 4
	if _, ok := validateApplication(&car); ok {
		t.Fatal("motorized vehicle without DL/RC/insurance must be rejected")
	}

	// A two-wheeler defaults to its own cap of 3 and rejects a 4th order.
	twoWheeler := base
	twoWheeler.VehicleType = VehicleTwoWheeler
	twoWheeler.MaxCapacity = 0
	twoWheeler.Documents = bike.Documents
	msg, ok := validateApplication(&twoWheeler)
	if twoWheeler.MaxCapacity != 3 {
		t.Fatalf("two-wheeler capacity default = %d, want 3", twoWheeler.MaxCapacity)
	}
	if ok || !strings.Contains(msg, "DL_FRONT") {
		t.Fatalf("defaulted two-wheeler must fail on its missing documents, got (%q,%v)", msg, ok)
	}
	tooMany := base
	tooMany.VehicleType = VehicleTwoWheeler
	tooMany.MaxCapacity = 4
	tooMany.Documents = bike.Documents
	if _, ok := validateApplication(&tooMany); ok {
		t.Fatal("a two-wheeler must not claim 4 orders")
	}
}

func TestPickRiderPrefersNearbyAndSkipsFullOrStale(t *testing.T) {
	candidates := []RiderLocation{
		{Rider: Rider{RiderID: "far", MaxCapacity: 2, Rating: 5}, Lat: 17.5, Lng: 78.5},
		{Rider: Rider{RiderID: "near", MaxCapacity: 2, Rating: 4}, Lat: 17.41, Lng: 78.41},
		{Rider: Rider{RiderID: "full", MaxCapacity: 1, CurrentLoad: 1}, Lat: 17.40, Lng: 78.40},
		{Rider: Rider{RiderID: "stale", MaxCapacity: 2}, Lat: 17.40, Lng: 78.40, Stale: true},
	}
	best, err := PickRider(candidates, 17.40, 78.40, StraightLineMatrix{})
	if err != nil {
		t.Fatalf("pick rider failed: %v", err)
	}
	if best == nil || best.Rider.RiderID != "near" {
		t.Fatalf("expected nearest eligible rider, got %+v", best)
	}
	if got, err := PickRider(nil, 0, 0, nil); got != nil || err != nil {
		t.Fatal("no candidates must return nil")
	}
	if got, err := PickRider(candidates[2:], 17.4, 78.4, StraightLineMatrix{}); got != nil || err != nil {
		t.Fatal("full/stale riders must not be selected")
	}
}

func TestOTPAndMasking(t *testing.T) {
	otp := newOTP()
	if len(otp) != 4 {
		t.Fatalf("OTP must be 4 digits, got %q", otp)
	}
	if hashOTP(otp, "stop-1") == hashOTP(otp, "stop-2") {
		t.Fatal("OTP hash must bind to the stop id")
	}
	if got := maskAccount("1234 5678 9012"); got != "••••••••9012" {
		t.Fatalf("unexpected mask: %q", got)
	}
	if got := digitsOnly("12-34 56"); got != "123456" {
		t.Fatalf("unexpected digits: %q", got)
	}
}

func TestDispatchLegsRequiresBothCoordinates(t *testing.T) {
	lat, lng := 17.4, 78.4
	order := Order{Stops: []Stop{
		{StopType: "PICKUP", Latitude: &lat, Longitude: &lng},
		{StopType: "DROP", Latitude: &lat, Longitude: &lng},
	}}
	if _, _, ok := dispatchLegs(order); !ok {
		t.Fatal("pickup and drop coordinates must be dispatchable")
	}
	order.Stops[1].Latitude = nil
	if _, _, ok := dispatchLegs(order); ok {
		t.Fatal("a drop without coordinates must not be reassigned")
	}
}

func TestParseDurationSeconds(t *testing.T) {
	if got := parseDurationSeconds("123s"); got != 123 {
		t.Fatalf("duration parse = %d", got)
	}
	if got := parseDurationSeconds(""); got != 0 {
		t.Fatalf("empty duration = %d", got)
	}
}

func TestValidateApplicationRequiresContactAndLocation(t *testing.T) {
	base := ApplyRequest{
		FullName:         "Ravi Kumar",
		Email:            "ravi@example.com",
		StateCode:        "TS",
		HubZone:          "Madhapur",
		Address:          "12-34, Hitec City Road",
		City:             "Hyderabad",
		Pincode:          "500081",
		EmergencyContact: "9876500000",
		VehicleType:      VehicleBicycle,
		MaxCapacity:      1,
		Bank: BankInput{
			AccountName: "Ravi Kumar", AccountNumber: "123456789012", IFSC: "HDFC0001234",
		},
		Documents: []DocumentInput{
			{DocType: "AADHAAR", FileKey: "kyc/a"},
			{DocType: "AADHAAR_BACK", FileKey: "kyc/a2"},
			{DocType: "PAN", FileKey: "kyc/p"},
			{DocType: "PAN_BACK", FileKey: "kyc/p2"},
			{DocType: "SELFIE", FileKey: "kyc/s"},
		},
	}
	cases := []struct {
		name string
		edit func(*ApplyRequest)
	}{
		{"missing email", func(r *ApplyRequest) { r.Email = " " }},
		{"invalid email", func(r *ApplyRequest) { r.Email = "ravi@" }},
		{"missing hub", func(r *ApplyRequest) { r.HubZone = " " }},
		{"missing address", func(r *ApplyRequest) { r.Address = "" }},
		{"missing city", func(r *ApplyRequest) { r.City = "" }},
		{"non-digit pincode", func(r *ApplyRequest) { r.Pincode = "50008x" }},
		{"invalid emergency", func(r *ApplyRequest) { r.EmergencyContact = "123" }},
	}
	for _, c := range cases {
		req := base
		c.edit(&req)
		if _, ok := validateApplication(&req); ok {
			t.Fatalf("%s must be rejected", c.name)
		}
	}
}

func TestValidRiderStatus(t *testing.T) {
	for _, status := range []string{
		StatusApplied, StatusPendingReview, StatusVerified, StatusActive,
		StatusSuspended, StatusBlacklisted, StatusRejected, StatusChangesRequested,
	} {
		if !validRiderStatus(status) {
			t.Fatalf("%s must be valid", status)
		}
	}
	if validRiderStatus("DELETED") {
		t.Fatal("unknown status must be invalid")
	}
}

// scriptedMatrix returns canned road seconds per leg and falls back to a linear distance so a
// missing leg still has deterministic, finite cost.
type scriptedMatrix struct {
	legs map[string]int64
}

func (m scriptedMatrix) Travel(fromLat, fromLng, toLat, toLng float64) (int64, int64, error) {
	key := fmt.Sprintf("%.2f,%.2f->%.2f,%.2f", fromLat, fromLng, toLat, toLng)
	if v, ok := m.legs[key]; ok {
		return v, v * 10, nil
	}
	metres := math.Abs(toLat-fromLat)*111_000 + math.Abs(toLng-fromLng)*111_000
	return int64(math.Round(metres / 7)), int64(math.Round(metres)), nil
}

func point(lat, lng float64) *float64 { return &lat }

// unitMatrix prices a leg as the sum of absolute coordinate deltas (one "second" per unit), which
// makes the route-optimality assertions below independent of the production Haversine fallback.
type unitMatrix struct{}

func (unitMatrix) Travel(fromLat, fromLng, toLat, toLng float64) (int64, int64, error) {
	seconds := int64(math.Abs(toLat-fromLat) + math.Abs(toLng-fromLng))
	return seconds, seconds, nil
}

func TestPickRiderWithStopsPricesDetour(t *testing.T) {
	matrix := scriptedMatrix{legs: map[string]int64{
		"1.00,1.00->0.00,0.00": 10,
		"0.00,0.00->3.00,3.00": 10,
		"1.00,1.00->3.00,3.00": 5,
		"2.00,2.00->0.00,0.00": 20,
	}}
	candidates := []RiderLocation{
		{Rider: Rider{RiderID: "busy-close", MaxCapacity: 2, CurrentLoad: 1},
			ActiveStops: []Stop{{StopType: "DROP", Latitude: point(1, 1), Longitude: point(1, 1)}}},
		{Rider: Rider{RiderID: "idle-farther", MaxCapacity: 2}, Lat: 2, Lng: 2},
	}
	best, err := PickRiderWithStops(candidates, 0, 0, 3, 3, matrix)
	if err != nil {
		t.Fatalf("pick rider with stops failed: %v", err)
	}
	if best == nil || best.Rider.RiderID != "idle-farther" {
		t.Fatalf("expected the rider with no detour to win, got %+v", best)
	}
}

func TestOptimizeStopSequenceInsertsPickupBeforeDrop(t *testing.T) {
	matrix := scriptedMatrix{}
	existing := []Stop{
		{StopID: "a", Sequence: 1, StopType: "PICKUP", Status: StopPending, Latitude: point(0, 0), Longitude: point(0, 0)},
		{StopID: "b", Sequence: 2, StopType: "DROP", Status: StopPending, Latitude: point(10, 0), Longitude: point(10, 0)},
	}
	pickup := Stop{StopID: "p", StopType: "PICKUP", Status: StopPending, Latitude: point(4, 0), Longitude: point(4, 0)}
	drop := Stop{StopID: "d", StopType: "DROP", Status: StopPending, Latitude: point(6, 0), Longitude: point(6, 0)}
	got, err := OptimizeStopSequence(existing, pickup, drop, matrix)
	if err != nil {
		t.Fatalf("optimize failed: %v", err)
	}
	order := make([]string, len(got))
	for i, s := range got {
		order[i] = s.StopID
		if s.Sequence != i+1 {
			t.Fatalf("sequence not renumbered: %+v", got)
		}
	}
	if fmt.Sprint(order) != "[a p d b]" {
		t.Fatalf("expected pickup/drop inserted into the shortest leg, got %v", order)
	}
}

func TestOptimizeStopSequenceKeepsStartedStopsPinned(t *testing.T) {
	matrix := scriptedMatrix{}
	existing := []Stop{
		{StopID: "a", Sequence: 1, StopType: "PICKUP", Status: StopAtPickup, Latitude: point(0, 0), Longitude: point(0, 0)},
		{StopID: "b", Sequence: 2, StopType: "DROP", Status: StopPending, Latitude: point(10, 0), Longitude: point(10, 0)},
	}
	// Both new stops would be cheaper before `a`, but the rider has already arrived there.
	pickup := Stop{StopID: "p", StopType: "PICKUP", Status: StopPending, Latitude: point(-5, 0), Longitude: point(-5, 0)}
	drop := Stop{StopID: "d", StopType: "DROP", Status: StopPending, Latitude: point(-4, 0), Longitude: point(-4, 0)}
	got, err := OptimizeStopSequence(existing, pickup, drop, matrix)
	if err != nil {
		t.Fatalf("optimize failed: %v", err)
	}
	if got[0].StopID != "a" {
		t.Fatalf("started stop must stay first, got %v", got[0].StopID)
	}
	p, d := -1, -1
	for i, s := range got {
		if s.StopID == "p" {
			p = i
		}
		if s.StopID == "d" {
			d = i
		}
	}
	if p < 0 || d < 0 || p > d {
		t.Fatalf("pickup must precede drop, got pickup=%d drop=%d", p, d)
	}
}

func makeStop(id, orderID, stopType, status string, lat, lng float64) Stop {
	la, ln := lat, lng
	return Stop{
		StopID: id, DeliveryOrderID: orderID, StopType: stopType, Status: status,
		Latitude: &la, Longitude: &ln,
	}
}

func routeIDs(stops []Stop) []string {
	out := make([]string, len(stops))
	for i, s := range stops {
		out[i] = s.StopID
		if s.Sequence != i+1 {
			panic("sequences must be renumbered")
		}
	}
	return out
}

func TestOptimizeGlobalRouteReordersUnstartedAcrossOrders(t *testing.T) {
	// The current sequence visits order A first, but order B is much closer to the rider.
	existing := []Stop{
		makeStop("a-pick", "A", "PICKUP", StopPending, 40, 0),
		makeStop("a-drop", "A", "DROP", StopPending, 50, 0),
		makeStop("b-pick", "B", "PICKUP", StopPending, 5, 0),
		makeStop("b-drop", "B", "DROP", StopPending, 10, 0),
	}
	newPickup := makeStop("c-pick", "C", "PICKUP", StopPending, 20, 0)
	newDrop := makeStop("c-drop", "C", "DROP", StopPending, 25, 0)
	all := append(append(append([]Stop{}, existing...), newPickup), newDrop)

	got, err := OptimizeGlobalRoute(all, 0, 0, unitMatrix{})
	if err != nil {
		t.Fatalf("global optimize failed: %v", err)
	}
	want := []string{"b-pick", "b-drop", "c-pick", "c-drop", "a-pick", "a-drop"}
	if fmt.Sprint(routeIDs(got)) != fmt.Sprint(want) {
		t.Fatalf("global route = %v, want %v", routeIDs(got), want)
	}
	cost := int64(0)
	prevLat, prevLng := 0.0, 0.0
	for _, s := range got {
		leg, _, _ := unitMatrix{}.Travel(prevLat, prevLng, *s.Latitude, *s.Longitude)
		cost += leg
		prevLat, prevLng = *s.Latitude, *s.Longitude
	}
	if cost != 50 {
		t.Fatalf("expected the minimum 50s route, got %ds", cost)
	}
}

func TestOptimizeGlobalRouteKeepsStartedPrefixPinned(t *testing.T) {
	existing := []Stop{
		makeStop("a-pick", "A", "PICKUP", StopAtPickup, 5, 0),
		makeStop("a-drop", "A", "DROP", StopPending, 20, 0),
		makeStop("b-pick", "B", "PICKUP", StopPending, 10, 0),
		makeStop("b-drop", "B", "DROP", StopPending, 30, 0),
	}
	newPickup := makeStop("c-pick", "C", "PICKUP", StopPending, 1, 0)
	newDrop := makeStop("c-drop", "C", "DROP", StopPending, 2, 0)
	all := append(append(append([]Stop{}, existing...), newPickup), newDrop)

	got, err := OptimizeGlobalRoute(all, 0, 0, unitMatrix{})
	if err != nil {
		t.Fatalf("global optimize failed: %v", err)
	}
	if got[0].StopID != "a-pick" {
		t.Fatalf("started stop must stay pinned first, got %v", routeIDs(got))
	}
	want := []string{"a-pick", "c-pick", "c-drop", "b-pick", "a-drop", "b-drop"}
	if fmt.Sprint(routeIDs(got)) != fmt.Sprint(want) {
		t.Fatalf("global route = %v, want %v", routeIDs(got), want)
	}
}

func TestOptimizeGlobalRouteHonoursPickupBeforeDrop(t *testing.T) {
	stops := []Stop{
		makeStop("a-pick", "A", "PICKUP", StopPending, 30, 0),
		makeStop("a-drop", "A", "DROP", StopPending, 5, 0),
		makeStop("b-pick", "B", "PICKUP", StopPending, 10, 0),
		makeStop("b-drop", "B", "DROP", StopPending, 20, 0),
	}
	got, err := OptimizeGlobalRoute(stops, 0, 0, unitMatrix{})
	if err != nil {
		t.Fatalf("global optimize failed: %v", err)
	}
	pos := map[string]int{}
	for i, s := range got {
		pos[s.StopID] = i
	}
	for _, orderID := range []string{"A", "B"} {
		if pos[orderID+"-pick"] > pos[orderID+"-drop"] {
			t.Fatalf("order %s drop visited before pickup: %v", orderID, routeIDs(got))
		}
	}
}

func TestOptimizeGlobalRouteTrivialAndOversize(t *testing.T) {
	if got, err := OptimizeGlobalRoute(nil, 0, 0, nil); err != nil || got != nil {
		t.Fatalf("empty route = (%v, %v)", got, err)
	}
	one := []Stop{makeStop("only", "A", "PICKUP", StopPending, 1, 1)}
	got, err := OptimizeGlobalRoute(one, 0, 0, StraightLineMatrix{})
	if err != nil || len(got) != 1 || got[0].Sequence != 1 {
		t.Fatalf("single stop route = (%v, %v)", got, err)
	}
	many := make([]Stop, maxGlobalRouteStops+1)
	for i := range many {
		many[i] = makeStop(fmt.Sprintf("s%d", i), fmt.Sprintf("O%d", i), "PICKUP", StopPending,
			float64(i+1), 0)
	}
	if _, err := OptimizeGlobalRoute(many, 0, 0, StraightLineMatrix{}); err == nil {
		t.Fatal("oversize route must request the insertion fallback")
	}
	if _, err := OptimizeGlobalRoute(one, 0, 0, nil); err == nil {
		t.Fatal("a nil matrix must be an explicit error, never a silent straight-line estimate")
	}
}

func TestOptimizeGlobalRouteHandlesCapacityLoad(t *testing.T) {
	// Six orders (12 stops): above the five-order four-wheeler cap but still under the solver
	// guard, exercising the largest route a production rider could accumulate. Every drop must follow
	// its pickup and the sequence must be dense.
	stops := make([]Stop, 0, 24)
	for order := 0; order < 6; order++ {
		id := fmt.Sprintf("O%d", order)
		base := float64(order * 2)
		stops = append(stops,
			makeStop(id+"-pick", id, "PICKUP", StopPending, base, 0),
			makeStop(id+"-drop", id, "DROP", StopPending, base+1, 0))
	}
	got, err := OptimizeGlobalRoute(stops, 0, 0, unitMatrix{})
	if err != nil {
		t.Fatalf("12-stop route failed: %v", err)
	}
	if len(got) != len(stops) {
		t.Fatalf("route lost stops: got %d want %d", len(got), len(stops))
	}
	pos := make(map[string]int, len(got))
	for i, s := range got {
		if s.Sequence != i+1 {
			t.Fatalf("sequence not dense: %+v", got)
		}
		pos[s.StopID] = i
	}
	for order := 0; order < 6; order++ {
		id := fmt.Sprintf("O%d", order)
		if pos[id+"-pick"] > pos[id+"-drop"] {
			t.Fatalf("order %s drop before pickup: %v", id, routeIDs(got))
		}
	}
}

func TestEncodePolyline(t *testing.T) {
	stops := []Stop{
		{Latitude: point(38.5, 0), Longitude: point(-120.2, 0)},
		{Latitude: point(40.7, 0), Longitude: point(-120.95, 0)},
		{Latitude: point(43.252, 0), Longitude: point(-126.453, 0)},
	}
	if got, want := EncodePolyline(stops), "_p~iF~ps|U_ulLnnqC_mqNvxq`@"; got != want {
		t.Fatalf("polyline = %q, want %q", got, want)
	}
}

func TestValidateProfile(t *testing.T) {
	valid := updateMeRequest{Email: " Ravi@Example.COM ", VehicleType: " two_wheeler ", MaxCapacity: 3, HubZone: " Madhapur "}
	if msg, ok := validateProfile(&valid, 0); !ok {
		t.Fatalf("valid profile rejected: %s", msg)
	}
	if valid.Email != "ravi@example.com" || valid.VehicleType != VehicleTwoWheeler || valid.HubZone != "Madhapur" {
		t.Fatalf("profile not normalized: %+v", valid)
	}
	badEmail := updateMeRequest{Email: "ravi@", VehicleType: VehicleTwoWheeler, MaxCapacity: 2, HubZone: "Madhapur"}
	if _, ok := validateProfile(&badEmail, 0); ok {
		t.Fatal("invalid email must be rejected")
	}
	// The two-wheeler cap is 3, so 2 of 3 is a valid profile edit and 4 is rejected.
	overTwoWheeler := updateMeRequest{Email: "ravi@example.com", VehicleType: VehicleTwoWheeler, MaxCapacity: 4, HubZone: "Madhapur"}
	if _, ok := validateProfile(&overTwoWheeler, 0); ok {
		t.Fatal("a two-wheeler must not claim 4 orders")
	}
	// A bicycle is capped at 2: 3 is rejected, 2 is accepted.
	overBicycle := updateMeRequest{Email: "ravi@example.com", VehicleType: VehicleBicycle, MaxCapacity: 3, HubZone: "Madhapur"}
	if _, ok := validateProfile(&overBicycle, 0); ok {
		t.Fatal("a bicycle must not claim 3 orders")
	}
	atBicycleCap := updateMeRequest{Email: "ravi@example.com", VehicleType: VehicleBicycle, MaxCapacity: 2, HubZone: "Madhapur"}
	if msg, ok := validateProfile(&atBicycleCap, 0); !ok {
		t.Fatalf("a bicycle at its 2-order cap must be accepted: %s", msg)
	}
	overCar := updateMeRequest{Email: "ravi@example.com", VehicleType: VehicleFourWheeler, MaxCapacity: 5, HubZone: "Madhapur"}
	if _, ok := validateProfile(&overCar, 0); ok {
		t.Fatal("a four-wheeler must not claim 5 orders")
	}
	belowLoad := updateMeRequest{Email: "ravi@example.com", VehicleType: VehicleTwoWheeler, MaxCapacity: 1, HubZone: "Madhapur"}
	if _, ok := validateProfile(&belowLoad, 2); ok {
		t.Fatal("capacity below the current load must be rejected")
	}
	emptyZone := updateMeRequest{Email: "ravi@example.com", VehicleType: VehicleTwoWheeler, MaxCapacity: 2, HubZone: "  "}
	if _, ok := validateProfile(&emptyZone, 0); ok {
		t.Fatal("empty hub zone must be rejected")
	}
}

// TestGeofenceViolation pins the radius rule the /delivery/* arrival and completion gates apply.
func TestGeofenceViolation(t *testing.T) {
	const metersPerDegree = 111194.93 // one degree of latitude at the haversine earth radius
	lat, lng := 17.4483, 78.3915      // Hitech City, Hyderabad
	heartbeat := func(offsetMeters float64) *Heartbeat {
		return &Heartbeat{RiderID: "rider-1", Latitude: lat + offsetMeters/metersPerDegree, Longitude: lng}
	}
	stop := &Stop{StopID: "stop-1", Latitude: &lat, Longitude: &lng}

	cases := []struct {
		name   string
		hb     *Heartbeat
		stop   *Stop
		limit  float64
		refuse bool
	}{
		{"inside the radius passes", heartbeat(200), stop, 250, false},
		{"just inside the limit passes", heartbeat(249), stop, 250, false},
		{"just outside the limit is refused", heartbeat(251), stop, 250, true},
		{"far away is refused", heartbeat(5000), stop, 250, true},
		{"a wider configured limit admits the same rider", heartbeat(251), stop, 300, false},
		{"no heartbeat cannot be judged", nil, stop, 250, false},
		{"stop without coordinates cannot be judged", heartbeat(5000), &Stop{StopID: "stop-2"}, 250, false},
		{"a disabled limit allows anything", heartbeat(5000), stop, 0, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := geofenceViolation(tc.hb, tc.stop, tc.limit)
			if (got != nil) != tc.refuse {
				t.Fatalf("violation=%v, want refused=%v", got, tc.refuse)
			}
		})
	}

	violation := geofenceViolation(heartbeat(1000), stop, 250)
	if violation == nil || violation.StopID != "stop-1" {
		t.Fatalf("violation must name the stop: %+v", violation)
	}
	if violation.Distance < 990 || violation.Distance > 1010 {
		t.Fatalf("distance %.1f m should be ~1000 m", violation.Distance)
	}
	if violation.Limit != 250 {
		t.Fatalf("limit = %.0f, want 250", violation.Limit)
	}
}

// TestCheckGeofenceWithoutLiveFix pins that a rider with no heartbeat is never refused on a guess.
func TestCheckGeofenceWithoutLiveFix(t *testing.T) {
	h := NewHandler(nil, nil, nil, nil, nil, nil, 5)
	if err := h.checkGeofence(context.Background(), "rider-1", "stop-1"); err != nil {
		t.Fatalf("no heartbeat must not refuse: %v", err)
	}
	h.WithGeofenceMaxMeters(0)
	if err := h.checkGeofence(context.Background(), "rider-1", "stop-1"); err != nil {
		t.Fatalf("a disabled gate must not refuse: %v", err)
	}
}

// TestWriteErrMapsGeofenceRefusal pins the 422 domain code the rider app renders.
func TestWriteErrMapsGeofenceRefusal(t *testing.T) {
	h := &Handler{}
	for _, err := range []error{
		&GeofenceError{StopID: "stop-1", Distance: 812.4, Limit: 250},
		fmt.Errorf("arrival gate: %w", &GeofenceError{StopID: "stop-1", Distance: 812.4, Limit: 250}),
	} {
		rec := httptest.NewRecorder()
		h.writeErr(rec, err)
		if rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("%v: status = %d, want 422", err, rec.Code)
		}
		var body httpx.Error
		if decodeErr := json.Unmarshal(rec.Body.Bytes(), &body); decodeErr != nil {
			t.Fatalf("decode body: %v", decodeErr)
		}
		if body.Code != "geofence_too_far" {
			t.Fatalf("code = %q, want geofence_too_far", body.Code)
		}
		if !strings.Contains(body.Error, "812") || !strings.Contains(body.Error, "250") {
			t.Fatalf("message must name both distances: %q", body.Error)
		}
	}
}

// TestRiderOrderNeverCarriesLineItems pins the rider privacy contract: the parcel's contents never
// leave the server. Riders get names, addresses, phones, payment mode and the COD amount only.
func TestRiderOrderNeverCarriesLineItems(t *testing.T) {
	raw, err := json.Marshal(Order{
		OrderID:         "dord-1",
		CustomerOrderID: "ord-1",
		PaymentMethod:   "COD",
		PaymentRequired: true,
		Stops: []Stop{{
			StopID: "stop-1", StopType: "DROP", Status: StopAtCustomer,
			CustomerName: "Asha", Address: "12 Beach Rd, Karaikal", CustomerPhone: "9876543210",
		}},
	})
	if err != nil {
		t.Fatalf("marshal rider order: %v", err)
	}
	var wire map[string]any
	if err := json.Unmarshal(raw, &wire); err != nil {
		t.Fatalf("decode rider order: %v", err)
	}
	for _, forbidden := range []string{"items", "orderItems", "lines"} {
		if _, ok := wire[forbidden]; ok {
			t.Fatalf("rider order payload must not carry %q: %s", forbidden, raw)
		}
	}
	for _, required := range []string{"orderId", "paymentMethod", "paymentRequired"} {
		if _, ok := wire[required]; !ok {
			t.Fatalf("rider order payload must carry %q: %s", required, raw)
		}
	}
	stops, _ := wire["stops"].([]any)
	if len(stops) != 1 {
		t.Fatalf("rider order must carry its stops: %s", raw)
	}
	stop, _ := stops[0].(map[string]any)
	for _, required := range []string{"customerName", "address", "stopType"} {
		if _, ok := stop[required]; !ok {
			t.Fatalf("drop stop must carry %q: %s", required, raw)
		}
	}
}

// TestNormalizeRTOReason keeps a failed handover explainable in the console and seller screens.
func TestNormalizeRTOReason(t *testing.T) {
	cases := map[string]string{
		"":                       "customer unreachable",
		"   ":                    "customer unreachable",
		"no":                     "customer unreachable",
		"  phone switched off  ": "phone switched off",
		strings.Repeat("x", 260): strings.Repeat("x", 200),
	}
	for in, want := range cases {
		if got := normalizeRTOReason(in); got != want {
			t.Fatalf("normalizeRTOReason(%q) = %q, want %q", in, got, want)
		}
	}
}
