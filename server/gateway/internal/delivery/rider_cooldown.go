package delivery

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

// Gentle reject cooldown (0258): three consecutive EXPLICIT declines pause new offers for five
// minutes with no rupee deduction. Network drops, app kills and offer timeouts are not active
// declines, so only the reject endpoint (an explicit tap) increments the streak.
const (
	RejectPauseAfterCount = 3
	RejectPauseWindow     = 5 * time.Minute
)

// NextRejectPause is the pure streak decision: the 3rd consecutive explicit decline pauses
// offers for RejectPauseWindow from now; 1st/2nd do not pause, and the 4th+ keeps the pause
// rolling forward. Zero or negative streak never pauses.
func NextRejectPause(streak int, now time.Time) (time.Time, bool) {
	if streak < RejectPauseAfterCount {
		return time.Time{}, false
	}
	return now.Add(RejectPauseWindow), true
}

// dropPhotoKeyPrefix is the private-bucket prefix every drop proof lives under. The admin read only
// presigns a key under this prefix, so a caller can never point it at another private object.
const dropPhotoKeyPrefix = "drop-proof/"

// dropPhotoUploadURL handles POST /delivery/{orderId}/drop-photo/url: mints a short-lived presigned
// PUT for the rider's own active job, so the photo streams straight to the private bucket and the app
// sends only the returned key back to setDropPhoto. A key is never minted for a job that is not this
// rider's, and the optional photo never delays the OTP/COD drop.
func (h *Handler) dropPhotoUploadURL(w http.ResponseWriter, r *http.Request) {
	if h.photoSigner == nil || !h.photoSigner.Enabled() {
		httpx.Fail(w, http.StatusServiceUnavailable, "media_unavailable", "media storage not configured")
		return
	}
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	order, err := h.repo.Route(r.Context(), rider.RiderID, chi.URLParam(r, "orderId"))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	key := fmt.Sprintf("%s%s/%d.jpg", dropPhotoKeyPrefix, order.OrderID, time.Now().UnixNano())
	url, err := h.photoSigner.PresignPut(r.Context(), h.photoSigner.PrivateBucket(), key, 300*time.Second)
	if err != nil {
		httpx.Fail(w, http.StatusBadGateway, "media_unavailable", "could not sign the upload url")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"key": key, "uploadUrl": url, "expiresIn": 300})
}

// adminDropPhoto handles GET /admin/delivery/orders/{orderId}/drop-photo: a short-lived presigned GET
// of the optional contactless drop proof for the admin order detail drawer. Only a key under the
// drop-proof prefix is presigned, and a job with no photo answers 404 (the drawer hides the tile).
func (h *Handler) adminDropPhoto(w http.ResponseWriter, r *http.Request) {
	if h.photoSigner == nil || !h.photoSigner.Enabled() {
		httpx.Fail(w, http.StatusServiceUnavailable, "media_unavailable", "media storage not configured")
		return
	}
	key, err := h.repo.DropPhotoKey(r.Context(), chi.URLParam(r, "orderId"))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !strings.HasPrefix(key, dropPhotoKeyPrefix) || strings.Contains(key, "..") {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no drop photo")
		return
	}
	url, err := h.photoSigner.PresignGet(r.Context(), h.photoSigner.PrivateBucket(), key, 300*time.Second)
	if err != nil {
		httpx.Fail(w, http.StatusBadGateway, "media_unavailable", "could not sign the photo url")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"url": url, "expiresIn": 300})
}

// DropPhotoKey returns the stored private key of a job's optional drop proof ("" when none), so the
// Super Admin drawer can presign it. It reads one row and never touches a public bucket.
func (r *Repo) DropPhotoKey(ctx context.Context, orderID string) (string, error) {
	if r == nil || r.pool == nil {
		return "", fmt.Errorf("delivery: database not configured")
	}
	var key string
	err := r.pool.QueryRow(ctx, `
		select coalesce(drop_photo_key, '')
		  from delivery.delivery_orders
		 where order_id = $1 or customer_order_id = $1
		 order by created_at desc
		 limit 1`, strings.TrimSpace(orderID)).Scan(&key)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	return key, err
}

// setDropPhoto handles PUT /delivery/{orderId}/drop-photo: the rider attaches the private R2
// key of an optional contactless drop proof photo to their active job. The key is validated by
// the repo and only the owning rider may set it.
func (h *Handler) setDropPhoto(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Key string `json:"key"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "a photo key is required")
		return
	}
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	order, err := h.repo.SetDropPhotoKey(r.Context(), rider.RiderID, chi.URLParam(r, "orderId"), body.Key)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_DROP_PHOTO", order.OrderID, nil,
		map[string]any{"riderId": rider.RiderID})
	httpx.JSON(w, http.StatusOK, order)
}

// IncrementExplicitRejectStreak advances the rider's consecutive explicit-decline counter and,
// on the 3rd skip, sets offer_pause_until = now() + 5 minutes. It returns the new streak and
// the active pause deadline (nil when not paused). Never touches money.
func (r *Repo) IncrementExplicitRejectStreak(ctx context.Context, riderID string) (int, *time.Time, error) {
	if r == nil || r.pool == nil {
		return 0, nil, fmt.Errorf("delivery: database not configured")
	}
	var streak int
	var pauseUntil *time.Time
	err := r.pool.QueryRow(ctx, `
		update delivery.delivery_boys b
		   set explicit_reject_streak = b.explicit_reject_streak + 1,
		       offer_pause_until = case
		         when b.explicit_reject_streak + 1 >= $2 then now() + make_interval(secs => $3)
		         else b.offer_pause_until
		       end,
		       updated_at = now()
		 where b.rider_id = $1
		 returning b.explicit_reject_streak,
		           case when b.offer_pause_until is not null and b.offer_pause_until > now()
		                then b.offer_pause_until end`,
		riderID, RejectPauseAfterCount, RejectPauseWindow.Seconds()).
		Scan(&streak, &pauseUntil)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil, ErrNotFound
	}
	return streak, pauseUntil, err
}

// ResetExplicitRejectStreak clears the streak and any cooldown on accept (a completed accept
// ends the run of skips).
func (r *Repo) ResetExplicitRejectStreak(ctx context.Context, riderID string) error {
	if r == nil || r.pool == nil || strings.TrimSpace(riderID) == "" {
		return nil
	}
	_, err := r.pool.Exec(ctx, `
		update delivery.delivery_boys
		   set explicit_reject_streak = 0, offer_pause_until = null, updated_at = now()
		 where rider_id = $1 and (explicit_reject_streak <> 0 or offer_pause_until is not null)`,
		riderID)
	return err
}

// ClearOfferPause lifts the pause for the given riders (the cooldown auto-lift when no other
// free rider is available).
func (r *Repo) ClearOfferPause(ctx context.Context, riderIDs []string) error {
	if r == nil || r.pool == nil || len(riderIDs) == 0 {
		return nil
	}
	_, err := r.pool.Exec(ctx, `
		update delivery.delivery_boys
		   set offer_pause_until = null, explicit_reject_streak = 0, updated_at = now()
		 where rider_id = any($1) and offer_pause_until is not null`, riderIDs)
	return err
}

// PausedOfferRiderIDs reports which of the given riders are inside their 5-minute offer pause.
func (r *Repo) PausedOfferRiderIDs(ctx context.Context, riderIDs []string) (map[string]bool, error) {
	out := map[string]bool{}
	if r == nil || r.pool == nil || len(riderIDs) == 0 {
		return out, nil
	}
	rows, err := r.pool.Query(ctx, `
		select rider_id from delivery.delivery_boys
		 where rider_id = any($1) and offer_pause_until is not null and offer_pause_until > now()`,
		riderIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}

// LiftOfferPauseIfNoOtherFree auto-lifts a paused rider's cooldown when no other ACTIVE,
// available, under-capacity rider exists in their zone (or, for a rider with no stamped zone,
// their state). This keeps a lone night rider from being paused out of work.
func (r *Repo) LiftOfferPauseIfNoOtherFree(ctx context.Context, riderID string) error {
	if r == nil || r.pool == nil || strings.TrimSpace(riderID) == "" {
		return nil
	}
	_, err := r.pool.Exec(ctx, `
		update delivery.delivery_boys b
		   set offer_pause_until = null, explicit_reject_streak = 0, updated_at = now()
		 where b.rider_id = $1
		   and b.offer_pause_until is not null
		   and not exists (
		     select 1 from delivery.delivery_boys o
		      where o.rider_id <> b.rider_id
		        and o.status = 'ACTIVE'
		        and o.is_available
		        and o.current_load < o.max_capacity
		        and (case when coalesce(b.zone_id, '') <> ''
		                  then coalesce(o.zone_id, '') = b.zone_id
		                  else coalesce(o.state_code, '') = b.state_code end))`, riderID)
	return err
}

// SetDropPhotoKey stores the optional private R2 key of a contactless drop proof photo on the
// rider's own delivery job. The key is validated as an R2-style relative key (no scheme, no
// traversal) and never logged. A DROP already DELIVERED keeps its photo.
func (r *Repo) SetDropPhotoKey(ctx context.Context, riderID, orderID, key string) (Order, error) {
	if r == nil || r.pool == nil {
		return Order{}, fmt.Errorf("delivery: database not configured")
	}
	key = strings.TrimSpace(key)
	if key == "" || len(key) > 300 || strings.Contains(key, "://") || strings.Contains(key, "..") ||
		strings.HasPrefix(key, "/") {
		return Order{}, fmt.Errorf("%w: invalid drop photo key", ErrConflict)
	}
	tag, err := r.pool.Exec(ctx, `
		update delivery.delivery_orders
		   set drop_photo_key = $3, updated_at = now()
		 where order_id = $2 and rider_id = $1 and status in ('ACCEPTED', 'ASSIGNED')`,
		riderID, orderID, key)
	if err != nil {
		return Order{}, err
	}
	if tag.RowsAffected() == 0 {
		return Order{}, fmt.Errorf("%w: order is not an active job for this rider", ErrConflict)
	}
	return r.Route(ctx, riderID, orderID)
}
