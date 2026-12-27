package delivery

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// Slot business rules (documented authority: docs/user-interaction-workflow/delivery/shifts/hourly-slots.md).
// The grid covers remaining hours of today plus tomorrow and the day after, one row per clock hour.
const (
	slotFirstHour = 6  // 06:00–07:00 IST
	slotLastHour  = 22 // 22:00–23:00 IST
	slotDaysAhead = 2  // today + 2 = 3 days
)

// SlotView is one hourly cell in the booking grid.
type SlotView struct {
	Date             string  `json:"date"`   // YYYY-MM-DD (IST calendar day)
	Hour             int     `json:"hour"`   // start hour, 6..22
	Label            string  `json:"label"`  // "06:00–07:00"
	Demand           string  `json:"demand"` // PEAK | STANDARD
	Status           string  `json:"status"` // AVAILABLE | BOOKED | FULL
	ZoneID           string  `json:"zoneId,omitempty"`
	PayoutMinPaisa   int64   `json:"payoutMinPaisa"`
	PayoutMaxPaisa   int64   `json:"payoutMaxPaisa"`
	Tier             string  `json:"tier"`
	NoMinLoginHours  bool    `json:"noMinLoginHours"`
	BreakMinutes     int     `json:"breakMinutes"`
	UnlockAt         *string `json:"unlockAt,omitempty"`
	EstMinPaisa      int64   `json:"estMinPaisa"`
	EstMaxPaisa      int64   `json:"estMaxPaisa"`
	PayoutDisclaimer string  `json:"payoutDisclaimer,omitempty"`
	BaseStoreID      string  `json:"baseStoreId,omitempty"`
}

// SlotGridResponse is GET /delivery/slots.
type SlotGridResponse struct {
	Slots []SlotView `json:"slots"`
}

// slotRef is one requested slot in POST /delivery/slots/book or DELETE /delivery/slots/book.
type slotRef struct {
	Date string `json:"date"`
	Hour int    `json:"hour"`
}

type slotBookRequest struct {
	Slots []slotRef `json:"slots"`
}

// ErrInvalidSlot marks a selection the booking window/rule rejects (HTTP 400).
var ErrInvalidSlot = errors.New("invalid slot selection")

// ErrSlotZoneRequired means the rider has no real H3 zone assigned, so a booking has no zone to
// count against (HTTP 400).
var ErrSlotZoneRequired = errors.New("assign a delivery zone before booking slots")

// ErrSlotZoneNotBookable means the rider's zone exists but is PAUSED/DRAFT/ARCHIVED (HTTP 409).
type SlotZoneNotBookableError struct {
	ZoneID string
	Status string
}

func (e *SlotZoneNotBookableError) Error() string {
	return fmt.Sprintf("delivery: zone %s is %s and is not accepting slot bookings", e.ZoneID, e.Status)
}

// ErrSlotAlreadyStarted means the shift hour has begun in IST so it can no longer be cancelled.
var ErrSlotAlreadyStarted = errors.New("slot has already started")

// SlotConflictError reports slots that filled between the rider loading the grid and confirming.
type SlotConflictError struct {
	Slots []SlotView
}

func (e *SlotConflictError) Error() string {
	return fmt.Sprintf("delivery: %d requested slot(s) are no longer available", len(e.Slots))
}

// slotDates returns the IST calendar days in the bookable window, today first.
func slotDates(now time.Time) []string {
	today := istNow(now)
	out := make([]string, 0, slotDaysAhead+1)
	for i := 0; i <= slotDaysAhead; i++ {
		out = append(out, today.AddDate(0, 0, i).Format("2006-01-02"))
	}
	return out
}

func slotLabel(hour int) string {
	return fmt.Sprintf("%02d:00–%02d:00", hour, (hour+1)%24)
}

func isPeakHour(hour int, peak []int16) bool {
	for _, p := range peak {
		if int(p) == hour {
			return true
		}
	}
	return false
}

// slotPayoutRange splits the configured hourly band: STANDARD hours quote the lower half, PEAK hours
// the upper half, so the advertised range stays inside the admin rate card.
func slotPayoutRange(hour int, s PayoutSettings) (int64, int64) {
	minP, maxP := s.SlotHourlyMinPaisa, s.SlotHourlyMaxPaisa
	if maxP < minP {
		maxP = minP
	}
	mid := (minP + maxP) / 2
	if isPeakHour(hour, s.SlotPeakHours) {
		return mid, maxP
	}
	return minP, mid
}

// effectiveSlotCapacity resolves a zone's optional capacity override, falling back to the global
// rate-card capacity when the zone has none (never hardcoded).
func effectiveSlotCapacity(zoneCapacity *int, s PayoutSettings) int {
	if zoneCapacity != nil && *zoneCapacity > 0 {
		return *zoneCapacity
	}
	if s.SlotCapacity > 0 {
		return s.SlotCapacity
	}
	return DefaultPayoutSettings().SlotCapacity
}

// slotView builds a grid cell against the global rate-card capacity.
func slotView(date string, hour int, bookings int, mine bool, s PayoutSettings) SlotView {
	return slotViewForZone(date, hour, bookings, mine, effectiveSlotCapacity(nil, s), "", s)
}

// slotViewForZone builds one cell from the booking counts. `mine` wins over FULL: the rider's own
// booked hour always reads BOOKED.
func slotViewForZone(date string, hour int, bookings int, mine bool, capacity int, zoneID string, s PayoutSettings) SlotView {
	status := "AVAILABLE"
	switch {
	case mine:
		status = "BOOKED"
	case bookings >= capacity:
		status = "FULL"
	}
	demand := "STANDARD"
	if isPeakHour(hour, s.SlotPeakHours) {
		demand = "PEAK"
	}
	minP, maxP := slotPayoutRange(hour, s)
	return SlotView{
		Date: date, Hour: hour, Label: slotLabel(hour),
		Demand: demand, Status: status, ZoneID: zoneID,
		PayoutMinPaisa: minP, PayoutMaxPaisa: maxP,
		Tier: "REGULAR", EstMinPaisa: minP, EstMaxPaisa: maxP,
	}
}

// slotStartIST returns the instant an IST-calendar slot hour begins.
func slotStartIST(date string, hour int) (time.Time, error) {
	t, err := time.ParseInLocation("2006-01-02 15", fmt.Sprintf("%s %02d", date, hour), istZone)
	if err != nil {
		return time.Time{}, fmt.Errorf("%w: bad slot date %q", ErrInvalidSlot, date)
	}
	return t, nil
}

// validateSlotCancel rejects a cancellation outside the bookable window or after the IST shift
// hour has begun. Kept pure for unit tests.
func validateSlotCancel(now time.Time, ref slotRef) error {
	allowed := map[string]bool{}
	for _, d := range slotDates(now) {
		allowed[d] = true
	}
	if !allowed[ref.Date] {
		return fmt.Errorf("%w: slot date %q is outside the booking window", ErrInvalidSlot, ref.Date)
	}
	if ref.Hour < slotFirstHour || ref.Hour > slotLastHour {
		return fmt.Errorf("%w: slot hour %d is outside 06:00–23:00", ErrInvalidSlot, ref.Hour)
	}
	start, err := slotStartIST(ref.Date, ref.Hour)
	if err != nil {
		return err
	}
	if !start.After(now) {
		return fmt.Errorf("%w: %s %02d:00 IST", ErrSlotAlreadyStarted, ref.Date, ref.Hour)
	}
	return nil
}

// riderSlotZone is the rider's assigned zone and its status/capacity override.
type riderSlotZone struct {
	ZoneID   string
	Status   string
	Capacity *int
}

// resolveRiderSlotZone loads the rider's assigned real zone. A missing/legacy placeholder zone is
// ErrSlotZoneRequired; a PAUSED/DRAFT/ARCHIVED zone is SlotZoneNotBookableError.
func resolveRiderSlotZone(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, riderID string) (riderSlotZone, error) {
	var z riderSlotZone
	var status pgtype.Text
	var capOverride pgtype.Int4
	err := q.QueryRow(ctx, `
		select coalesce(b.zone_id, ''), z.status, z.slot_capacity
		  from delivery.delivery_boys b
		  left join delivery.zones z on z.zone_id = b.zone_id
		 where b.rider_id = $1`, riderID).Scan(&z.ZoneID, &status, &capOverride)
	if errors.Is(err, pgx.ErrNoRows) {
		return riderSlotZone{}, ErrNotFound
	}
	if err != nil {
		return riderSlotZone{}, err
	}
	if z.ZoneID == "" || !status.Valid || status.String == "" {
		return riderSlotZone{}, ErrSlotZoneRequired
	}
	z.Status = status.String
	if capOverride.Valid {
		v := int(capOverride.Int32)
		z.Capacity = &v
	}
	switch z.Status {
	case "LIVE", "SOFT_LAUNCH":
		return z, nil
	default:
		return riderSlotZone{}, &SlotZoneNotBookableError{ZoneID: z.ZoneID, Status: z.Status}
	}
}

// validateSlotSelection rejects a slot outside the 3-day window, a non-grid hour, or a past hour of
// today. It is pure so the rule is unit-tested without a database.
func validateSlotSelection(now time.Time, lunchBreakHour int16, refs []slotRef) error {
	if len(refs) == 0 {
		return fmt.Errorf("%w: select at least one hourly slot", ErrInvalidSlot)
	}
	allowed := map[string]bool{}
	for _, d := range slotDates(now) {
		allowed[d] = true
	}
	nowIST := istNow(now)
	todayStr := nowIST.Format("2006-01-02")
	seen := map[string]bool{}
	for _, ref := range refs {
		if !allowed[ref.Date] {
			return fmt.Errorf("%w: slot date %q is outside the next 3 days", ErrInvalidSlot, ref.Date)
		}
		if ref.Hour < slotFirstHour || ref.Hour > slotLastHour {
			return fmt.Errorf("%w: slot hour %d is outside 06:00–23:00", ErrInvalidSlot, ref.Hour)
		}
		if int16(ref.Hour) == lunchBreakHour {
			return fmt.Errorf("%w: slot hour %02d:00 is the lunch break", ErrInvalidSlot, ref.Hour)
		}
		if ref.Date == todayStr && ref.Hour <= nowIST.Hour() {
			return fmt.Errorf("%w: %s has already started", ErrInvalidSlot, ref.Date)
		}
		key := fmt.Sprintf("%s#%d", ref.Date, ref.Hour)
		if seen[key] {
			return fmt.Errorf("%w: duplicate slot %s", ErrInvalidSlot, ref.Date)
		}
		seen[key] = true
	}
	if len(refs) > 24 {
		return fmt.Errorf("%w: book at most 24 hourly slots at once", ErrInvalidSlot)
	}
	return nil
}

// SlotAvailability returns the full 3-day hourly grid for the rider's assigned zone, from the rate
// card, the zone capacity override, and live booking counts scoped to that zone.
func (r *Repo) SlotAvailability(ctx context.Context, riderID string, now time.Time) ([]SlotView, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	settings, err := r.PayoutSettings(ctx)
	if err != nil {
		return nil, err
	}
	settings = settings.withSlotDefaults()
	zone, err := resolveRiderSlotZone(ctx, r.pool, riderID)
	if err != nil {
		return nil, err
	}
	capacity := effectiveSlotCapacity(zone.Capacity, settings)
	dates := slotDates(now)
	booked := map[string]int{}
	mine := map[string]bool{}
	rows, err := r.pool.Query(ctx, `
		select slot_date::text, slot_hour, count(*), bool_or(rider_id = $1)
		  from delivery.rider_slot_bookings
		 where status = 'BOOKED' and zone_id = $4
		   and slot_date between $2::date and $3::date
		 group by 1, 2`, riderID, dates[0], dates[len(dates)-1], zone.ZoneID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var date string
		var hour, count int
		var isMine bool
		if err := rows.Scan(&date, &hour, &count, &isMine); err != nil {
			return nil, err
		}
		booked[fmt.Sprintf("%s#%d", date, hour)] = count
		mine[fmt.Sprintf("%s#%d", date, hour)] = isMine
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	nowIST := istNow(now)
	out := make([]SlotView, 0, len(dates)*(slotLastHour-slotFirstHour+1))
	for _, date := range dates {
		for hour := slotFirstHour; hour <= slotLastHour; hour++ {
			if date == nowIST.Format("2006-01-02") && hour <= nowIST.Hour() {
				continue // remaining hours of today only
			}
			if int16(hour) == settings.LunchBreakHour {
				continue // lunch break: not bookable
			}
			key := fmt.Sprintf("%s#%d", date, hour)
			out = append(out, slotViewForZone(date, hour, booked[key], mine[key], capacity, zone.ZoneID, settings))
		}
	}
	if overrides, err := loadSlotOverrides(ctx, r.pool, zone.ZoneID, dates[0], dates[len(dates)-1]); err == nil {
		for i := range out {
			if o, ok := overrides[slotKey(out[i].Date, out[i].Hour)]; ok {
				out[i] = applySlotOverride(out[i], o)
			}
		}
	}
	return out, nil
}

// BookSlots books every requested hour in one transaction against the rider's assigned zone. Each
// zone/hour pair is guarded by an advisory lock so two riders racing for the last seat cannot both
// win; a full slot rolls the whole selection back and reports which slots filled.
func (r *Repo) BookSlots(ctx context.Context, riderID string, refs []slotRef, now time.Time) ([]SlotView, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	settings, err := r.PayoutSettings(ctx)
	if err != nil {
		return nil, err
	}
	settings = settings.withSlotDefaults()
	if err := validateSlotSelection(now, settings.LunchBreakHour, refs); err != nil {
		return nil, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	zone, err := resolveRiderSlotZone(ctx, tx, riderID)
	if err != nil {
		return nil, err
	}
	capacity := effectiveSlotCapacity(zone.Capacity, settings)
	fromDate, toDate := refs[0].Date, refs[0].Date
	for _, ref := range refs[1:] {
		if ref.Date < fromDate {
			fromDate = ref.Date
		}
		if ref.Date > toDate {
			toDate = ref.Date
		}
	}
	overrides, _ := loadSlotOverrides(ctx, tx, zone.ZoneID, fromDate, toDate)
	var conflicts []SlotView
	for _, ref := range refs {
		key := fmt.Sprintf("delivery-slot:%s:%s:%d", zone.ZoneID, ref.Date, ref.Hour)
		if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtext($1))`, key); err != nil {
			return nil, err
		}
		var count int
		var mine bool
		if err := tx.QueryRow(ctx, `
			select count(*), coalesce(bool_or(rider_id = $3), false)
			  from delivery.rider_slot_bookings
			 where status = 'BOOKED' and zone_id = $4
			   and slot_date = $1::date and slot_hour = $2`,
			ref.Date, ref.Hour, riderID, zone.ZoneID).Scan(&count, &mine); err != nil {
			return nil, err
		}
		if !mine && count >= capacity {
			conflicts = append(conflicts, slotViewForZone(ref.Date, ref.Hour, count, false, capacity, zone.ZoneID, settings))
			continue
		}
		meta := slotViewForZone(ref.Date, ref.Hour, 0, false, capacity, zone.ZoneID, settings)
		if o, ok := overrides[slotKey(ref.Date, ref.Hour)]; ok {
			meta = applySlotOverride(meta, o)
		}
		var unlock *time.Time
		if meta.UnlockAt != nil {
			if t, err := time.Parse(time.RFC3339, *meta.UnlockAt); err == nil {
				unlock = &t
			}
		}
		if _, err := tx.Exec(ctx, `
			insert into delivery.rider_slot_bookings
			  (booking_id, rider_id, zone_id, slot_date, slot_hour, tier, no_min_login_hours,
			   break_minutes, unlock_at, est_min_paisa, est_max_paisa, payout_disclaimer, base_store_id)
			values ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11, $12, $13)
			on conflict do nothing`,
			"slot-"+shortID(), riderID, zone.ZoneID, ref.Date, ref.Hour,
			meta.Tier, meta.NoMinLoginHours, meta.BreakMinutes, unlock,
			meta.EstMinPaisa, meta.EstMaxPaisa, meta.PayoutDisclaimer, meta.BaseStoreID); err != nil {
			return nil, err
		}
	}
	if len(conflicts) > 0 {
		return nil, &SlotConflictError{Slots: conflicts}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	grid, err := r.SlotAvailability(ctx, riderID, now)
	if err != nil {
		return nil, err
	}
	return grid, nil
}

// CancelSlots releases the rider's own future bookings in one transaction. The IST cutoff is
// enforced by validateSlotCancel before any row changes; a slot that already started cannot be
// cancelled. Missing rows are ignored so a retried cancel stays idempotent.
func (r *Repo) CancelSlots(ctx context.Context, riderID string, refs []slotRef, now time.Time) ([]SlotView, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	if len(refs) == 0 {
		return nil, fmt.Errorf("%w: select at least one hourly slot", ErrInvalidSlot)
	}
	if len(refs) > 24 {
		return nil, fmt.Errorf("%w: cancel at most 24 hourly slots at once", ErrInvalidSlot)
	}
	for _, ref := range refs {
		if err := validateSlotCancel(now, ref); err != nil {
			return nil, err
		}
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	for _, ref := range refs {
		key := fmt.Sprintf("delivery-slot:%s:%d", ref.Date, ref.Hour)
		if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtext($1))`, key); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `
			update delivery.rider_slot_bookings
			   set status = 'CANCELLED', cancelled_at = now(), updated_at = now()
			 where rider_id = $1 and slot_date = $2::date and slot_hour = $3
			   and status = 'BOOKED'`, riderID, ref.Date, ref.Hour); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return r.SlotAvailability(ctx, riderID, now)
}

// writeSlotErr maps a slot domain error to the documented HTTP shape.
func (h *Handler) writeSlotErr(w http.ResponseWriter, err error) bool {
	var zoneErr *SlotZoneNotBookableError
	var conflict *SlotConflictError
	switch {
	case errors.As(err, &conflict):
		httpx.JSON(w, http.StatusConflict, map[string]any{
			"error": map[string]any{"code": "SLOT_FULL", "message": conflict.Error()},
			"slots": conflict.Slots,
		})
		return true
	case errors.As(err, &zoneErr):
		httpx.Fail(w, http.StatusConflict, "ZONE_NOT_BOOKABLE", zoneErr.Error())
		return true
	case errors.Is(err, ErrSlotZoneRequired):
		httpx.Fail(w, http.StatusBadRequest, "ZONE_REQUIRED", err.Error())
		return true
	case errors.Is(err, ErrSlotAlreadyStarted):
		httpx.Fail(w, http.StatusConflict, "SLOT_STARTED", err.Error())
		return true
	case errors.Is(err, ErrInvalidSlot):
		httpx.Fail(w, http.StatusBadRequest, "INVALID_SLOT", err.Error())
		return true
	}
	return false
}

// slotAvailability handles GET /delivery/slots.
func (h *Handler) slotAvailability(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	grid, err := h.repo.SlotAvailability(r.Context(), rider.RiderID, time.Now())
	if err != nil {
		if h.writeSlotErr(w, err) {
			return
		}
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, SlotGridResponse{Slots: grid})
}

// bookSlots handles POST /delivery/slots/book.
func (h *Handler) bookSlots(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	var req slotBookRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	grid, err := h.repo.BookSlots(r.Context(), rider.RiderID, req.Slots, time.Now())
	if err != nil {
		if h.writeSlotErr(w, err) {
			return
		}
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_SLOTS_BOOKED", rider.RiderID, nil, map[string]any{
		"slots": len(req.Slots),
	})
	booked := make([]SlotView, 0, len(req.Slots))
	for _, ref := range req.Slots {
		for _, s := range grid {
			if s.Date == ref.Date && s.Hour == ref.Hour {
				booked = append(booked, s)
				break
			}
		}
	}
	now := time.Now()
	httpx.JSON(w, http.StatusOK, map[string]any{
		"booked":    len(booked),
		"slots":     booked,
		"grid":      grid,
		"activeNow": bookedActiveNow(now, req.Slots),
	})
}

// cancelSlots handles DELETE /delivery/slots/book.
func (h *Handler) cancelSlots(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	var req slotBookRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	grid, err := h.repo.CancelSlots(r.Context(), rider.RiderID, req.Slots, time.Now())
	if err != nil {
		if h.writeSlotErr(w, err) {
			return
		}
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_SLOTS_CANCELLED", rider.RiderID, nil, map[string]any{
		"slots": len(req.Slots),
	})
	httpx.JSON(w, http.StatusOK, map[string]any{
		"cancelled": len(req.Slots),
		"grid":      grid,
	})
}
