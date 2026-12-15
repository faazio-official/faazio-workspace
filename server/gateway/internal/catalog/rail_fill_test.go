package catalog

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// The SDUI auto-fill (`newestActive`, the row source behind NewestApproved/NewestDiscounted) must not
// be dayparted by the selling shop's IST hours (0155). Filtering there emptied every auto rail outside
// 09:00–21:00, and a rail authored `hideWhenEmpty: true` then dropped out of the saved Home feed — the
// Super Admin layout vanished on the phone at night while the Studio canvas still drew it. The row
// carries `open_time`/`close_time` instead, so the phone greys a shut shop's card in place.
//
// There is no database in this package's test harness, so the statement itself is the contract under
// test — the same approach as TestSiblingSlotPropagationSQL.
func TestAutoFillIsNotDayparted(t *testing.T) {
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate test file")
	}
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "repo.go"))
	if err != nil {
		t.Fatalf("read repo.go: %v", err)
	}
	src := string(raw)

	start := strings.Index(src, "productListSelect+`")
	if start < 0 {
		t.Fatal("repo.go no longer builds the auto-fill from productListSelect")
	}
	end := strings.Index(src[start:], "limit $5`")
	if end < 0 {
		t.Fatal("repo.go's auto-fill statement lost its `limit $5`")
	}
	stmt := strings.Join(strings.Fields(src[start:start+end]), " ")

	// A rail may only ever offer a listing a shopper could buy: the filters that keep a dead listing
	// out of the pool stay.
	for _, want := range []string{
		"p.status = 'ACTIVE'",
		"p.deleted_at is null",
		"d.is_live and d.approval_status = 'ACTIVE'",
	} {
		if !strings.Contains(stmt, strings.Join(strings.Fields(want), " ")) {
			t.Fatalf("auto-fill lost %q — a rail would serve a dead listing", want)
		}
	}

	// It must never drop a closed shop's rows again: the phone renders those cards closed (greyscaled
	// photo, `Closed · 09:00 – 21:00` chip, black disabled Add) instead of the rail disappearing.
	if strings.Contains(stmt, "is_item_available_ist") {
		t.Fatal("auto-fill is dayparted again — every auto rail empties outside the shops' hours and the saved layout disappears")
	}
}
