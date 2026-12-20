package checkout

import (
	"testing"
	"time"
)

// TestComputeDispatchAfterClampsShortPrep pins the JIT hold formula and its clamp:
// dispatch_after_at = accepted_at + prep − approach buffer, never in the past.
func TestComputeDispatchAfterClampsShortPrep(t *testing.T) {
	accepted := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	cases := []struct {
		name     string
		prep     int
		approach int64
		want     time.Time
	}{
		{name: "20 min prep with 8 min approach", prep: 20, approach: 480,
			want: accepted.Add(12 * time.Minute)},
		{name: "10 min prep with 8 min approach", prep: 10, approach: 480,
			want: accepted.Add(2 * time.Minute)},
		{name: "8 min prep clamps to accepted time", prep: 8, approach: 480,
			want: accepted},
		{name: "short prep clamps to now", prep: 5, approach: 480,
			want: accepted},
		{name: "zero prep clamps to now", prep: 0, approach: 480,
			want: accepted},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ComputeDispatchAfter(accepted, tc.prep, tc.approach, accepted)
			if !got.Equal(tc.want) {
				t.Fatalf("dispatch_after_at = %s, want %s", got, tc.want)
			}
		})
	}
}

// TestComputeDispatchAfterCapsPrepAtColumnBound pins the 180-minute bound so persistence never
// violates the 0213 check constraint.
func TestComputeDispatchAfterCapsPrepAtColumnBound(t *testing.T) {
	accepted := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	got := ComputeDispatchAfter(accepted, 500, 0, accepted)
	want := accepted.Add(180 * time.Minute)
	if !got.Equal(want) {
		t.Fatalf("dispatch_after_at = %s, want %s", got, want)
	}
}

// TestBumpDispatchAfter pins the +5 min quick preset: it moves the hold out by 5 minutes,
// never into the past, and caps at 180 minutes from now.
func TestBumpDispatchAfter(t *testing.T) {
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	current := now.Add(10 * time.Minute)
	got := BumpDispatchAfter(current, 5, now)
	if !got.Equal(now.Add(15 * time.Minute)) {
		t.Fatalf("+5 min bump = %s, want %s", got, now.Add(15*time.Minute))
	}
	past := now.Add(-10 * time.Minute)
	if got := BumpDispatchAfter(past, 5, now); !got.Equal(now) {
		t.Fatalf("past hold bump = %s, want now", got)
	}
}
