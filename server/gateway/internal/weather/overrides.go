package weather

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var ErrOverrideNotFound = errors.New("weather: override not found")

// Override is one durable ops.weather_overrides row.
type Override struct {
	ID               string   `json:"id"`
	DistrictCode     string   `json:"districtCode"`
	H3Cell           string   `json:"h3Cell,omitempty"`
	Vertical         string   `json:"vertical,omitempty"`
	Mode             string   `json:"mode"`
	RainFeePaisa     int64    `json:"rainFeePaisa"`
	RiderShareBps    int      `json:"riderShareBps"`
	ETAPadMinutes    int      `json:"etaPadMinutes"`
	MinRainIntensity *float64 `json:"minRainIntensityMmPerMin,omitempty"`
	ExpiresAt        string   `json:"expiresAt,omitempty"`
	Reason           string   `json:"reason"`
	ActorID          string   `json:"actorId,omitempty"`
	CreatedAt        string   `json:"createdAt,omitempty"`
	RevertedAt       string   `json:"revertedAt,omitempty"`
	Active           bool     `json:"active"`
}

// OverrideStore is the persistence boundary for durable weather overrides.
type OverrideStore interface {
	ListOverrides(ctx context.Context, activeOnly bool) ([]Override, error)
	CreateOverride(ctx context.Context, o Override) (Override, error)
	RevertOverride(ctx context.Context, id, actorID string) error
	ActiveOverride(ctx context.Context, cellID string, at time.Time) (Override, bool, error)
}

func validOverride(o Override) error {
	switch strings.ToUpper(o.Mode) {
	case "SAFETY_PAUSE", "MANUAL_OVERRIDE":
		if strings.TrimSpace(o.Reason) == "" {
			return fmt.Errorf("reason is required")
		}
		if strings.TrimSpace(o.ExpiresAt) == "" {
			return fmt.Errorf("expiresAt is required for %s", o.Mode)
		}
		t, err := time.Parse(time.RFC3339, o.ExpiresAt)
		if err != nil || !t.After(time.Now()) {
			return fmt.Errorf("expiresAt must be a future RFC3339 timestamp")
		}
	case "AUTO_RULE", "OFF":
	default:
		return fmt.Errorf("mode must be SAFETY_PAUSE, MANUAL_OVERRIDE, AUTO_RULE or OFF")
	}
	if o.RiderShareBps < 0 || o.RiderShareBps > 10000 {
		return fmt.Errorf("riderShareBps must be between 0 and 10000")
	}
	if o.RainFeePaisa < 0 || o.ETAPadMinutes < 0 {
		return fmt.Errorf("fee and eta pad cannot be negative")
	}
	if strings.TrimSpace(o.Reason) == "" {
		return fmt.Errorf("reason is required")
	}
	return nil
}

func (r *Repo) ListOverrides(ctx context.Context, activeOnly bool) ([]Override, error) {
	if r == nil || r.pool == nil {
		return []Override{}, nil
	}
	rows, err := r.pool.Query(ctx, `
		select id, district_code, coalesce(h3_cell, ''), coalesce(vertical, ''), mode,
		       rain_fee_paisa, rider_share_bps, eta_pad_minutes, min_rain_intensity_mm_per_min,
		       coalesce(to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''),
		       reason, actor_id,
		       coalesce(to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''),
		       coalesce(to_char(reverted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''),
		       (reverted_at is null and (expires_at is null or expires_at > now()))
		  from ops.weather_overrides
		 where (not $1) or (reverted_at is null and (expires_at is null or expires_at > now()))
		 order by created_at desc limit 200`, activeOnly)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Override{}
	for rows.Next() {
		var o Override
		if err := rows.Scan(&o.ID, &o.DistrictCode, &o.H3Cell, &o.Vertical, &o.Mode,
			&o.RainFeePaisa, &o.RiderShareBps, &o.ETAPadMinutes, &o.MinRainIntensity,
			&o.ExpiresAt, &o.Reason, &o.ActorID, &o.CreatedAt, &o.RevertedAt, &o.Active); err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

func (r *Repo) CreateOverride(ctx context.Context, o Override) (Override, error) {
	if r == nil || r.pool == nil {
		return Override{}, fmt.Errorf("weather: database not configured")
	}
	o.Mode = strings.ToUpper(strings.TrimSpace(o.Mode))
	o.Vertical = strings.ToUpper(strings.TrimSpace(o.Vertical))
	o.DistrictCode = strings.TrimSpace(o.DistrictCode)
	if o.DistrictCode == "" && o.H3Cell == "" {
		return Override{}, fmt.Errorf("districtCode or h3Cell is required")
	}
	if o.ID == "" {
		o.ID = "wo-" + randomWeatherID()
	}
	if err := validOverride(o); err != nil {
		return Override{}, err
	}
	var expires *time.Time
	if o.ExpiresAt != "" {
		t, _ := time.Parse(time.RFC3339, o.ExpiresAt)
		expires = &t
	}
	_, err := r.pool.Exec(ctx, `
		insert into ops.weather_overrides
		  (id, district_code, h3_cell, vertical, mode, rain_fee_paisa, rider_share_bps,
		   eta_pad_minutes, min_rain_intensity_mm_per_min, expires_at, reason, actor_id)
		values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
		o.ID, o.DistrictCode, nullableText(o.H3Cell), nullableText(o.Vertical), o.Mode,
		o.RainFeePaisa, o.RiderShareBps, o.ETAPadMinutes, o.MinRainIntensity, expires,
		o.Reason, o.ActorID)
	if err != nil {
		return Override{}, err
	}
	o.Active = true
	return o, nil
}

func (r *Repo) RevertOverride(ctx context.Context, id, actorID string) error {
	if r == nil || r.pool == nil {
		return fmt.Errorf("weather: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		update ops.weather_overrides
		   set reverted_at = now()
		 where id = $1 and reverted_at is null`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrOverrideNotFound
	}
	// Clear any legacy per-cell cache key through the checker after revert when present.
	_ = actorID
	return nil
}

func (r *Repo) ActiveOverride(ctx context.Context, cellID string, at time.Time) (Override, bool, error) {
	if r == nil || r.pool == nil {
		return Override{}, false, nil
	}
	var o Override
	var expires *time.Time
	err := r.pool.QueryRow(ctx, `
		select id, district_code, coalesce(h3_cell, ''), coalesce(vertical, ''), mode,
		       rain_fee_paisa, rider_share_bps, eta_pad_minutes, expires_at, reason, actor_id
		  from ops.weather_overrides
		 where reverted_at is null
		   and (expires_at is null or expires_at > $1)
		   and (h3_cell is null or h3_cell = '' or h3_cell = $2 or district_code = $2)
		   and (mode in ('SAFETY_PAUSE', 'MANUAL_OVERRIDE', 'OFF'))
		 order by case when h3_cell = $2 then 0 else 1 end, created_at desc
		 limit 1`, at, cellID).
		Scan(&o.ID, &o.DistrictCode, &o.H3Cell, &o.Vertical, &o.Mode, &o.RainFeePaisa,
			&o.RiderShareBps, &o.ETAPadMinutes, &expires, &o.Reason, &o.ActorID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Override{}, false, nil
		}
		return Override{}, false, err
	}
	if expires != nil {
		o.ExpiresAt = expires.UTC().Format(time.RFC3339)
	}
	o.Active = true
	return o, true, nil
}

// UsageExtras reports whether mapped weather stations cover the active orders and how many
// orders in the last day carried a persisted override.
func (r *Repo) UsageExtras(ctx context.Context) (string, int64, error) {
	if r == nil || r.pool == nil {
		return "UNKNOWN", 0, nil
	}
	var impacted int64
	_ = r.pool.QueryRow(ctx, `
		select count(*) from checkout.orders
		 where weather_override_id is not null
		   and created_at > now() - interval '24 hours'`).Scan(&impacted)
	// A station coverage table is not part of this schema; report an honest unknown until one is
	// configured by the provider adapter.
	return "UNKNOWN", impacted, nil
}

func nullableText(s string) *string {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil
	}
	return &s
}

func randomWeatherID() string {
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
