//go:build e2e

package delivery

// End-to-end tests for the 0239 delivery enterprise overhaul: the slot engine
// (time-zone-sensitive caps, past-hour rejection, midnight-adjacent grid) and the
// health / block / restrict / blackmark / reject-cap / referral rules, exercised
// through a real httptest server against real Postgres and Valkey.
//
// Run: TEST_DATABASE_URL=... TEST_VALKEY_URL=... go test -tags e2e ./internal/delivery/
// Skips cleanly when either env var is absent (testenv.Pool / testenv.Cache).

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func newE2EServer(t *testing.T) (*httptest.Server, *pgxpool.Pool) {
	t.Helper()
	pool := testenv.Pool(t)
	testenv.Cache(t) // prove Valkey is reachable; the handler wires it itself
	repo := New(pool)
	h := NewHandler(repo, testenv.Cache(t), nil, nil, nil, nil, 5)
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	h.Register(r)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv, pool
}

type e2eRider struct {
	riderID, phone string
}

// seedRider inserts an ACTIVE rider with a unique phone (the rider identity is the
// verified phone, matched by authtest's X-Dev-Phone header) and registers cleanup.
func seedRider(t *testing.T, pool *pgxpool.Pool, tag string) e2eRider {
	t.Helper()
	sfx := fmt.Sprintf("%d", time.Now().UnixNano())
	f := e2eRider{
		riderID: "rider-e2e-" + tag + "-" + sfx,
		phone:   "+9191000" + sfx[len(sfx)-5:],
	}
	if _, err := pool.Exec(t.Context(), `
		insert into delivery.delivery_boys
		  (rider_id, user_id, phone, full_name, state_code, hub_zone, city, pincode,
		   vehicle_type, max_capacity, status, is_available, current_load)
		values ($1,'user-e2e',$2,'E2E Rider','KA','HUB','Bengaluru','560001','TWO_WHEELER',2,'ACTIVE',false,0)`,
		f.riderID, f.phone); err != nil {
		t.Fatalf("seed rider: %v", err)
	}
	t.Cleanup(func() {
		pool.Exec(t.Context(), `delete from delivery.delivery_boys where rider_id=$1`, f.riderID)
	})

	// Slot booking (0264) requires the rider inside a LIVE zone with at least one H3 cell; seed
	// a per-test zone and remove it with the rider.
	zoneID := "zone-e2e-" + tag + "-" + sfx
	if _, err := pool.Exec(t.Context(), `
		insert into delivery.zones
		  (zone_code, zone_name, district_code, state_code, is_active, zone_id, status, slot_capacity)
		values ($1, 'E2E Zone', 'TNA', 'TN', true, $1, 'LIVE', 50)`, zoneID); err != nil {
		t.Fatalf("seed zone: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
		insert into delivery.zone_h3_cells (h3_cell, zone_id, resolution, assigned_by)
		values ($1, $2, 7, 'e2e')`, "e2e-"+sfx, zoneID); err != nil {
		t.Fatalf("seed zone cell: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
		update delivery.delivery_boys set zone_id=$1 where rider_id=$2`, zoneID, f.riderID); err != nil {
		t.Fatalf("assign zone: %v", err)
	}
	t.Cleanup(func() {
		pool.Exec(t.Context(), `delete from delivery.zones where zone_id=$1`, zoneID)
	})
	return f
}

func e2eReq(t *testing.T, srv *httptest.Server, method, path, phone, role string, body any) (int, []byte) {
	t.Helper()
	var rd *bytes.Reader
	if body == nil {
		rd = bytes.NewReader(nil)
	} else {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		rd = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, srv.URL+path, rd)
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	req.Header.Set("X-Dev-Phone", phone)
	if role != "" {
		req.Header.Set("X-Dev-Role", role)
		req.Header.Set("X-Dev-User", "admin-e2e")
		req.Header.Set("X-Dev-State", "KA")
	}
	res, err := srv.Client().Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer res.Body.Close()
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(res.Body)
	return res.StatusCode, buf.Bytes()
}

func decode[T any](t *testing.T, raw []byte) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatalf("decode %s: %s", string(raw[:min(len(raw), 300)]), err)
	}
	return v
}

// istTime builds a fixed "now" for deterministic slot assertions.
func istTime(y int, mo time.Month, d, h int) time.Time {
	loc := time.FixedZone("IST", 5*3600+30*60)
	return time.Date(y, mo, d, h, 0, 0, 0, loc)
}

// ---------------------------------------------------------------------------
// A. Slot engine — caps, past hours, grid window, duplicate selection
// ---------------------------------------------------------------------------

type slotBookResponse struct {
	Booked int        `json:"booked"`
	Slots  []SlotView `json:"slots"`
}

func todayStrIST(now time.Time) string {
	loc := time.FixedZone("IST", 5*3600+30*60)
	return now.In(loc).Format("2006-01-02")
}

func TestE2ESlotBookingRejectsPastHour(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider := seedRider(t, pool, "past")

	now := time.Now()
	ist := time.FixedZone("IST", 5*3600+30*60)
	nowIST := now.In(ist)
	today := nowIST.Format("2006-01-02")
	farDate := nowIST.AddDate(0, 0, 10).Format("2006-01-02")

	// The current IST hour has already started and must be rejected with 400 bad_request.
	if h := nowIST.Hour(); h >= 6 && h <= 22 {
		code, body := e2eReq(t, srv, "POST", "/delivery/slots/book", rider.phone, "", map[string]any{
			"slots": []map[string]any{{"date": today, "hour": h}},
		})
		if code != http.StatusBadRequest {
			t.Fatalf("past-hour booking: got %d want 400: %s", code, body)
		}
		if !strings.Contains(string(body), "already started") && !strings.Contains(string(body), "bad_request") {
			t.Fatalf("past-hour booking: unexpected error body: %s", body)
		}
	}

	// A non-grid hour (outside 06:00–23:00) is rejected too.
	code, body := e2eReq(t, srv, "POST", "/delivery/slots/book", rider.phone, "", map[string]any{
		"slots": []map[string]any{{"date": today, "hour": 3}},
	})
	if code != http.StatusBadRequest {
		t.Fatalf("hour-3 booking: got %d want 400: %s", code, body)
	}

	// A date outside the 3-day window is rejected.
	code, body = e2eReq(t, srv, "POST", "/delivery/slots/book", rider.phone, "", map[string]any{
		"slots": []map[string]any{{"date": farDate, "hour": 10}},
	})
	if code != http.StatusBadRequest {
		t.Fatalf("far-future booking: got %d want 400: %s", code, body)
	}
}

func TestE2ESlotBookingHappyPathAndCapacity(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider := seedRider(t, pool, "book")

	now := time.Now()
	ist := time.FixedZone("IST", 5*3600+30*60)
	tomorrow := now.In(ist).AddDate(0, 0, 1).Format("2006-01-02")

	// Book one hour tomorrow plus one the day after: both succeed.
	dayAfter := now.In(ist).AddDate(0, 0, 2).Format("2006-01-02")
	code, body := e2eReq(t, srv, "POST", "/delivery/slots/book", rider.phone, "", map[string]any{
		"slots": []map[string]any{{"date": tomorrow, "hour": 10}, {"date": dayAfter, "hour": 11}},
	})
	if code != http.StatusOK {
		t.Fatalf("booking: got %d want 200: %s", code, body)
	}
	res := decode[slotBookResponse](t, body)
	if res.Booked != 2 {
		t.Fatalf("booking: got booked=%d want 2", res.Booked)
	}

	// Re-booking the rider's own slot is idempotent (mine wins over FULL).
	code, body = e2eReq(t, srv, "POST", "/delivery/slots/book", rider.phone, "", map[string]any{
		"slots": []map[string]any{{"date": tomorrow, "hour": 10}},
	})
	if code != http.StatusOK {
		t.Fatalf("re-book own slot: got %d want 200: %s", code, body)
	}

	// A second rider booking the same hour succeeds (default capacity > 1) and both rows persist.
	rider2 := seedRider(t, pool, "book2")
	code, body = e2eReq(t, srv, "POST", "/delivery/slots/book", rider2.phone, "", map[string]any{
		"slots": []map[string]any{{"date": tomorrow, "hour": 10}},
	})
	if code != http.StatusOK {
		t.Fatalf("second rider booking: got %d want 200: %s", code, body)
	}

	var count int
	if err := pool.QueryRow(t.Context(), `
		select count(*) from delivery.rider_slot_bookings
		 where slot_date = $1::date and slot_hour = 10 and status = 'BOOKED'`, tomorrow).Scan(&count); err != nil {
		t.Fatalf("count bookings: %v", err)
	}
	if count < 2 {
		t.Fatalf("slot 10: got %d persisted bookings want >= 2", count)
	}

	// Duplicate slot inside one request is rejected.
	code, body = e2eReq(t, srv, "POST", "/delivery/slots/book", rider.phone, "", map[string]any{
		"slots": []map[string]any{{"date": tomorrow, "hour": 11}, {"date": tomorrow, "hour": 11}},
	})
	if code != http.StatusBadRequest {
		t.Fatalf("duplicate slot booking: got %d want 400: %s", code, body)
	}
}

// TestE2ESlotBookingRejectsMidnightWraparoundHour guards the midnight wraparound: 00:00–00:59 IST
// (hour 0) is outside the 06:00–23:00 grid, so a booking request for it must be rejected with 400 —
// never normalised into a "24:00" slot of the previous day.
func TestE2ESlotBookingRejectsMidnightWraparoundHour(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider := seedRider(t, pool, "midnight")

	ist := time.FixedZone("IST", 5*3600+30*60)
	now := time.Now().In(ist)
	today := now.Format("2006-01-02")
	tomorrow := now.AddDate(0, 0, 1).Format("2006-01-02")

	for _, date := range []string{today, tomorrow} {
		code, body := e2eReq(t, srv, "POST", "/delivery/slots/book", rider.phone, "", map[string]any{
			"slots": []map[string]any{{"date": date, "hour": 0}},
		})
		if code != http.StatusBadRequest {
			t.Fatalf("midnight (00:00–00:59 IST) booking on %s: got %d want 400: %s", date, code, body)
		}
		if strings.Contains(string(body), "24:00") {
			t.Fatalf("midnight booking on %s: error body mentions a 24:00 slot: %s", date, body)
		}
	}

	// No BOOKED row may exist at hour 0 for either day.
	var count int
	if err := pool.QueryRow(t.Context(), `
		select count(*) from delivery.rider_slot_bookings
		 where slot_hour = 0 and status = 'BOOKED'`).Scan(&count); err != nil {
		t.Fatalf("count hour-0 bookings: %v", err)
	}
	if count != 0 {
		t.Fatalf("hour-0 bookings persisted: got %d want 0", count)
	}
}

func TestE2ESlotGridMidnightWraparoundLabel(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider := seedRider(t, pool, "grid")

	// The last grid hour (22:00–23:00 IST) must wrap to 00:00, never 24:00.
	code, body := e2eReq(t, srv, "GET", "/delivery/slots", rider.phone, "", nil)
	if code != http.StatusOK {
		t.Fatalf("grid: got %d: %s", code, body)
	}
	grid := decode[SlotGridResponse](t, body)
	found := false
	for _, s := range grid.Slots {
		if s.Hour == 22 {
			found = true
			if !strings.HasSuffix(s.Label, "–23:00") || strings.Contains(s.Label, "24:00") {
				t.Fatalf("slot 22 label %q does not end cleanly at 23:00", s.Label)
			}
		}
	}
	if !found {
		t.Fatalf("grid has no 22:00 slot: %d slots", len(grid.Slots))
	}
}

// TestE2ELunchBreakSlotRejectedAndHidden guards the lunch-break rule: the configured lunch hour
// (payout_settings.lunch_break_hour, default 13:00–14:00 IST) is never offered in the grid and a
// booking request for it is rejected with 400.
func TestE2ELunchBreakSlotRejectedAndHidden(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider := seedRider(t, pool, "lunch")

	var lunchHour int16
	if err := pool.QueryRow(t.Context(),
		`select lunch_break_hour from delivery.payout_settings where id = 1`).Scan(&lunchHour); err != nil {
		t.Fatalf("read lunch_break_hour: %v", err)
	}

	ist := time.FixedZone("IST", 5*3600+30*60)
	tomorrow := time.Now().In(ist).AddDate(0, 0, 1).Format("2006-01-02")

	// Grid: the lunch hour is omitted for every booked day.
	code, body := e2eReq(t, srv, "GET", "/delivery/slots", rider.phone, "", nil)
	if code != http.StatusOK {
		t.Fatalf("grid: got %d: %s", code, body)
	}
	grid := decode[SlotGridResponse](t, body)
	for _, s := range grid.Slots {
		if s.Hour == int(lunchHour) {
			t.Fatalf("grid offers lunch-break hour %d: %+v", lunchHour, s)
		}
	}

	// Booking the lunch hour is rejected.
	code, body = e2eReq(t, srv, "POST", "/delivery/slots/book", rider.phone, "", map[string]any{
		"slots": []map[string]any{{"date": tomorrow, "hour": lunchHour}},
	})
	if code != http.StatusBadRequest {
		t.Fatalf("lunch-break booking: got %d want 400: %s", code, body)
	}
	if !strings.Contains(string(body), "lunch break") {
		t.Fatalf("lunch-break booking error does not name the lunch break: %s", body)
	}

	var count int
	if err := pool.QueryRow(t.Context(), `
		select count(*) from delivery.rider_slot_bookings
		 where rider_id = $1 and slot_hour = $2 and status = 'BOOKED'`,
		rider.riderID, lunchHour).Scan(&count); err != nil {
		t.Fatalf("count lunch-hour bookings: %v", err)
	}
	if count != 0 {
		t.Fatalf("lunch-hour bookings persisted: got %d want 0", count)
	}
}

// TestE2EOverrideAbuseRecords100RupeePenalty guards the −₹100 manual-override penalty: an admin
// OVERRIDE_ABUSE blackmark records a 10000-paisa OPEN penalty against the rider using the
// rate-card value, alongside the health drop.
func TestE2EOverrideAbuseRecords100RupeePenalty(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider := seedRider(t, pool, "override")

	var penaltyPaisa int
	if err := pool.QueryRow(t.Context(),
		`select override_penalty_paisa from delivery.payout_settings where id = 1`).Scan(&penaltyPaisa); err != nil {
		t.Fatalf("read override_penalty_paisa: %v", err)
	}
	if penaltyPaisa != 10000 {
		t.Fatalf("override_penalty_paisa default: got %d want 10000", penaltyPaisa)
	}

	code, body := e2eReq(t, srv, "POST", "/admin/delivery/blackmarks", "", "DISTRICT_ADMIN", map[string]any{
		"riderId": rider.riderID, "reason": "OVERRIDE_ABUSE", "note": "e2e",
	})
	if code != http.StatusCreated {
		t.Fatalf("OVERRIDE_ABUSE blackmark: got %d want 201: %s", code, body)
	}

	var paisa int
	var reason, status, blackmarkID string
	if err := pool.QueryRow(t.Context(), `
		select paisa, reason, status, blackmark_id from delivery.rider_penalties
		 where rider_id = $1 and reason = 'OVERRIDE_ABUSE'`,
		rider.riderID).Scan(&paisa, &reason, &status, &blackmarkID); err != nil {
		t.Fatalf("read rider penalty: %v", err)
	}
	if paisa != 10000 {
		t.Fatalf("override penalty: got %d paisa want 10000 (−₹100)", paisa)
	}
	if status != "OPEN" || !strings.HasPrefix(blackmarkID, "bm-") {
		t.Fatalf("override penalty row: status=%q blackmark=%q", status, blackmarkID)
	}
}

// ---------------------------------------------------------------------------
// B. Health / block / restrict — blackmark cascade and admin controls
// ---------------------------------------------------------------------------

func TestE2EBlackmarkLowersHealthAndBlocks(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider := seedRider(t, pool, "bm")
	admin := "" // role headers carry the identity

	// FACE_MISMATCH blackmark: 24h order block + 7d incentive restriction + health drop.
	code, body := e2eReq(t, srv, "POST", "/admin/delivery/blackmarks", admin, "DISTRICT_ADMIN", map[string]any{
		"riderId": rider.riderID, "reason": "FACE_MISMATCH", "note": "e2e",
	})
	if code != http.StatusCreated {
		t.Fatalf("blackmark: got %d want 201: %s", code, body)
	}
	res := decode[struct {
		Rider struct {
			HealthScore              int    `json:"healthScore"`
			OrderBlockedUntil        *string `json:"orderBlockedUntil"`
			IncentiveRestrictedUntil *string `json:"incentiveRestrictedUntil"`
		} `json:"rider"`
	}](t, body)
	if res.Rider.HealthScore >= 100 {
		t.Fatalf("health after FACE_MISMATCH: got %d want < 100", res.Rider.HealthScore)
	}
	if res.Rider.OrderBlockedUntil == nil {
		t.Fatalf("FACE_MISMATCH did not set orderBlockedUntil")
	}
	if res.Rider.IncentiveRestrictedUntil == nil {
		t.Fatalf("FACE_MISMATCH did not set incentiveRestrictedUntil")
	}
	blockedAt, err := time.Parse(time.RFC3339, *res.Rider.OrderBlockedUntil)
	if err != nil {
		t.Fatalf("parse orderBlockedUntil: %v", err)
	}
	if mins := time.Until(blockedAt).Minutes(); mins < 23*60 {
		t.Fatalf("order block is not ~24h: %.0f minutes", mins)
	}

	// The rider sees the blackmark in their own history.
	code, body = e2eReq(t, srv, "GET", "/delivery/me/blackmarks", rider.phone, "", nil)
	if code != http.StatusOK {
		t.Fatalf("rider blackmarks: got %d: %s", code, body)
	}
	if !strings.Contains(string(body), "FACE_MISMATCH") {
		t.Fatalf("rider blackmark history missing FACE_MISMATCH: %s", body)
	}

	// A DELAY blackmark also drops health (no block).
	code, body = e2eReq(t, srv, "POST", "/admin/delivery/blackmarks", admin, "DISTRICT_ADMIN", map[string]any{
		"riderId": rider.riderID, "reason": "DELAY", "note": "late once",
	})
	if code != http.StatusCreated {
		t.Fatalf("DELAY blackmark: got %d want 201: %s", code, body)
	}

	// Health never exceeds 100 after repeated penalties; the ledger rows persist.
	var health int
	if err := pool.QueryRow(t.Context(),
		`select health_score from delivery.delivery_boys where rider_id=$1`, rider.riderID).Scan(&health); err != nil {
		t.Fatalf("read health: %v", err)
	}
	if health < 0 || health > 100 {
		t.Fatalf("health out of 0..100: %d", health)
	}
	var events int
	if err := pool.QueryRow(t.Context(),
		`select count(*) from delivery.rider_health_events where rider_id=$1`, rider.riderID).Scan(&events); err != nil {
		t.Fatalf("read health events: %v", err)
	}
	if events < 2 {
		t.Fatalf("expected >= 2 health events, got %d", events)
	}
}

func TestE2EAdminControlsBlockAndRestrict(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider := seedRider(t, pool, "ctrl")

	blocked := time.Now().Add(24 * time.Hour).UTC().Format(time.RFC3339)
	code, body := e2eReq(t, srv, "PUT", "/admin/delivery-boys/"+rider.riderID+"/controls", "", "DISTRICT_ADMIN", map[string]any{
		"orderBlockedUntil":        blocked,
		"incentiveRestrictedUntil": time.Now().Add(7 * 24 * time.Hour).UTC().Format(time.RFC3339),
	})
	if code != http.StatusOK {
		t.Fatalf("controls: got %d want 200: %s", code, body)
	}
	ctrl := decode[struct {
		OrderBlockedUntil        *string `json:"orderBlockedUntil"`
		IncentiveRestrictedUntil *string `json:"incentiveRestrictedUntil"`
	}](t, body)
	if ctrl.OrderBlockedUntil == nil {
		t.Fatalf("controls did not persist orderBlockedUntil: %s", body)
	}

	// Omitted fields keep the existing block (coalesce contract: partial updates only touch
	// what is sent), and empty strings are treated the same as omitted.
	code, body = e2eReq(t, srv, "PUT", "/admin/delivery-boys/"+rider.riderID+"/controls", "", "DISTRICT_ADMIN", map[string]any{
		"orderBlockedUntil":        "",
		"incentiveRestrictedUntil": "",
	})
	if code != http.StatusOK {
		t.Fatalf("controls keep: got %d want 200: %s", code, body)
	}
	var kept *time.Time
	if err := pool.QueryRow(t.Context(),
		`select order_blocked_until from delivery.delivery_boys where rider_id=$1`, rider.riderID).Scan(&kept); err != nil {
		t.Fatalf("read block: %v", err)
	}
	if kept == nil {
		t.Fatalf("order_blocked_until was cleared by an empty-string update; the coalesce contract says keep")
	}

	// A bad timestamp is a 400.
	code, _ = e2eReq(t, srv, "PUT", "/admin/delivery-boys/"+rider.riderID+"/controls", "", "DISTRICT_ADMIN", map[string]any{
		"orderBlockedUntil": "not-a-time",
	})
	if code != http.StatusBadRequest {
		t.Fatalf("bad controls time: got %d want 400", code)
	}
}

// ---------------------------------------------------------------------------
// C. Daily rejection cap and referral flow
// ---------------------------------------------------------------------------

func TestE2EReferIncentivesVisibleWhileRestrictedHidden(t *testing.T) {
	srv, pool := newE2EServer(t)
	referrer := seedRider(t, pool, "ref")
	referred := seedRider(t, pool, "refd")

	// The referrer mints a code via /delivery/me/referral.
	code, body := e2eReq(t, srv, "GET", "/delivery/me/referral", referrer.phone, "", nil)
	if code != http.StatusOK {
		t.Fatalf("referral: got %d: %s", code, body)
	}
	ref := decode[struct {
		ReferralCode string `json:"referralCode"`
	}](t, body)
	if ref.ReferralCode == "" {
		t.Fatalf("no referral code minted: %s", body)
	}

	// The referred rider applies it.
	code, body = e2eReq(t, srv, "POST", "/delivery/me/referral/apply", referred.phone, "", map[string]any{
		"code": ref.ReferralCode,
	})
	if code != http.StatusOK {
		t.Fatalf("apply referral: got %d: %s", code, body)
	}

	// A bogus code is a clean 404, not a 500.
	code, _ = e2eReq(t, srv, "POST", "/delivery/me/referral/apply", referred.phone, "", map[string]any{
		"code": "NOPE123",
	})
	if code != http.StatusNotFound {
		t.Fatalf("bogus referral code: got %d want 404", code)
	}

	// A rider cannot self-refer.
	code, _ = e2eReq(t, srv, "POST", "/delivery/me/referral/apply", referrer.phone, "", map[string]any{
		"code": ref.ReferralCode,
	})
	if code == http.StatusOK {
		t.Fatalf("self-referral was accepted")
	}

	// Incentive rules: admin creates one; riders see it; a restricted rider sees it paused.
	code, body = e2eReq(t, srv, "POST", "/admin/delivery/incentive-rules", "", "SUPER_ADMIN", map[string]any{
		"title": "E2E daily bonus", "metric": "DAILY_ORDERS", "threshold": 5, "bonusPaisa": 5000,
	})
	if code != http.StatusCreated && code != http.StatusOK {
		t.Fatalf("create rule: got %d: %s", code, body)
	}

	code, body = e2eReq(t, srv, "GET", "/delivery/me/incentives", referrer.phone, "", nil)
	if code != http.StatusOK {
		t.Fatalf("rider incentives: got %d: %s", code, body)
	}
	if !strings.Contains(string(body), "E2E daily bonus") {
		t.Fatalf("active rule not visible to rider: %s", body)
	}

	code, body = e2eReq(t, srv, "PUT", "/admin/delivery-boys/"+referrer.riderID+"/controls", "", "SUPER_ADMIN", map[string]any{
		"incentiveRestrictedUntil": time.Now().Add(24 * time.Hour).UTC().Format(time.RFC3339),
	})
	if code != http.StatusOK {
		t.Fatalf("restrict: got %d: %s", code, body)
	}
	code, body = e2eReq(t, srv, "GET", "/delivery/me/incentives", referrer.phone, "", nil)
	if code != http.StatusOK {
		t.Fatalf("restricted incentives: got %d: %s", code, body)
	}
	if !strings.Contains(strings.ToLower(string(body)), "paused") && !strings.Contains(string(body), "restricted") {
		t.Fatalf("restricted rider incentives do not signal pause: %s", body)
	}
}
