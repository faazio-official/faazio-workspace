package delivery

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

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
	Date           string `json:"date"`   // YYYY-MM-DD (IST calendar day)
	Hour           int    `json:"hour"`   // start hour, 6..22
	Label          string `json:"label"`  // "06:00–07:00"
	Demand         string `json:"demand"` // PEAK | STANDARD
	Status         string `json:"status"` // AVAILABLE | BOOKED | FULL
	PayoutMinPaisa int64  `json:"payoutMinPaisa"`
	PayoutMaxPaisa int64  `json:"payoutMaxPaisa"`
}

// SlotGridResponse is GET /delivery/slots.
type SlotGridResponse struct {
	Slots []SlotView `json:"slots"`
}

// slotRef is one requested slot in POST /delivery/slots/book.
type slotRef struct {
	Date string `json:"date"`
	Hour int    `json:"hour"`
}

type slotBookRequest struct {
	Slots []slotRef `json:"slots"`
}

// ErrInvalidSlot marks a selection the booking window/rule rejects (HTTP 400).
var ErrInvalidSlot = errors.New("invalid slot selection")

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

// slotView builds one cell from the booking counts. `mine` wins over FULL: the rider's own booked
// hour always reads BOOKED.
func slotView(date string, hour int, bookings int, mine bool, s PayoutSettings) SlotView {
	status := "AVAILABLE"
	switch {
	case mine:
		status = "BOOKED"
	case bookings >= s.SlotCapacity:
		status = "FULL"
	}
	demand := "STANDARD"
	if isPeakHour(hour, s.SlotPeakHours) {
		demand = "PEAK"
	}
	minP, maxP := slotPayoutRange(hour, s)
	return SlotView{
		Date: date, Hour: hour, Label: slotLabel(hour),
		Demand: demand, Status: status,
		PayoutMinPaisa: minP, PayoutMaxPaisa: maxP,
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

// SlotAvailability returns the full 3-day hourly grid for the rider, from the rate card and the
// live booking counts (one grouped query, no per-slot round trip).
func (r *Repo) SlotAvailability(ctx context.Context, riderID string, now time.Time) ([]SlotView, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	settings, err := r.PayoutSettings(ctx)
	if err != nil {
		return nil, err
	}
	settings = settings.withSlotDefaults()
	dates := slotDates(now)
	booked := map[string]int{}
	mine := map[string]bool{}
	rows, err := r.pool.Query(ctx, `
		select slot_date::text, slot_hour, count(*), bool_or(rider_id = $1)
		  from delivery.rider_slot_bookings
		 where status = 'BOOKED' and slot_date between $2::date and $3::date
		 group by 1, 2`, riderID, dates[0], dates[len(dates)-1])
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
			out = append(out, slotView(date, hour, booked[key], mine[key], settings))
		}
	}
	return out, nil
}

// BookSlots books every requested hour in one transaction. Each slot is guarded by an advisory lock
// so two riders racing for the last seat cannot both win; a full slot rolls the whole selection back
// and reports which slots filled.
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
	var conflicts []SlotView
	for _, ref := range refs {
		key := fmt.Sprintf("delivery-slot:%s:%d", ref.Date, ref.Hour)
		if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtext($1))`, key); err != nil {
			return nil, err
		}
		var count int
		var mine bool
		if err := tx.QueryRow(ctx, `
			select count(*), coalesce(bool_or(rider_id = $3), false)
			  from delivery.rider_slot_bookings
			 where status = 'BOOKED' and slot_date = $1::date and slot_hour = $2`,
			ref.Date, ref.Hour, riderID).Scan(&count, &mine); err != nil {
			return nil, err
		}
		if !mine && count >= settings.SlotCapacity {
			conflicts = append(conflicts, slotView(ref.Date, ref.Hour, count, false, settings))
			continue
		}
		if _, err := tx.Exec(ctx, `
			insert into delivery.rider_slot_bookings (booking_id, rider_id, slot_date, slot_hour)
			values ($1, $2, $3::date, $4)
			on conflict do nothing`,
			"slot-"+shortID(), riderID, ref.Date, ref.Hour); err != nil {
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

// slotAvailability handles GET /delivery/slots.
func (h *Handler) slotAvailability(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	grid, err := h.repo.SlotAvailability(r.Context(), rider.RiderID, time.Now())
	if err != nil {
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
	var conflict *SlotConflictError
	switch {
	case errors.As(err, &conflict):
		httpx.JSON(w, http.StatusConflict, map[string]any{
			"error": map[string]any{"code": "SLOT_FULL", "message": conflict.Error()},
			"slots": conflict.Slots,
		})
		return
	case errors.Is(err, ErrInvalidSlot):
		httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	case err != nil:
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
	httpx.JSON(w, http.StatusOK, map[string]any{
		"booked": len(booked),
		"slots":  booked,
		"grid":   grid,
	})
}
