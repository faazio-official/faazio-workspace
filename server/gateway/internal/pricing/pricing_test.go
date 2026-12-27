package pricing

import (
	"testing"
	"time"
)

func TestComputeDeliveryPriceMatchesPlanExample(t *testing.T) {
	// 5.2 km at 23:30 IST while raining: 35 + 2.2×7 = 50.40; +20 night +25 rain = 95.40.
	at := timeAtIST(t, 23, 30)
	b := ComputeDeliveryPrice(5.2, 3, 3500, 700, SurgeRates{NightPaisa: 2000, WeatherPaisa: 2500}, at)

	if b.ExtraKmPaisa != 1540 {
		t.Fatalf("extra = %d, want 1540", b.ExtraKmPaisa)
	}
	if b.NightSurgePaisa != 2000 || b.WeatherSurgePaisa != 2500 {
		t.Fatalf("night/weather = %d/%d, want 2000/2500", b.NightSurgePaisa, b.WeatherSurgePaisa)
	}
	if b.TotalPaisa != 9540 || b.FeePaisa != 9540 {
		t.Fatalf("total/fee = %d/%d, want 9540/9540", b.TotalPaisa, b.FeePaisa)
	}
	if len(b.SurgeReasons) != 2 || b.SurgeReasons[0] != "night" || b.SurgeReasons[1] != "weather" {
		t.Fatalf("reasons = %v", b.SurgeReasons)
	}
}

func TestComputeDeliveryPriceBaseAndFractionalKm(t *testing.T) {
	at := timeAtIST(t, 12, 0)
	cases := []struct {
		km   float64
		want int64
	}{
		{0, 3500},
		{2.9, 3500},
		{3, 3500},
		{3.1, 3570},
		{4, 4200},
		{5, 4900},
		{5.2, 5040},
		{7, 6300},
	}
	for _, c := range cases {
		if got := ComputeDeliveryPrice(c.km, 3, 3500, 700, SurgeRates{}, at).TotalPaisa; got != c.want {
			t.Errorf("5km-card fee(%v) = %d, want %d", c.km, got, c.want)
		}
	}
}

func TestNightWindow(t *testing.T) {
	cases := []struct {
		hour, min int
		want      bool
	}{
		{22, 59, false},
		{23, 0, true},
		{0, 30, true},
		{2, 59, true},
		{3, 0, false},
		{12, 0, false},
	}
	for _, c := range cases {
		if got := IsNightSurge(timeAtIST(t, c.hour, c.min)); got != c.want {
			t.Errorf("IsNightSurge(%02d:%02d) = %v, want %v", c.hour, c.min, got, c.want)
		}
	}
}

func TestComputeDeliveryPriceNeverNegative(t *testing.T) {
	b := ComputeDeliveryPrice(-4, 3, 3500, 700, SurgeRates{NightPaisa: -500}, timeAtIST(t, 12, 0))
	if b.TotalPaisa != 3500 {
		t.Fatalf("negative inputs must clamp to base: got %d", b.TotalPaisa)
	}
}

// timeAtIST builds an absolute time whose IST wall clock is hour:min on a fixed date.
func timeAtIST(t *testing.T, hour, min int) time.Time {
	t.Helper()
	return time.Date(2026, 1, 5, hour, min, 0, 0, time.FixedZone("IST", 5*3600+1800))
}

func TestInclusiveExclusiveTaxRounding(t *testing.T) {
	if got := InclusiveTax(10500, 500); got != 500 {
		t.Fatalf("5%% inclusive of 10500 = %d, want 500", got)
	}
	if got := ExclusiveTax(10000, 500); got != 500 {
		t.Fatalf("5%% exclusive of 10000 = %d, want 500", got)
	}
	// Half-paisa boundary: 18% of 3 paisa is 0.54 -> 1; 18% of 1 paisa is 0.18 -> 0.
	if got := ExclusiveTax(3, 1800); got != 1 {
		t.Fatalf("18%% exclusive of 3 paisa = %d, want 1", got)
	}
	if got := ExclusiveTax(1, 1800); got != 0 {
		t.Fatalf("18%% exclusive of 1 paisa = %d, want 0", got)
	}
}

func TestSimulateFoodSec95AndDeliveryGST(t *testing.T) {
	rules := []TaxRule{
		{ID: "food", Status: "PUBLISHED", Vertical: "FOOD", ChargeType: "RESTAURANT_FOOD", TaxRegime: "SEC_9_5_DEEMED_SUPPLIER", RateBps: 500, DisplayMode: "INCLUSIVE", CaConfirmed: true},
		{ID: "del", Status: "PUBLISHED", Vertical: "FOOD", ChargeType: "DELIVERY_FEE", TaxRegime: "SEC_9_5_DEEMED_SUPPLIER", RateBps: 1800, DisplayMode: "INCLUSIVE", CaConfirmed: true},
	}
	res := Simulate(SimulateInput{
		Vertical: "FOOD", ItemGrossPaisa: 100000, DeliveryFeePaisa: 20000,
		TaxRules: rules,
	})
	if res.StatutoryTaxes.GSTGoodsPaisa != InclusiveTax(100000, 500) {
		t.Fatalf("food GST = %d, want %d", res.StatutoryTaxes.GSTGoodsPaisa, InclusiveTax(100000, 500))
	}
	if res.StatutoryTaxes.GSTDeliveryPaisa != InclusiveTax(20000, 1800) {
		t.Fatalf("delivery GST = %d, want %d", res.StatutoryTaxes.GSTDeliveryPaisa, InclusiveTax(20000, 1800))
	}
	if res.StatutoryTaxes.TCSPaisa != 0 {
		t.Fatalf("Sec 9(5) must not add marketplace TCS, got %d", res.StatutoryTaxes.TCSPaisa)
	}
}

func TestSimulateMarketplaceTCSAndTDSNoPAN(t *testing.T) {
	rules := []TaxRule{
		{ID: "tcs", Status: "PUBLISHED", Vertical: "ALL", ChargeType: "GOODS", TaxRegime: "MARKETPLACE_TCS", RateBps: 50, DisplayMode: "EXCLUSIVE", CaConfirmed: true},
		{ID: "tds", Status: "PUBLISHED", Vertical: "ALL", ChargeType: "COMMISSION", TaxRegime: "MARKETPLACE_TCS", RateBps: 10, NoPanRateBps: 500, DisplayMode: "INCLUSIVE", CaConfirmed: true},
	}
	base := SimulateInput{
		Vertical: "MART", ItemGrossPaisa: 100000, DeliveryFeePaisa: 0,
		TaxRules: rules, Contract: &ContractInput{CommissionBps: 1500},
	}
	res := Simulate(base)
	if res.StatutoryTaxes.TCSPaisa != 500 {
		t.Fatalf("marketplace TCS = %d, want 500", res.StatutoryTaxes.TCSPaisa)
	}
	if res.StatutoryTaxes.TDSPaisa != 100 {
		t.Fatalf("TDS (PAN) = %d, want 100", res.StatutoryTaxes.TDSPaisa)
	}
	noPAN := base
	noPAN.NoPAN = true
	resNoPAN := Simulate(noPAN)
	if resNoPAN.StatutoryTaxes.TDSPaisa != 5000 {
		t.Fatalf("TDS (no PAN) = %d, want 5000", resNoPAN.StatutoryTaxes.TDSPaisa)
	}
	found := false
	for _, w := range resNoPAN.Warnings {
		if w == "NO_PAN_TDS_5PCT" {
			found = true
		}
	}
	if !found {
		t.Fatalf("no-PAN warning missing: %v", resNoPAN.Warnings)
	}
}

func TestSimulateFundingSplitChangesSellerBase(t *testing.T) {
	common := SimulateInput{
		Vertical: "MART", ItemGrossPaisa: 100000,
		Contract: &ContractInput{CommissionBps: 1000},
	}
	sellerFunded := common
	sellerFunded.Offer = &OfferInput{CouponID: "s", ValuePercent: 10, MaxDiscountPaisa: 20000,
		SellerShareBps: 10000, PlatformShareBps: 0, Active: true, ApprovalStatus: "ACTIVE"}
	platformFunded := common
	platformFunded.Offer = &OfferInput{CouponID: "p", ValuePercent: 10, MaxDiscountPaisa: 20000,
		SellerShareBps: 0, PlatformShareBps: 10000, Active: true, ApprovalStatus: "ACTIVE"}
	s := Simulate(sellerFunded)
	p := Simulate(platformFunded)
	if s.CommercialDeductions.CommissionPaisa != 9000 {
		t.Fatalf("seller-funded commission = %d, want 9000", s.CommercialDeductions.CommissionPaisa)
	}
	if p.CommercialDeductions.CommissionPaisa != 10000 {
		t.Fatalf("platform-funded commission = %d, want 10000", p.CommercialDeductions.CommissionPaisa)
	}
	if s.NetSettlement.SellerPayoutPaisa == p.NetSettlement.SellerPayoutPaisa {
		t.Fatalf("seller-funded and platform-funded payouts must differ")
	}
}

func TestSimulateWeatherPrecedenceAndSafetyPause(t *testing.T) {
	expires := time.Now().Add(2 * time.Hour).UTC().Format(time.RFC3339)
	res := Simulate(SimulateInput{
		Vertical: "FOOD", ItemGrossPaisa: 50000,
		Weather: &WeatherInput{ID: "w1", Mode: "MANUAL_OVERRIDE", RainFeePaisa: 2000,
			RiderShareBps: 5000, ExpiresAt: expires},
		Festival: &FestivalInput{ID: "f1", Active: true, SurgePaisa: 9999},
	})
	if res.BuyerBill.WeatherSurgePaisa != 2000 {
		t.Fatalf("manual weather fee = %d, want 2000 (over legacy surge)", res.BuyerBill.WeatherSurgePaisa)
	}
	if res.NetSettlement.RiderWeatherBonusPaisa != 1000 {
		t.Fatalf("rider bonus = %d, want 1000", res.NetSettlement.RiderWeatherBonusPaisa)
	}
	paused := Simulate(SimulateInput{
		Vertical: "FOOD", ItemGrossPaisa: 50000,
		Weather: &WeatherInput{Mode: "SAFETY_PAUSE", ExpiresAt: expires},
	})
	if !paused.Blocked {
		t.Fatal("SAFETY_PAUSE must block checkout")
	}
}

func TestLegacyNoOverridePathMatchesComputeBillTotal(t *testing.T) {
	rates := BillRates{
		BaseDistanceKm: 3, BaseFeePaisa: 2500, PerExtraKmPaisa: 800,
		RainSurgePaisa: 1500,
	}
	legacy := ComputeBill(120000, rates, ModeDelivery, 5, 0)
	res := Simulate(SimulateInput{
		Vertical: "FOOD",
		ItemGrossPaisa: legacy.FaazioMenuPaisa,
		DeliveryFeePaisa: legacy.DeliveryFeePaisa,
		LegacyRainSurgePaisa: rates.RainSurgePaisa,
	})
	if res.BuyerBill.TotalPaisa != legacy.TotalPaisa {
		t.Fatalf("legacy no-override total = %d, ComputeBill = %d", res.BuyerBill.TotalPaisa, legacy.TotalPaisa)
	}
	if res.BuyerBill.WeatherSurgePaisa != rates.RainSurgePaisa {
		t.Fatalf("legacy rain surge = %d, want %d", res.BuyerBill.WeatherSurgePaisa, rates.RainSurgePaisa)
	}
}
