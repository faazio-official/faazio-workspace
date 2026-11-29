package pricing

import "testing"

// The owner's rate card, as stated: restaurant menu ₹200, 3% markup, 7% charges on delivery,
// 3% on pickup, ₹25 for 0–2 km and ₹8.50 per extra km.
func ownerRates() BillRates {
	return BillRates{
		MenuMarkupPct:       3,
		DeliveryChargePct:   7,
		PickupChargePct:     3,
		RainSurgePaisa:      0,
		FestivalDiscountPct: 0,
		BaseDistanceKm:      2,
		BaseFeePaisa:        2500,
		PerExtraKmPaisa:     850,
	}
}

func TestComputeBillDeliveryMatchesOwnerBill(t *testing.T) {
	got := ComputeBill(20000, ownerRates(), ModeDelivery, 1.2, 0)

	if got.FaazioMenuPaisa != 20600 {
		t.Errorf("faazio menu = %d, want 20600 (₹206)", got.FaazioMenuPaisa)
	}
	if got.ChargesPaisa != 1442 {
		t.Errorf("charges = %d, want 1442 (₹14.42 at 7%%)", got.ChargesPaisa)
	}
	if got.DeliveryFeePaisa != 2500 {
		t.Errorf("delivery fee = %d, want 2500 (₹25 within 2 km)", got.DeliveryFeePaisa)
	}
	if got.TotalPaisa != 24542 {
		t.Errorf("total = %d, want 24542 (₹245.42)", got.TotalPaisa)
	}
}

func TestComputeBillPickupMatchesOwnerBill(t *testing.T) {
	got := ComputeBill(20000, ownerRates(), ModePickup, 1.2, 0)

	if got.FaazioMenuPaisa != 20600 {
		t.Errorf("faazio menu = %d, want 20600 (₹206)", got.FaazioMenuPaisa)
	}
	if got.ChargesPaisa != 618 {
		t.Errorf("charges = %d, want 618 (₹6.18 at 3%%)", got.ChargesPaisa)
	}
	if got.DeliveryFeePaisa != 0 || got.ExtraKmPaisa != 0 || got.RainSurgePaisa != 0 {
		t.Errorf("pickup must not charge delivery or surge: %+v", got)
	}
	if got.TotalPaisa != 21218 {
		t.Errorf("total = %d, want 21218 (₹212.18)", got.TotalPaisa)
	}
}

func TestComputeBillExtraKmIsAdditive(t *testing.T) {
	got := ComputeBill(20000, ownerRates(), ModeDelivery, 3.5, 0)
	if got.ExtraKmPaisa != 1275 {
		t.Errorf("extra km = %d, want 1275 (1.5 km × ₹8.50)", got.ExtraKmPaisa)
	}
	if got.DeliveryFeePaisa != 3775 {
		t.Errorf("delivery fee = %d, want 3775 (₹25 + ₹12.75)", got.DeliveryFeePaisa)
	}
	if got.TotalPaisa != 25817 {
		t.Errorf("total = %d, want 25817", got.TotalPaisa)
	}
}

func TestComputeBillAppliesDiscountsAfterCharges(t *testing.T) {
	rates := ownerRates()
	rates.FestivalDiscountPct = 10
	got := ComputeBill(20000, rates, ModeDelivery, 1, 500)

	if got.FestivalDiscountPaisa != 2060 {
		t.Errorf("festival discount = %d, want 2060 (10%% of ₹206)", got.FestivalDiscountPaisa)
	}
	if got.DiscountPaisa != 2560 {
		t.Errorf("total discount = %d, want 2560", got.DiscountPaisa)
	}
	if got.TotalPaisa != 20600+1442+2500-2560 {
		t.Errorf("total = %d, want %d", got.TotalPaisa, 20600+1442+2500-2560)
	}
}

func TestComputeBillDiscountCannotGoNegative(t *testing.T) {
	got := ComputeBill(10000, ownerRates(), ModePickup, 0, 500000)
	if got.TotalPaisa != 0 {
		t.Errorf("total = %d, want 0 (clamped)", got.TotalPaisa)
	}
}

func TestComputeBillUnknownModeFallsBackToDelivery(t *testing.T) {
	got := ComputeBill(20000, ownerRates(), "TELEPORT", 1, 0)
	if got.Mode != ModeDelivery {
		t.Errorf("mode = %q, want DELIVERY", got.Mode)
	}
}

func TestComputeBillRoundPaisa(t *testing.T) {
	// ₹33.33 menu at 3% = 99.99 paisa → 100; 7% of ₹34.33 = 240.31 → 240.
	got := ComputeBill(3333, ownerRates(), ModeDelivery, 0, 0)
	if got.MarkupPaisa != 100 {
		t.Errorf("markup = %d, want 100", got.MarkupPaisa)
	}
	if got.ChargesPaisa != 240 {
		t.Errorf("charges = %d, want 240", got.ChargesPaisa)
	}
}

func TestDeliveryCard(t *testing.T) {
	base, extra, total := DeliveryCard(ownerRates(), 4)
	if base != 2500 || extra != 1700 || total != 4200 {
		t.Errorf("DeliveryCard(4km) = %d/%d/%d, want 2500/1700/4200", base, extra, total)
	}
	if _, _, within := DeliveryCard(ownerRates(), 1.9); within != 2500 {
		t.Errorf("DeliveryCard(1.9km) = %d, want 2500", within)
	}
}
