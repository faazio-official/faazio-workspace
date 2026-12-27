package delivery

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/mapsbilling"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

// Seller rider ETA: a ₹0 projection from the rider's own Valkey heartbeat to the next stop.
// It never calls Google Routes, never exposes the rider's phone, and is throttled through Valkey.
const (
	sellerETAMaxHeartbeatAge = 2 * time.Minute
	sellerETARoadFactor      = 1.3 // straight-line -> urban road distance
	sellerETASpeedMetersSec  = 5.0 // 18 km/h two-wheeler average
)

// SellerRiderETA is GET /delivery/seller/orders/{orderID}/rider-eta.
type SellerRiderETA struct {
	OrderID           string `json:"orderId"`
	Status            string `json:"status"`
	RiderName         string `json:"riderName,omitempty"`
	Target            string `json:"target,omitempty"` // SHOP before pickup, CUSTOMER after
	Label             string `json:"label,omitempty"`  // coarse seller-facing state, never a fake ETA
	EtaMinutes        *int   `json:"etaMinutes,omitempty"`
	DistanceMeters    *int   `json:"distanceMeters,omitempty"`
	LocationUpdatedAt string `json:"locationUpdatedAt,omitempty"`
}

// WithSellerMapsUsage attaches the Maps usage tracker so each seller ETA projection is recorded
// (throttled) as a zero-cost `seller_eta` event, never a billable Google call.
func (h *Handler) WithSellerMapsUsage(t *mapsbilling.Tracker) *Handler {
	h.mapsUsage = t
	return h
}

// SellerRiderNextStop returns the assigned rider, the next unfinished stop target and its
// coordinate when the delivery job belongs to one of the seller's own stores. Only the rider's
// display name travels; the phone number is never selected.
func (r *Repo) SellerRiderNextStop(ctx context.Context, orderID, sellerID string) (riderID, riderName, target, targetStatus string, lat, lng float64, ok bool, err error) {
	if r == nil || r.pool == nil {
		return "", "", "", "", 0, 0, false, errors.New("delivery: database not configured")
	}
	err = r.pool.QueryRow(ctx, `
		select d.rider_id, coalesce(b.full_name, ''),
		       case when st.stop_type::text = 'PICKUP' then 'SHOP' else 'CUSTOMER' end,
		       st.status::text, st.latitude, st.longitude
		  from delivery.delivery_orders d
		  join delivery.delivery_boys b on b.rider_id = d.rider_id
		  join lateral (
		        select s.stop_type, s.status, s.latitude, s.longitude
		          from delivery.delivery_stops s
		         where s.delivery_order_id = d.order_id
		           and s.status not in ('DELIVERED', 'FAILED')
		         order by s.sequence asc
		         limit 1
		       ) st on true
		 where (d.order_id = $1 or d.customer_order_id = $1)
		   and d.status in ('ASSIGNED', 'ACCEPTED', 'ROUTE_COMPLETE')
		   and st.latitude is not null and st.longitude is not null
		   and exists (
		        select 1
		          from checkout.orders o
		          join directory.stores s on s.id = any(o.vendor_store_ids)
		         where o.order_id = d.customer_order_id and s.seller_id = $2)
		 order by d.created_at desc
		 limit 1`, strings.TrimSpace(orderID), sellerID).
		Scan(&riderID, &riderName, &target, &targetStatus, &lat, &lng)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", "", "", 0, 0, false, nil
	}
	if err != nil {
		return "", "", "", "", 0, 0, false, err
	}
	return riderID, riderName, target, targetStatus, lat, lng, true, nil
}

// sellerRiderETA serves one seller-scoped ETA pill. Cached briefly in Valkey so the seller order
// board poll never touches Postgres on every tick; a missing, stale or unassigned rider is an
// honest status, never a fabricated ETA.
func (h *Handler) sellerRiderETA(w http.ResponseWriter, r *http.Request) {
	orderID := strings.TrimSpace(chi.URLParam(r, "orderID"))
	sellerID := auth.SellerID(r.Context())
	if orderID == "" || sellerID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "order id is required")
		return
	}
	key := cache.DeliverySellerETA(orderID)
	var cached SellerRiderETA
	if h.cache.GetJSON(r.Context(), key, &cached) {
		httpx.JSON(w, http.StatusOK, cached)
		return
	}
	out := SellerRiderETA{OrderID: orderID, Status: "UNASSIGNED"}
	riderID, riderName, target, targetStatus, targetLat, targetLng, ok, err := h.repo.SellerRiderNextStop(r.Context(), orderID, sellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "eta_unavailable", "could not read rider ETA")
		return
	}
	if !ok {
		h.cache.SetJSON(r.Context(), key, out, cache.TTLDeliverySellerETA)
		httpx.JSON(w, http.StatusOK, out)
		return
	}
	out.RiderName = riderName
	out.Target = target
	if targetStatus == StopAtPickup {
		out.Label = "Waiting at shop"
	}
	var hb Heartbeat
	if !h.cache.GetJSON(r.Context(), cache.DeliveryRiderLocation(riderID), &hb) {
		out.Status = "NO_LOCATION"
		h.cache.SetJSON(r.Context(), key, out, cache.TTLDeliverySellerETA)
		httpx.JSON(w, http.StatusOK, out)
		return
	}
	if updated, perr := time.Parse(time.RFC3339, hb.UpdatedAt); perr != nil || time.Since(updated) > sellerETAMaxHeartbeatAge {
		out.Status = "STALE"
		out.LocationUpdatedAt = hb.UpdatedAt
		h.cache.SetJSON(r.Context(), key, out, cache.TTLDeliverySellerETA)
		httpx.JSON(w, http.StatusOK, out)
		return
	}
	meters := haversineMeters(hb.Latitude, hb.Longitude, targetLat, targetLng)
	roadMeters := int(math.Round(meters * sellerETARoadFactor))
	etaSeconds := float64(roadMeters) / sellerETASpeedMetersSec
	etaMinutes := int(math.Ceil(etaSeconds / 60))
	if etaMinutes < 1 {
		etaMinutes = 1
	}
	out.Status = "EN_ROUTE"
	out.DistanceMeters = &roadMeters
	out.EtaMinutes = &etaMinutes
	if out.Label == "" {
		if etaMinutes <= 1 {
			out.Label = "Arriving now"
		} else {
			out.Label = fmt.Sprintf("Rider %d min away", etaMinutes)
		}
	}
	out.LocationUpdatedAt = hb.UpdatedAt
	h.cache.SetJSON(r.Context(), key, out, cache.TTLDeliverySellerETA)
	// 0257: one zero-cost `seller_eta` usage event per order per 25 s window. The beacon is
	// recorded through the same tracker as the billable calls, so the admin cost page shows the
	// seller ETA volume without ever billing it.
	if h.mapsUsage != nil && h.cache.AcquireLock(r.Context(),
		cache.DeliverySellerETALock(sellerID, orderID), cache.TTLDeliverySellerETALock) == nil {
		h.mapsUsage.Record(r.Context(), mapsbilling.Event{
			SKUKey:     mapsbilling.SkuHaversineFallback,
			EventType:  "seller_eta",
			AppSurface: mapsbilling.SurfaceSellerWeb,
			OrderID:    orderID,
			Outcome:    mapsbilling.OutcomeFallback,
		})
	}
	httpx.JSON(w, http.StatusOK, out)
}

// haversineMeters lives in dispatch.go — the seller ETA reuses the same great-circle helper so the
// two distance readings on the rider cockpit never disagree.
