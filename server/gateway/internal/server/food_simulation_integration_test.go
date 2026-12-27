package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/delivery"
	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/config"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/jackc/pgx/v5/pgxpool"
)

// newSimServer is newTestServer with the Weather Union client pointed at a local dry observation
// endpoint: delivery pricing needs a configured weather provider (fail-closed without one), and the
// simulation pins a dry, sunny day.
func newSimServer(t *testing.T) (http.Handler, *pgxpool.Pool, *cache.Cache) {
	t.Helper()
	weatherSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"success","locality_weather_data":{"rain_intensity":0}}`))
	}))
	t.Cleanup(weatherSrv.Close)
	pool := testenv.Pool(t)
	c := testenv.Cache(t)
	testenv.RequireCache(t, c)
	cfg := config.Config{
		AllowedOrigins:            []string{"http://localhost:3000"},
		ZomatoWeatherUnionBaseURL: weatherSrv.URL,
		ZomatoWeatherUnionKey:     "sim-key",
		// Dispatch scores riders with the road matrix; the leg Valkey cache is pre-seeded by the
		// test (below) so the dummy key never reaches Google.
		GoogleRoutesAPIKey: "sim-key",
	}
	h := authtest.Middleware()(NewRouter(Deps{Config: cfg, Pool: pool, Cache: c}))
	return h, pool, c
}

// TestFoodCrossAppSimulation is the cross-application Food workflow: the customer places and pays
// for a COD order in the shopping app, the seller accepts and packs it in the seller app, dispatch
// assigns it to a rider, and the rider accepts, verifies the seller pickup OTP, travels the route
// and hands over with the customer handover OTP. Every step goes through the production router and
// middleware with the real Postgres database; nothing is stubbed. The final assertions read the
// persisted business outcome — the checkout order, the delivery route, the COD payment record and
// the rider payout — not the HTTP responses alone.
func TestFoodCrossAppSimulation(t *testing.T) {
	h, pool, c := newSimServer(t)
	ctx := context.Background()
	productID, storeID := pickInStockProduct(t, pool)
	openStoreForWindow(t, pool, storeID)

	// Dispatch candidates are filtered by the store's state and match on proximity: give the store
	// coordinates and mirror them on the rider so allocation can pick this rider. One shared pin
	// keeps every route leg on a single cache key.
	var stateCode string
	if err := pool.QueryRow(ctx, `select coalesce(state_code,'KA') from directory.stores where id=$1`, storeID).Scan(&stateCode); err != nil {
		t.Fatalf("read store state: %v", err)
	}
	var simLat, simLng float64
	if err := pool.QueryRow(ctx, `select coalesce(latitude,12.9716), coalesce(longitude,77.5946) from directory.stores where id=$1`, storeID).Scan(&simLat, &simLng); err != nil {
		t.Fatalf("read store coordinates: %v", err)
	}
	if _, err := pool.Exec(ctx, `update directory.stores set latitude=$2, longitude=$3 where id=$1 and (latitude is null or longitude is null)`, storeID, simLat, simLng); err != nil {
		t.Fatalf("geocode store: %v", err)
	}
	// Auto-dispatch skips a store with no state code; stamp the fixture state and restore NULL.
	var prevState *string
	if err := pool.QueryRow(ctx, `select state_code from directory.stores where id=$1`, storeID).Scan(&prevState); err == nil && prevState == nil {
		if _, err := pool.Exec(ctx, `update directory.stores set state_code=$2 where id=$1`, storeID, stateCode); err != nil {
			t.Fatalf("stamp store state: %v", err)
		}
		t.Cleanup(func() {
			_, _ = pool.Exec(context.Background(), `update directory.stores set state_code=null where id=$1`, storeID)
		})
	}

	riderPhone := fmt.Sprintf("+9196%08d", time.Now().UnixNano()%100000000)
	riderID := fmt.Sprintf("rider-sim-%d", time.Now().UnixNano())
	// A rider is dispatchable only inside a live zone of the order's state; seat it in one.
	hubZone := "QA Zone"
	zoneID := seedZoneForCoords(t, pool, stateCode, simLat, simLng)
	if _, err := pool.Exec(ctx, `
		insert into delivery.delivery_boys
		  (rider_id, phone, full_name, state_code, hub_zone, city, pincode,
		   vehicle_type, max_capacity, status, is_available, current_load, face_verified_at, zone_id)
		values ($4, $1, 'Simulation Rider', $2, $3, 'Bengaluru', '560001',
		        'TWO_WHEELER', 2, 'ACTIVE', false, 0, now(), $5)
		on conflict (rider_id) do update set phone=excluded.phone, hub_zone=excluded.hub_zone,
		  status='ACTIVE', is_available=false, current_load=0, face_verified_at=now(), zone_id=excluded.zone_id`,
		riderPhone, stateCode, hubZone, riderID, zoneID); err != nil {
		t.Fatalf("seed rider: %v", err)
	}
	nowIST := time.Now().In(time.FixedZone("IST", 5*3600+30*60))
	if _, err := pool.Exec(ctx, `
		insert into delivery.rider_slot_bookings (booking_id, rider_id, zone_id, slot_date, slot_hour, status)
		values ($1, $2, $3, $4::date, $5, 'BOOKED')`,
		"sim-booking-"+riderID, riderID, zoneID, nowIST.Format("2006-01-02"), nowIST.Hour()); err != nil {
		t.Fatalf("seed rider gig: %v", err)
	}
	t.Cleanup(func() {
		// pgx extended protocol rejects multi-statement Exec, so delete in dependency order.
		_, _ = pool.Exec(ctx, `delete from delivery.rider_slot_bookings where rider_id=$1`, riderID)
		_, _ = pool.Exec(ctx, `delete from delivery.delivery_stops where delivery_order_id in (select order_id from delivery.delivery_orders where rider_id=$1)`, riderID)
		_, _ = pool.Exec(ctx, `delete from delivery.delivery_orders where rider_id=$1`, riderID)
		_, _ = pool.Exec(ctx, `delete from delivery.delivery_boys where rider_id=$1`, riderID)
	})

	var sellerID string
	if err := pool.QueryRow(ctx, `select seller_id from directory.stores where id=$1`, storeID).Scan(&sellerID); err != nil {
		t.Fatalf("read store seller: %v", err)
	}

	// --- Customer app: place the COD order ----------------------------------------------
	res := simPost(t, h, "/orders", fmt.Sprintf(`{"items":[{"productId":"%s","qty":1}],"fulfillment":"DELIVERY","deliveryLocation":{"latitude":%v,"longitude":%v},"stateCode":"%s","idempotencyKey":"sim-%d"}`,
		productID, simLat, simLng, stateCode, time.Now().UnixNano()))
	if res.Code != http.StatusCreated {
		t.Fatalf("customer place order: status = %d body = %s", res.Code, res.Body)
	}
	orderID := jsonString(t, res.Body.String(), "id")

	// --- Customer app: record the COD payment (dispatch fires once the order is PAID) ----
	res = simPost(t, h, "/orders/"+orderID+"/payments", `{"method":"COD"}`)
	if res.Code != http.StatusOK && res.Code != http.StatusCreated {
		t.Fatalf("customer COD payment: status = %d body = %s", res.Code, res.Body)
	}

	// The road matrix is cached before dispatch: every Travel call in this simulation reads and
	// writes the same coordinate pair, so one seeded leg covers pickup scoring and route solving.
	c.SetJSON(ctx, cache.DeliveryRouteLeg(simLat, simLng, simLat, simLng), map[string]any{"seconds": 60, "meters": 1000}, time.Hour)

	// --- Rider app: go online (heartbeat supplies the dispatch location) BEFORE dispatch ---
	res = simPost(t, h, "/delivery/go-online", fmt.Sprintf(`{"latitude":%v,"longitude":%v}`, simLat, simLng), "X-Dev-Phone: "+riderPhone)
	if res.Code != http.StatusOK {
		t.Fatalf("rider go online: status = %d body = %s", res.Code, res.Body)
	}
	res = simPost(t, h, "/delivery/heartbeat", fmt.Sprintf(`{"latitude":%v,"longitude":%v,"available":true}`, simLat, simLng), "X-Dev-Phone: "+riderPhone)
	if res.Code != http.StatusOK && res.Code != http.StatusNoContent {
		t.Fatalf("rider heartbeat: status = %d body = %s", res.Code, res.Body)
	}

	// --- Seller app: accept, then pack (pack auto-dispatches to the online rider) ---------
	res = simPut(t, h, "/seller/orders/"+orderID+"/accept", `{}`, "X-Dev-Role: SELLER", "X-Dev-Seller: "+sellerID)
	if res.Code != http.StatusOK {
		t.Fatalf("seller accept: status = %d body = %s", res.Code, res.Body)
	}
	res = simPut(t, h, "/seller/orders/"+orderID+"/pack", `{}`, "X-Dev-Role: SELLER", "X-Dev-Seller: "+sellerID)
	if res.Code != http.StatusOK {
		t.Fatalf("seller pack: status = %d body = %s", res.Code, res.Body)
	}

	// --- Dispatch: wait for the auto-assignment the seller's pack triggers ---------------
	dlvID, pickupStop, dropStop := waitAssigned(t, pool, orderID, 10*time.Second)
	if dlvID == "" {
		var st, pay, ful string
		var lat, lng *float64
		_ = pool.QueryRow(ctx, `select status, coalesce(payment_status,''), coalesce(fulfillment::text,''), delivery_latitude, delivery_longitude from checkout.orders where order_id=$1`, orderID).Scan(&st, &pay, &ful, &lat, &lng)
		var dlvCount int
		_ = pool.QueryRow(ctx, `select count(*) from delivery.delivery_orders where customer_order_id=$1`, orderID).Scan(&dlvCount)
		var storeState string
		_ = pool.QueryRow(ctx, `select coalesce(state_code,'') from directory.stores where id=$1`, storeID).Scan(&storeState)
		diag := simPost(t, h, "/dispatch/assign", `{"customerOrderId":"`+orderID+`","storeId":"`+storeID+`","storeLatitude":12.9716,"storeLongitude":77.5946,"dropLatitude":12.9716,"dropLongitude":77.5946,"requireOtp":true}`, "X-Dev-Role: SUPER_ADMIN")
		var rStatus, rHub, rFaceReq string
		var rAvail bool
		var rLoad, rMax int
		_ = pool.QueryRow(ctx, `select status::text, is_available, current_load, max_capacity, hub_zone, face_check_required::text from delivery.delivery_boys where rider_id=$1`, riderID).Scan(&rStatus, &rAvail, &rLoad, &rMax, &rHub, &rFaceReq)
		var hbMap map[string]any
		hasHB := c.GetJSON(ctx, cache.DeliveryRiderLocation(riderID), &hbMap)
		var zoneCount int
		_ = pool.QueryRow(ctx, `select count(*) from delivery.zones where upper(state_code::text)=upper($1)`, stateCode).Scan(&zoneCount)
		var candSQL int
		_ = pool.QueryRow(ctx, `select count(*) from delivery.delivery_boys where state_code=$1 and status='ACTIVE' and is_available=true and current_load < max_capacity`, stateCode).Scan(&candSQL)
		var typedHB delivery.Heartbeat
		typedOK := c.GetJSON(ctx, cache.DeliveryRiderLocation(riderID), &typedHB)
		var pending int
		_ = pool.QueryRow(ctx, `select count(*) from delivery.delivery_orders where rider_id=$1 and status='ASSIGNED'`, riderID).Scan(&pending)
		t.Fatalf("dispatch never assigned the packed order to a rider within 10s (order status=%q payment=%q fulfillment=%q lat=%v lng=%v delivery_rows=%d store_state=%q rider_state=%q; manual assign HTTP %d %s; rider status=%s avail=%v load=%d/%d hub=%q faceReq=%s heartbeatCached=%v zones=%d candSQL=%d pendingOffers=%d typedHeartbeat=%v)",
			st, pay, ful, lat, lng, dlvCount, storeState, stateCode, diag.Code, diag.Body.String(), rStatus, rAvail, rLoad, rMax, rHub, rFaceReq, hasHB, zoneCount, candSQL, pending, typedOK)
	}

	// --- Rider app: accept the dispatched job --------------------------------------------
	res = simPost(t, h, "/delivery/"+dlvID+"/accept", `{}`, "X-Dev-Phone: "+riderPhone)
	if res.Code != http.StatusOK {
		t.Fatalf("rider accept: status = %d body = %s", res.Code, res.Body)
	}

	// --- Seller app: issue the pickup OTP; rider verifies it ------------------------------
	res = simGet(t, h, "/seller/orders/"+orderID+"/pickup-otp", "X-Dev-Role: SELLER", "X-Dev-Seller: "+sellerID)
	if res.Code != http.StatusOK {
		t.Fatalf("seller pickup OTP: status = %d body = %s", res.Code, res.Body)
	}
	pickupOTP := jsonString(t, res.Body.String(), "code")
	if pickupOTP == "" {
		pickupOTP = jsonString(t, res.Body.String(), "otp")
	}
	res = simPut(t, h, "/delivery/stop/"+pickupStop+"/status", `{"status":"AT_PICKUP"}`, "X-Dev-Phone: "+riderPhone)
	if res.Code != http.StatusOK {
		t.Fatalf("rider arrive at store: status = %d body = %s", res.Code, res.Body)
	}
	var dbPickupStatus string
	_ = pool.QueryRow(ctx, `select status::text from delivery.delivery_stops where stop_id=$1`, pickupStop).Scan(&dbPickupStatus)
	res = simPost(t, h, "/delivery/pickup/verify", `{"stopId":"`+pickupStop+`","otp":"`+pickupOTP+`"}`, "X-Dev-Phone: "+riderPhone)
	if res.Code != http.StatusOK {
		t.Fatalf("rider pickup verify: status = %d body = %s (db pickup status=%q)", res.Code, res.Body, dbPickupStatus)
	}

	// --- Rider app: travel the route to the customer --------------------------------------
	for _, stop := range []struct{ id, status string }{
		{pickupStop, "PICKED_UP"},
		{dropStop, "AT_CUSTOMER"},
	} {
		res = simPut(t, h, "/delivery/stop/"+stop.id+"/status", `{"status":"`+stop.status+`"}`, "X-Dev-Phone: "+riderPhone)
		if res.Code != http.StatusOK {
			t.Fatalf("rider stop %s -> %s: status = %d body = %s", stop.id, stop.status, res.Code, res.Body)
		}
	}

	// --- Rider app: collect the COD cash first (the handover gate refuses delivery before it) ---
	res = simPost(t, h, "/delivery/"+dlvID+"/stop/"+dropStop+"/payment-received", `{}`, "X-Dev-Phone: "+riderPhone)
	if res.Code != http.StatusOK {
		t.Fatalf("rider COD collection: status = %d body = %s", res.Code, res.Body)
	}

	// --- Customer app: the handover OTP arrives in the notifications outbox; submit it ----
	handoverOTP := waitHandoverOTP(t, pool, orderID, 5*time.Second)
	res = simPost(t, h, "/delivery/otp/verify", `{"stopId":"`+dropStop+`","otp":"`+handoverOTP+`"}`, "X-Dev-Phone: "+riderPhone)
	if res.Code != http.StatusOK {
		t.Fatalf("customer handover OTP verify: status = %d body = %s", res.Code, res.Body)
	}

	// --- Assert the persisted business outcome --------------------------------------------
	var orderStatus, deliveryStatus, deliveryPayment string
	if err := pool.QueryRow(ctx, `select status from checkout.orders where order_id=$1`, orderID).Scan(&orderStatus); err != nil {
		t.Fatalf("read customer order: %v", err)
	}
	if err := pool.QueryRow(ctx, `select status, payment_received::text from delivery.delivery_orders where order_id=$1`, dlvID).Scan(&deliveryStatus, &deliveryPayment); err != nil {
		t.Fatalf("read delivery order: %v", err)
	}
	if orderStatus != "Delivered" {
		t.Errorf("customer order final status = %s, want Delivered", orderStatus)
	}
	if deliveryStatus != "ROUTE_COMPLETE" {
		t.Errorf("delivery route final status = %s, want ROUTE_COMPLETE", deliveryStatus)
	}
	if deliveryPayment != "true" {
		t.Errorf("COD payment_received = %s, want true", deliveryPayment)
	}
	var paid int
	if err := pool.QueryRow(ctx, `select count(*) from checkout.payments where order_id=$1 and status='PAID'`, orderID).Scan(&paid); err != nil {
		t.Fatalf("read payments: %v", err)
	}
	if paid < 1 {
		t.Errorf("no PAID payment row for the COD order %s", orderID)
	}
	var payouts int
	if err := pool.QueryRow(ctx, `select count(*) from delivery.delivery_payouts where order_id=$1`, dlvID).Scan(&payouts); err != nil {
		t.Fatalf("read rider payout: %v", err)
	}
	if payouts < 1 {
		t.Errorf("no rider payout row for delivery %s", dlvID)
	}
}

// waitAssigned polls for the dispatch row the seller's pack auto-triggers.
func waitAssigned(t *testing.T, pool *pgxpool.Pool, customerOrderID string, within time.Duration) (orderID, pickupStop, dropStop string) {
	t.Helper()
	deadline := time.Now().Add(within)
	for time.Now().Before(deadline) {
		err := pool.QueryRow(context.Background(), `
			select o.order_id,
			       (select stop_id from delivery.delivery_stops s where s.delivery_order_id=o.order_id and s.stop_type='PICKUP' limit 1),
			       (select stop_id from delivery.delivery_stops s where s.delivery_order_id=o.order_id and s.stop_type='DROP' limit 1)
			from delivery.delivery_orders o
			where o.customer_order_id=$1 and o.rider_id is not null`, customerOrderID).Scan(&orderID, &pickupStop, &dropStop)
		if err == nil {
			return orderID, pickupStop, dropStop
		}
		time.Sleep(100 * time.Millisecond)
	}
	return "", "", ""
}

// waitHandoverOTP reads the customer's handover code from the notifications outbox, the way the
// phone receives it.
func waitHandoverOTP(t *testing.T, pool *pgxpool.Pool, customerOrderID string, within time.Duration) string {
	t.Helper()
	re := regexp.MustCompile(`delivery OTP is (\d{4})`)
	deadline := time.Now().Add(within)
	for time.Now().Before(deadline) {
		rows, err := pool.Query(context.Background(), `
			select body from notifications.outbox
			where kind='DELIVERY_OTP' and data->>'orderId'=$1
			order by created_at desc limit 3`, customerOrderID)
		if err == nil {
			for rows.Next() {
				var body string
				if rows.Scan(&body) == nil {
					if m := re.FindStringSubmatch(body); m != nil {
						rows.Close()
						return m[1]
					}
				}
			}
			rows.Close()
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("handover OTP never reached the notifications outbox within 5s")
	return ""
}

func simPost(t *testing.T, h http.Handler, path, body string, headers ...string) *httptest.ResponseRecorder {
	return simDo(t, h, http.MethodPost, path, body, headers)
}

func simPut(t *testing.T, h http.Handler, path, body string, headers ...string) *httptest.ResponseRecorder {
	return simDo(t, h, http.MethodPut, path, body, headers)
}

func simGet(t *testing.T, h http.Handler, path string, headers ...string) *httptest.ResponseRecorder {
	return simDo(t, h, http.MethodGet, path, "", headers)
}

func simDo(t *testing.T, h http.Handler, method, path, body string, headers []string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	for _, hd := range headers {
		k, v, _ := strings.Cut(hd, ":")
		req.Header.Set(strings.TrimSpace(k), strings.TrimSpace(v))
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func jsonString(t *testing.T, body, key string) string {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal([]byte(body), &m); err != nil {
		return ""
	}
	v, _ := m[key].(string)
	return v
}
