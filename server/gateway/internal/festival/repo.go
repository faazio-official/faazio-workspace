// Package festival owns the super-admin festival-surge calendar (ops.festival_calendar) and the
// active-window lookup checkout/payout use.
package festival

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/jackc/pgx/v5"
)

// Festival is one calendar row.
type Festival struct {
	ID                       string   `json:"id"`
	Name                     string   `json:"name"`
	StartDate                string   `json:"startDate"`
	EndDate                  string   `json:"endDate"`
	SurgePaisa               int64    `json:"surgePaisa"`
	Active                   bool     `json:"active"`
	DistrictCode             string   `json:"districtCode,omitempty"`
	Verticals                []string `json:"verticals,omitempty"`
	Phase                    string   `json:"phase,omitempty"`
	AutoRevertAt             string   `json:"autoRevertAt,omitempty"`
	SDUICampaignID           string   `json:"sduiCampaignId,omitempty"`
	PlatformFeeOverridePaisa *int64   `json:"platformFeeOverridePaisa,omitempty"`
	NominationOpensAt        string   `json:"nominationOpensAt,omitempty"`
	NominationClosesAt       string   `json:"nominationClosesAt,omitempty"`
	Status                   string   `json:"status,omitempty"`
	CreatedBy                string   `json:"createdBy,omitempty"`
	CreatedAt                string   `json:"createdAt,omitempty"`
	UpdatedAt                string   `json:"updatedAt,omitempty"`
}

// Repo reads/writes ops.festival_calendar.
type Repo struct {
	pool *db.Pool
}

// NewRepo returns a festival calendar repo.
func NewRepo(pool *db.Pool) *Repo { return &Repo{pool: pool} }

// List returns every calendar row (newest window first).
func (r *Repo) List(ctx context.Context) ([]Festival, error) {
	if r == nil || r.pool == nil {
		return []Festival{}, nil
	}
	rows, err := r.pool.Query(ctx, festivalSelect+` order by start_date desc, created_at desc`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Festival{}
	for rows.Next() {
		f, err := scanFestival(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

const festivalSelect = `
	select id, name, start_date::text, end_date::text, surge_paisa, active,
	       coalesce(district_code, ''), coalesce(verticals, '{}'::text[]),
	       coalesce(phase, ''), coalesce(to_char(auto_revert_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''),
	       coalesce(sdui_campaign_id, ''), platform_fee_override_paisa,
	       coalesce(to_char(nomination_opens_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''),
	       coalesce(to_char(nomination_closes_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''),
	       coalesce(status, 'ACTIVE'), created_by, to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SSOF'),
	       coalesce(to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '')
	  from ops.festival_calendar`

func scanFestival(row pgx.Row) (Festival, error) {
	var f Festival
	err := row.Scan(&f.ID, &f.Name, &f.StartDate, &f.EndDate, &f.SurgePaisa, &f.Active,
		&f.DistrictCode, &f.Verticals, &f.Phase, &f.AutoRevertAt, &f.SDUICampaignID,
		&f.PlatformFeeOverridePaisa, &f.NominationOpensAt, &f.NominationClosesAt,
		&f.Status, &f.CreatedBy, &f.CreatedAt, &f.UpdatedAt)
	return f, err
}

// Insert creates a calendar row. The id is generated server-side.
func (r *Repo) Insert(ctx context.Context, f Festival, actorID string) (Festival, error) {
	if r == nil || r.pool == nil {
		return Festival{}, errors.New("festival: database not configured")
	}
	f.ID = "fest-" + randomID()
	f.CreatedBy = actorID
	err := r.pool.QueryRow(ctx, `
		insert into ops.festival_calendar
		  (id, name, start_date, end_date, surge_paisa, active, created_by,
		   district_code, verticals, phase, auto_revert_at, sdui_campaign_id,
		   platform_fee_override_paisa, nomination_opens_at, nomination_closes_at, status)
		values ($1,$2,$3::date,$4::date,$5,$6,$7,
		        nullif($8,''), $9, nullif($10,''), $11, nullif($12,''), $13, $14, $15, coalesce(nullif($16,''),'ACTIVE'))
		returning id`,
		f.ID, f.Name, f.StartDate, f.EndDate, f.SurgePaisa, f.Active, actorID,
		f.DistrictCode, emptyIfNil(f.Verticals), f.Phase, nullableTime(f.AutoRevertAt),
		f.SDUICampaignID, f.PlatformFeeOverridePaisa, nullableTime(f.NominationOpensAt),
		nullableTime(f.NominationClosesAt), f.Status).
		Scan(&f.ID)
	if err != nil {
		return Festival{}, err
	}
	return r.Get(ctx, f.ID)
}

// Get returns one calendar row by id.
func (r *Repo) Get(ctx context.Context, id string) (Festival, error) {
	if r == nil || r.pool == nil {
		return Festival{}, errors.New("festival: database not configured")
	}
	f, err := scanFestival(r.pool.QueryRow(ctx, festivalSelect+` where id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Festival{}, errors.New("festival: not found")
	}
	return f, err
}

// Update edits a calendar envelope while preserving legacy surge columns.
func (r *Repo) Update(ctx context.Context, id string, f Festival, actorID string) (Festival, error) {
	if r == nil || r.pool == nil {
		return Festival{}, errors.New("festival: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		update ops.festival_calendar
		   set name = $2, start_date = $3::date, end_date = $4::date, surge_paisa = $5,
		       active = $6, district_code = nullif($7,''), verticals = $8,
		       phase = nullif($9,''), auto_revert_at = $10, sdui_campaign_id = nullif($11,''),
		       platform_fee_override_paisa = $12, nomination_opens_at = $13,
		       nomination_closes_at = $14, status = coalesce(nullif($15,''),'ACTIVE'),
		       updated_at = now()
		 where id = $1`,
		id, f.Name, f.StartDate, f.EndDate, f.SurgePaisa, f.Active, f.DistrictCode,
		emptyIfNil(f.Verticals), f.Phase, nullableTime(f.AutoRevertAt), f.SDUICampaignID,
		f.PlatformFeeOverridePaisa, nullableTime(f.NominationOpensAt),
		nullableTime(f.NominationClosesAt), f.Status)
	if err != nil {
		return Festival{}, err
	}
	if tag.RowsAffected() == 0 {
		return Festival{}, errors.New("festival: not found")
	}
	_ = actorID
	return r.Get(ctx, id)
}

func nullableTime(raw string) *time.Time {
	if raw == "" {
		return nil
	}
	t, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return nil
	}
	return &t
}

func emptyIfNil(in []string) []string {
	if in == nil {
		return []string{}
	}
	return in
}

// Delete removes a calendar row.
func (r *Repo) Delete(ctx context.Context, id string) (bool, error) {
	if r == nil || r.pool == nil {
		return false, errors.New("festival: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `delete from ops.festival_calendar where id = $1`, id)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// ActiveFestival resolves the active festival whose window contains day (highest surge wins).
func (r *Repo) ActiveFestival(ctx context.Context, day time.Time) (contracts.Festival, bool, error) {
	if r == nil || r.pool == nil {
		return contracts.Festival{}, false, nil
	}
	var f contracts.Festival
	err := r.pool.QueryRow(ctx, `
		select id, name, surge_paisa
		  from ops.festival_calendar
		 where active and start_date <= $1::date and end_date >= $1::date
		   and (auto_revert_at is null or auto_revert_at > now())
		 order by surge_paisa desc, created_at desc
		 limit 1`, day.In(time.FixedZone("IST", 5*3600+1800)).Format("2006-01-02")).
		Scan(&f.ID, &f.Name, &f.SurgePaisa)
	if errors.Is(err, pgx.ErrNoRows) {
		return contracts.Festival{}, false, nil
	}
	if err != nil {
		return contracts.Festival{}, false, err
	}
	return f, true, nil
}

func randomID() string {
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
