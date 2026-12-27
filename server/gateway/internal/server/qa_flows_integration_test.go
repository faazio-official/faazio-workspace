package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/geo"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/jackc/pgx/v5/pgxpool"
)

// flowEnv is the shared fixture for the cross-app flow tests: one in-stock product in an open store
// whose state/coordinates drive dispatch, plus the real gateway router and Postgres pool.
type flowEnv struct {
	h         http.Handler
	pool      *pgxpool.Pool
	productID string
	storeID   string
	sellerID  string
	stateCode string
	lat, lng  float64
	zoneID    string
	zoneLat   float64
	zoneLng   float64
}

func newFlowEnv(t *testing.T, h http.Handler, pool *pgxpool.Pool) *flowEnv {
	t.Helper()
	ctx := context.Background()
	productID, storeID := pickInStockProduct(t, pool)
	openStoreForWindow(t, pool, storeID)
	e := &flowEnv{h: h, pool: pool, productID: productID, storeID: storeID}
	if err := pool.QueryRow(ctx, `select coalesce(state_code,'KA'), seller_id from directory.stores where id=$1`, storeID).Scan(&e.stateCode, &e.sellerID); err != nil {
		t.Fatalf("read store: %v", err)
	}
	if err := pool.QueryRow(ctx, `select coalesce(latitude,12.9716), coalesce(longitude,77.5946) from directory.stores where id=$1`, storeID).Scan(&e.lat, &e.lng); err != nil {
		t.Fatalf("read store coordinates: %v", err)
	}
	if _, err := pool.Exec(ctx, `update directory.stores set latitude=$2, longitude=$3 where id=$1 and (latitude is null or longitude is null)`, storeID, e.lat, e.lng); err != nil {
		t.Fatalf("geocode store: %v", err)
	}
	// Auto-dispatch skips a store with no state code; give the seeded store the fixture state and
	// restore NULL afterwards so the seed stays untouched.
	var prevState *string
	if err := pool.QueryRow(ctx, `select state_code from directory.stores where id=$1`, storeID).Scan(&prevState); err == nil && prevState == nil {
		if _, err := pool.Exec(ctx, `update directory.stores set state_code=$2 where id=$1`, storeID, e.stateCode); err != nil {
			t.Fatalf("stamp store state: %v", err)
		}
		t.Cleanup(func() {
			_, _ = pool.Exec(context.Background(), `update directory.stores set state_code=null where id=$1`, storeID)
		})
	}
	return e
}

// seedRider inserts a dispatchable ACTIVE rider inside a live zone of the store's state.
func (e *flowEnv) seedRider(t *testing.T) (riderID, phone string) {
	t.Helper()
	ctx := context.Background()
	phone = fmt.Sprintf("+9196%08d", time.Now().UnixNano()%100000000)
	riderID = fmt.Sprintf("rider-qa-%d", time.Now().UnixNano())
	hubZone := "QA Zone"
	e.zoneID = seedZoneForCoords(t, e.pool, e.stateCode, e.lat, e.lng)
	e.zoneLat, e.zoneLng = e.lat, e.lng
	ist := time.FixedZone("IST", 5*3600+30*60)
	nowIST := time.Now().In(ist)
	if _, err := e.pool.Exec(ctx, `
		insert into delivery.delivery_boys
		  (rider_id, phone, full_name, state_code, hub_zone, city, pincode,
		   vehicle_type, max_capacity, status, is_available, current_load, face_verified_at, zone_id)
		values ($4, $1, 'QA Flow Rider', $2, $3, 'Bengaluru', '560001',
		        'TWO_WHEELER', 2, 'ACTIVE', false, 0, now(), $5)
		on conflict (rider_id) do update set phone=excluded.phone, hub_zone=excluded.hub_zone,
		  status='ACTIVE', is_available=false, current_load=0, face_verified_at=now(), zone_id=excluded.zone_id`,
		phone, e.stateCode, hubZone, riderID, e.zoneID); err != nil {
		t.Fatalf("seed rider: %v", err)
	}
	if _, err := e.pool.Exec(ctx, `
		insert into delivery.rider_slot_bookings (booking_id, rider_id, zone_id, slot_date, slot_hour, status)
		values ($1, $2, $3, $4::date, $5, 'BOOKED')`,
		"qa-booking-"+riderID, riderID, e.zoneID, nowIST.Format("2006-01-02"), nowIST.Hour()); err != nil {
		t.Fatalf("seed rider gig: %v", err)
	}
	t.Cleanup(func() {
		_, _ = e.pool.Exec(ctx, `delete from delivery.rider_slot_bookings where rider_id=$1`, riderID)
		_, _ = e.pool.Exec(ctx, `delete from delivery.delivery_stops where delivery_order_id in (select order_id from delivery.delivery_orders where rider_id=$1)`, riderID)
		_, _ = e.pool.Exec(ctx, `delete from delivery.delivery_orders where rider_id=$1`, riderID)
		_, _ = e.pool.Exec(ctx, `delete from delivery.delivery_boys where rider_id=$1`, riderID)
	})
	return riderID, phone
}

// seedZoneForCoords creates a LIVE zone whose H3 cells cover the given point and registers its
// removal after the test, so the go-online gate and zone dispatch both see a real zone row.
func seedZoneForCoords(t *testing.T, pool *pgxpool.Pool, stateCode string, lat, lng float64) string {
	t.Helper()
	ctx := context.Background()
	cell := geo.GeoCell(lat, lng)
	var districtCode string
	if err := pool.QueryRow(ctx, `
		select dm.district_code
		  from delivery.zones z
		  join admins.district_master dm on dm.district_code = z.district_code
		 where z.status = 'LIVE' and dm.is_active and dm.deleted_at is null
		 limit 1`).Scan(&districtCode); err != nil {
		t.Fatalf("find active district for test zone: %v", err)
	}
	zoneID := fmt.Sprintf("zn-qa-%d", time.Now().UnixNano())
	if _, err := pool.Exec(ctx, `
		insert into delivery.zones
		  (zone_id, zone_code, zone_name, district_code, state_code, h3_cells, status, is_active)
		values ($1, $2, 'QA Zone', $3, $4, array[$5], 'LIVE', true)`,
		zoneID, "QA-"+zoneID, districtCode, stateCode, cell); err != nil {
		t.Fatalf("insert QA zone: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		insert into delivery.zone_h3_cells (zone_id, h3_cell) values ($1, $2)`, zoneID, cell); err != nil {
		t.Fatalf("insert QA zone cell: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from delivery.zone_h3_cells where zone_id = $1`, zoneID)
		_, _ = pool.Exec(context.Background(), `delete from delivery.zones where zone_id = $1`, zoneID)
	})
	return zoneID
}

// goOnlineForTest drives the real POST /delivery/go-online gate from inside the seeded zone.
func (e *flowEnv) goOnlineForTest(t *testing.T, phone string) {
	t.Helper()
	body := fmt.Sprintf(`{"latitude":%v,"longitude":%v}`, e.zoneLat, e.zoneLng)
	res := simPost(t, e.h, "/delivery/go-online", body, "X-Dev-Phone: "+phone)
	if res.Code != http.StatusOK {
		t.Fatalf("rider go online: status = %d body = %s", res.Code, res.Body)
	}
	var out struct {
		Status string `json:"status"`
	}
	if err := json.Unmarshal(res.Body.Bytes(), &out); err != nil || out.Status != "READY" {
		t.Fatalf("rider go online status = %q (err=%v) body = %s, want READY", out.Status, err, res.Body)
	}
}

// placePaidOrder drives the customer app leg: place a DELIVERY order and settle it with COD.
func (e *flowEnv) placePaidOrder(t *testing.T) string {
	t.Helper()
	res := simPost(t, e.h, "/orders", fmt.Sprintf(`{"items":[{"productId":"%s","qty":1}],"fulfillment":"DELIVERY","deliveryLocation":{"latitude":%v,"longitude":%v},"stateCode":"%s","idempotencyKey":"qa-%d"}`,
		e.productID, e.lat, e.lng, e.stateCode, time.Now().UnixNano()))
	if res.Code != http.StatusCreated {
		t.Fatalf("customer place order: status = %d body = %s", res.Code, res.Body)
	}
	orderID := jsonString(t, res.Body.String(), "id")
	res = simPost(t, e.h, "/orders/"+orderID+"/payments", `{"method":"COD"}`)
	if res.Code != http.StatusOK && res.Code != http.StatusCreated {
		t.Fatalf("customer COD payment: status = %d body = %s", res.Code, res.Body)
	}
	return orderID
}

func (e *flowEnv) sellerAcceptAndPack(t *testing.T, orderID string) {
	t.Helper()
	headers := []string{"X-Dev-Role: SELLER", "X-Dev-Seller: " + e.sellerID}
	res := simPut(t, e.h, "/seller/orders/"+orderID+"/accept", `{}`, headers...)
	if res.Code != http.StatusOK {
		t.Fatalf("seller accept: status = %d body = %s", res.Code, res.Body)
	}
	res = simPut(t, e.h, "/seller/orders/"+orderID+"/pack", `{}`, headers...)
	if res.Code != http.StatusOK {
		t.Fatalf("seller pack: status = %d body = %s", res.Code, res.Body)
	}
}

// TestSellerRejectRefundsPaidOrder proves the customer→seller rejection path persists: the order
// moves to REJECTED with its reason and the paid payment is refunded in the same transaction.
func TestSellerRejectRefundsPaidOrder(t *testing.T) {
	h, pool, _ := newSimServer(t)
	ctx := context.Background()
	e := newFlowEnv(t, h, pool)
	orderID := e.placePaidOrder(t)
	// A Razorpay-captured UPI settlement is the only payment kind a refund applies to; COD orders
	// are collected at the door and refund nothing on reject.
	if _, err := pool.Exec(ctx, `update checkout.payments set method='UPI', razorpay_payment_id='pay_qa_reject_'||order_id where order_id=$1`, orderID); err != nil {
		t.Fatalf("mark UPI payment: %v", err)
	}

	res := simPut(t, h, "/seller/orders/"+orderID+"/reject", `{"reason":"out_of_stock"}`,
		"X-Dev-Role: SELLER", "X-Dev-Seller: "+e.sellerID)
	if res.Code != http.StatusOK {
		t.Fatalf("seller reject: status = %d body = %s", res.Code, res.Body)
	}

	var status, reason string
	if err := pool.QueryRow(ctx, `select status::text, coalesce(rejection_reason,'') from checkout.orders where order_id=$1`, orderID).Scan(&status, &reason); err != nil {
		t.Fatalf("read order: %v", err)
	}
	if status != "REJECTED" {
		t.Errorf("order status after seller reject = %q, want REJECTED", status)
	}
	if reason != "out_of_stock" {
		t.Errorf("rejection_reason = %q, want out_of_stock", reason)
	}
	// The reject queues a durable Razorpay refund: the payment moves to REFUND_PENDING (never
	// straight to REFUNDED, which would claim money moved before Razorpay confirmed it).
	var pending, refunded, stillPaid, outbox int
	if err := pool.QueryRow(ctx, `select
		count(*) filter (where status='REFUND_PENDING'),
		count(*) filter (where status='REFUNDED'),
		count(*) filter (where status='PAID')
		from checkout.payments where order_id=$1`, orderID).Scan(&pending, &refunded, &stillPaid); err != nil {
		t.Fatalf("read payments: %v", err)
	}
	if pending < 1 {
		t.Errorf("no REFUND_PENDING payment row for rejected order %s (refunded=%d paid=%d)", orderID, refunded, stillPaid)
	}
	if refunded != 0 {
		t.Errorf("%d payment rows flipped to REFUNDED before Razorpay confirmed the refund", refunded)
	}
	if stillPaid != 0 {
		t.Errorf("%d payment rows still PAID after reject", stillPaid)
	}
	if err := pool.QueryRow(ctx, `select count(*) from checkout.payment_refunds where order_id=$1 and status='REFUND_PENDING'`, orderID).Scan(&outbox); err != nil {
		t.Fatalf("read refund outbox: %v", err)
	}
	if outbox != 1 {
		t.Errorf("refund outbox rows = %d, want 1", outbox)
	}
}

// TestRiderRejectReleasesDispatchJob proves the delivery-partner rejection path persists: the
// rejecting rider is excluded from re-offer, and the job is either reassigned to another rider or
// left REJECTED with its attempt recorded.
func TestRiderRejectReleasesDispatchJob(t *testing.T) {
	h, pool, c := newSimServer(t)
	testenv.RequireCache(t, c)
	ctx := context.Background()
	e := newFlowEnv(t, h, pool)
	riderID, riderPhone := e.seedRider(t)
	c.SetJSON(ctx, cache.DeliveryRouteLeg(e.lat, e.lng, e.lat, e.lng), map[string]any{"seconds": 60, "meters": 1000}, time.Hour)

	e.goOnlineForTest(t, riderPhone)
	res := simPost(t, h, "/delivery/heartbeat", fmt.Sprintf(`{"latitude":%v,"longitude":%v,"available":true}`, e.lat, e.lng), "X-Dev-Phone: "+riderPhone)
	if res.Code != http.StatusOK && res.Code != http.StatusNoContent {
		t.Fatalf("rider heartbeat: status = %d body = %s", res.Code, res.Body)
	}
	orderID := e.placePaidOrder(t)
	e.sellerAcceptAndPack(t, orderID)
	dlvID, _, _ := waitAssigned(t, pool, orderID, 10*time.Second)
	if dlvID == "" {
		t.Fatalf("dispatch never assigned order %s to the seeded rider", orderID)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from delivery.delivery_stops where delivery_order_id=$1`, dlvID)
		_, _ = pool.Exec(ctx, `delete from delivery.delivery_orders where order_id=$1`, dlvID)
	})

	res = simPost(t, h, "/delivery/"+dlvID+"/reject", `{"reason":"vehicle_breakdown"}`, "X-Dev-Phone: "+riderPhone)
	if res.Code != http.StatusOK {
		t.Fatalf("rider reject: status = %d body = %s", res.Code, res.Body)
	}
	var body struct {
		Reassigned       bool `json:"reassigned"`
		DailyRejectCount int  `json:"dailyRejectCount"`
	}
	if err := json.Unmarshal(res.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode reject response: %v body=%s", err, res.Body)
	}
	if body.DailyRejectCount < 1 {
		t.Errorf("dailyRejectCount = %d, want >= 1", body.DailyRejectCount)
	}

	var excluded bool
	var status, assignedRider string
	var attempts int
	if err := pool.QueryRow(ctx, `
		select excluded_rider_ids @> to_jsonb($2::text), status::text, coalesce(rider_id,''), dispatch_attempts
		  from delivery.delivery_orders where order_id=$1`, dlvID, riderID).Scan(&excluded, &status, &assignedRider, &attempts); err != nil {
		t.Fatalf("read delivery order: %v", err)
	}
	if !excluded {
		t.Errorf("rejecting rider %s was not recorded in excluded_rider_ids", riderID)
	}
	if body.Reassigned {
		if status != "ASSIGNED" || assignedRider == riderID || assignedRider == "" || attempts < 1 {
			t.Errorf("reassigned job state = status %q rider %q attempts %d, want ASSIGNED to another rider", status, assignedRider, attempts)
		}
	} else if status != "REJECTED" || assignedRider != riderID {
		t.Errorf("un-reassigned job state = status %q rider %q, want REJECTED held by %s", status, assignedRider, riderID)
	}
}

// TestAdminMutationsPersistBusinessState proves two SUPER_ADMIN control-plane writes persist:
// an app-config upsert lands in admins.app_config and a rider control lands on delivery_boys.
func TestAdminMutationsPersistBusinessState(t *testing.T) {
	h, pool, _ := newSimServer(t)
	ctx := context.Background()
	admin := []string{"X-Dev-Role: SUPER_ADMIN", "X-Dev-User: qa-admin"}

	key := fmt.Sprintf("qa.probe.%d", time.Now().UnixNano())
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `delete from admins.app_config where key=$1`, key) })
	res := simPut(t, h, "/admin/app-config/"+key, `{"category":"feature","value":{"enabled":true},"isPublic":false}`, admin...)
	if res.Code != http.StatusOK && res.Code != http.StatusCreated {
		t.Fatalf("admin app-config upsert: status = %d body = %s", res.Code, res.Body)
	}
	var category, enabled string
	if err := pool.QueryRow(ctx, `select category, coalesce(value->>'enabled','') from admins.app_config where key=$1`, key).Scan(&category, &enabled); err != nil {
		t.Fatalf("read app_config row: %v", err)
	}
	if category != "feature" || enabled != "true" {
		t.Errorf("persisted app_config = category %q enabled %q, want feature/true", category, enabled)
	}

	e := newFlowEnv(t, h, pool)
	riderID, _ := e.seedRider(t)
	res = simPut(t, h, "/admin/delivery-boys/"+riderID+"/controls", `{"orderBlockedUntil":"2030-01-01T00:00:00Z"}`, admin...)
	if res.Code != http.StatusOK {
		t.Fatalf("admin rider controls: status = %d body = %s", res.Code, res.Body)
	}
	var blocked bool
	if err := pool.QueryRow(ctx, `select order_blocked_until is not null from delivery.delivery_boys where rider_id=$1`, riderID).Scan(&blocked); err != nil {
		t.Fatalf("read rider controls: %v", err)
	}
	if !blocked {
		t.Errorf("order_blocked_until was not persisted on rider %s", riderID)
	}
}
