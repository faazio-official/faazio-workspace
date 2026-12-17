package delivery

import (
	"math"
	"testing"
	"time"
)

func unitEmbedding(dim int) []float64 {
	v := make([]float64, dim)
	for i := range v {
		v[i] = float64(i + 1)
	}
	return v
}

func TestNormalizeEmbedding(t *testing.T) {
	t.Run("rejects wrong dimensions", func(t *testing.T) {
		if _, err := normalizeEmbedding(make([]float64, 128)); err == nil {
			t.Fatal("expected a 128-dim vector to be rejected")
		}
	})
	t.Run("rejects an all-zero vector", func(t *testing.T) {
		if _, err := normalizeEmbedding(make([]float64, FaceEmbeddingDim)); err == nil {
			t.Fatal("expected an all-zero vector to be rejected")
		}
	})
	t.Run("rejects NaN", func(t *testing.T) {
		v := unitEmbedding(FaceEmbeddingDim)
		v[17] = math.NaN()
		if _, err := normalizeEmbedding(v); err == nil {
			t.Fatal("expected a NaN component to be rejected")
		}
	})
	t.Run("returns a unit vector", func(t *testing.T) {
		out, err := normalizeEmbedding(unitEmbedding(FaceEmbeddingDim))
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if len(out) != FaceEmbeddingDim {
			t.Fatalf("got %d components, want %d", len(out), FaceEmbeddingDim)
		}
		var norm float64
		for _, x := range out {
			norm += float64(x) * float64(x)
		}
		if math.Abs(math.Sqrt(norm)-1) > 1e-5 {
			t.Fatalf("norm = %v, want 1", math.Sqrt(norm))
		}
	})
}

func TestCosineSimilarity(t *testing.T) {
	a, err := normalizeEmbedding(unitEmbedding(FaceEmbeddingDim))
	if err != nil {
		t.Fatal(err)
	}
	if got := cosineSimilarity(a, a); math.Abs(got-1) > 1e-5 {
		t.Fatalf("identical embeddings similarity = %v, want 1", got)
	}
	// A near-copy of the same face must clear the gate; a half-flipped one must not.
	near := make([]float32, len(a))
	copy(near, a)
	near[0] = 0.5 * a[0]
	if got := cosineSimilarity(a, near); got < FaceMatchThreshold {
		t.Fatalf("near copy similarity = %v, want >= %v", got, FaceMatchThreshold)
	}
	flipped := make([]float32, len(a))
	for i := range a {
		flipped[i] = -a[i]
	}
	if got := cosineSimilarity(a, flipped); math.Abs(got+1) > 1e-5 {
		t.Fatalf("opposite embeddings similarity = %v, want -1", got)
	}
	if got := cosineSimilarity(a, flipped); got >= FaceMatchThreshold {
		t.Fatalf("opposite embeddings similarity = %v, must not pass the gate", got)
	}
	if got := cosineSimilarity(a, nil); got != 0 {
		t.Fatalf("mismatched lengths similarity = %v, want 0", got)
	}
}

func TestSlotDatesISTWindow(t *testing.T) {
	// 18:30 UTC on 2026-12-09 is 00:00 IST on 2026-12-10 — the IST day must roll first.
	now := time.Date(2026, 12, 9, 18, 30, 0, 0, time.UTC)
	got := slotDates(now)
	want := []string{"2026-12-10", "2026-12-11", "2026-12-12"}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("got %v, want %v", got, want)
		}
	}
}

func TestValidateSlotSelection(t *testing.T) {
	now := time.Date(2026, 12, 9, 10, 0, 0, 0, ist)
	today, tomorrow := "2026-12-09", "2026-12-10"
	cases := []struct {
		name    string
		refs    []slotRef
		wantErr bool
	}{
		{"valid tomorrow morning", []slotRef{{Date: tomorrow, Hour: 7}}, false},
		{"valid later today", []slotRef{{Date: today, Hour: 14}}, false},
		{"empty selection", nil, true},
		{"hour already started today", []slotRef{{Date: today, Hour: 9}}, true},
		{"outside the 3-day window", []slotRef{{Date: "2026-12-14", Hour: 10}}, true},
		{"before the grid opens", []slotRef{{Date: tomorrow, Hour: 5}}, true},
		{"after the grid closes", []slotRef{{Date: tomorrow, Hour: 23}}, true},
		{"duplicate hour", []slotRef{{Date: tomorrow, Hour: 8}, {Date: tomorrow, Hour: 8}}, true},
		{"lunch break hour", []slotRef{{Date: tomorrow, Hour: 13}}, true},
		{"more than 24 hours", append([]slotRef{{Date: today, Hour: 12}}, repeatSlots(tomorrow, 24)...), true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := validateSlotSelection(now, 13, tc.refs)
			if tc.wantErr && err == nil {
				t.Fatal("expected an error")
			}
			if !tc.wantErr && err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if tc.wantErr && err != nil && !isInvalidSlot(err) {
				t.Fatalf("error %v must wrap ErrInvalidSlot so the handler returns 400", err)
			}
		})
	}
}

func repeatSlots(date string, n int) []slotRef {
	out := make([]slotRef, 0, n)
	for i := 0; i < n; i++ {
		out = append(out, slotRef{Date: date, Hour: slotFirstHour + i%8})
	}
	return out
}

func isInvalidSlot(err error) bool {
	for err != nil {
		if err == ErrInvalidSlot {
			return true
		}
		type unwrapper interface{ Unwrap() error }
		u, ok := err.(unwrapper)
		if !ok {
			return false
		}
		err = u.Unwrap()
	}
	return false
}

func TestSlotViewStatusAndDemand(t *testing.T) {
	settings := DefaultPayoutSettings()
	settings.SlotHourlyMinPaisa = 8000
	settings.SlotHourlyMaxPaisa = 13000
	settings.SlotPeakHours = []int16{18}

	booked := slotView("2026-12-10", 18, 0, true, settings)
	if booked.Status != "BOOKED" {
		t.Fatalf("own slot status = %q, want BOOKED", booked.Status)
	}
	if booked.Demand != "PEAK" {
		t.Fatalf("18:00 demand = %q, want PEAK", booked.Demand)
	}
	if booked.PayoutMinPaisa < 8000 || booked.PayoutMaxPaisa > 13000 {
		t.Fatalf("peak payout band %d–%d escapes the rate card", booked.PayoutMinPaisa, booked.PayoutMaxPaisa)
	}

	full := slotView("2026-12-10", 9, settings.SlotCapacity, false, settings)
	if full.Status != "FULL" {
		t.Fatalf("full slot status = %q, want FULL", full.Status)
	}
	if full.Demand != "STANDARD" {
		t.Fatalf("09:00 demand = %q, want STANDARD", full.Demand)
	}
	if full.PayoutMinPaisa != 8000 || full.PayoutMaxPaisa != 10500 {
		t.Fatalf("standard band = %d–%d, want 8000–10500", full.PayoutMinPaisa, full.PayoutMaxPaisa)
	}

	open := slotView("2026-12-10", 9, settings.SlotCapacity-1, false, settings)
	if open.Status != "AVAILABLE" {
		t.Fatalf("open slot status = %q, want AVAILABLE", open.Status)
	}
	if open.Label != "09:00–10:00" {
		t.Fatalf("label = %q", open.Label)
	}
}

func TestPayoutSettingsSlotDefaults(t *testing.T) {
	got := PayoutSettings{}.withSlotDefaults()
	if got.SlotCapacity <= 0 || got.SlotHourlyMinPaisa <= 0 || got.SlotHourlyMaxPaisa < got.SlotHourlyMinPaisa {
		t.Fatalf("slot defaults not applied: %+v", got)
	}
	if len(got.SlotPeakHours) == 0 {
		t.Fatal("peak hours default not applied")
	}
}
