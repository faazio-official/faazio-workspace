package directory

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// The Food dish-rail auto-fill (`NewestDishes`) must not be dayparted by the venue's IST hours (0155).
// Filtering there emptied every auto dish rail outside 09:00–21:00, and a rail authored
// `hideWhenEmpty: true` then dropped out of the saved feed — the Super Admin layout vanished on the
// phone at night while the Studio canvas still drew it. The dish row carries the venue's
// `open_time`/`close_time` instead, so the phone greys a shut kitchen's card in place.
//
// There is no database in this package's test harness, so the statement itself is the contract under
// test.
func TestDishAutoFillIsNotDayparted(t *testing.T) {
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate test file")
	}
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "repo.go"))
	if err != nil {
		t.Fatalf("read repo.go: %v", err)
	}
	src := string(raw)

	start := strings.Index(src, "func (r *Repo) NewestDishes")
	if start < 0 {
		t.Fatal("repo.go no longer has NewestDishes")
	}
	end := strings.Index(src[start:], "limit $3`")
	if end < 0 {
		t.Fatal("NewestDishes lost its `limit $3`")
	}
	stmt := strings.Join(strings.Fields(src[start:start+end]), " ")

	// Only a dish a shopper could buy fills the rail: the venue stays live, approved and FOOD, and the
	// dish stays ACTIVE and in stock.
	for _, want := range []string{
		"m.status = 'ACTIVE'::product_status",
		"st.app = 'FOOD'::app_brand",
		"st.is_live",
		"st.approval_status = 'ACTIVE'",
		"coalesce(m.in_stock, true)",
	} {
		if !strings.Contains(stmt, strings.Join(strings.Fields(want), " ")) {
			t.Fatalf("dish auto-fill lost %q — a rail would serve a dead dish", want)
		}
	}

	// It must never drop a closed kitchen's dishes again: the phone renders those cards closed
	// (greyscaled photo, `Closed · 09:00 – 21:00` chip, black disabled Add).
	if strings.Contains(stmt, "is_item_available_ist") {
		t.Fatal("dish auto-fill is dayparted again — every dish rail empties outside the venues' hours and the saved layout disappears")
	}
}
