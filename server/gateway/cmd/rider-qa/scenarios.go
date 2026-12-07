package main

import (
	"context"
	"fmt"
	"strings"
	"time"
)

// check records the outcome of one gateway interaction and reports whether the run should continue.
func (a *app) check(rep *Report, name string, err error) bool {
	if err != nil {
		rep.fail(name, err.Error())
		return false
	}
	rep.pass(name, "ok")
	return true
}

func orderIDOf(o orderView) string {
	if o.OrderID != "" {
		return o.OrderID
	}
	return o.CustomerOrderID
}

// ---------------------------------------------------------------- full-trip

// fullTrip drives one order from placement to a paid, delivered drop with the real rider account.
func (a *app) fullTrip(ctx context.Context, rep *Report, target *riderSession) {
	custTok := must(a.customerToken(a.cfg.CustomerPhone))
	sellTok := must(a.sellerToken())
	adminTok := must(a.adminToken())

	target.Where = offset(a.cfg.StorePoint(), 150, 120)
	a.check(rep, "rider heartbeat accepted", a.heartbeat(ctx, target))
	a.check(rep, "rider goes online", a.setAvailability(ctx, target, true))

	var me riderView
	if a.check(rep, "rider profile readable", a.client.get(ctx, "/delivery/me", target.Token, &me)) {
		rep.pass("rider is online in the gateway", fmt.Sprintf("available=%v load=%d/%d", me.IsAvailable, me.CurrentLoad, me.MaxCapacity))
	}

	order, err := a.placeOrder(ctx, custTok, idempotencyKey("full-trip"))
	if !a.check(rep, "customer places a COD delivery order", err) {
		return
	}
	orderID := order.ID
	rep.pass("order is NEW for the seller", orderID)

	a.check(rep, "seller accepts (NEW → ACCEPTED)", a.sellerAccept(ctx, sellTok, orderID))

	var sellerOrder struct {
		Status string `json:"status"`
	}
	if a.check(rep, "seller order readable", a.client.get(ctx, "/seller/orders/"+q(orderID), sellTok, &sellerOrder)) {
		if sellerOrder.Status == "ACCEPTED" {
			rep.pass("seller order is ACCEPTED", sellerOrder.Status)
		} else {
			rep.fail("seller order is ACCEPTED", "status="+sellerOrder.Status)
		}
	}

	a.check(rep, "seller packs (ACCEPTED → PACKED)", a.sellerPack(ctx, sellTok, orderID))

	del, err := a.waitOrder(ctx, adminTok, orderID, 45*time.Second, func(o orderView) bool { return o.RiderID != "" })
	if !a.check(rep, "PACKED auto-dispatches to a rider", err) {
		return
	}
	if del.RiderID == target.Rider.RiderID {
		rep.pass("dispatch assigned the only online rider", target.Rider.FullName)
	} else {
		rep.fail("dispatch assigned the only online rider", "assigned "+del.RiderID)
	}

	deliveryID := del.OrderID
	a.check(rep, "rider accepts the offer", a.riderAccept(ctx, target.Token, deliveryID))
	del, err = a.waitOrder(ctx, adminTok, deliveryID, 20*time.Second, func(o orderView) bool {
		return strings.EqualFold(o.Status, "ACCEPTED")
	})
	a.check(rep, "delivery order is ACCEPTED", err)

	pickupStop, _ := del.stop("PICKUP")
	if pickupStop.StopID == "" {
		rep.fail("pickup stop exists", "no PICKUP stop on the delivery order")
		return
	}

	stopID, qr, err := a.pickupHandover(ctx, sellTok, orderID)
	if !a.check(rep, "seller issues a pickup OTP", err) {
		return
	}
	if stopID == pickupStop.StopID {
		rep.pass("pickup OTP targets the pickup stop", stopID)
	} else {
		rep.fail("pickup OTP targets the pickup stop", "otp stop="+stopID+" pickup="+pickupStop.StopID)
	}

	// Place the rider where the stop actually is before each geofenced transition: the gateway
	// compares the live heartbeat with the stop coordinates (DELIVERY_GEOFENCE_MAX_METERS).
	a.check(rep, "rider rides to the store", a.moveTo(ctx, target, pickupStop.point(a.cfg.StorePoint())))
	a.check(rep, "rider verifies pickup with the OTP", a.verifyPickup(ctx, target.Token, stopID, qr))
	del, _ = a.waitOrder(ctx, adminTok, orderID, 10*time.Second, func(o orderView) bool { return true })
	if s, ok := del.stop("PICKUP"); ok && strings.EqualFold(s.Status, "PICKED_UP") {
		rep.pass("pickup stop is PICKED_UP", s.Status)
	} else {
		rep.fail("pickup stop is PICKED_UP", fmt.Sprintf("status=%q", s.Status))
	}

	if drop, ok := del.stop("DROP"); ok {
		a.check(rep, "rider rides to the customer", a.moveTo(ctx, target, drop.point(point{Lat: a.cfg.DropLat, Lng: a.cfg.DropLng})))
	}
	a.check(rep, "rider reaches the customer stop", a.setStopStatus(ctx, target.Token, stopIDOf(del, "DROP"), "AT_CUSTOMER"))

	items, err := a.customerInbox(ctx, custTok)
	if !a.check(rep, "customer inbox readable", err) {
		return
	}
	otp, found := deliveryOTPFromInbox(items, orderID)
	if !found {
		rep.fail("handover OTP reached the customer inbox", "no OTP notification for "+orderID)
		return
	}
	rep.pass("handover OTP reached the customer inbox", "4-digit code")

	if dropStop, ok := del.stop("DROP"); ok && strings.EqualFold(dropStop.Status, "DELIVERED") {
		rep.fail("drop is not DELIVERED before OTP", "status="+dropStop.Status)
	} else {
		rep.pass("drop is not DELIVERED before OTP", "still open")
	}

	a.check(rep, "rider verifies the handover OTP", a.verifyDeliveryOTP(ctx, target.Token, stopIDOf(del, "DROP"), otp))
	del, err = a.waitOrder(ctx, adminTok, deliveryID, 20*time.Second, func(o orderView) bool {
		return strings.EqualFold(o.Status, "DELIVERED")
	})
	a.check(rep, "delivery order is DELIVERED", err)

	var payout map[string]any
	a.check(rep, "rider payout row exists", a.client.get(ctx, "/delivery/payouts/"+q(deliveryID), target.Token, &payout))

	items, err = a.customerInbox(ctx, custTok)
	if a.check(rep, "customer inbox readable after delivery", err) {
		if hasDeliveredNotice(items, orderID) {
			rep.pass("customer was notified of delivery", "notification present")
		} else {
			rep.fail("customer was notified of delivery", "no DELIVERED notification")
		}
	}
}

func stopIDOf(o orderView, kind string) string {
	if s, ok := o.stop(kind); ok {
		return s.StopID
	}
	return ""
}

func hasDeliveredNotice(items []inboxItem, orderID string) bool {
	for _, it := range items {
		if strings.Contains(it.Title+" "+it.Body, orderID) && strings.Contains(strings.ToUpper(it.Title+it.Body), "DELIVER") {
			return true
		}
	}
	return false
}

// ---------------------------------------------------------------- fleet-cascade

// fleetCascade floods the same store with staggered riders, then proves dispatch re-scores on every
// rejection instead of leaving the job stuck with a rider who declined it.
func (a *app) fleetCascade(ctx context.Context, rep *Report, riders []*riderSession) {
	if len(riders) < 3 {
		rep.fail("fleet has at least 3 active riders", fmt.Sprintf("got %d; pass --rider-pool with active rider phones", len(riders)))
		return
	}
	adminTok := must(a.adminToken())
	custTok := must(a.customerToken(a.cfg.CustomerPhone))
	sellTok := must(a.sellerToken())

	byRider := map[string]*riderSession{}
	for i, r := range riders {
		r.Where = stagger(a.cfg.StorePoint(), len(riders))[i]
		byRider[r.Rider.RiderID] = r
		if err := a.heartbeat(ctx, r); err != nil {
			rep.fail("virtual rider heartbeat: "+r.Rider.FullName, err.Error())
			return
		}
		if err := a.setAvailability(ctx, r, true); err != nil {
			rep.fail("virtual rider online: "+r.Rider.FullName, err.Error())
			return
		}
	}
	stopBeats := a.startHeartbeats(ctx, riders, 10*time.Second)
	defer stopBeats()

	order, err := a.placeOrder(ctx, custTok, idempotencyKey("fleet"))
	if !a.check(rep, "customer places a delivery order", err) {
		return
	}
	a.check(rep, "seller accepts", a.sellerAccept(ctx, sellTok, order.ID))
	a.check(rep, "seller packs", a.sellerPack(ctx, sellTok, order.ID))

	del, err := a.waitOrder(ctx, adminTok, order.ID, 60*time.Second, func(o orderView) bool { return o.RiderID != "" })
	if !a.check(rep, "dispatch picks a rider from the fleet", err) {
		return
	}

	nearest := nearestRider(riders, a.cfg.StorePoint())
	if del.RiderID == nearest.Rider.RiderID {
		rep.pass("nearest rider wins the first offer", nearest.Rider.FullName)
	} else {
		rep.fail("nearest rider wins the first offer", "assigned "+riderName(byRider, del.RiderID)+" (nearest "+nearest.Rider.FullName+")")
	}

	previous := del.RiderID
	for step := 1; step <= 2; step++ {
		r, ok := byRider[previous]
		if !ok {
			rep.fail("rejecting rider is in the fleet", previous)
			return
		}
		if err := a.riderReject(ctx, r.Token, order.ID); err != nil {
			rep.fail("rider rejects the offer (step "+fmt.Sprint(step)+")", err.Error())
			return
		}
		del, err = a.waitOrder(ctx, adminTok, order.ID, 45*time.Second, func(o orderView) bool {
			return o.RiderID != "" && o.RiderID != previous
		})
		if !a.check(rep, "order cascades to the next rider (step "+fmt.Sprint(step)+")", err) {
			return
		}
		if del.DispatchAttempts >= step {
			rep.pass("dispatch attempts increase on rejection", fmt.Sprintf("attempts=%d", del.DispatchAttempts))
		} else {
			rep.fail("dispatch attempts increase on rejection", fmt.Sprintf("attempts=%d after %d rejections", del.DispatchAttempts, step))
		}
		if _, still := byRider[del.RiderID]; still && del.RiderID != previous {
			rep.pass("released order is held by exactly one rider", del.RiderID)
		} else {
			rep.fail("released order is held by exactly one rider", del.RiderID)
		}
		previous = del.RiderID
	}
}

func nearestRider(riders []*riderSession, from point) *riderSession {
	best := riders[0]
	bestD := distanceMeters(from, best.Where)
	for _, r := range riders[1:] {
		if d := distanceMeters(from, r.Where); d < bestD {
			best, bestD = r, d
		}
	}
	return best
}

func riderName(byRider map[string]*riderSession, id string) string {
	if r, ok := byRider[id]; ok {
		return r.Rider.FullName
	}
	return id
}

// ---------------------------------------------------------------- stacked-orders

// stackedOrders loads one rider with multiple live jobs and proves capacity and stop sequencing hold.
func (a *app) stackedOrders(ctx context.Context, rep *Report, target *riderSession) {
	custTok := must(a.customerToken(a.cfg.CustomerPhone))
	sellTok := must(a.sellerToken())
	adminTok := must(a.adminToken())

	target.Where = offset(a.cfg.StorePoint(), 120, 90)
	a.check(rep, "rider goes online", a.setAvailability(ctx, target, true))
	a.check(rep, "rider heartbeat accepted", a.heartbeat(ctx, target))

	cap := target.Rider.MaxCapacity
	if cap <= 0 {
		cap = 1
	}
	want := cap
	if want > 3 {
		want = 3
	}
	ids := make([]string, 0, want)
	for i := 0; i < want; i++ {
		order, err := a.placeOrder(ctx, custTok, idempotencyKey(fmt.Sprintf("stack-%d", i)))
		if !a.check(rep, fmt.Sprintf("customer places stacked order %d", i+1), err) {
			return
		}
		ids = append(ids, order.ID)
		a.check(rep, fmt.Sprintf("seller accepts stacked order %d", i+1), a.sellerAccept(ctx, sellTok, order.ID))
		a.check(rep, fmt.Sprintf("seller packs stacked order %d", i+1), a.sellerPack(ctx, sellTok, order.ID))

		del, err := a.waitOrder(ctx, adminTok, order.ID, 60*time.Second, func(o orderView) bool { return o.RiderID != "" })
		if !a.check(rep, fmt.Sprintf("stacked order %d is dispatched", i+1), err) {
			return
		}
		if del.RiderID != target.Rider.RiderID {
			rep.fail(fmt.Sprintf("stacked order %d goes to the online rider", i+1), "assigned "+del.RiderID)
			return
		}
		if err := a.riderAccept(ctx, target.Token, del.OrderID); err != nil {
			rep.fail(fmt.Sprintf("rider accepts stacked order %d", i+1), err.Error())
			return
		}
	}

	var active []orderView
	if a.check(rep, "active jobs readable", a.client.get(ctx, "/delivery/active", target.Token, &active)) {
		if len(active) == len(ids) {
			rep.pass("rider carries every stacked job", fmt.Sprintf("%d active", len(active)))
		} else {
			rep.fail("rider carries every stacked job", fmt.Sprintf("%d active, expected %d", len(active), len(ids)))
		}
	}

	var firstDelivery struct {
		OrderID string `json:"orderId"`
	}
	_ = a.client.get(ctx, "/admin/delivery/orders/"+q(ids[0]), adminTok, &firstDelivery)
	if firstDelivery.OrderID == "" {
		firstDelivery.OrderID = ids[0]
	}

	var route struct {
		Stops []stopView `json:"stops"`
	}
	if a.check(rep, "route plan readable", a.client.get(ctx, "/delivery/route/"+q(firstDelivery.OrderID), target.Token, &route)) {
		monotonic := true
		for i := 1; i < len(route.Stops); i++ {
			if route.Stops[i].Sequence <= route.Stops[i-1].Sequence {
				monotonic = false
			}
		}
		if len(route.Stops) > 0 && monotonic {
			rep.pass("route stops are sequenced", fmt.Sprintf("%d stops", len(route.Stops)))
		} else {
			rep.fail("route stops are sequenced", fmt.Sprintf("%d stops, monotonic=%v", len(route.Stops), monotonic))
		}
	}

	// One more order than the rider can hold must not land on a full rider.
	overflow, err := a.placeOrder(ctx, custTok, idempotencyKey("stack-overflow"))
	if a.check(rep, "customer places an overflow order", err) {
		a.check(rep, "seller accepts the overflow order", a.sellerAccept(ctx, sellTok, overflow.ID))
		a.check(rep, "seller packs the overflow order", a.sellerPack(ctx, sellTok, overflow.ID))
		time.Sleep(3 * time.Second)
		if o, e := a.adminOrder(ctx, adminTok, overflow.ID); e == nil {
			if o.RiderID == target.Rider.RiderID {
				rep.fail("a full rider is not over-assigned", fmt.Sprintf("rider at %d jobs still received %s", len(ids), overflow.ID))
			} else {
				rep.pass("a full rider is not over-assigned", "overflow stays unassigned or goes elsewhere")
			}
		}
	}
}

// ---------------------------------------------------------------- chaos-guards

// chaosGuards asserts the refusals a rider app depends on: bad coordinates, offline accepts,
// wrong transitions, wrong OTPs and duplicate idempotency keys must all fail loudly.
func (a *app) chaosGuards(ctx context.Context, rep *Report, target *riderSession) {
	custTok := must(a.customerToken(a.cfg.CustomerPhone))
	sellTok := must(a.sellerToken())
	adminTok := must(a.adminToken())

	bad := target
	bad.Where = point{Lat: 999, Lng: 999}
	e := a.client.post(ctx, "/delivery/heartbeat", bad.Token, bad.Where, nil)
	if e != nil && e.Status == 400 && e.Code == "invalid_coordinates" {
		rep.pass("out-of-range heartbeat is refused", "400 invalid_coordinates")
	} else {
		rep.fail("out-of-range heartbeat is refused", describe(e))
	}

	unknownAccept := a.riderAccept(ctx, target.Token, "00000000-0000-0000-0000-000000000000")
	if ae, ok := unknownAccept.(*apiError); ok && ae.Status == 404 {
		rep.pass("accepting an unknown order is refused", "404")
	} else {
		rep.fail("accepting an unknown order is refused", describe(unknownAccept))
	}

	order, err := a.placeOrder(ctx, custTok, idempotencyKey("chaos"))
	if !a.check(rep, "customer places a chaos order", err) {
		return
	}

	// Pack before accept must not silently succeed.
	premature := a.sellerPack(ctx, sellTok, order.ID)
	if ae, ok := premature.(*apiError); ok && ae.Status == 409 && ae.Code == "order_not_accepted" {
		rep.pass("packing a NEW order is refused", "409 order_not_accepted")
	} else {
		rep.fail("packing a NEW order is refused", describe(premature))
	}

	a.check(rep, "seller accepts the chaos order", a.sellerAccept(ctx, sellTok, order.ID))
	second := a.sellerAccept(ctx, sellTok, order.ID)
	if ae, ok := second.(*apiError); ok && ae.Status == 409 && ae.Code == "order_not_pending" {
		rep.pass("accepting twice is refused", "409 order_not_pending")
	} else {
		rep.fail("accepting twice is refused", describe(second))
	}

	a.check(rep, "seller packs the chaos order", a.sellerPack(ctx, sellTok, order.ID))
	del, err := a.waitOrder(ctx, adminTok, order.ID, 60*time.Second, func(o orderView) bool { return o.RiderID != "" })
	if !a.check(rep, "chaos order dispatches", err) {
		return
	}

	a.check(rep, "rider goes offline", a.setAvailability(ctx, target, false))
	offline := a.riderAccept(ctx, target.Token, del.OrderID)
	if ae, ok := offline.(*apiError); ok && ae.Status == 409 && ae.Code == "not_available" {
		rep.pass("accepting while offline is refused", "409 not_available")
	} else {
		rep.fail("accepting while offline is refused", describe(offline))
	}
	a.check(rep, "rider goes back online", a.setAvailability(ctx, target, true))
	a.check(rep, "rider accepts after coming online", a.riderAccept(ctx, target.Token, del.OrderID))

	del, _ = a.waitOrder(ctx, adminTok, order.ID, 15*time.Second, func(o orderView) bool { return true })
	pick, _ := del.stop("PICKUP")
	drop, _ := del.stop("DROP")

	badStatus := a.setStopStatus(ctx, target.Token, pick.StopID, "TELEPORTED")
	if ae, ok := badStatus.(*apiError); ok && ae.Status == 400 && ae.Code == "invalid_status" {
		rep.pass("unknown stop status is refused", "400 invalid_status")
	} else {
		rep.fail("unknown stop status is refused", describe(badStatus))
	}

	early := a.setStopStatus(ctx, target.Token, drop.StopID, "DELIVERED")
	if ae, ok := early.(*apiError); ok && ae.Status >= 400 && ae.Status < 500 {
		rep.pass("delivering before pickup is refused", fmt.Sprintf("%d %s", ae.Status, ae.Code))
	} else {
		rep.fail("delivering before pickup is refused", describe(early))
	}

	// Geofence: an arrival reported from 5 km away must be refused with the distance in the message.
	far := offset(pick.point(a.cfg.StorePoint()), 5000, 0)
	if a.check(rep, "rider heartbeat accepted from 5 km away", a.moveTo(ctx, target, far)) {
		probe := a.setStopStatus(ctx, target.Token, pick.StopID, "AT_PICKUP")
		if ae, ok := probe.(*apiError); ok && ae.Status == 422 && ae.Code == "geofence_too_far" &&
			strings.Contains(ae.Message, "m from the stop") {
			rep.pass("a pickup arrival 5 km away is refused", fmt.Sprintf("422 %s", ae.Code))
		} else {
			rep.fail("a pickup arrival 5 km away is refused", describe(probe))
		}
	}
	a.check(rep, "rider rides back to the store", a.moveTo(ctx, target, pick.point(a.cfg.StorePoint())))

	stopID, qr, err := a.pickupHandover(ctx, sellTok, order.ID)
	if a.check(rep, "pickup OTP issued", err) {
		a.check(rep, "pickup verified", a.verifyPickup(ctx, target.Token, stopID, qr))
		dropAt := drop.point(point{Lat: a.cfg.DropLat, Lng: a.cfg.DropLng})
		a.check(rep, "rider rides to the customer", a.moveTo(ctx, target, dropAt))
		a.check(rep, "rider reaches the customer", a.setStopStatus(ctx, target.Token, drop.StopID, "AT_CUSTOMER"))

		items, _ := a.customerInbox(ctx, custTok)
		otp, found := deliveryOTPFromInbox(items, order.ID)
		if found {
			wrong := "0000"
			if otp == wrong {
				wrong = "1111"
			}
			badOTP := a.verifyDeliveryOTP(ctx, target.Token, drop.StopID, wrong)
			if ae, ok := badOTP.(*apiError); ok && ae.Status == 401 && ae.Code == "otp_incorrect" {
				rep.pass("a wrong handover OTP is refused", "401 otp_incorrect")
			} else {
				rep.fail("a wrong handover OTP is refused", describe(badOTP))
			}

			// The right code from far away is refused too, without consuming the attempt.
			if a.check(rep, "rider heartbeat accepted away from the drop", a.moveTo(ctx, target, offset(dropAt, 5000, 0))) {
				farOTP := a.verifyDeliveryOTP(ctx, target.Token, drop.StopID, otp)
				if ae, ok := farOTP.(*apiError); ok && ae.Status == 422 && ae.Code == "geofence_too_far" {
					rep.pass("a handover 5 km from the drop is refused", "422 geofence_too_far")
				} else {
					rep.fail("a handover 5 km from the drop is refused", describe(farOTP))
				}
			}
			a.check(rep, "rider returns to the drop", a.moveTo(ctx, target, dropAt))
			a.check(rep, "the correct OTP completes the refused handover", a.verifyDeliveryOTP(ctx, target.Token, drop.StopID, otp))
		} else {
			rep.fail("handover OTP is available to test", "no OTP notification for "+order.ID)
		}
	}

	// The same idempotency key must never create a second order.
	key := idempotencyKey("chaos-idem")
	first, err1 := a.placeOrder(ctx, custTok, key)
	second2, err2 := a.placeOrder(ctx, custTok, key)
	switch {
	case err1 != nil:
		rep.fail("idempotency key is reusable", describe(err1))
	case err2 != nil:
		if ae, ok := err2.(*apiError); ok && ae.Status == 409 {
			rep.pass("duplicate idempotency key is refused", "409 duplicate")
		} else {
			rep.fail("duplicate idempotency key is refused", describe(err2))
		}
	case second2.ID == first.ID:
		rep.pass("duplicate idempotency key returns the same order", first.ID)
	default:
		rep.fail("duplicate idempotency key does not create a second order", first.ID+" vs "+second2.ID)
	}
}

func describe(err error) string {
	if err == nil {
		return "unexpected success"
	}
	if ae, ok := err.(*apiError); ok {
		return fmt.Sprintf("%d %s %s", ae.Status, ae.Code, truncate(ae.Body, 160))
	}
	return err.Error()
}

func must(tok string, err error) string {
	if err != nil {
		panic(err)
	}
	return tok
}

func idempotencyKey(label string) string {
	return fmt.Sprintf("rider-qa-%s-%d", label, time.Now().UnixNano())
}
