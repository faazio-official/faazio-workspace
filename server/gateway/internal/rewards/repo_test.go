package rewards

import (
	"context"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

func TestEarnAndView(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	// Isolated user so the test never mutates seeded rows (balances cascade on user delete).
	const uid = "user-rewards-test"
	if _, err := pool.Exec(ctx, `
		insert into checkout.users (user_id, name, email, phone) values ($1, 'T', 't@t', '0')
		on conflict (user_id) do nothing`, uid); err != nil {
		t.Fatalf("seed test user: %v", err)
	}
	t.Cleanup(func() { pool.Exec(ctx, `delete from checkout.users where user_id = $1`, uid) })

	before, err := repo.View(ctx, uid)
	if err != nil {
		t.Fatal(err)
	}
	if before.Coins != 0 {
		t.Fatalf("baseline coins = %d, want 0", before.Coins)
	}

	// ₹2500 paid → 2 coins earned (no app_brand snapshot, so the legacy ₹1000/coin rate applies);
	// 10 requested redemptions are clamped to the 0 balance.
	if err := repo.Earn(ctx, uid, "ORD-TEST-REWARDS", 2500, 10, ""); err != nil {
		t.Fatalf("Earn: %v", err)
	}

	after, err := repo.View(ctx, uid)
	if err != nil {
		t.Fatal(err)
	}
	if after.Coins != 2 {
		t.Fatalf("coins = %d, want 2", after.Coins)
	}
	if after.Streak != 1 {
		t.Fatalf("streak = %d, want 1", after.Streak)
	}
	if len(after.Ledger) != 1 || after.Ledger[0].Type != "EARN" || after.Ledger[0].Coins != 2 {
		t.Fatalf("ledger = %+v", after.Ledger)
	}
}

func TestRatesAndLedger(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	orig := repo.Rates(ctx)
	t.Cleanup(func() { _, _ = repo.SetRates(ctx, orig) })

	const uid = "user-rewards-rate-test"
	if _, err := pool.Exec(ctx, `
		insert into checkout.users (user_id, name, email, phone) values ($1, 'T', 't@t', '0')
		on conflict (user_id) do nothing`, uid); err != nil {
		t.Fatalf("seed test user: %v", err)
	}
	t.Cleanup(func() { pool.Exec(ctx, `delete from checkout.users where user_id = $1`, uid) })

	// Tune the earn rate to ₹500/coin; a ₹2500 paid order then earns 5 coins at the legacy rate.
	if _, err := repo.SetRates(ctx, RateSet{
		CoinEarnRate: 500, EarnMartRate: 100, EarnFoodRate: 50, EarnPharmaRate: 50,
		RedeemApp:      "FOOD",
		CoinRedeemRate: 100, StreakTargetDays: 7,
		DiscountCardPercent: 10, CardValidityDays: 5,
	}); err != nil {
		t.Fatalf("SetRates: %v", err)
	}
	got := repo.Rates(ctx)
	if got.CoinEarnRate != 500 {
		t.Fatalf("Rates echo = %+v, want coinEarnRate 500", got)
	}
	if err := repo.Earn(ctx, uid, "ORD-TEST-RATE", 2500, 0, ""); err != nil {
		t.Fatalf("Earn: %v", err)
	}
	view, err := repo.View(ctx, uid)
	if err != nil {
		t.Fatalf("View: %v", err)
	}
	if view.Coins != 5 {
		t.Fatalf("coins = %d, want 5 at the tuned rate", view.Coins)
	}
	ledger, err := repo.Ledger(ctx, uid, 10)
	if err != nil {
		t.Fatalf("Ledger: %v", err)
	}
	if len(ledger) != 1 || ledger[0].Coins != 5 {
		t.Fatalf("ledger = %+v", ledger)
	}
}

// TestLiveStreak locks the read-time reset: a run that missed a calendar day reads 0 (and the stored
// balance is healed by View), while the same day / next day keeps the server count.
func TestLiveStreak(t *testing.T) {
	today := "2026-12-01"
	cases := []struct {
		name         string
		streak       int64
		lastOrderDay string
		want         int64
	}{
		{"no order yet", 0, "", 0},
		{"same day", 1, today, 1},
		{"yesterday", 3, "2026-11-30", 3},
		{"missed one day", 3, "2026-11-29", 0},
		{"stale seed", 1, "2026-11-23", 0},
	}
	for _, tc := range cases {
		if got := liveStreak(tc.streak, tc.lastOrderDay, today, 7); got != tc.want {
			t.Fatalf("%s: liveStreak(%d, %q) = %d, want %d", tc.name, tc.streak, tc.lastOrderDay, got, tc.want)
		}
	}
}

func TestLiveStreakDayBoundary(t *testing.T) {
	// 00:15 IST on 2 Dec is still 1 Dec UTC; the IST calendar must count it as the 2nd.
	istNow := time.Date(2026, 12, 2, 0, 15, 0, 0, ist)
	if got := liveStreak(2, "2026-12-01", istNow.Format("2006-01-02"), 7); got != 2 {
		t.Fatalf("IST day boundary: got %d, want 2", got)
	}
}

// EarnRateFor picks the per-vertical rate and falls back to the legacy global rate for an unknown app.
func TestEarnRateFor(t *testing.T) {
	rs := RateSet{CoinEarnRate: 1000, EarnMartRate: 100, EarnFoodRate: 50, EarnPharmaRate: 50}
	cases := map[string]int64{"MART": 100, "FOOD": 50, "PHARMA": 50, "": 1000, "OTHER": 1000}
	for app, want := range cases {
		if got := rs.EarnRateFor(app); got != want {
			t.Fatalf("EarnRateFor(%q) = %d, want %d", app, got, want)
		}
	}
	// A zero vertical column (pre-0163 row) must not divide by zero: fall back to the global rate.
	legacy := RateSet{CoinEarnRate: 1000}
	if got := legacy.EarnRateFor("FOOD"); got != 1000 {
		t.Fatalf("legacy EarnRateFor(FOOD) = %d, want 1000", got)
	}
}
