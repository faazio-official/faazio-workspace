package analytics

import (
	"strings"
	"testing"
	"time"
)

// TestDeliveryCut locks the delivery margin: what the customer paid for delivery (fee + surge)
// minus what the rider was paid. It is honestly negative when the rider payout exceeds the
// customer fee — the platform subsidises that trip — and it is never floored at zero.
func TestDeliveryCut(t *testing.T) {
	cases := []struct {
		name     string
		customer int64
		rider    int64
		want     int64
	}{
		{"rider paid less than the customer fee", 6000, 4500, 1500},
		{"rider payout exceeds the customer fee", 2500, 4000, -1500},
		{"exactly the rider payout", 3000, 3000, 0},
		{"nothing charged and nothing paid", 0, 0, 0},
	}
	for _, tc := range cases {
		if got := deliveryCut(tc.customer, tc.rider); got != tc.want {
			t.Errorf("%s: deliveryCut(%d, %d) = %d, want %d", tc.name, tc.customer, tc.rider, got, tc.want)
		}
	}
}

// TestNetPlatformRevenue locks the assembly of Faazio's own revenue: commission (platform fee
// ex-GST) + realized ads deductions + the delivery cut. Product GST, platform GST, TCS/TDS and the
// rider tip are pass-throughs and are not arguments, so they can never be counted here.
func TestNetPlatformRevenue(t *testing.T) {
	cases := []struct {
		name       string
		commission int64
		ads        int64
		cut        int64
		want       int64
	}{
		{"all three pieces", 1400, 500, 3000, 4900},
		{"negative delivery cut reduces revenue", 1400, 500, -1500, 400},
		{"no ads and no delivery", 1000, 0, 0, 1000},
		{"empty slice is zero", 0, 0, 0, 0},
	}
	for _, tc := range cases {
		if got := netPlatformRevenue(tc.commission, tc.ads, tc.cut); got != tc.want {
			t.Errorf("%s: netPlatformRevenue(%d, %d, %d) = %d, want %d",
				tc.name, tc.commission, tc.ads, tc.cut, got, tc.want)
		}
	}
}

// TestPaidOrderFilter locks the GMV predicate: a cancelled, rejected or returned order is out, and
// an online order that was never paid (PENDING_PAYMENT / FAILED) is out too — only COD_CASH keeps
// an unpaid-looking row, because a cash order is paid at the door.
func TestPaidOrderFilter(t *testing.T) {
	for _, want := range []string{
		`o.status not in ('Cancelled', 'REJECTED', 'RETURNED')`,
		`o.payment_mode = 'COD_CASH'`,
		`o.payment_status = 'PAID'`,
	} {
		if !strings.Contains(PaidOrderFilter, want) {
			t.Errorf("PaidOrderFilter = %q, want it to contain %q", PaidOrderFilter, want)
		}
	}
}

// TestMoneyWindowPredicates locks the window SQL: an all-time slice has no time predicate at all,
// the current window is open-ended from the IST floor, and the previous window is bounded so the
// two sides can never overlap.
func TestMoneyWindowPredicates(t *testing.T) {
	now := time.Now()
	since := istDay(now, -30)
	prevStart := istDay(now, -60)

	allTime, args := moneyWindow{}.where(GeoFilter{})
	if strings.Contains(allTime, "placed_at") {
		t.Errorf("all-time predicate must not filter on placed_at: %q", allTime)
	}
	if len(args) != 0 {
		t.Errorf("all-time args = %v, want none", args)
	}
	if !strings.Contains(allTime, `o.payment_status = 'PAID'`) {
		t.Errorf("all-time predicate must still drop unpaid online orders: %q", allTime)
	}

	cur, args := moneyWindow{since: since}.where(GeoFilter{})
	if !strings.Contains(cur, "o.placed_at >= $1") || strings.Contains(cur, "placed_at < $") {
		t.Errorf("current window predicate = %q, want only the open-ended floor", cur)
	}
	if len(args) != 1 || !args[0].(time.Time).Equal(since) {
		t.Errorf("current window args = %v, want [$2] to be %v", args, since)
	}

	prev, args := moneyWindow{since: prevStart, until: since}.where(GeoFilter{})
	if !strings.Contains(prev, "o.placed_at >= $1 and o.placed_at < $2") {
		t.Errorf("previous window predicate = %q, want the bounded [start, end) pair", prev)
	}
	if len(args) != 2 {
		t.Fatalf("previous window args = %v, want 2", args)
	}
	if !args[0].(time.Time).Equal(prevStart) || !args[1].(time.Time).Equal(since) {
		t.Errorf("previous window args = %v, want [%v %v]", args, prevStart, since)
	}

	// The geo slice is appended after the window, so its parameters keep their own numbering.
	scoped, args := moneyWindow{since: since}.where(GeoFilter{State: "TN"})
	if !strings.Contains(scoped, "s.state_code = $2") {
		t.Errorf("geo scope predicate = %q, want it bound as $2", scoped)
	}
	if len(args) != 2 || args[1] != "TN" {
		t.Errorf("geo scope args = %v, want [since TN]", args)
	}
}

// TestAdsWindowPredicates locks the ads-revenue predicate: the sales-deduction ledger is filtered
// by created_at (it has no store or district column) and, when the slice names a seller, by seller.
func TestAdsWindowPredicates(t *testing.T) {
	if where, args := (moneyWindow{}).adsWhere(""); where != "" || len(args) != 0 {
		t.Errorf("all-time ads where = %q args=%v, want no predicate", where, args)
	}

	where, args := (moneyWindow{since: time.Unix(0, 0).UTC()}).adsWhere("")
	if where != " where created_at >= $1" || len(args) != 1 {
		t.Errorf("windowed ads where = %q args=%v, want created_at >= $1", where, args)
	}

	where, args = moneyWindow{since: time.Unix(0, 0).UTC(), until: time.Unix(60, 0).UTC()}.adsWhere("")
	if where != " where created_at >= $1 and created_at < $2" || len(args) != 2 {
		t.Errorf("previous ads where = %q args=%v, want the bounded pair", where, args)
	}

	where, args = moneyWindow{}.adsWhere("sel-1")
	if where != " where seller_id = $1" || len(args) != 1 || args[0] != "sel-1" {
		t.Errorf("seller ads where = %q args=%v, want seller_id = $1", where, args)
	}
}

// TestSinceFloorsOnISTMidnight locks the window floor to the same IST day the daily buckets use
// (repo.go bucketed in Asia/Kolkata while flooring in UTC, which put day 0 on the wrong side).
func TestSinceFloorsOnISTMidnight(t *testing.T) {
	since := Since(30).In(ist)
	if h, m, s := since.Clock(); h != 0 || m != 0 || s != 0 {
		t.Fatalf("Since(30) = %v, want IST midnight", since)
	}
	if ns := since.Nanosecond(); ns != 0 {
		t.Fatalf("Since(30) nanosecond = %d, want 0", ns)
	}
	want := time.Now().In(ist).AddDate(0, 0, -30).Format("2006-01-02")
	if got := since.Format("2006-01-02"); got != want {
		t.Errorf("Since(30) day = %s, want %s", got, want)
	}
	if got := Since(0).Format("2006-01-02"); got != time.Now().In(ist).AddDate(0, 0, -30).Format("2006-01-02") {
		t.Errorf("Since(0) must mean the 30-day default, got %s", got)
	}
	if got := Since(5000).Format("2006-01-02"); got != time.Now().In(ist).AddDate(0, 0, -MaxDays).Format("2006-01-02") {
		t.Errorf("Since(5000) must clamp to MaxDays, got %s", got)
	}
}

func TestClampDays(t *testing.T) {
	cases := []struct {
		in, want int
	}{
		{0, 30}, {-5, 30}, {1, 1}, {30, 30}, {MaxDays, MaxDays}, {MaxDays + 1, MaxDays},
	}
	for _, tc := range cases {
		if got := clampDays(tc.in); got != tc.want {
			t.Errorf("clampDays(%d) = %d, want %d", tc.in, got, tc.want)
		}
	}
}
