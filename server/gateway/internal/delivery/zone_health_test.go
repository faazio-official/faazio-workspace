package delivery

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// fmtMinutes renders an optional stage average for a test message: "nil" for no samples.
func fmtMinutes(v *float64) string {
	if v == nil {
		return "nil"
	}
	return fmt.Sprintf("%.1fm", *v)
}

// TestStageAverageNoSamplesIsNull pins the "—" case: a stage with nothing in the two-hour window
// is nil, never a fabricated 0m, so the Stage Breakdown strip can say "no samples" honestly.
func TestStageAverageNoSamplesIsNull(t *testing.T) {
	if got := stageAverage(nil); got != nil {
		t.Errorf("stageAverage(nil) = %v, want nil", *got)
	}
	if got := stageAverage([]float64{}); got != nil {
		t.Errorf("stageAverage(empty) = %v, want nil", *got)
	}
}

// TestStageAverageRealTimestamps averages real staged timestamps: two accepted→arrived pickups
// of 1.5 and 4.5 minutes answer 3.0, and a clock-skewed negative sample cannot drag the mean
// below zero (it contributes 0, it is never dropped).
func TestStageAverageRealTimestamps(t *testing.T) {
	base := time.Date(2026, 1, 5, 12, 0, 0, 0, time.UTC)
	accepted := base
	arrivedA := accepted.Add(90 * time.Second)
	arrivedB := accepted.Add(4*time.Minute + 30*time.Second)
	samples := []float64{
		arrivedA.Sub(accepted).Minutes(),
		arrivedB.Sub(accepted).Minutes(),
	}
	got := stageAverage(samples)
	if got == nil {
		t.Fatal("stageAverage(2 samples) = nil, want 3.0")
	}
	if *got != 3.0 {
		t.Errorf("stageAverage = %v, want 3.0", *got)
	}

	skewed := stageAverage([]float64{-2, 6})
	if skewed == nil || *skewed != 3.0 {
		t.Errorf("stageAverage(-2, 6) = %s, want 3.0 ((-2 clamped to 0 + 6) / 2)", fmtMinutes(skewed))
	}
}

// TestZoneHealthStageAndTrendIndexes pins the row → slot maps: the four stage names each land
// in their own slot, and the trend is oldest-first so bucket 7 (the furthest back) is index 0.
func TestZoneHealthStageAndTrendIndexes(t *testing.T) {
	for stage, want := range map[string]int{"O2A": 0, "KPT": 1, "FM": 2, "LM": 3, "XX": -1} {
		if got := zoneHealthStageIndex(stage); got != want {
			t.Errorf("zoneHealthStageIndex(%q) = %d, want %d", stage, got, want)
		}
	}
	if got := zoneHealthTrendIndex(0); got != zoneHealthMaxBuckets-1 {
		t.Errorf("trend index for the most recent bucket = %d, want %d", got, zoneHealthMaxBuckets-1)
	}
	if got := zoneHealthTrendIndex(zoneHealthMaxBuckets - 1); got != 0 {
		t.Errorf("trend index for the oldest bucket = %d, want 0", got)
	}
	if got := zoneHealthTrendIndex(zoneHealthMaxBuckets + 3); got != -1 {
		t.Errorf("out-of-window bucket = %d, want -1", got)
	}
}

// TestZoneStatusAllowsAllocation pins which zones take a manual allocation without an override:
// only the two the platform has opened. DRAFT, PAUSED, ARCHIVED and no zone all need the flag.
func TestZoneStatusAllowsAllocation(t *testing.T) {
	for status, want := range map[string]bool{
		"LIVE":        true,
		"SOFT_LAUNCH": true,
		"live":        true,
		"DRAFT":       false,
		"PAUSED":      false,
		"ARCHIVED":    false,
		"":            false,
	} {
		if got := zoneStatusAllowsAllocation(status); got != want {
			t.Errorf("zoneStatusAllowsAllocation(%q) = %v, want %v", status, got, want)
		}
	}
}

// TestNewZoneHealthEmptyShape pins the empty wire shape: a zone with no data answers zero
// counts, null stage averages (rendered "—"), an 8-slot zeroed trend and empty arrays instead
// of missing fields, so the inspector never has to defend against undefined.
func TestNewZoneHealthEmptyShape(t *testing.T) {
	health := newZoneHealth(AdminZone{ZoneID: "zn-1", ZoneCode: "TCH-Z1", Status: "DRAFT"}, 120)
	if health.WindowMinutes != 120 || health.CancellationBucket != 15 {
		t.Errorf("window/bucket = %d/%d, want 120/15", health.WindowMinutes, health.CancellationBucket)
	}
	if len(health.CancellationTrend) != zoneHealthMaxBuckets {
		t.Errorf("trend slots = %d, want %d", len(health.CancellationTrend), zoneHealthMaxBuckets)
	}
	for i, n := range health.CancellationTrend {
		if n != 0 {
			t.Errorf("trend[%d] = %d, want 0", i, n)
		}
	}
	if !health.KPTApproximate {
		t.Error("KPT must stay flagged approximate until a packed_at column exists")
	}
	raw, err := json.Marshal(health)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	for _, field := range []string{
		`"o2aMinutes":null`, `"kptMinutes":null`, `"fmMinutes":null`, `"lmMinutes":null`,
		`"liveOrders":0`, `"ordersPerHour":0`, `"unassignedOrders":0`, `"freeRiders":0`, `"busyRiders":0`,
		`"cancellations":0`, `"codCollectedPaisa":0`, `"riders":[]`, `"history":[]`,
	} {
		if !strings.Contains(string(raw), field) {
			t.Errorf("empty health JSON is missing %s: %s", field, raw)
		}
	}
}

// TestZoneHealthNoRowsAndRealTimestamps drives the health read against Postgres: a brand-new
// zone answers zero counts and null stage averages, and once a job carries real accepted /
// arrived / completed stamps the FM and LM averages come back in minutes. The stage samples
// with no row behind them (O2A, KPT from checkout.orders) stay nil rather than 0.
func TestZoneHealthNoRowsAndRealTimestamps(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	var district, state string
	if err := pool.QueryRow(ctx, `
		select district_code, state_code from admins.district_master order by district_code limit 1`).
		Scan(&district, &state); err != nil {
		t.Fatalf("no district to attach a test zone to: %v", err)
	}

	sfx := fmt.Sprintf("%d", time.Now().UnixNano())
	zoneID := "zn-health-" + sfx
	riderID := "rider-health-" + sfx
	orderID := "dlv-health-" + sfx
	cell := "cell-health-" + sfx

	if _, err := pool.Exec(ctx, `
		insert into delivery.zones
		  (zone_code, zone_id, zone_name, district_code, state_code, is_active, status, resolution)
		values ($1,$2,'Health Test Zone',$3,$4,true,'LIVE',7)`,
		"Z-"+sfx, zoneID, district, state); err != nil {
		t.Fatalf("fatal error seeding the test zone: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from delivery.delivery_orders where order_id=$1`, orderID)
		_, _ = pool.Exec(context.Background(), `delete from delivery.delivery_boys where rider_id=$1`, riderID)
		_, _ = pool.Exec(context.Background(), `delete from delivery.zones where zone_id=$1`, zoneID)
	})
	if _, err := pool.Exec(ctx, `
		insert into delivery.zone_h3_cells (h3_cell, zone_id, resolution)
		values ($1,$2,7)`, cell, zoneID); err != nil {
		t.Fatalf("fatal error seeding the zone cell: %v", err)
	}
	// Phone is unique on delivery_boys, so the seeded rider takes a per-run number. user_id stays
	// the value the other delivery fixtures seed, so no identity link is invented.
	phone := "+9198" + sfx[len(sfx)-8:]
	if _, err := pool.Exec(ctx, `
		insert into delivery.delivery_boys
		  (rider_id, user_id, zone_id, phone, full_name, state_code, hub_zone, city, pincode,
		   vehicle_type, max_capacity, status, is_available, current_load)
		values ($1,'user-1',$2,$3,'Health Rider',$4,'HUB','Bengaluru','560001',
		   'TWO_WHEELER',2,$5,true,0)`,
		riderID, zoneID, phone, state, StatusActive); err != nil {
		t.Fatalf("fatal error seeding the zone rider: %v", err)
	}

	zone := AdminZone{ZoneID: zoneID, ZoneCode: "Z-" + sfx, DistrictCode: district, StateCode: state, Status: "LIVE"}

	// Each step is its own subtest, so a red run names the step that broke instead of only the
	// test, and every failure carries the driver's error text (the CI log grep surfaces any line
	// holding "fatal error", which is where the Postgres message lands).
	t.Run("empty_read", func(t *testing.T) {
		empty, err := repo.ZoneHealth(ctx, zone, zoneHealthWindowMinutes)
		if err != nil {
			t.Fatalf("fatal error in the zone health read (no rows): %v", err)
		}
		if empty.LiveOrders != 0 || empty.UnassignedOrders != 0 || empty.BusyRiders != 0 || empty.Cancellations != 0 {
			t.Errorf("empty zone counts = %+v, want all 0", empty)
		}
		if empty.O2AMinutes != nil || empty.KPTMinutes != nil || empty.FMMinutes != nil || empty.LMMinutes != nil {
			t.Errorf("empty zone stage averages = %s/%s/%s/%s, want nil",
				fmtMinutes(empty.O2AMinutes), fmtMinutes(empty.KPTMinutes),
				fmtMinutes(empty.FMMinutes), fmtMinutes(empty.LMMinutes))
		}
		if empty.FreeRiders != 1 {
			t.Errorf("free riders = %d, want 1 (the seeded available rider)", empty.FreeRiders)
		}
		if empty.CODCollectedPaisa != 0 {
			t.Errorf("codCollectedPaisa = %d, want 0 before any collection", empty.CODCollectedPaisa)
		}
	})

	now := time.Now().UTC().Truncate(time.Second)
	acceptedAt := now.Add(-30 * time.Minute)
	arrivedAt := acceptedAt.Add(1 * time.Minute)    // FM = 1 min
	pickupDoneAt := acceptedAt.Add(2 * time.Minute)
	completedAt := pickupDoneAt.Add(3 * time.Minute) // LM = 3 min
	t.Run("seed_order", func(t *testing.T) {
		if _, err := pool.Exec(ctx, `
			insert into delivery.delivery_orders
			  (order_id, customer_order_id, store_id, rider_id, status, route_sequence, zone_id,
			   payment_mode, collected_mode, collected_amount_paisa, payment_method, payment_required,
			   payment_received, assigned_at, accepted_at, completed_at)
			values ($1,$2,'store-health',$3,'ROUTE_COMPLETE'::delivery_order_status,'[]'::jsonb,$4,
			   'COD_CASH','CASH',5000,'COD',true,true,$5,$6,$7)`,
			orderID, "co-health-"+sfx, riderID, zoneID, acceptedAt, acceptedAt, completedAt); err != nil {
			t.Fatalf("fatal error seeding the delivery order: %v", err)
		}
		if _, err := pool.Exec(ctx, `
			insert into delivery.delivery_stops
			  (stop_id, delivery_order_id, sequence, stop_type, status, arrived_at, completed_at)
			values ($1,$2,1,'PICKUP'::delivery_stop_type,'PICKED_UP'::delivery_stop_status,$3,$4)`,
			"stop-p-"+sfx, orderID, arrivedAt, pickupDoneAt); err != nil {
			t.Fatalf("fatal error seeding the pickup stop: %v", err)
		}
	})

	t.Run("timestamp_read", func(t *testing.T) {
		filled, err := repo.ZoneHealth(ctx, zone, zoneHealthWindowMinutes)
		if err != nil {
			t.Fatalf("fatal error in the zone health read (with timestamps): %v", err)
		}
		// The job is ROUTE_COMPLETE, so it is closed: the live count stays 0 while the stage
		// averages read the timestamps that just landed.
		if filled.LiveOrders != 0 {
			t.Errorf("live orders = %d, want 0 for a closed job", filled.LiveOrders)
		}
		if filled.FMMinutes == nil || *filled.FMMinutes != 1 {
			t.Errorf("fmMinutes = %s, want 1m", fmtMinutes(filled.FMMinutes))
		}
		if filled.LMMinutes == nil || *filled.LMMinutes != 3 {
			t.Errorf("lmMinutes = %s, want 3m", fmtMinutes(filled.LMMinutes))
		}
		if filled.O2AMinutes != nil || filled.KPTMinutes != nil {
			t.Errorf("o2a/kpt = %s/%s, want nil (no checkout.orders row in this zone)",
				fmtMinutes(filled.O2AMinutes), fmtMinutes(filled.KPTMinutes))
		}
		if filled.CODCollectedPaisa != 5000 {
			t.Errorf("codCollectedPaisa = %d, want 5000", filled.CODCollectedPaisa)
		}
		if len(filled.CODByRider) != 1 || filled.CODByRider[0].RiderID != riderID {
			t.Errorf("codByRider = %+v, want one row for %s", filled.CODByRider, riderID)
		}
		if !filled.CODHandoverPending {
			t.Error("COD must be flagged handover-pending: no cash-handover ledger exists yet")
		}
	})
}

// TestZoneOrdersPerHourAndOnlineRiders drives the rolling 60-minute orders/hr and the online /
// free rider counters against Postgres: only orders placed in the zone over the last hour and
// not cancelled count toward ordersPerHour, an order two hours old is outside the window, and
// the zone list + detail carry the same free, online and orders/hr figures the health read does.
func TestZoneOrdersPerHourAndOnlineRiders(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	var district, state string
	if err := pool.QueryRow(ctx, `
		select district_code, state_code from admins.district_master order by district_code limit 1`).
		Scan(&district, &state); err != nil {
		t.Fatalf("no district to attach a test zone to: %v", err)
	}

	sfx := fmt.Sprintf("%d", time.Now().UnixNano())
	zoneID := "zn-oph-" + sfx
	cell := "cell-oph-" + sfx
	freeRider := "rider-oph-free-" + sfx
	busyRider := "rider-oph-busy-" + sfx
	recentOrder := "co-oph-recent-" + sfx
	oldOrder := "co-oph-old-" + sfx
	cancelledOrder := "co-oph-cancel-" + sfx

	if _, err := pool.Exec(ctx, `
		insert into delivery.zones
		  (zone_code, zone_id, zone_name, district_code, state_code, is_active, status, resolution)
		values ($1,$2,'Orders PH Test Zone',$3,$4,true,'LIVE',7)`,
		"Z-"+sfx, zoneID, district, state); err != nil {
		t.Fatalf("fatal error seeding the orders/hr test zone: %v", err)
	}
	t.Cleanup(func() {
		for _, orderID := range []string{recentOrder, oldOrder, cancelledOrder} {
			_, _ = pool.Exec(context.Background(), `delete from checkout.orders where order_id=$1`, orderID)
		}
		_, _ = pool.Exec(context.Background(), `delete from delivery.delivery_boys where rider_id = any($1)`,
			[]string{freeRider, busyRider})
		_, _ = pool.Exec(context.Background(), `delete from delivery.zones where zone_id=$1`, zoneID)
	})
	if _, err := pool.Exec(ctx, `
		insert into delivery.zone_h3_cells (h3_cell, zone_id, resolution)
		values ($1,$2,7)`, cell, zoneID); err != nil {
		t.Fatalf("fatal error seeding the orders/hr zone cell: %v", err)
	}
	seedRider := func(riderID, phone string, available bool, load int) {
		t.Helper()
		if _, err := pool.Exec(ctx, `
			insert into delivery.delivery_boys
			  (rider_id, user_id, zone_id, phone, full_name, state_code, hub_zone, city, pincode,
			   vehicle_type, max_capacity, status, is_available, current_load)
			values ($1,'user-1',$2,$3,'Orders PH Rider',$4,'HUB','Bengaluru','560001',
			   'TWO_WHEELER',2,$5,$6,$7)`,
			riderID, zoneID, phone, state, StatusActive, available, load); err != nil {
			t.Fatalf("fatal error seeding the orders/hr rider: %v", err)
		}
	}
	seedRider(freeRider, "+9197"+sfx[len(sfx)-8:], true, 0)
	seedRider(busyRider, "+9196"+sfx[len(sfx)-8:], false, 1)

	now := time.Now().UTC()
	seedOrder := func(orderID string, placedAt time.Time, status string) {
		t.Helper()
		// Only a cancelled order carries a status_date (the transition that stamps the
		// cancellation window); an open order leaves it null.
		var statusDate any
		if status == "Cancelled" {
			statusDate = placedAt
		}
		if _, err := pool.Exec(ctx, `
			insert into checkout.orders
			  (order_id, order_number, user_id, placed_at, status, total_paisa, delivery_zone_id,
			   status_date)
			values ($1,$2,'user-1',$3,$4::order_status,1000,$5,$6)`,
			orderID, "#"+orderID, placedAt, status, cell, statusDate); err != nil {
			t.Fatalf("fatal error seeding the orders/hr checkout order: %v", err)
		}
	}
	seedOrder(recentOrder, now.Add(-10*time.Minute), "Processing")
	seedOrder(oldOrder, now.Add(-2*time.Hour), "Processing")
	seedOrder(cancelledOrder, now.Add(-5*time.Minute), "Cancelled")

	zone := AdminZone{ZoneID: zoneID, ZoneCode: "Z-" + sfx, DistrictCode: district, StateCode: state, Status: "LIVE"}

	t.Run("zone_health", func(t *testing.T) {
		health, err := repo.ZoneHealth(ctx, zone, zoneHealthWindowMinutes)
		if err != nil {
			t.Fatalf("fatal error in the zone health read: %v", err)
		}
		if health.OrdersPerHour != 1 {
			t.Errorf("ordersPerHour = %d, want 1 (only the recent non-cancelled order)", health.OrdersPerHour)
		}
		// checkout.orders.order_status stores the label 'Cancelled' (mixed case), so this pins
		// the health read's cancellation count and trend to the real enum label.
		if health.Cancellations != 1 {
			t.Errorf("cancellations = %d, want 1 (the seeded Cancelled order)", health.Cancellations)
		}
	})

	t.Run("zone_list", func(t *testing.T) {
		zones, err := repo.AdminZones(ctx, district, state, 10, nil)
		if err != nil {
			t.Fatalf("fatal error in the zone list read: %v", err)
		}
		var found *AdminZone
		for i := range zones {
			if zones[i].ZoneID == zoneID {
				found = &zones[i]
				break
			}
		}
		if found == nil {
			t.Fatalf("zone %s missing from AdminZones", zoneID)
		}
		if found.FreeRiders != 1 {
			t.Errorf("list freeRiders = %d, want 1 (the available rider)", found.FreeRiders)
		}
		if found.RidersOnline != 2 {
			t.Errorf("list ridersOnline = %d, want 2 (both ACTIVE riders)", found.RidersOnline)
		}
		if found.OrdersPerHour != 1 {
			t.Errorf("list ordersPerHour = %d, want 1 (only the recent non-cancelled order)", found.OrdersPerHour)
		}
	})

	t.Run("zone_detail", func(t *testing.T) {
		detail, err := repo.AdminZoneByID(ctx, zoneID)
		if err != nil {
			t.Fatalf("fatal error in the zone detail read: %v", err)
		}
		if detail.FreeRiders != 1 || detail.RidersOnline != 2 || detail.OrdersPerHour != 1 {
			t.Errorf("detail free/online/ordersPerHour = %d/%d/%d, want 1/2/1",
				detail.FreeRiders, detail.RidersOnline, detail.OrdersPerHour)
		}
	})
}
