package delivery

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// slotOverride is one delivery.slot_overrides row: operator-supplied metadata for a single
// zone/date/hour cell. Missing override columns keep the computed defaults.
type slotOverride struct {
	Tier             string
	NoMinLoginHours  bool
	BreakMinutes     int
	UnlockAt         *time.Time
	EstMinPaisa      *int64
	EstMaxPaisa      *int64
	PayoutDisclaimer string
	BaseStoreID      string
}

type querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

func slotKey(date string, hour int) string {
	return date + "#" + strconv.Itoa(hour)
}

// loadSlotOverrides reads overrides for the rider's zone across the bookable date window.
// A missing table (migration not yet applied) degrades to an empty map instead of failing the grid.
func loadSlotOverrides(ctx context.Context, q querier, zoneID, fromDate, toDate string) (map[string]slotOverride, error) {
	out := map[string]slotOverride{}
	rows, err := q.Query(ctx, `
		select slot_date::text, slot_hour, tier, no_min_login_hours, break_minutes,
		       unlock_at, est_min_paisa, est_max_paisa, payout_disclaimer, coalesce(base_store_id, '')
		  from delivery.slot_overrides
		 where zone_id = $1 and slot_date between $2::date and $3::date`,
		zoneID, fromDate, toDate)
	if err != nil {
		if isUndefinedTable(err) {
			return out, nil
		}
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var date, tier, disclaimer, baseStore string
		var hour, breakMin int
		var noMin bool
		var unlock *time.Time
		var estMin, estMax *int64
		if err := rows.Scan(&date, &hour, &tier, &noMin, &breakMin, &unlock, &estMin, &estMax, &disclaimer, &baseStore); err != nil {
			return nil, err
		}
		out[slotKey(date, hour)] = slotOverride{
			Tier: tier, NoMinLoginHours: noMin, BreakMinutes: breakMin, UnlockAt: unlock,
			EstMinPaisa: estMin, EstMaxPaisa: estMax, PayoutDisclaimer: disclaimer, BaseStoreID: baseStore,
		}
	}
	return out, rows.Err()
}

func isUndefinedTable(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "42P01"
}

// applySlotOverride merges operator metadata onto a computed slot view. Nil estimates keep the
// rate-card range; a tier left empty stays REGULAR.
func applySlotOverride(v SlotView, o slotOverride) SlotView {
	if o.Tier != "" {
		v.Tier = o.Tier
	}
	v.NoMinLoginHours = o.NoMinLoginHours
	v.BreakMinutes = o.BreakMinutes
	if o.UnlockAt != nil {
		s := o.UnlockAt.In(istZone).Format(time.RFC3339)
		v.UnlockAt = &s
	}
	if o.EstMinPaisa != nil {
		v.EstMinPaisa = *o.EstMinPaisa
	}
	if o.EstMaxPaisa != nil {
		v.EstMaxPaisa = *o.EstMaxPaisa
	}
	if o.PayoutDisclaimer != "" {
		v.PayoutDisclaimer = o.PayoutDisclaimer
	}
	if o.BaseStoreID != "" {
		v.BaseStoreID = o.BaseStoreID
	}
	return v
}

// bookedActiveNow reports whether the rider's selection includes the current IST hour, which is
// what makes the "Go online now!" pop-up eligible right after booking.
func bookedActiveNow(now time.Time, refs []slotRef) bool {
	n := istNow(now)
	today := n.Format("2006-01-02")
	for _, ref := range refs {
		if ref.Date == today && ref.Hour == n.Hour() {
			return true
		}
	}
	return false
}

// BookedSlots returns the rider's own upcoming/active BOOKED gigs enriched with slot metadata for
// the Booking Status screen.
func (r *Repo) BookedSlots(ctx context.Context, riderID string, now time.Time) ([]SlotView, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	settings, err := r.PayoutSettings(ctx)
	if err != nil {
		return nil, err
	}
	settings = settings.withSlotDefaults()
	today := istNow(now).Format("2006-01-02")
	rows, err := r.pool.Query(ctx, `
		select slot_date::text, slot_hour, zone_id, tier, no_min_login_hours, break_minutes,
		       unlock_at, est_min_paisa, est_max_paisa, payout_disclaimer, coalesce(base_store_id, '')
		  from delivery.rider_slot_bookings
		 where rider_id = $1 and status = 'BOOKED' and slot_date >= $2::date
		 order by slot_date, slot_hour`, riderID, today)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SlotView{}
	for rows.Next() {
		var date, zoneID, tier, disclaimer, baseStore string
		var hour, breakMin int
		var noMin bool
		var unlock *time.Time
		var estMin, estMax *int64
		if err := rows.Scan(&date, &hour, &zoneID, &tier, &noMin, &breakMin,
			&unlock, &estMin, &estMax, &disclaimer, &baseStore); err != nil {
			return nil, err
		}
		view := slotViewForZone(date, hour, 1, true, 1, zoneID, settings)
		o := slotOverride{
			Tier: tier, NoMinLoginHours: noMin, BreakMinutes: breakMin, UnlockAt: unlock,
			EstMinPaisa: estMin, EstMaxPaisa: estMax, PayoutDisclaimer: disclaimer, BaseStoreID: baseStore,
		}
		out = append(out, applySlotOverride(view, o))
	}
	return out, rows.Err()
}

// bookedSlots handles GET /delivery/slots/booked.
func (h *Handler) bookedSlots(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	now := time.Now()
	slots, err := h.repo.BookedSlots(r.Context(), rider.RiderID, now)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"slots":     slots,
		"activeNow": bookedActiveNow(now, slotRefsOf(slots)),
	})
}

func slotRefsOf(slots []SlotView) []slotRef {
	refs := make([]slotRef, 0, len(slots))
	for _, s := range slots {
		refs = append(refs, slotRef{Date: s.Date, Hour: s.Hour})
	}
	return refs
}
