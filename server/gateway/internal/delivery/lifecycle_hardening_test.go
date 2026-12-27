package delivery

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/jackc/pgx/v5/pgxpool"
)

func seedLifecycleRider(t *testing.T, pool *pgxpool.Pool, tag string, available bool, staleHeartbeat bool) (riderID, phone string) {
	t.Helper()
	sfx := shortID()
	riderID = "rider-life-" + tag + "-" + sfx
	digits := fmt.Sprintf("%d", time.Now().UnixNano())
	phone = "+9198" + digits[len(digits)-8:]
	heartbeat := "now()"
	if staleHeartbeat {
		heartbeat = "now() - interval '10 minutes'"
	}
	if _, err := pool.Exec(context.Background(), `
		insert into delivery.delivery_boys
		  (rider_id, user_id, phone, full_name, state_code, hub_zone, city, pincode,
		   vehicle_type, max_capacity, status, is_available, current_load, last_heartbeat_at)
		values ($1,$2,$3,'Lifecycle Rider','KA','HUB','Bengaluru','560001',
		   'TWO_WHEELER',2,$4,$5,0,`+heartbeat+`)`,
		riderID, "user-life-"+sfx, phone, StatusActive, available); err != nil {
		t.Fatalf("seed lifecycle rider: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from delivery.delivery_boys where rider_id=$1`, riderID)
	})
	return riderID, phone
}

// TestSetAvailabilityRejectsDirectOnline pins that the legacy availability route cannot flip
// is_available on and skip the go-online gates (status, gig, geofence, QR, face check).
func TestSetAvailabilityRejectsDirectOnline(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	h := NewHandler(repo, nil, nil, nil, nil, nil, 5)
	_, phone := seedLifecycleRider(t, pool, "gate", false, false)

	req := httptest.NewRequest(http.MethodPut, "/delivery/availability", strings.NewReader(`{"available":true}`))
	req = req.WithContext(auth.WithIdentity(req.Context(), auth.Identity{Phone: phone, Role: "DELIVERY"}))
	rec := httptest.NewRecorder()
	h.setAvailability(rec, req)

	if rec.Code != http.StatusConflict {
		t.Fatalf("available:true status = %d, want 409; body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "use_go_online_gate") {
		t.Fatalf("available:true body = %s, want use_go_online_gate", rec.Body.String())
	}
	var available bool
	if err := pool.QueryRow(context.Background(),
		`select is_available from delivery.delivery_boys where phone=$1`, phone).Scan(&available); err != nil {
		t.Fatalf("read is_available: %v", err)
	}
	if available {
		t.Fatalf("rider is_available flipped to true through the legacy route")
	}
}

// TestSetAvailabilityAllowsOffline pins that available:false still works and clears the flag.
func TestSetAvailabilityAllowsOffline(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	h := NewHandler(repo, nil, nil, nil, nil, nil, 5)
	_, phone := seedLifecycleRider(t, pool, "off", true, false)

	req := httptest.NewRequest(http.MethodPut, "/delivery/availability", strings.NewReader(`{"available":false}`))
	req = req.WithContext(auth.WithIdentity(req.Context(), auth.Identity{Phone: phone, Role: "DELIVERY"}))
	rec := httptest.NewRecorder()
	h.setAvailability(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("available:false status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	var available bool
	if err := pool.QueryRow(context.Background(),
		`select is_available from delivery.delivery_boys where phone=$1`, phone).Scan(&available); err != nil {
		t.Fatalf("read is_available: %v", err)
	}
	if available {
		t.Fatalf("available:false did not clear is_available")
	}
}

// TestGoOnlineGateIgnoresDeprecatedZoneQR pins the removal of the zone QR gate: a zone whose
// historical qr_scan_required/qr_token_hash columns are still set no longer blocks go-online, and
// a clean gate flips is_available on without any QR token from the client.
func TestGoOnlineGateIgnoresDeprecatedZoneQR(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	h := NewHandler(repo, nil, nil, nil, nil, nil, 5)
	ctx := context.Background()

	riderID, phone := seedLifecycleRider(t, pool, "goon", false, false)
	zoneID := "zone-life-" + shortID()
	zoneCode := "ZL" + shortID()
	token := "store-qr-" + shortID()
	sum := sha256.Sum256([]byte(token))
	hash := hex.EncodeToString(sum[:])
	if _, err := pool.Exec(ctx, `
		insert into delivery.zones
		  (zone_code, zone_name, district_code, state_code, h3_cells, is_active, zone_id,
		   qr_scan_required, base_store_latitude, base_store_longitude, login_radius_m, qr_token_hash)
		select $1, 'Lifecycle Gate Zone', district_code, state_code, '{}'::text[], true, $2,
		   true, 12.9716, 77.5946, 5000, $3
		  from delivery.zones where district_code is not null and zone_id is not null limit 1`,
		zoneCode, zoneID, hash); err != nil {
		t.Fatalf("seed gate zone: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from delivery.zones where zone_code=$1`, zoneCode)
	})
	if _, err := pool.Exec(ctx, `
		update delivery.delivery_boys
		   set zone_id=$2, face_check_required=false, face_verified_at=now()
		 where rider_id=$1`, riderID, zoneID); err != nil {
		t.Fatalf("attach rider to gate zone: %v", err)
	}
	ist := time.FixedZone("IST", 5*3600+1800)
	now := time.Now().In(ist)
	bookingID := "book-life-" + shortID()
	if _, err := pool.Exec(ctx, `
		insert into delivery.rider_slot_bookings (booking_id, rider_id, slot_date, slot_hour, status, zone_id)
		values ($1,$2,$3::date,$4,'BOOKED',$5)`,
		bookingID, riderID, now.Format("2006-01-02"), now.Hour(), zoneID); err != nil {
		t.Fatalf("seed booked gig: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from delivery.rider_slot_bookings where booking_id=$1`, bookingID)
	})

	goOnline := func(body string) goOnlineResponse {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/delivery/go-online", strings.NewReader(body))
		req = req.WithContext(auth.WithIdentity(req.Context(), auth.Identity{Phone: phone, Role: "DELIVERY"}))
		rec := httptest.NewRecorder()
		h.goOnline(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("go-online status = %d, body=%s", rec.Code, rec.Body.String())
		}
		var res goOnlineResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
			t.Fatalf("decode go-online: %v", err)
		}
		return res
	}

	noQR := goOnline(`{"latitude":12.9716,"longitude":77.5946}`)
	if noQR.Status != GoOnlineReady || !noQR.Online {
		t.Fatalf("without QR status = %s online=%v, want %s (zone QR must not gate)", noQR.Status, noQR.Online, GoOnlineReady)
	}
	var available bool
	if err := pool.QueryRow(ctx,
		`select is_available from delivery.delivery_boys where rider_id=$1`, riderID).Scan(&available); err != nil {
		t.Fatalf("read is_available: %v", err)
	}
	if !available {
		t.Fatalf("READY go-online did not set is_available")
	}
	_ = token
}

// TestSweepGhostRidersSkipsRTO pins that a stale-heartbeat rider on a return trip (RTO) is not
// swept offline, while an equally stale rider with no order is.
func TestSweepGhostRidersSkipsRTO(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	rtoRider, _ := seedLifecycleRider(t, pool, "rto", true, true)
	ghostRider, _ := seedLifecycleRider(t, pool, "ghost", true, true)

	orderID := "dlv-life-" + shortID()
	if _, err := pool.Exec(ctx, `
		insert into delivery.delivery_orders
		  (order_id, customer_order_id, store_id, rider_id, status, route_sequence)
		values ($1,$2,'store-life',$3,'RTO'::delivery_order_status,'[]'::jsonb)`,
		orderID, "co-life-"+shortID(), rtoRider); err != nil {
		t.Fatalf("seed RTO order: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from delivery.delivery_orders where order_id=$1`, orderID)
	})

	swept, err := repo.SweepGhostRiders(ctx, 300*time.Second)
	if err != nil {
		t.Fatalf("SweepGhostRiders: %v", err)
	}
	inSwept := map[string]bool{}
	for _, g := range swept {
		inSwept[g.RiderID] = true
	}
	if inSwept[rtoRider] {
		t.Fatalf("rider on an RTO order was swept offline")
	}
	if !inSwept[ghostRider] {
		t.Fatalf("stale rider with no active order was not swept")
	}
	var rtoAvailable, ghostAvailable bool
	if err := pool.QueryRow(ctx, `select is_available from delivery.delivery_boys where rider_id=$1`, rtoRider).Scan(&rtoAvailable); err != nil {
		t.Fatalf("read RTO rider availability: %v", err)
	}
	if err := pool.QueryRow(ctx, `select is_available from delivery.delivery_boys where rider_id=$1`, ghostRider).Scan(&ghostAvailable); err != nil {
		t.Fatalf("read ghost rider availability: %v", err)
	}
	if !rtoAvailable {
		t.Fatalf("RTO rider is_available flipped to false")
	}
	if ghostAvailable {
		t.Fatalf("ghost rider stayed available after sweep")
	}
}
