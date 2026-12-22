package delivery

import (
	"errors"
	"testing"
	"time"
)

func TestValidateSlotCancelIST(t *testing.T) {
	now := time.Date(2026, 12, 22, 10, 30, 0, 0, istZone) // 10:30 IST
	if err := validateSlotCancel(now, slotRef{Date: "2026-12-22", Hour: 11}); err != nil {
		t.Fatalf("future today slot should cancel: %v", err)
	}
	if err := validateSlotCancel(now, slotRef{Date: "2026-12-22", Hour: 10}); !errors.Is(err, ErrSlotAlreadyStarted) {
		t.Fatalf("started slot should reject with ErrSlotAlreadyStarted, got %v", err)
	}
	if err := validateSlotCancel(now, slotRef{Date: "2026-12-25", Hour: 11}); !errors.Is(err, ErrInvalidSlot) {
		t.Fatalf("out-of-window slot should reject, got %v", err)
	}
	if err := validateSlotCancel(now, slotRef{Date: "2026-12-23", Hour: 5}); !errors.Is(err, ErrInvalidSlot) {
		t.Fatalf("non-grid hour should reject, got %v", err)
	}
}

func TestEffectiveSlotCapacityPrecedence(t *testing.T) {
	settings := DefaultPayoutSettings()
	zcap := 7
	if got := effectiveSlotCapacity(&zcap, settings); got != 7 {
		t.Fatalf("zone override = %d, want 7", got)
	}
	if got := effectiveSlotCapacity(nil, settings); got != settings.SlotCapacity {
		t.Fatalf("global fallback = %d, want %d", got, settings.SlotCapacity)
	}
}

func TestOrderByBookedSlotStable(t *testing.T) {
	mk := func(id, zone string) RiderLocation {
		return RiderLocation{Rider: Rider{RiderID: id, HubZone: zone}}
	}
	in := []RiderLocation{mk("a", "z1"), mk("b", "z1"), mk("c", "z2"), mk("d", "z2")}
	got := orderByBookedSlot(in, map[string]string{"c": "z2", "a": "z1"})
	want := []string{"a", "c", "b", "d"}
	for i, w := range want {
		if got[i].Rider.RiderID != w {
			t.Fatalf("order[%d] = %s, want %s", i, got[i].Rider.RiderID, w)
		}
	}
}

func TestNormalizeSelfieKeyRejectsURL(t *testing.T) {
	if _, err := normalizeSelfieKey("https://cdn.example/x.jpg"); err == nil {
		t.Fatal("public URL must be rejected")
	}
	if _, err := normalizeSelfieKey("../secret"); err == nil {
		t.Fatal("path traversal must be rejected")
	}
	if k, err := normalizeSelfieKey("delivery/face/selfies/r1.jpg"); err != nil || k == "" {
		t.Fatalf("private key should pass: %q %v", k, err)
	}
}

func TestValidateIncomingEmbeddingBounds(t *testing.T) {
	unit := make([]float64, FaceEmbeddingDim)
	unit[0] = 1
	if err := validateIncomingEmbedding(unit); err != nil {
		t.Fatalf("unit vector should pass: %v", err)
	}
	scaled := make([]float64, FaceEmbeddingDim)
	scaled[0] = 100
	if err := validateIncomingEmbedding(scaled); err == nil {
		t.Fatal("far-from-unit vector must be rejected")
	}
	zero := make([]float64, FaceEmbeddingDim)
	if err := validateIncomingEmbedding(zero); err == nil {
		t.Fatal("zero vector must be rejected")
	}
	short := make([]float64, 10)
	if err := validateIncomingEmbedding(short); err == nil {
		t.Fatal("wrong dimension must be rejected")
	}
}

func TestIncentiveRulesForZone(t *testing.T) {
	rules := []IncentiveRule{
		{RuleID: "g"},
		{RuleID: "z1", ZoneID: "zone-1"},
		{RuleID: "z2", ZoneID: "zone-2"},
	}
	got := incentiveRulesForZone(rules, "zone-1")
	if len(got) != 2 || got[0].RuleID != "g" || got[1].RuleID != "z1" {
		t.Fatalf("got %+v", got)
	}
}
