package notifications

// Integration: the admin audience lookups a review-queue fan-out depends on (0249). Skipped cleanly
// without TEST_DATABASE_URL.

import (
	"context"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// TestActiveDistrictAdminIDsScopesToOneDistrict proves the lookup returns the live, unlocked
// district admin of exactly that district: another district's admin, a paused login and a
// soft-deleted login are all skipped, so an application alert never lands on the wrong board.
func TestActiveDistrictAdminIDsScopesToOneDistrict(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool, nil)
	ctx := context.Background()

	// Two real districts are required: the column is a foreign key to admins.district_master.
	rows, err := pool.Query(ctx, `select district_code from admins.district_master order by district_code limit 2`)
	if err != nil {
		t.Fatalf("read districts: %v", err)
	}
	districts := []string{}
	for rows.Next() {
		var code string
		if err := rows.Scan(&code); err != nil {
			rows.Close()
			t.Fatalf("scan district: %v", err)
		}
		districts = append(districts, code)
	}
	rows.Close()
	seededDistricts := []string{}
	if len(districts) < 2 {
		for _, code := range []string{"ZZA", "ZZB"} {
			if _, err := pool.Exec(ctx, `
				insert into admins.district_master (district_code, district_name, state_code)
				values ($1, 'Audience Test', 'TN')
				on conflict (district_code) do nothing`, code); err != nil {
				t.Fatalf("seed district %s: %v", code, err)
			}
			seededDistricts = append(seededDistricts, code)
		}
		districts = append(districts, seededDistricts...)
	}
	district, other := districts[0], districts[1]

	sfx := time.Now().UTC().Format("150405.000000000")
	active := "pu-audit-active-" + sfx
	paused := "pu-audit-paused-" + sfx
	foreign := "pu-audit-foreign-" + sfx
	removed := "pu-audit-removed-" + sfx
	ids := []string{active, paused, foreign, removed}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from admins.portal_users where user_id = any($1)`, ids)
		if len(seededDistricts) > 0 {
			_, _ = pool.Exec(ctx, `delete from admins.district_master where district_code = any($1)`, seededDistricts)
		}
	})

	seed := func(userID, email, role, districtCode string, isActive bool, deleted bool) {
		t.Helper()
		if _, err := pool.Exec(ctx, `
			insert into admins.portal_users
			  (user_id, email, display_name, password_hash, role, active, district_code, deleted_at)
			values ($1, $2, 'Audience Test', 'phc$test', $3, $4, $5,
			        case when $6 then now() else null end)`,
			userID, email, role, isActive, districtCode, deleted); err != nil {
			t.Fatalf("seed %s: %v", userID, err)
		}
	}
	seed(active, active+"@example.in", "DISTRICT_ADMIN", district, true, false)
	seed(paused, paused+"@example.in", "DISTRICT_ADMIN", district, false, false)
	seed(removed, removed+"@example.in", "DISTRICT_ADMIN", district, true, true)
	seed(foreign, foreign+"@example.in", "DISTRICT_ADMIN", other, true, false)

	got, err := repo.ActiveDistrictAdminIDs(ctx, district)
	if err != nil {
		t.Fatalf("ActiveDistrictAdminIDs: %v", err)
	}
	found := false
	for _, id := range got {
		switch id {
		case paused, foreign, removed:
			t.Fatalf("ActiveDistrictAdminIDs returned %q, which is not a live admin of %s", id, district)
		case active:
			found = true
		}
	}
	if !found {
		t.Fatalf("ActiveDistrictAdminIDs = %v, want %q", got, active)
	}

	// An empty district names nobody (never "every district admin").
	if got, err := repo.ActiveDistrictAdminIDs(ctx, "  "); err != nil || len(got) != 0 {
		t.Fatalf("blank district = (%v, %v), want no recipients", got, err)
	}
}
