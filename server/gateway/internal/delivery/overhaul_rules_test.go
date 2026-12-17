package delivery

import (
	"testing"
	"time"
)

func TestClampHealth(t *testing.T) {
	cases := []struct{ in, want int }{{-10, 0}, {0, 0}, {55, 55}, {100, 100}, {140, 100}}
	for _, c := range cases {
		if got := clampHealth(c.in); got != c.want {
			t.Errorf("clampHealth(%d) = %d, want %d", c.in, got, c.want)
		}
	}
}

func TestAssessBlackmark(t *testing.T) {
	now := time.Date(2026, 12, 17, 10, 0, 0, 0, istZone)
	tests := []struct {
		name         string
		health       int
		reason       string
		wantHealth   int
		wantDelta    int
		wantBlocked  bool
		wantRestrict bool
		wantSevere   bool
	}{
		{"delay keeps health above threshold", 100, BlackmarkDelay, 95, 5, false, false, false},
		{"delay at threshold becomes severe", 45, BlackmarkDelay, 40, 5, true, true, true},
		{"face mismatch always blocks", 100, BlackmarkFaceMismatch, 60, 40, true, true, true},
		{"override abuse severe by delta", 100, BlackmarkOverrideAbuse, 75, 25, true, true, true},
		{"admin penalty is mild above threshold", 80, BlackmarkAdmin, 70, 10, false, false, false},
		{"unknown reason falls back to admin", 80, "NOPE", 70, 10, false, false, false},
		{"health clamps at zero", 10, BlackmarkFaceMismatch, 0, 40, true, true, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			health, delta, blockUntil, restrictUntil, severe := assessBlackmark(tt.health, tt.reason, now)
			if health != tt.wantHealth || delta != tt.wantDelta || severe != tt.wantSevere {
				t.Fatalf("assessBlackmark = (%d,%d,%v), want (%d,%d,%v)", health, delta, severe, tt.wantHealth, tt.wantDelta, tt.wantSevere)
			}
			if (blockUntil != nil) != tt.wantBlocked {
				t.Errorf("blockUntil present = %v, want %v", blockUntil != nil, tt.wantBlocked)
			}
			if blockUntil != nil && !blockUntil.Equal(now.Add(FaceMismatchBlockHours*time.Hour)) {
				t.Errorf("blockUntil = %v, want +%dh", blockUntil, FaceMismatchBlockHours)
			}
			if (restrictUntil != nil) != tt.wantRestrict {
				t.Errorf("restrictUntil present = %v, want %v", restrictUntil != nil, tt.wantRestrict)
			}
			if restrictUntil != nil && !restrictUntil.Equal(now.Add(IncentiveRestrictionDays*24*time.Hour)) {
				t.Errorf("restrictUntil = %v, want +%dd", restrictUntil, IncentiveRestrictionDays)
			}
		})
	}
}

func TestNextRejectState(t *testing.T) {
	now := time.Date(2026, 12, 17, 10, 0, 0, 0, istZone)
	sameDay := time.Date(2026, 12, 17, 1, 0, 0, 0, istZone)
	prevDay := time.Date(2026, 12, 16, 23, 0, 0, 0, istZone)

	count, date, block := nextRejectState(now, sameDay, 2, now)
	if count != 3 || block != nil || date.Format("2006-01-02") != "2026-12-17" {
		t.Fatalf("same-day reject = (%d,%s,%v), want (3,2026-12-17,nil)", count, date.Format("2006-01-02"), block)
	}
	count, _, block = nextRejectState(now, prevDay, 4, now)
	if count != 1 || block != nil {
		t.Fatalf("new-day reject = (%d,%v), want counter reset to 1 without block", count, block)
	}
	count, date, block = nextRejectState(now, sameDay, DailyRejectBlockLimit-1, now)
	if count != DailyRejectBlockLimit || block == nil {
		t.Fatalf("cap reject = (%d,%v), want block at %d", count, block, DailyRejectBlockLimit)
	}
	wantUntil := time.Date(2026, 12, 18, 0, 0, 0, 0, istZone)
	if !block.Equal(wantUntil) {
		t.Errorf("blockUntil = %v, want next IST midnight %v", block, wantUntil)
	}
	if date.Year() != 2026 || date.Month() != 12 || date.Day() != 17 {
		t.Errorf("reject date = %v, want 2026-12-17", date)
	}
}

func TestIncentiveWindow(t *testing.T) {
	// 2026-12-17 is a Thursday.
	now := time.Date(2026, 12, 17, 15, 30, 0, 0, istZone)
	start, end := incentiveWindow("DAILY_ORDERS", now)
	if !start.Equal(time.Date(2026, 12, 17, 0, 0, 0, 0, istZone)) || !end.Equal(start.AddDate(0, 0, 1)) {
		t.Errorf("daily window = [%v, %v), want IST day", start, end)
	}
	start, end = incentiveWindow("WEEKLY_ORDERS", now)
	if start.Weekday() != time.Monday || !start.Equal(time.Date(2026, 12, 14, 0, 0, 0, 0, istZone)) {
		t.Errorf("weekly start = %v, want Monday 2026-12-14 IST", start)
	}
	if !end.Equal(start.AddDate(0, 0, 7)) {
		t.Errorf("weekly end = %v, want start+7d", end)
	}
}

func TestApplyRiderControls(t *testing.T) {
	now := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	future := now.Add(time.Hour)
	past := now.Add(-time.Hour)

	r := Rider{}
	applyRiderControls(&r, now, &future, &future)
	if !r.OrderBlocked || !r.IncentiveRestricted {
		t.Fatalf("future controls should be active: %+v", r)
	}
	r = Rider{}
	applyRiderControls(&r, now, &past, &past)
	if r.OrderBlocked || r.IncentiveRestricted {
		t.Fatalf("expired controls must not flag active: %+v", r)
	}
	if r.OrderBlockedUntil == "" || r.IncentiveRestrictedUntil == "" {
		t.Fatalf("expired timestamps should still be reported: %+v", r)
	}
	r = Rider{}
	applyRiderControls(&r, now, nil, nil)
	if r.OrderBlocked || r.IncentiveRestricted || r.OrderBlockedUntil != "" {
		t.Fatalf("nil controls should leave rider untouched: %+v", r)
	}
}

func TestValidators(t *testing.T) {
	for _, reason := range []string{BlackmarkDelay, BlackmarkFaceMismatch, BlackmarkOverrideAbuse, BlackmarkAdmin} {
		if !validBlackmarkReason(reason) {
			t.Errorf("validBlackmarkReason(%q) = false, want true", reason)
		}
	}
	if validBlackmarkReason("BOGUS") {
		t.Error("validBlackmarkReason(BOGUS) = true, want false")
	}
	for _, metric := range []string{"DAILY_ORDERS", "WEEKLY_ORDERS", "REFERRALS"} {
		if !validIncentiveMetric(metric) {
			t.Errorf("validIncentiveMetric(%q) = false, want true", metric)
		}
	}
	if validIncentiveMetric("MONTHLY_ORDERS") {
		t.Error("validIncentiveMetric(MONTHLY_ORDERS) = true, want false")
	}
}
