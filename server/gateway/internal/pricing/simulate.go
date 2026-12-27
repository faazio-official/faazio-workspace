package pricing

import (
	"fmt"
	"math"
	"strings"
	"time"
)

const bpsDenominator int64 = 10000

// TaxRule is one immutable tax-rule snapshot consumed by the simulator.
type TaxRule struct {
	ID            string `json:"id"`
	Status        string `json:"status"`
	Vertical      string `json:"vertical"`
	ChargeType    string `json:"chargeType"`
	TaxRegime     string `json:"taxRegime"`
	RateBps       int    `json:"rateBps"`
	NoPanRateBps  int    `json:"noPanRateBps"`
	DisplayMode   string `json:"displayMode"`
	LegalRef      string `json:"legalRef"`
	CaConfirmed   bool   `json:"caConfirmed"`
	EffectiveFrom string `json:"effectiveFrom,omitempty"`
	EffectiveTo   string `json:"effectiveTo,omitempty"`
}

// WeatherInput is the resolved weather override at pricing time.
type WeatherInput struct {
	ID             string `json:"id,omitempty"`
	Mode           string `json:"mode,omitempty"`
	RainFeePaisa   int64  `json:"rainFeePaisa,omitempty"`
	RiderShareBps  int    `json:"riderShareBps,omitempty"`
	EtaPadMinutes  int    `json:"etaPadMinutes,omitempty"`
	ExpiresAt      string `json:"expiresAt,omitempty"`
	Reason         string `json:"reason,omitempty"`
	Source         string `json:"source,omitempty"`
	Stale          bool   `json:"stale,omitempty"`
	StationCovered *bool  `json:"stationCovered,omitempty"`
}

// FestivalInput is the active calendar envelope, when any.
type FestivalInput struct {
	ID                       string `json:"id,omitempty"`
	Name                     string `json:"name,omitempty"`
	Active                   bool   `json:"active,omitempty"`
	SurgePaisa               int64  `json:"surgePaisa,omitempty"`
	PlatformFeeOverridePaisa *int64 `json:"platformFeeOverridePaisa,omitempty"`
	AutoRevertAt             string `json:"autoRevertAt,omitempty"`
}

// ContractInput is the seller's effective commercial terms.
type ContractInput struct {
	AssignmentID           string `json:"assignmentId,omitempty"`
	TierID                 string `json:"tierId,omitempty"`
	CommissionBps          int    `json:"commissionBps"`
	ZeroCommBelowPaisa     int64  `json:"zeroCommBelowPaisa"`
	ClosingFeeFixedPaisa   int64  `json:"closingFeeFixedPaisa"`
	PGFeeBps               int    `json:"pgFeeBps"`
	ExclusivityDiscountBps int    `json:"exclusivityDiscountBps"`
	ExpiresAt              string `json:"expiresAt,omitempty"`
}

// OfferInput is one coupon/store offer candidate.
type OfferInput struct {
	CouponID         string `json:"couponId"`
	Title            string `json:"title,omitempty"`
	ValuePercent     int    `json:"valuePercent"`
	MaxDiscountPaisa int64  `json:"maxDiscountPaisa"`
	MinOrderPaisa    int64  `json:"minOrderPaisa"`
	SellerShareBps   int    `json:"sellerShareBps"`
	PlatformShareBps int    `json:"platformShareBps"`
	StackingPolicy   string `json:"stackingPolicy"`
	BudgetCapPaisa   int64  `json:"budgetCapPaisa"`
	SpentPaisa       int64  `json:"spentPaisa"`
	Active           bool   `json:"active"`
	ApprovalStatus   string `json:"approvalStatus"`
	MRPBaseline      int64  `json:"mrpBaselinePaisa"`
	SellingPrice     int64  `json:"sellingPricePaisa"`
	FestivalID       string `json:"festivalId,omitempty"`
}

// SimulateInput is one complete pricing evaluation. All amounts are integer paise.
type SimulateInput struct {
	Vertical                   string         `json:"vertical"`
	SellerID                   string         `json:"sellerId,omitempty"`
	FulfilmentMode             string         `json:"fulfilmentMode,omitempty"`
	ItemGrossPaisa             int64          `json:"itemGrossPaisa"`
	DeliveryFeePaisa           int64          `json:"deliveryFeePaisa"`
	PlatformFeePaisa           int64          `json:"platformFeePaisa"`
	DistanceKm                 float64        `json:"distanceKm,omitempty"`
	NoPAN                      bool           `json:"noPan,omitempty"`
	Offer                      *OfferInput    `json:"offer,omitempty"`
	Offers                     []OfferInput   `json:"offers,omitempty"`
	MaxCombinedDiscountPct     float64        `json:"maxCombinedDiscountPct,omitempty"`
	Weather                    *WeatherInput  `json:"weather,omitempty"`
	Festival                   *FestivalInput `json:"festival,omitempty"`
	Contract                   *ContractInput `json:"contract,omitempty"`
	TaxRules                   []TaxRule      `json:"taxRules,omitempty"`
	LegacyRainSurgePaisa       int64          `json:"legacyRainSurgePaisa,omitempty"`
	LegacyGoodsGSTBps          int            `json:"legacyGoodsGstBps,omitempty"`
	LegacyDeliveryGSTBps       int            `json:"legacyDeliveryGstBps,omitempty"`
	LegacyPlatformGSTBps       int            `json:"legacyPlatformGstBps,omitempty"`
	LegacyTCSBps               int            `json:"legacyTcsBps,omitempty"`
	LegacyTDSBps               int            `json:"legacyTdsBps,omitempty"`
	LegacyNoPanTDSBps          int            `json:"legacyNoPanTdsBps,omitempty"`
	LegacyDefaultCommissionBps int            `json:"legacyDefaultCommissionBps,omitempty"`
	LegacyMenuMarkupPct        float64        `json:"legacyMenuMarkupPct,omitempty"`
	LegacyChargePct            float64        `json:"legacyChargePct,omitempty"`
	LegacyFestivalDiscountPct  float64        `json:"legacyFestivalDiscountPct,omitempty"`
	LegacyBaseDistanceKm       float64        `json:"legacyBaseDistanceKm,omitempty"`
	LegacyBaseFeePaisa         int64          `json:"legacyBaseFeePaisa,omitempty"`
	LegacyPerExtraKmPaisa      int64          `json:"legacyPerExtraKmPaisa,omitempty"`
	Now                        time.Time      `json:"-"`
}

// EvalResult is the four-chunk server evaluation.
type EvalResult struct {
	BuyerBill            BuyerBill            `json:"buyerBill"`
	StatutoryTaxes       StatutoryTaxes       `json:"statutoryTaxes"`
	CommercialDeductions CommercialDeductions `json:"commercialDeductions"`
	NetSettlement        NetSettlement        `json:"netSettlement"`
	AppliedRuleRefs      []string             `json:"appliedRuleRefs"`
	Warnings             []string             `json:"warnings"`
	Blocked              bool                 `json:"blocked,omitempty"`
	BlockReason          string               `json:"blockReason,omitempty"`
}

// BuyerBill is chunk 1, exactly what the customer sees.
type BuyerBill struct {
	ItemGrossPaisa        int64  `json:"itemGrossPaisa"`
	DiscountPaisa         int64  `json:"discountPaisa"`
	DiscountSellerPaisa   int64  `json:"discountSellerPaisa"`
	DiscountPlatformPaisa int64  `json:"discountPlatformPaisa"`
	DeliveryFeePaisa      int64  `json:"deliveryFeePaisa"`
	PlatformFeePaisa      int64  `json:"platformFeePaisa"`
	WeatherSurgePaisa     int64  `json:"weatherSurgePaisa"`
	FestivalSurgePaisa    int64  `json:"festivalSurgePaisa"`
	TaxPaisa              int64  `json:"taxPaisa"`
	TCSPaisa              int64  `json:"tcsPaisa"`
	TotalPaisa            int64  `json:"totalPaisa"`
	DisplayMode           string `json:"displayMode"`
}

// StatutoryTaxes is chunk 2.
type StatutoryTaxes struct {
	GSTGoodsPaisa       int64 `json:"gstGoodsPaisa"`
	GSTDeliveryPaisa    int64 `json:"gstDeliveryPaisa"`
	GSTPlatformFeePaisa int64 `json:"gstPlatformFeePaisa"`
	TCSPaisa            int64 `json:"tcsPaisa"`
	TDSPaisa            int64 `json:"tdsPaisa"`
	TotalPaisa          int64 `json:"totalPaisa"`
}

// CommercialDeductions is chunk 3.
type CommercialDeductions struct {
	CommissionPaisa       int64 `json:"commissionPaisa"`
	ClosingFeePaisa       int64 `json:"closingFeePaisa"`
	PGFeePaisa            int64 `json:"pgFeePaisa"`
	SellerDiscountPaisa   int64 `json:"sellerDiscountPaisa"`
	PlatformDiscountPaisa int64 `json:"platformDiscountPaisa"`
	TotalPaisa            int64 `json:"totalPaisa"`
}

// NetSettlement is chunk 4.
type NetSettlement struct {
	SellerPayoutPaisa      int64 `json:"sellerPayoutPaisa"`
	PlatformNetPaisa       int64 `json:"platformNetPaisa"`
	RiderWeatherBonusPaisa int64 `json:"riderWeatherBonusPaisa"`
	NetPaisa               int64 `json:"netPaisa"`
}

// SimulateDiff is baseline vs candidate with explicit rupee-paisa deltas.
type SimulateDiff struct {
	Baseline  EvalResult       `json:"baseline"`
	Candidate EvalResult       `json:"candidate"`
	Delta     map[string]int64 `json:"delta"`
}

// ExclusiveTax returns rounded GST in paise for a tax-exclusive base.
func ExclusiveTax(basePaisa int64, bps int) int64 {
	if basePaisa <= 0 || bps <= 0 {
		return 0
	}
	return (basePaisa*int64(bps) + bpsDenominator/2) / bpsDenominator
}

// InclusiveTax returns the rounded tax embedded in a tax-inclusive gross amount.
func InclusiveTax(grossPaisa int64, bps int) int64 {
	if grossPaisa <= 0 || bps <= 0 {
		return 0
	}
	denom := bpsDenominator + int64(bps)
	net := (grossPaisa*bpsDenominator + denom/2) / denom
	return grossPaisa - net
}

func splitRound(amount int64, shareBps int) int64 {
	if amount <= 0 {
		return 0
	}
	if shareBps <= 0 {
		return 0
	}
	if shareBps >= 10000 {
		return amount
	}
	return (amount*int64(shareBps) + bpsDenominator/2) / bpsDenominator
}

func pctOf(amount int64, pct float64) int64 {
	if amount <= 0 || pct <= 0 {
		return 0
	}
	return int64(math.Round(float64(amount) * pct / 100))
}

func parseTime(raw string) (time.Time, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return time.Time{}, false
	}
	t, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return time.Time{}, false
	}
	return t, true
}

func activeNow(now time.Time, expiresAt string) bool {
	if strings.TrimSpace(expiresAt) == "" {
		return true
	}
	t, ok := parseTime(expiresAt)
	return !ok || now.Before(t)
}

func normalizeVertical(v string) string {
	return strings.ToUpper(strings.TrimSpace(v))
}

func findRule(rules []TaxRule, vertical, charge string) (TaxRule, bool) {
	for _, r := range rules {
		if strings.ToUpper(r.Status) != "PUBLISHED" {
			continue
		}
		rv := strings.ToUpper(r.Vertical)
		if strings.ToUpper(r.ChargeType) != charge {
			continue
		}
		if rv == vertical || rv == "ALL" {
			return r, true
		}
	}
	return TaxRule{}, false
}

func draftWarnings(rules []TaxRule) []string {
	for _, r := range rules {
		if strings.ToUpper(r.Status) == "DRAFT" && !r.CaConfirmed {
			return []string{"CA_UNCONFIRMED_DRAFT"}
		}
	}
	return nil
}

// Simulate runs the single deterministic pricing pipeline:
// catalog base → offers → delivery/platform/weather precedence → contract → tax snapshot.
func Simulate(in SimulateInput) EvalResult {
	now := in.Now
	if now.IsZero() {
		now = time.Now()
	}
	res := EvalResult{AppliedRuleRefs: []string{}, Warnings: []string{}}
	warn := map[string]bool{}
	addWarning := func(w string) {
		if w != "" && !warn[w] {
			warn[w] = true
			res.Warnings = append(res.Warnings, w)
		}
	}
	for _, w := range draftWarnings(in.TaxRules) {
		addWarning(w)
	}
	vertical := normalizeVertical(in.Vertical)
	if vertical == "" {
		vertical = "FOOD"
	}

	// 1. Catalog base.
	gross := in.ItemGrossPaisa
	if gross < 0 {
		gross = 0
	}
	if in.LegacyMenuMarkupPct > 0 {
		gross += pctOf(gross, in.LegacyMenuMarkupPct)
	}
	if in.NoPAN {
		addWarning("NO_PAN_TDS_5PCT")
	}

	// 2. Offers and coupons.
	offers := []OfferInput{}
	if in.Offer != nil {
		offers = append(offers, *in.Offer)
	}
	offers = append(offers, in.Offers...)
	var chosen []OfferInput
	var bestOffer int64 = -1
	for i, o := range offers {
		if !o.Active || (o.ApprovalStatus != "" && strings.ToUpper(o.ApprovalStatus) != "ACTIVE") {
			continue
		}
		if o.MinOrderPaisa > 0 && gross < o.MinOrderPaisa {
			continue
		}
		if o.BudgetCapPaisa > 0 && o.SpentPaisa >= o.BudgetCapPaisa {
			continue
		}
		d := gross * int64(o.ValuePercent) / 100
		if o.MaxDiscountPaisa > 0 && d > o.MaxDiscountPaisa {
			d = o.MaxDiscountPaisa
		}
		if o.BudgetCapPaisa > 0 {
			remain := o.BudgetCapPaisa - o.SpentPaisa
			if d > remain {
				d = remain
			}
		}
		if d > bestOffer {
			bestOffer = d
		}
		if i >= 0 {
			_ = i
		}
	}
	if len(offers) > 0 && bestOffer >= 0 {
		// Pick the best eligible offer; stack only non-exclusive compatible offers.
		var selected OfferInput
		var selectedDiscount int64
		for _, o := range offers {
			if !o.Active || (o.ApprovalStatus != "" && strings.ToUpper(o.ApprovalStatus) != "ACTIVE") {
				continue
			}
			if o.MinOrderPaisa > 0 && gross < o.MinOrderPaisa {
				continue
			}
			if o.BudgetCapPaisa > 0 && o.SpentPaisa >= o.BudgetCapPaisa {
				continue
			}
			d := gross * int64(o.ValuePercent) / 100
			if o.MaxDiscountPaisa > 0 && d > o.MaxDiscountPaisa {
				d = o.MaxDiscountPaisa
			}
			if o.BudgetCapPaisa > 0 && d > o.BudgetCapPaisa-o.SpentPaisa {
				d = o.BudgetCapPaisa - o.SpentPaisa
			}
			if d > selectedDiscount {
				selectedDiscount = d
				selected = o
			}
		}
		if selectedDiscount > 0 {
			chosen = append(chosen, selected)
			policy := strings.ToUpper(selected.StackingPolicy)
			if policy == "STACK_WITH_FREE_DELIVERY" || policy == "STACK_WITH_PLATFORM_COUPON" {
				for _, o := range offers {
					if o.CouponID == selected.CouponID || !o.Active {
						continue
					}
					if strings.ToUpper(o.StackingPolicy) == "EXCLUSIVE" {
						continue
					}
					d := gross * int64(o.ValuePercent) / 100
					if o.MaxDiscountPaisa > 0 && d > o.MaxDiscountPaisa {
						d = o.MaxDiscountPaisa
					}
					if o.BudgetCapPaisa > 0 && d > o.BudgetCapPaisa-o.SpentPaisa {
						d = o.BudgetCapPaisa - o.SpentPaisa
					}
					if d > 0 {
						chosen = append(chosen, o)
					}
				}
			}
		}
	}
	var discountTotal, discountSeller, discountPlatform int64
	if in.LegacyFestivalDiscountPct > 0 {
		fd := pctOf(gross, in.LegacyFestivalDiscountPct)
		discountTotal += fd
		discountPlatform += fd
	}
	for _, o := range chosen {
		if o.CouponID != "" {
			res.AppliedRuleRefs = append(res.AppliedRuleRefs, "offer:"+o.CouponID)
		}
		if o.MRPBaseline > 0 && o.SellingPrice > 0 && o.SellingPrice >= o.MRPBaseline {
			addWarning("MRP_SPIKE_FLAG")
		}
		d := gross * int64(o.ValuePercent) / 100
		if o.MaxDiscountPaisa > 0 && d > o.MaxDiscountPaisa {
			d = o.MaxDiscountPaisa
		}
		if o.BudgetCapPaisa > 0 && d > o.BudgetCapPaisa-o.SpentPaisa {
			d = o.BudgetCapPaisa - o.SpentPaisa
		}
		if d < 0 {
			d = 0
		}
		discountTotal += d
		sellerShare := splitRound(d, o.SellerShareBps)
		discountSeller += sellerShare
		discountPlatform += d - sellerShare
	}
	if in.MaxCombinedDiscountPct > 0 {
		cap := pctOf(gross, in.MaxCombinedDiscountPct)
		if discountTotal > cap {
			// Scale both shares down deterministically, keeping the split exact.
			sellerBps := 0
			if discountTotal > 0 {
				sellerBps = int(discountSeller * 10000 / discountTotal)
			}
			discountSeller = splitRound(cap, sellerBps)
			discountTotal = cap
			discountPlatform = discountTotal - discountSeller
		}
	}
	if discountTotal > gross {
		discountTotal = gross
		discountSeller = gross
		discountPlatform = 0
	}

	// 3. Delivery, platform fee, festival, and weather precedence.
	deliveryFee := in.DeliveryFeePaisa
	platformFee := in.PlatformFeePaisa
	if platformFee == 0 && in.LegacyChargePct > 0 {
		platformFee = pctOf(gross, in.LegacyChargePct)
	}
	festivalSurge := int64(0)
	if in.Festival != nil && in.Festival.Active && activeNow(now, in.Festival.AutoRevertAt) {
		res.AppliedRuleRefs = append(res.AppliedRuleRefs, "festival:"+in.Festival.ID)
		if in.Festival.PlatformFeeOverridePaisa != nil {
			platformFee = *in.Festival.PlatformFeeOverridePaisa
		}
		festivalSurge = in.Festival.SurgePaisa
	}

	weatherSurge := int64(0)
	weatherSource := "OFF"
	riderBonus := int64(0)
	if in.Weather != nil {
		w := in.Weather
		mode := strings.ToUpper(strings.TrimSpace(w.Mode))
		weatherSource = mode
		if w.Source != "" {
			weatherSource = w.Source
		}
		if mode == "SAFETY_PAUSE" && activeNow(now, w.ExpiresAt) {
			res.Blocked = true
			res.BlockReason = fmt.Sprintf("%s is paused for weather safety", vertical)
		}
		if mode == "MANUAL_OVERRIDE" && activeNow(now, w.ExpiresAt) {
			weatherSurge = w.RainFeePaisa
			riderBonus = splitRound(weatherSurge, w.RiderShareBps)
			if w.ID != "" {
				res.AppliedRuleRefs = append(res.AppliedRuleRefs, "weather:"+w.ID)
			}
		} else if mode == "AUTO_RULE" {
			if w.Stale {
				addWarning("STALE_WEATHER")
			} else {
				weatherSurge = w.RainFeePaisa
				riderBonus = splitRound(weatherSurge, w.RiderShareBps)
			}
		}
		if w.StationCovered != nil && !*w.StationCovered {
			addWarning("NO_STATION_COVERAGE")
		}
	}
	if weatherSurge == 0 && festivalSurge > 0 && weatherSource != "MANUAL_OVERRIDE" && weatherSource != "AUTO_RULE" {
		weatherSurge = festivalSurge
	}
	if weatherSurge == 0 && weatherSource == "OFF" && in.LegacyRainSurgePaisa > 0 {
		weatherSurge = in.LegacyRainSurgePaisa
	}

	// 4. Commercial contract terms, computed on net value after seller-funded discount.
	contract := ContractInput{}
	if in.Contract != nil {
		if !activeNow(now, in.Contract.ExpiresAt) {
			// Expired intro assignment auto-reverts to the base tier fields supplied by the caller.
		} else {
			contract = *in.Contract
			if contract.AssignmentID != "" {
				res.AppliedRuleRefs = append(res.AppliedRuleRefs, "contract:"+contract.AssignmentID)
			}
		}
	}
	if contract.CommissionBps == 0 && in.LegacyDefaultCommissionBps > 0 && in.Contract == nil {
		contract.CommissionBps = in.LegacyDefaultCommissionBps
	}
	sellerBase := gross - discountSeller
	if sellerBase < 0 {
		sellerBase = 0
	}
	commission := int64(0)
	if sellerBase >= contract.ZeroCommBelowPaisa {
		commission = splitRound(sellerBase, contract.CommissionBps)
	}
	if contract.ExclusivityDiscountBps > 0 {
		commission = commission - splitRound(commission, contract.ExclusivityDiscountBps)
	}
	closingFee := contract.ClosingFeeFixedPaisa
	pgFee := splitRound(gross-discountTotal+deliveryFee+platformFee+weatherSurge, contract.PGFeeBps)

	// 5. Tax snapshot with PUBLISHED-rule fallback to legacy platform settings.
	displayMode := "INCLUSIVE"
	goodsRule := func() (int, string, bool, string) {
		if r, ok := findRule(in.TaxRules, vertical, "RESTAURANT_FOOD"); ok && vertical == "FOOD" {
			return r.RateBps, r.DisplayMode, r.CaConfirmed, r.ID
		}
		if r, ok := findRule(in.TaxRules, vertical, "GOODS"); ok &&
			strings.ToUpper(r.TaxRegime) != "MARKETPLACE_TCS" {
			return r.RateBps, r.DisplayMode, r.CaConfirmed, r.ID
		}
		return in.LegacyGoodsGSTBps, "INCLUSIVE", false, ""
	}
	goodsBps, goodsDisplay, _, goodsID := goodsRule()
	if goodsID != "" {
		res.AppliedRuleRefs = append(res.AppliedRuleRefs, "tax:"+goodsID)
		displayMode = strings.ToUpper(goodsDisplay)
	}
	deliveryBps := in.LegacyDeliveryGSTBps
	deliveryDisplay := "INCLUSIVE"
	if r, ok := findRule(in.TaxRules, vertical, "DELIVERY_FEE"); ok {
		deliveryBps = r.RateBps
		deliveryDisplay = strings.ToUpper(r.DisplayMode)
		res.AppliedRuleRefs = append(res.AppliedRuleRefs, "tax:"+r.ID)
	}
	platformBps := in.LegacyPlatformGSTBps
	platformDisplay := "EXCLUSIVE"
	if r, ok := findRule(in.TaxRules, vertical, "PLATFORM_FEE"); ok {
		platformBps = r.RateBps
		platformDisplay = strings.ToUpper(r.DisplayMode)
		res.AppliedRuleRefs = append(res.AppliedRuleRefs, "tax:"+r.ID)
	}
	goodsNetBase := gross - discountTotal
	if goodsNetBase < 0 {
		goodsNetBase = 0
	}
	gstGoods := int64(0)
	if goodsBps > 0 {
		if goodsDisplay == "EXCLUSIVE" {
			gstGoods = ExclusiveTax(goodsNetBase, goodsBps)
		} else {
			gstGoods = InclusiveTax(goodsNetBase, goodsBps)
		}
	}
	gstDelivery := int64(0)
	if deliveryBps > 0 {
		if deliveryDisplay == "EXCLUSIVE" {
			gstDelivery = ExclusiveTax(deliveryFee, deliveryBps)
		} else {
			gstDelivery = InclusiveTax(deliveryFee, deliveryBps)
		}
	}
	gstPlatform := int64(0)
	if platformBps > 0 {
		if platformDisplay == "EXCLUSIVE" {
			gstPlatform = ExclusiveTax(platformFee, platformBps)
		} else {
			gstPlatform = InclusiveTax(platformFee, platformBps)
		}
	}
	tcsBps := in.LegacyTCSBps
	if r, ok := findRule(in.TaxRules, vertical, "GOODS"); ok && strings.ToUpper(r.TaxRegime) == "MARKETPLACE_TCS" {
		tcsBps = r.RateBps
		res.AppliedRuleRefs = append(res.AppliedRuleRefs, "tax:"+r.ID)
	}
	tcs := int64(0)
	if tcsBps > 0 {
		tcs = splitRound(goodsNetBase, tcsBps)
	}
	tdsBps := in.LegacyTDSBps
	if r, ok := findRule(in.TaxRules, vertical, "COMMISSION"); ok {
		tdsBps = r.RateBps
		if in.NoPAN && r.NoPanRateBps > 0 {
			tdsBps = r.NoPanRateBps
		}
		res.AppliedRuleRefs = append(res.AppliedRuleRefs, "tax:"+r.ID)
	} else if in.NoPAN && in.LegacyNoPanTDSBps > 0 {
		tdsBps = in.LegacyNoPanTDSBps
	}
	tds := splitRound(sellerBase, tdsBps)

	// Buyer-facing total. Exclusive taxes are added on top; inclusive taxes are already inside.
	buyerTotal := goodsNetBase + deliveryFee + platformFee + weatherSurge + tcs
	if goodsDisplay == "EXCLUSIVE" {
		buyerTotal += gstGoods
	}
	if deliveryDisplay == "EXCLUSIVE" {
		buyerTotal += gstDelivery
	}
	if platformDisplay == "EXCLUSIVE" {
		buyerTotal += gstPlatform
	}
	if buyerTotal < 0 {
		buyerTotal = 0
	}

	res.BuyerBill = BuyerBill{
		ItemGrossPaisa: gross, DiscountPaisa: discountTotal,
		DiscountSellerPaisa: discountSeller, DiscountPlatformPaisa: discountPlatform,
		DeliveryFeePaisa: deliveryFee, PlatformFeePaisa: platformFee,
		WeatherSurgePaisa: weatherSurge, FestivalSurgePaisa: festivalSurge,
		TaxPaisa: gstGoods + gstDelivery + gstPlatform, TCSPaisa: tcs,
		TotalPaisa: buyerTotal, DisplayMode: displayMode,
	}
	res.StatutoryTaxes = StatutoryTaxes{
		GSTGoodsPaisa: gstGoods, GSTDeliveryPaisa: gstDelivery,
		GSTPlatformFeePaisa: gstPlatform, TCSPaisa: tcs, TDSPaisa: tds,
		TotalPaisa: gstGoods + gstDelivery + gstPlatform + tcs + tds,
	}
	res.CommercialDeductions = CommercialDeductions{
		CommissionPaisa: commission, ClosingFeePaisa: closingFee, PGFeePaisa: pgFee,
		SellerDiscountPaisa: discountSeller, PlatformDiscountPaisa: discountPlatform,
		TotalPaisa: commission + closingFee + pgFee,
	}
	sellerPayout := sellerBase - commission - closingFee - tds
	if sellerPayout < 0 {
		sellerPayout = 0
	}
	platformNet := buyerTotal - gstGoods - gstDelivery - gstPlatform - tcs - sellerPayout - riderBonus
	res.NetSettlement = NetSettlement{
		SellerPayoutPaisa: sellerPayout, PlatformNetPaisa: platformNet,
		RiderWeatherBonusPaisa: riderBonus, NetPaisa: sellerPayout + platformNet + riderBonus,
	}
	return res
}

// SimulateWithDiff evaluates baseline and candidate inputs and returns explicit deltas.
func SimulateWithDiff(base, candidate SimulateInput) SimulateDiff {
	b := Simulate(base)
	c := Simulate(candidate)
	return SimulateDiff{
		Baseline: b, Candidate: c,
		Delta: map[string]int64{
			"buyerTotalPaisa":    c.BuyerBill.TotalPaisa - b.BuyerBill.TotalPaisa,
			"discountPaisa":      c.BuyerBill.DiscountPaisa - b.BuyerBill.DiscountPaisa,
			"deliveryFeePaisa":   c.BuyerBill.DeliveryFeePaisa - b.BuyerBill.DeliveryFeePaisa,
			"platformFeePaisa":   c.BuyerBill.PlatformFeePaisa - b.BuyerBill.PlatformFeePaisa,
			"weatherSurgePaisa":  c.BuyerBill.WeatherSurgePaisa - b.BuyerBill.WeatherSurgePaisa,
			"statutoryTaxPaisa":  c.StatutoryTaxes.TotalPaisa - b.StatutoryTaxes.TotalPaisa,
			"gstGoodsPaisa":      c.StatutoryTaxes.GSTGoodsPaisa - b.StatutoryTaxes.GSTGoodsPaisa,
			"gstDeliveryPaisa":   c.StatutoryTaxes.GSTDeliveryPaisa - b.StatutoryTaxes.GSTDeliveryPaisa,
			"tcsPaisa":           c.StatutoryTaxes.TCSPaisa - b.StatutoryTaxes.TCSPaisa,
			"tdsPaisa":           c.StatutoryTaxes.TDSPaisa - b.StatutoryTaxes.TDSPaisa,
			"commissionPaisa":    c.CommercialDeductions.CommissionPaisa - b.CommercialDeductions.CommissionPaisa,
			"sellerPayoutPaisa":  c.NetSettlement.SellerPayoutPaisa - b.NetSettlement.SellerPayoutPaisa,
			"platformNetPaisa":   c.NetSettlement.PlatformNetPaisa - b.NetSettlement.PlatformNetPaisa,
			"netSettlementPaisa": c.NetSettlement.NetPaisa - b.NetSettlement.NetPaisa,
		},
	}
}
