package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strings"
	"sync"
	"time"
)

type point struct {
	Lat float64 `json:"latitude"`
	Lng float64 `json:"longitude"`
}

// riderSession is one real delivery rider identity: the profile is read from the gateway, never
// fabricated, so a scenario can only run against riders that actually exist and are active.
type riderSession struct {
	Phone  string    `json:"phone"`
	Token  string    `json:"-"`
	Rider  riderView `json:"rider"`
	Where  point     `json:"where"`
	Online bool      `json:"online"`
}

type riderView struct {
	RiderID     string  `json:"riderId"`
	FullName    string  `json:"fullName"`
	Phone       string  `json:"phone"`
	StateCode   string  `json:"stateCode"`
	VehicleType string  `json:"vehicleType"`
	MaxCapacity int     `json:"maxCapacity"`
	Status      string  `json:"status"`
	IsAvailable bool    `json:"isAvailable"`
	CurrentLoad int     `json:"currentLoad"`
	Rating      float64 `json:"rating"`
}

func (a *app) riderToken(phone string) (string, error) {
	return a.issuer.mint(tokenClaims{Sub: personaSub("rider:" + phone), Phone: normalizePhone(phone)})
}

func (a *app) customerToken(phone string) (string, error) {
	return a.issuer.mint(tokenClaims{Sub: personaSub("customer:" + phone), Phone: normalizePhone(phone)})
}

func (a *app) sellerToken() (string, error) {
	return a.issuer.mint(tokenClaims{
		Sub:      personaSub("seller:" + a.cfg.SellerID),
		AppRole:  "SELLER",
		SellerID: a.cfg.SellerID,
		Phone:    normalizePhone(a.cfg.CustomerPhone),
	})
}

func (a *app) adminToken() (string, error) {
	return a.issuer.mint(tokenClaims{Sub: personaSub("admin"), AppRole: "SUPER_ADMIN"})
}

// loadRider reads the rider behind a phone from the gateway and mints its bearer token.
func (a *app) loadRider(ctx context.Context, phone string) (riderSession, error) {
	phone = normalizePhone(phone)
	if phone == "" {
		return riderSession{}, fmt.Errorf("invalid rider phone")
	}
	tok, err := a.riderToken(phone)
	if err != nil {
		return riderSession{}, err
	}
	var r riderView
	if e := a.client.get(ctx, "/delivery/me", tok, &r); e != nil {
		return riderSession{}, fmt.Errorf("rider %s: %w", phone, e)
	}
	if !strings.EqualFold(r.Status, "ACTIVE") {
		return riderSession{}, fmt.Errorf("rider %s is %s (application must be VERIFIED and ACTIVATED in the portal)", phone, r.Status)
	}
	return riderSession{Phone: phone, Token: tok, Rider: r}, nil
}

func (a *app) heartbeat(ctx context.Context, s *riderSession) error {
	if e := a.client.post(ctx, "/delivery/heartbeat", s.Token, s.Where, nil); e != nil {
		return e
	}
	s.Online = true
	return nil
}

// moveTo relocates the rider and beats once, so the next stop arrival or completion is judged
// against the position the rider app would really report.
func (a *app) moveTo(ctx context.Context, s *riderSession, p point) error {
	s.Where = p
	return a.heartbeat(ctx, s)
}

func (a *app) setAvailability(ctx context.Context, s *riderSession, available bool) error {
	if !available {
		return errOf(a.client.put(ctx, "/delivery/availability", s.Token, map[string]bool{"available": false}, nil))
	}
	// Going online must clear the go-online gates; the legacy availability route rejects true.
	var res struct {
		Status  string `json:"status"`
		Reason  string `json:"reason"`
		Message string `json:"message"`
	}
	if e := a.client.post(ctx, "/delivery/go-online", s.Token, map[string]float64{
		"latitude": s.Where.Lat, "longitude": s.Where.Lng,
	}, &res); e != nil {
		return e
	}
	if res.Status != "READY" {
		return fmt.Errorf("go online refused: %s (%s) %s", res.Status, res.Reason, res.Message)
	}
	return nil
}

// startHeartbeats keeps every virtual rider's coordinate fresh for the run, which is what the
// dispatch scorer reads. They are real authenticated riders, not injected cache rows.
func (a *app) startHeartbeats(ctx context.Context, riders []*riderSession, every time.Duration) func() {
	if len(riders) == 0 {
		return func() {}
	}
	hctx, cancel := context.WithCancel(ctx)
	var wg sync.WaitGroup
	for _, r := range riders {
		wg.Add(1)
		go func(s *riderSession) {
			defer wg.Done()
			t := time.NewTicker(every)
			defer t.Stop()
			for {
				select {
				case <-hctx.Done():
					return
				case <-t.C:
					_ = a.heartbeat(hctx, s)
				}
			}
		}(r)
	}
	var once sync.Once
	return func() {
		once.Do(func() {
			cancel()
			wg.Wait()
		})
	}
}

// stagger places n riders on a straight line away from the store, ~250 m apart, so "nearest rider
// wins" is an arithmetic fact rather than a guess.
func stagger(store point, n int) []point {
	const metersPerStep = 250.0
	out := make([]point, 0, n)
	for i := 0; i < n; i++ {
		out = append(out, offset(store, metersPerStep*float64(i+1), 0))
	}
	return out
}

func offset(p point, metersNorth, metersEast float64) point {
	const earthR = 6371000.0
	return point{
		Lat: p.Lat + (metersNorth/earthR)*(180/math.Pi),
		Lng: p.Lng + (metersEast/(earthR*math.Cos(p.Lat*math.Pi/180)))*(180/math.Pi),
	}
}

func distanceMeters(a, b point) float64 {
	const earthR = 6371000.0
	rad := math.Pi / 180
	dLat := (b.Lat - a.Lat) * rad
	dLng := (b.Lng - a.Lng) * rad
	h := math.Sin(dLat/2)*math.Sin(dLat/2) +
		math.Cos(a.Lat*rad)*math.Cos(b.Lat*rad)*math.Sin(dLng/2)*math.Sin(dLng/2)
	return 2 * earthR * math.Asin(math.Min(1, math.Sqrt(h)))
}

// ---------------------------------------------------------------- order flows

type orderRef struct {
	ID       string   `json:"id"`
	Number   string   `json:"orderNumber"`
	Status   string   `json:"status"`
	StoreIDs []string `json:"vendorStoreIds"`
}

func (a *app) placeOrder(ctx context.Context, customerToken, idempotencyKey string) (orderRef, error) {
	body := map[string]any{
		"items":            []map[string]any{{"productId": a.cfg.ProductID, "qty": 1}},
		"addressId":        a.cfg.AddressID,
		"fulfillment":      "delivery",
		"idempotencyKey":   idempotencyKey,
		"paymentMethod":    "COD",
		"deliveryLocation": map[string]float64{"latitude": a.cfg.DropLat, "longitude": a.cfg.DropLng},
	}
	var out orderRef
	if e := a.client.post(ctx, "/orders", customerToken, body, &out); e != nil {
		return out, e
	}
	if out.ID == "" {
		return out, fmt.Errorf("order placed without an id in the response")
	}
	return out, nil
}

func (a *app) sellerAccept(ctx context.Context, token, orderID string) error {
	return errOf(a.client.put(ctx, "/seller/orders/"+q(orderID)+"/accept", token, nil, nil))
}

func (a *app) sellerPack(ctx context.Context, token, orderID string) error {
	return errOf(a.client.put(ctx, "/seller/orders/"+q(orderID)+"/pack", token, nil, nil))
}

func (a *app) pickupHandover(ctx context.Context, token, orderID string) (stopID, otp string, err error) {
	var out struct {
		StopID string `json:"stopId"`
		Code   string `json:"code"`
	}
	if e := a.client.get(ctx, "/seller/orders/"+q(orderID)+"/pickup-otp", token, &out); e != nil {
		return "", "", e
	}
	if out.StopID == "" || out.Code == "" {
		return "", "", fmt.Errorf("pickup handover returned no OTP")
	}
	return out.StopID, out.Code, nil
}

func (a *app) riderAccept(ctx context.Context, token, deliveryID string) error {
	return errOf(a.client.post(ctx, "/delivery/"+q(deliveryID)+"/accept", token, map[string]any{}, nil))
}

func (a *app) riderReject(ctx context.Context, token, deliveryID string) error {
	return errOf(a.client.post(ctx, "/delivery/"+q(deliveryID)+"/reject", token, map[string]any{}, nil))
}

func (a *app) verifyPickup(ctx context.Context, token, stopID, otp string) error {
	return errOf(a.client.post(ctx, "/delivery/pickup/verify", token, map[string]string{"stopId": stopID, "otp": otp}, nil))
}

func (a *app) setStopStatus(ctx context.Context, token, stopID, status string) error {
	return errOf(a.client.put(ctx, "/delivery/stop/"+q(stopID)+"/status", token, map[string]string{"status": status}, nil))
}

// verifyDeliveryOTP submits the 4-digit handover code for a drop stop. The gateway decodes this
// payload with unknown fields rejected, so it carries exactly {stopId, otp} — the stop id alone
// scopes the code to its delivery order.
func (a *app) verifyDeliveryOTP(ctx context.Context, token, stopID, otp string) error {
	return errOf(a.client.post(ctx, "/delivery/otp/verify", token, map[string]string{
		"stopId": stopID, "otp": otp,
	}, nil))
}

func (a *app) adminOrder(ctx context.Context, token, orderID string) (orderView, *apiError) {
	raw, e := a.client.do(ctx, "GET", "/admin/delivery/orders/"+q(orderID), token, nil)
	if e != nil {
		return orderView{}, e
	}
	o, err := decodeOrder(raw)
	if err != nil {
		return orderView{}, &apiError{Status: 0, Message: err.Error()}
	}
	return o, nil
}

func (a *app) waitOrder(ctx context.Context, token, orderID string, timeout time.Duration, pred func(orderView) bool) (orderView, error) {
	deadline := time.Now().Add(timeout)
	var last orderView
	var lastErr error
	for {
		o, e := a.adminOrder(ctx, token, orderID)
		if e == nil {
			last = o
			if pred(o) {
				return o, nil
			}
		} else {
			lastErr = e
		}
		if time.Now().After(deadline) {
			if lastErr != nil && last.OrderID == "" {
				return last, lastErr
			}
			return last, fmt.Errorf("timed out after %s waiting for order %s (status=%s rider=%s attempts=%d)",
				timeout, orderID, last.Status, last.RiderID, last.DispatchAttempts)
		}
		select {
		case <-ctx.Done():
			return last, ctx.Err()
		case <-time.After(time.Second):
		}
	}
}

type inboxItem struct {
	Kind  string          `json:"kind"`
	Title string          `json:"title"`
	Body  string          `json:"body"`
	Data  json.RawMessage `json:"data"`
}

func (a *app) customerInbox(ctx context.Context, token string) ([]inboxItem, error) {
	var items []inboxItem
	if e := a.client.get(ctx, "/notifications", token, &items); e != nil {
		return nil, e
	}
	return items, nil
}

var otpPattern = regexp.MustCompile(`\b(\d{4})\b`)

// deliveryOTPFromInbox finds the handover code the gateway enqueued for this customer order. It
// reads the real notification row, so a broken OTP enqueue fails the trip instead of being hidden.
func deliveryOTPFromInbox(items []inboxItem, orderID string) (string, bool) {
	for _, item := range items {
		if len(item.Data) > 0 {
			var d struct {
				OrderID string `json:"orderId"`
			}
			if json.Unmarshal(item.Data, &d) == nil && d.OrderID != "" && d.OrderID != orderID {
				continue
			}
		}
		if !strings.Contains(strings.ToLower(item.Title+" "+item.Body), "otp") {
			continue
		}
		if m := otpPattern.FindStringSubmatch(item.Body); m != nil {
			return m[1], true
		}
	}
	return "", false
}
