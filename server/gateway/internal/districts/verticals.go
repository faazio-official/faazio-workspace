package districts

import (
	"context"
	"fmt"
	"strings"
	"time"
)

// verticalColumns maps the wire vertical name to the admins.district_admins flag that carries it
// (0130). Only these three names ever reach SQL, so the value is whitelisted rather than bound.
var verticalColumns = map[string]string{
	"mart":   "mart_access",
	"food":   "food_access",
	"pharma": "pharma_access",
}

// districtMasterColumns maps the same verticals to the DISTRICT-level switch added in 0222. Turning
// Pharma off on the district itself gates it even when the district has zero admins.
var districtMasterColumns = map[string]string{
	"mart":   "mart_enabled",
	"food":   "food_enabled",
	"pharma": "pharma_enabled",
}

// NormaliseVertical lower-cases a vertical name and reports whether it is one of mart/food/pharma.
func NormaliseVertical(v string) (string, bool) {
	v = strings.ToLower(strings.TrimSpace(v))
	_, ok := verticalColumns[v]
	return v, ok
}

// districtAvailableExpr is the single definition of "this vertical is live in this district": at
// least one active district admin holds it, and every vertical is live while the district has no
// active admin (so a district that never had a roster row is not silently switched off).
// The district's own switch is ANDed in: the vertical is live only when the district master row
// leaves it enabled AND the admin roster (when it has one) agrees.
func districtAvailableExpr(column, districtCodeArg string) string {
	master := "mart_enabled"
	for v, c := range verticalColumns {
		if c == column {
			master = districtMasterColumns[v]
		}
	}
	return fmt.Sprintf(`(coalesce((select d.%s from admins.district_master d
		where d.district_code = %s and d.deleted_at is null), true)
		and coalesce((select bool_or(a.%s) from admins.district_admins a
		where a.district_code = %s and a.active), true))`, master, districtCodeArg, column, districtCodeArg)
}

// VerticalAvailable reports whether one vertical is live in one district. Unknown verticals return
// ErrBadVertical; an unknown district falls through to the no-roster default (available).
func (r *Repo) VerticalAvailable(ctx context.Context, districtCode, vertical string) (bool, error) {
	column, ok := verticalColumns[vertical]
	if !ok {
		return false, ErrBadVertical
	}
	if r.pool == nil {
		return false, fmt.Errorf("districts: database not configured")
	}
	var available bool
	err := r.pool.QueryRow(ctx, `select `+districtAvailableExpr(column, "$1"), districtCode).Scan(&available)
	if err != nil {
		return false, err
	}
	return available, nil
}

// DistrictActive reports whether a district exists, is live and is not in the trash.
func (r *Repo) DistrictActive(ctx context.Context, districtCode string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("districts: database not configured")
	}
	var active bool
	err := r.pool.QueryRow(ctx, `select coalesce(bool_or(is_active), false) from admins.district_master
		where district_code = $1 and deleted_at is null`, districtCode).Scan(&active)
	if err != nil {
		return false, err
	}
	return active, nil
}

// RecordVerticalView counts one customer visit to a switched-off vertical's home page: one row per
// viewer, bumped per load. viewerHash is the caller's sha256 account hash — never a raw user id.
func (r *Repo) RecordVerticalView(ctx context.Context, districtCode, vertical, viewerHash string) error {
	if _, ok := verticalColumns[vertical]; !ok {
		return ErrBadVertical
	}
	if r.pool == nil {
		return fmt.Errorf("districts: database not configured")
	}
	_, err := r.pool.Exec(ctx, `
		insert into admins.district_vertical_views (district_code, vertical, viewer_hash)
		values ($1, $2, $3)
		on conflict (district_code, vertical, viewer_hash) do update
		   set views = admins.district_vertical_views.views + 1,
		       last_viewed_at = now()`, districtCode, vertical, viewerHash)
	return err
}

// ClearAvailableVerticalViews deletes the counters of every district+vertical that is live again.
// Called after each district-admin roster write (0130 flags are the district's availability switch),
// so the count a super admin sees always belongs to the current switch-off only.
func (r *Repo) ClearAvailableVerticalViews(ctx context.Context) (int64, error) {
	if r.pool == nil {
		return 0, fmt.Errorf("districts: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		delete from admins.district_vertical_views v
		 where (v.vertical = 'mart' and `+districtAvailableExpr("mart_access", "v.district_code")+`)
		    or (v.vertical = 'food' and `+districtAvailableExpr("food_access", "v.district_code")+`)
		    or (v.vertical = 'pharma' and `+districtAvailableExpr("pharma_access", "v.district_code")+`)`)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

// ClearVerticalViews drops one district+vertical counter set (used when a stale client reports a view
// for a vertical that is already live again).
func (r *Repo) ClearVerticalViews(ctx context.Context, districtCode, vertical string) error {
	if r.pool == nil {
		return fmt.Errorf("districts: database not configured")
	}
	_, err := r.pool.Exec(ctx, `delete from admins.district_vertical_views
		where district_code = $1 and vertical = $2`, districtCode, vertical)
	return err
}

// VerticalViewCounts returns the grouped counts of the unavailable-page visits, district by vertical.
func (r *Repo) VerticalViewCounts(ctx context.Context) ([]VerticalViewCount, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("districts: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select district_code, vertical, count(*)::int, coalesce(sum(views), 0)::int, max(last_viewed_at)
		  from admins.district_vertical_views
		 group by district_code, vertical
		 order by district_code, vertical`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []VerticalViewCount{}
	for rows.Next() {
		var (
			c        VerticalViewCount
			lastSeen time.Time
		)
		if err := rows.Scan(&c.DistrictCode, &c.Vertical, &c.Viewers, &c.Views, &lastSeen); err != nil {
			return nil, err
		}
		c.LastViewedAt = lastSeen.UTC().Format(time.RFC3339)
		out = append(out, c)
	}
	return out, rows.Err()
}
