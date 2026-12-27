package delivery

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/faazio/server/gateway/internal/geo"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// Go-online gate outcomes, in strict precedence order. The app maps each to a pop-up:
// SUSPENDED -> no active gig; NO_ACTIVE_GIG -> Pop-Up 1 (book gigs); OUTSIDE_GEOFENCE ->
// Pop-Up 3; FACE_CHECK_REQUIRED -> existing face gate; READY -> online.
const (
	GoOnlineSuspended         = "SUSPENDED"
	GoOnlineNoActiveGig       = "NO_ACTIVE_GIG"
	GoOnlineOutsideGeofence   = "OUTSIDE_GEOFENCE"
	GoOnlineFaceCheckRequired = "FACE_CHECK_REQUIRED"
	GoOnlineReady             = "READY"
)

type goOnlineGateInput struct {
	RiderStatus       string
	HasActiveGig      bool
	HasFix            bool
	InsideGeofence    bool
	FaceCheckRequired bool
}

// evalGoOnlineGate is the pure precedence evaluator: SUSPENDED -> NO_ACTIVE_GIG ->
// OUTSIDE_GEOFENCE -> FACE_CHECK_REQUIRED -> READY. It never trusts the client for rider
// status, face state, or gig ownership. Zone QR check-in was deprecated and no longer gates.
func evalGoOnlineGate(in goOnlineGateInput) (status, reason string) {
	if in.RiderStatus != StatusActive {
		return GoOnlineSuspended, "rider_is_not_active"
	}
	if !in.HasActiveGig {
		return GoOnlineNoActiveGig, "no_booked_gig_for_current_slot"
	}
	if !in.HasFix || !in.InsideGeofence {
		return GoOnlineOutsideGeofence, "outside_login_radius"
	}
	if in.FaceCheckRequired {
		return GoOnlineFaceCheckRequired, "face_check_due"
	}
	return GoOnlineReady, ""
}

// geofenceRadiusForFix decides geofence membership: when the zone has a base store coordinate the
// exact distance decides; otherwise H3 cell membership (cell in zone.h3_cells) counts as inside.
// A missing zone config or missing fix is outside.
func geofenceInside(zone gateZone, fixLat, fixLng float64, hasFix bool) (inside bool, distanceM *float64) {
	if !hasFix {
		return false, nil
	}
	if zone.StoreLat != nil && zone.StoreLng != nil {
		d := haversineMeters(fixLat, fixLng, *zone.StoreLat, *zone.StoreLng)
		distanceM = &d
		radius := float64(zone.LoginRadiusM)
		if radius <= 0 {
			radius = 250
		}
		return d <= radius, distanceM
	}
	if len(zone.H3Cells) > 0 {
		c7, c8 := geo.GeoCellPair(fixLat, fixLng)
		for _, c := range zone.H3Cells {
			if c == c7 || (c8 != "" && c == c8) {
				zero := 0.0
				return true, &zero
			}
		}
	}
	return false, distanceM
}

type gateZone struct {
	ZoneID       string
	ZoneCode     string
	ZoneName     string
	StoreID      string
	StoreName    string
	StoreLat     *float64
	StoreLng     *float64
	LoginRadiusM int
	H3Cells      []string
}

func (r *Repo) loadGateZone(ctx context.Context, riderID string) (gateZone, error) {
	var z gateZone
	err := r.pool.QueryRow(ctx, `
		select coalesce(z.zone_id, ''), coalesce(z.zone_code, ''), coalesce(z.zone_name, ''),
		       coalesce(z.base_store_id, ''), coalesce(z.base_store_name, ''),
		       z.base_store_latitude, z.base_store_longitude,
		       coalesce(z.login_radius_m, 250),
		       coalesce(z.h3_cells, '{}'::text[])
		  from delivery.delivery_boys b
		  left join delivery.zones z on z.zone_id = b.zone_id
		 where b.rider_id = $1`, riderID).
		Scan(&z.ZoneID, &z.ZoneCode, &z.ZoneName, &z.StoreID, &z.StoreName,
			&z.StoreLat, &z.StoreLng, &z.LoginRadiusM, &z.H3Cells)
	if errors.Is(err, pgx.ErrNoRows) {
		return gateZone{}, ErrNotFound
	}
	if err != nil {
		if isUndefinedColumn(err) {
			// Migration 0269 not applied yet: fall back to the pre-parity zone shape.
			var legacy gateZone
			err2 := r.pool.QueryRow(ctx, `
				select coalesce(z.zone_id, ''), coalesce(z.zone_code, ''), coalesce(z.zone_name, ''),
				       coalesce(z.h3_cells, '{}'::text[])
				  from delivery.delivery_boys b
				  left join delivery.zones z on z.zone_id = b.zone_id
				 where b.rider_id = $1`, riderID).
				Scan(&legacy.ZoneID, &legacy.ZoneCode, &legacy.ZoneName, &legacy.H3Cells)
			if err2 != nil {
				return gateZone{}, err2
			}
			legacy.LoginRadiusM = 250
			return legacy, nil
		}
		return gateZone{}, err
	}
	return z, nil
}

// hasActiveGigNow reports whether the rider holds a BOOKED gig for the current IST hour in their
// assigned zone.
func (r *Repo) hasActiveGigNow(ctx context.Context, riderID, zoneID string, now time.Time) (bool, error) {
	n := istNow(now)
	var ok bool
	err := r.pool.QueryRow(ctx, `
		select exists(
			select 1 from delivery.rider_slot_bookings
			 where rider_id = $1 and status = 'BOOKED'
			   and slot_date = $2::date and slot_hour = $3
			   and ($4 = '' or zone_id = $4))`,
		riderID, n.Format("2006-01-02"), n.Hour(), zoneID).Scan(&ok)
	return ok, err
}

func (r *Repo) localizedAudioGuide(ctx context.Context, language string) (string, error) {
	var url string
	err := r.pool.QueryRow(ctx, `
		select coalesce(a.audio_url, '')
		  from delivery.partner_audio_guides a
		  join delivery.partner_benefits f on f.benefit_key = 'voice_guide' and f.is_enabled
		 where a.is_enabled = true and a.language = $1
		 order by a.created_at desc limit 1`, language).Scan(&url)
	if errors.Is(err, pgx.ErrNoRows) || isUndefinedTable(err) {
		return "", nil
	}
	return url, err
}

type goOnlineRequest struct {
	Latitude  *float64 `json:"latitude"`
	Longitude *float64 `json:"longitude"`
}

type goOnlineStore struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Latitude  *float64 `json:"latitude,omitempty"`
	Longitude *float64 `json:"longitude,omitempty"`
}

type goOnlineResponse struct {
	Status            string         `json:"status"`
	Online            bool           `json:"online"`
	Reason            string         `json:"reason,omitempty"`
	Message           string         `json:"message"`
	DistanceM         *float64       `json:"distanceM,omitempty"`
	DistanceKm        *float64       `json:"distanceKm,omitempty"`
	Latitude          *float64       `json:"latitude,omitempty"`
	Longitude         *float64       `json:"longitude,omitempty"`
	ZoneCode          string         `json:"zoneCode,omitempty"`
	ZoneName          string         `json:"zoneName,omitempty"`
	Store             *goOnlineStore `json:"store,omitempty"`
	FaceCheckRequired bool           `json:"faceCheckRequired"`
	AudioURL          string         `json:"audioUrl,omitempty"`
}

func isUndefinedColumn(err error) bool {
	var pgErr interface{ SQLState() string }
	if errors.As(err, &pgErr) {
		return pgErr.SQLState() == "42703"
	}
	return false
}

// goOnline handles POST /delivery/go-online. It evaluates the ordered gate and, only on READY,
// flips availability to online. Non-READY outcomes still return 200 with their status so the app
// can render the exact pop-up (Pop-Up 1/3 or face gate) without guessing from error codes.
func (h *Handler) goOnline(w http.ResponseWriter, r *http.Request) {
	var req goOnlineRequest
	if r.ContentLength > 0 {
		if err := httpx.Decode(r, &req); err != nil {
			httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid go-online payload")
			return
		}
	}
	if (req.Latitude != nil && (math.Abs(*req.Latitude) > 90)) || (req.Longitude != nil && (math.Abs(*req.Longitude) > 180)) {
		httpx.Fail(w, http.StatusBadRequest, "invalid_coordinates", "coordinates are out of range")
		return
	}
	phone, ok := NormalizePhone(auth.Phone(r.Context()))
	if !ok {
		httpx.Fail(w, http.StatusUnauthorized, "phone_required", "a verified phone is required")
		return
	}
	rider, err := h.repo.RiderByPhone(r.Context(), phone)
	if errors.Is(err, ErrNotFound) {
		h.writeErr(w, err)
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}

	now := time.Now()
	resp := goOnlineResponse{
		Status: GoOnlineSuspended, Reason: "rider_is_not_active",
		Message: rider.Status, ZoneCode: "", Online: false,
	}
	zone, err := h.repo.loadGateZone(r.Context(), rider.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	resp.ZoneCode = zone.ZoneCode
	resp.ZoneName = zone.ZoneName
	if zone.StoreID != "" || zone.StoreName != "" {
		resp.Store = &goOnlineStore{ID: zone.StoreID, Name: zone.StoreName, Latitude: zone.StoreLat, Longitude: zone.StoreLng}
	}
	resp.Latitude = req.Latitude
	resp.Longitude = req.Longitude

	hasFix := req.Latitude != nil && req.Longitude != nil
	var fixLat, fixLng float64
	if hasFix {
		fixLat, fixLng = *req.Latitude, *req.Longitude
	}
	inside, distM := geofenceInside(zone, fixLat, fixLng, hasFix)
	if distM != nil {
		resp.DistanceM = distM
		km := *distM / 1000
		resp.DistanceKm = &km
	}

	hasGig := false
	if rider.Status == StatusActive {
		hasGig, err = h.repo.hasActiveGigNow(r.Context(), rider.RiderID, zone.ZoneID, now)
		if err != nil && !isUndefinedTable(err) {
			h.writeErr(w, err)
			return
		}
	}

	faceDue := rider.FaceCheckRequired
	if !faceDue {
		if due, ferr := h.repo.ArmShiftStartCheckIfStale(r.Context(), rider.RiderID); ferr == nil {
			faceDue = due
		}
	}

	status, reason := evalGoOnlineGate(goOnlineGateInput{
		RiderStatus:       rider.Status,
		HasActiveGig:      hasGig,
		HasFix:            hasFix,
		InsideGeofence:    inside,
		FaceCheckRequired: faceDue,
	})
	resp.Status = status
	resp.Reason = reason
	resp.FaceCheckRequired = status == GoOnlineFaceCheckRequired
	if status == GoOnlineReady {
		if err := h.repo.SetAvailability(r.Context(), rider.RiderID, true); err != nil {
			h.writeErr(w, err)
			return
		}
		h.markShiftOnline(r.Context(), rider.RiderID)
		resp.Online = true
		resp.Message = "You are online"
		h.auditEvent(r.Context(), "delivery.go_online", rider.RiderID, nil, map[string]any{"zone": zone.ZoneCode})
	} else {
		resp.Message = goOnlineMessage(status, zone, resp.DistanceM)
	}
	if status == GoOnlineNoActiveGig || status == GoOnlineOutsideGeofence {
		if lang, lerr := h.repo.riderAudioLanguage(r.Context(), rider.RiderID); lerr == nil && lang != "" {
			if url, aerr := h.repo.localizedAudioGuide(r.Context(), lang); aerr == nil {
				resp.AudioURL = url
			}
		}
	}
	httpx.JSON(w, http.StatusOK, resp)
}

func goOnlineMessage(status string, zone gateZone, distanceM *float64) string {
	switch status {
	case GoOnlineSuspended:
		return "Your partner account is not active. Contact support."
	case GoOnlineNoActiveGig:
		return "Book a gig to go online."
	case GoOnlineOutsideGeofence:
		where := zone.StoreName
		if where == "" {
			where = zone.ZoneName
		}
		if distanceM != nil {
			return "You are outside the login area for " + where + "."
		}
		return "Location is required to confirm you are inside the login area for " + where + "."
	case GoOnlineFaceCheckRequired:
		return "Complete your face check to go online."
	}
	return ""
}

func (r *Repo) riderAudioLanguage(ctx context.Context, riderID string) (string, error) {
	var lang string
	err := r.pool.QueryRow(ctx, `
		select coalesce(audio_language, 'en') from delivery.delivery_boys where rider_id = $1`, riderID).Scan(&lang)
	if isUndefinedColumn(err) {
		return "", nil
	}
	return lang, err
}

// ---------------------------------------------------------------- preferences

type riderPreferences struct {
	DarkTheme       bool   `json:"darkTheme"`
	AppLanguage     string `json:"appLanguage"`
	AudioLanguage   string `json:"audioLanguage"`
	SupportLanguage string `json:"supportLanguage"`
	OrderAlertSound string `json:"orderAlertSound"`
}

var allowedLanguages = map[string]bool{
	"en": true, "hi": true, "ta": true, "te": true, "kn": true, "ml": true,
	"mr": true, "bn": true, "gu": true, "pa": true, "or": true, "as": true,
}

var allowedAlertSounds = map[string]bool{
	"default": true, "chime": true, "bell": true, "alarm": true, "silent": true,
}

func (r *Repo) getPreferences(ctx context.Context, riderID string) (riderPreferences, error) {
	p := riderPreferences{AppLanguage: "en", AudioLanguage: "en", SupportLanguage: "en", OrderAlertSound: "default"}
	err := r.pool.QueryRow(ctx, `
		select dark_theme, app_language, audio_language, support_language, order_alert_sound
		  from delivery.delivery_boys where rider_id = $1`, riderID).
		Scan(&p.DarkTheme, &p.AppLanguage, &p.AudioLanguage, &p.SupportLanguage, &p.OrderAlertSound)
	if isUndefinedColumn(err) {
		return p, nil
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return p, ErrNotFound
	}
	return p, err
}

func (h *Handler) getPreferences(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	p, err := h.repo.getPreferences(r.Context(), rider.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, p)
}

type preferencesRequest struct {
	DarkTheme       *bool   `json:"darkTheme"`
	AppLanguage     *string `json:"appLanguage"`
	AudioLanguage   *string `json:"audioLanguage"`
	SupportLanguage *string `json:"supportLanguage"`
	OrderAlertSound *string `json:"orderAlertSound"`
}

func (h *Handler) putPreferences(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	var req preferencesRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid preferences payload")
		return
	}
	cur, err := h.repo.getPreferences(r.Context(), rider.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	normLang := func(raw string) (string, bool) {
		v := strings.ToLower(strings.TrimSpace(raw))
		return v, allowedLanguages[v]
	}
	if req.DarkTheme != nil {
		cur.DarkTheme = *req.DarkTheme
	}
	if req.AppLanguage != nil {
		v, ok := normLang(*req.AppLanguage)
		if !ok {
			httpx.Fail(w, http.StatusBadRequest, "invalid_language", "unsupported language")
			return
		}
		cur.AppLanguage = v
	}
	if req.AudioLanguage != nil {
		v, ok := normLang(*req.AudioLanguage)
		if !ok {
			httpx.Fail(w, http.StatusBadRequest, "invalid_language", "unsupported language")
			return
		}
		cur.AudioLanguage = v
	}
	if req.SupportLanguage != nil {
		v, ok := normLang(*req.SupportLanguage)
		if !ok {
			httpx.Fail(w, http.StatusBadRequest, "invalid_language", "unsupported language")
			return
		}
		cur.SupportLanguage = v
	}
	if req.OrderAlertSound != nil {
		v := strings.ToLower(strings.TrimSpace(*req.OrderAlertSound))
		if !allowedAlertSounds[v] {
			httpx.Fail(w, http.StatusBadRequest, "invalid_sound", "unsupported order alert sound")
			return
		}
		cur.OrderAlertSound = v
	}
	if err := h.repo.savePreferences(r.Context(), rider.RiderID, cur); err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, cur)
}

func (r *Repo) savePreferences(ctx context.Context, riderID string, p riderPreferences) error {
	_, err := r.pool.Exec(ctx, `
		update delivery.delivery_boys
		   set dark_theme = $2, app_language = $3, audio_language = $4,
		       support_language = $5, order_alert_sound = $6
		 where rider_id = $1`,
		riderID, p.DarkTheme, p.AppLanguage, p.AudioLanguage, p.SupportLanguage, p.OrderAlertSound)
	return err
}

// ---------------------------------------------------------------- config-driven partner content

type partnerBenefit struct {
	Key         string          `json:"key"`
	Title       string          `json:"title"`
	Description string          `json:"description"`
	Enabled     bool            `json:"enabled"`
	SortOrder   int             `json:"sortOrder"`
	Config      json.RawMessage `json:"config"`
}

type partnerStory struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	MediaURL  string `json:"mediaUrl"`
	ThumbURL  string `json:"thumbUrl,omitempty"`
	SortOrder int    `json:"sortOrder"`
}

type partnerVideo struct {
	ID              string `json:"id"`
	Title           string `json:"title"`
	VideoURL        string `json:"videoUrl"`
	ThumbURL        string `json:"thumbUrl,omitempty"`
	DurationSeconds int    `json:"durationSeconds"`
	ViewCount       int    `json:"viewCount"`
	LikeCount       int    `json:"likeCount"`
	SortOrder       int    `json:"sortOrder"`
}

type partnerFleetCoach struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Phone  string `json:"phone,omitempty"`
	ZoneID string `json:"zoneId,omitempty"`
}

type partnerAsset struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Kind       string `json:"kind,omitempty"`
	Details    string `json:"details,omitempty"`
	AssignedAt string `json:"assignedAt,omitempty"`
}

type partnerAgreement struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	PDFURL   string `json:"pdfUrl"`
	SignedAt string `json:"signedAt,omitempty"`
}

// partnerContent handles GET /delivery/partner/content. Every content list is DB-driven and
// filtered to is_enabled = true; disabled benefits explicitly surface enabled=false so the app
// hides the surface instead of inventing copy or rupee amounts.
func (h *Handler) partnerContent(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	ctx := r.Context()
	benefits := []partnerBenefit{}
	enabled := map[string]bool{}
	rows, err := h.repo.pool.Query(ctx, `
		select benefit_key, title, description, is_enabled, sort_order, config
		  from delivery.partner_benefits order by sort_order, benefit_key`)
	if err != nil && !isUndefinedTable(err) {
		h.writeErr(w, err)
		return
	}
	if err == nil {
		for rows.Next() {
			var b partnerBenefit
			var raw []byte
			if err := rows.Scan(&b.Key, &b.Title, &b.Description, &b.Enabled, &b.SortOrder, &raw); err != nil {
				rows.Close()
				h.writeErr(w, err)
				return
			}
			if len(raw) == 0 {
				raw = []byte("{}")
			}
			b.Config = json.RawMessage(raw)
			benefits = append(benefits, b)
			if b.Enabled {
				enabled[b.Key] = true
			}
		}
		rows.Close()
	}

	stories := []partnerStory{}
	rows, err = h.repo.pool.Query(ctx, `
		select story_id, title, media_url, coalesce(thumb_url, ''), sort_order
		  from delivery.partner_stories where is_enabled = true order by sort_order, created_at desc`)
	if err != nil && !isUndefinedTable(err) {
		h.writeErr(w, err)
		return
	}
	if err == nil {
		for rows.Next() {
			var s partnerStory
			if err := rows.Scan(&s.ID, &s.Title, &s.MediaURL, &s.ThumbURL, &s.SortOrder); err != nil {
				rows.Close()
				h.writeErr(w, err)
				return
			}
			stories = append(stories, s)
		}
		rows.Close()
	}

	videos := []partnerVideo{}
	rows, err = h.repo.pool.Query(ctx, `
		select video_id, title, video_url, coalesce(thumb_url, ''), duration_seconds, view_count, like_count, sort_order
		  from delivery.partner_training_videos where is_enabled = true order by sort_order, created_at desc`)
	if err != nil && !isUndefinedTable(err) {
		h.writeErr(w, err)
		return
	}
	if err == nil {
		for rows.Next() {
			var v partnerVideo
			if err := rows.Scan(&v.ID, &v.Title, &v.VideoURL, &v.ThumbURL, &v.DurationSeconds, &v.ViewCount, &v.LikeCount, &v.SortOrder); err != nil {
				rows.Close()
				h.writeErr(w, err)
				return
			}
			videos = append(videos, v)
		}
		rows.Close()
	}

	var audioLanguage string
	_ = h.repo.pool.QueryRow(ctx, `select coalesce(audio_language, 'en') from delivery.delivery_boys where rider_id = $1`, rider.RiderID).Scan(&audioLanguage)
	if audioLanguage == "" {
		audioLanguage = "en"
	}
	audioURL := ""
	if enabled["voice_guide"] {
		audioURL, _ = h.repo.localizedAudioGuide(ctx, audioLanguage)
	}

	var coach *partnerFleetCoach
	if enabled["fleet_coach"] {
		var c partnerFleetCoach
		var zone *string
		cerr := h.repo.pool.QueryRow(ctx, `
			select fc.coach_id, fc.name, coalesce(fc.phone, ''), fc.zone_id
			  from delivery.delivery_boys b
			  join delivery.fleet_coaches fc on fc.coach_id = b.fleet_coach_id and fc.is_enabled
			 where b.rider_id = $1`, rider.RiderID).Scan(&c.ID, &c.Name, &c.Phone, &zone)
		if cerr == nil {
			if zone != nil {
				c.ZoneID = *zone
			}
			coach = &c
		} else if !errors.Is(cerr, pgx.ErrNoRows) && !isUndefinedColumn(cerr) && !isUndefinedTable(cerr) {
			h.writeErr(w, cerr)
			return
		}
	}

	var zone gateZone
	zone, _ = h.repo.loadGateZone(ctx, rider.RiderID)
	assignedStore := (*goOnlineStore)(nil)
	if zone.StoreID != "" || zone.StoreName != "" {
		assignedStore = &goOnlineStore{ID: zone.StoreID, Name: zone.StoreName, Latitude: zone.StoreLat, Longitude: zone.StoreLng}
	}
	// Reference media for the Gigs calendar ("Watch video") uses the first enabled video.
	watchVideoURL := ""
	if len(videos) > 0 {
		watchVideoURL = videos[0].VideoURL
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"benefits":      benefits,
		"enabled":       enabled,
		"stories":       stories,
		"videos":        videos,
		"audioUrl":      audioURL,
		"audioLanguage": audioLanguage,
		"fleetCoach":    coach,
		"assignedStore": assignedStore,
		"assignedZone":  map[string]any{"zoneId": zone.ZoneID, "zoneCode": zone.ZoneCode, "zoneName": zone.ZoneName},
		"watchVideoUrl": watchVideoURL,
		"generatedAt":   time.Now().UTC().Format(time.RFC3339),
	})
}

// partnerAssets handles GET /delivery/partner/assets.
func (h *Handler) partnerAssets(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !h.benefitEnabled(r.Context(), "assets") {
		httpx.JSON(w, http.StatusOK, map[string]any{"assets": []partnerAsset{}})
		return
	}
	rows, err := h.repo.pool.Query(r.Context(), `
		select asset_id, name, coalesce(kind, ''), coalesce(details, ''), assigned_at
		  from delivery.rider_assets where rider_id = $1 order by assigned_at desc`, rider.RiderID)
	if err != nil && !isUndefinedTable(err) {
		h.writeErr(w, err)
		return
	}
	out := []partnerAsset{}
	if err == nil {
		for rows.Next() {
			var a partnerAsset
			var at time.Time
			if err := rows.Scan(&a.ID, &a.Name, &a.Kind, &a.Details, &at); err != nil {
				rows.Close()
				h.writeErr(w, err)
				return
			}
			a.AssignedAt = at.UTC().Format(time.RFC3339)
			out = append(out, a)
		}
		rows.Close()
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"assets": out})
}

// partnerAgreements handles GET /delivery/partner/agreements.
func (h *Handler) partnerAgreements(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !h.benefitEnabled(r.Context(), "agreements") {
		httpx.JSON(w, http.StatusOK, map[string]any{"agreements": []partnerAgreement{}})
		return
	}
	rows, err := h.repo.pool.Query(r.Context(), `
		select agreement_id, title, pdf_url, signed_at
		  from delivery.rider_agreements where rider_id = $1 order by created_at desc`, rider.RiderID)
	if err != nil && !isUndefinedTable(err) {
		h.writeErr(w, err)
		return
	}
	out := []partnerAgreement{}
	if err == nil {
		for rows.Next() {
			var a partnerAgreement
			var signed *time.Time
			if err := rows.Scan(&a.ID, &a.Title, &a.PDFURL, &signed); err != nil {
				rows.Close()
				h.writeErr(w, err)
				return
			}
			if signed != nil {
				a.SignedAt = signed.UTC().Format(time.RFC3339)
			}
			out = append(out, a)
		}
		rows.Close()
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"agreements": out})
}

func (h *Handler) benefitEnabled(ctx context.Context, key string) bool {
	var enabled bool
	err := h.repo.pool.QueryRow(ctx, `
		select is_enabled from delivery.partner_benefits where benefit_key = $1`, key).Scan(&enabled)
	if err != nil {
		return false
	}
	return enabled
}
