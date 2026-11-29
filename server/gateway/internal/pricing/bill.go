package pricing

import "math"

// Fulfilment modes a customer bill can be computed for.
const (
	ModeDelivery = "DELIVERY"
	ModePickup   = "PICKUP"
)

// BillRates is the superadmin-editable customer bill card (tax.order_pricing_settings) plus the
// distance card (tax.delivery_fee_settings). Percentages are whole percent; every amount is paisa.
type BillRates struct {
	MenuMarkupPct       float64
	DeliveryChargePct   float64
	PickupChargePct     float64
	RainSurgePaisa      int64
	FestivalDiscountPct float64
	BaseDistanceKm      float64
	BaseFeePaisa        int64
	PerExtraKmPaisa     int64
}

// Bill is the customer-facing order bill: the restaurant's menu price, the Faazio menu price after
// markup, the mode's "GST & other charges", the delivery card and the discounts. The superadmin
// preview and the customer checkout render these same numbers.
type Bill struct {
	Mode                  string  `json:"mode"`
	RestaurantMenuPaisa   int64   `json:"restaurantMenuPaisa"`
	MarkupPct             float64 `json:"markupPct"`
	MarkupPaisa           int64   `json:"markupPaisa"`
	FaazioMenuPaisa       int64   `json:"faazioMenuPaisa"`
	ChargesPct            float64 `json:"chargesPct"`
	ChargesPaisa          int64   `json:"chargesPaisa"`
	DistanceKm            float64 `json:"distanceKm"`
	BaseDistanceKm        float64 `json:"baseDistanceKm"`
	BaseFeePaisa          int64   `json:"baseFeePaisa"`
	PerExtraKmPaisa       int64   `json:"perExtraKmPaisa"`
	ExtraKmPaisa          int64   `json:"extraKmPaisa"`
	DeliveryFeePaisa      int64   `json:"deliveryFeePaisa"`
	RainSurgePaisa        int64   `json:"rainSurgePaisa"`
	FestivalDiscountPaisa int64   `json:"festivalDiscountPaisa"`
	CouponDiscountPaisa   int64   `json:"couponDiscountPaisa"`
	DiscountPaisa         int64   `json:"discountPaisa"`
	TotalPaisa            int64   `json:"totalPaisa"`
}

// ComputeBill prices one order for the customer in the owner's order of operations:
//
//	restaurant menu → + markup → Faazio menu → + mode charges % → + delivery card + rain surge
//	→ − festival and coupon discounts → total
//
// Self pickup pays no delivery card and no rain surge, and is charged the pickup percentage instead
// of the delivery percentage. Every percentage rounds to the nearest paisa, and a discount can never
// push the total below zero.
func ComputeBill(restaurantMenuPaisa int64, rates BillRates, mode string, distanceKm float64, couponDiscountPaisa int64) Bill {
	b := Bill{
		Mode:                normalizeMode(mode),
		RestaurantMenuPaisa: max64(restaurantMenuPaisa, 0),
		MarkupPct:           clampPct(rates.MenuMarkupPct),
		DistanceKm:          roundKm(distanceKm),
		BaseDistanceKm:      roundKm(math.Max(0, rates.BaseDistanceKm)),
		BaseFeePaisa:        max64(rates.BaseFeePaisa, 0),
		PerExtraKmPaisa:     max64(rates.PerExtraKmPaisa, 0),
		CouponDiscountPaisa: max64(couponDiscountPaisa, 0),
	}

	b.MarkupPaisa = percentOfPaisa(b.RestaurantMenuPaisa, b.MarkupPct)
	b.FaazioMenuPaisa = b.RestaurantMenuPaisa + b.MarkupPaisa

	if b.Mode == ModePickup {
		b.ChargesPct = clampPct(rates.PickupChargePct)
	} else {
		b.ChargesPct = clampPct(rates.DeliveryChargePct)
		b.RainSurgePaisa = max64(rates.RainSurgePaisa, 0)
		if extra := b.DistanceKm - b.BaseDistanceKm; extra > 0 {
			b.ExtraKmPaisa = int64(math.Round(extra * float64(b.PerExtraKmPaisa)))
		}
		b.DeliveryFeePaisa = b.BaseFeePaisa + b.ExtraKmPaisa
	}

	b.ChargesPaisa = percentOfPaisa(b.FaazioMenuPaisa, b.ChargesPct)
	b.FestivalDiscountPaisa = percentOfPaisa(b.FaazioMenuPaisa, clampPct(rates.FestivalDiscountPct))
	b.DiscountPaisa = b.FestivalDiscountPaisa + b.CouponDiscountPaisa

	b.TotalPaisa = max64(b.FaazioMenuPaisa+b.ChargesPaisa+b.DeliveryFeePaisa+b.RainSurgePaisa-b.DiscountPaisa, 0)
	return b
}

// DeliveryCard is the fee the delivery card alone produces, before goods are added. The customer
// quote for the delivery step uses this so the step can price itself without a basket.
func DeliveryCard(rates BillRates, distanceKm float64) (base, extra, total int64) {
	km := roundKm(distanceKm)
	base = max64(rates.BaseFeePaisa, 0)
	if d := km - roundKm(math.Max(0, rates.BaseDistanceKm)); d > 0 {
		extra = int64(math.Round(d * float64(max64(rates.PerExtraKmPaisa, 0))))
	}
	return base, extra, base + extra
}

func normalizeMode(mode string) string {
	if mode == ModePickup {
		return ModePickup
	}
	return ModeDelivery
}

func clampPct(pct float64) float64 {
	if pct <= 0 || math.IsNaN(pct) {
		return 0
	}
	if pct > 100 {
		return 100
	}
	return pct
}

func roundKm(km float64) float64 {
	if km <= 0 || math.IsNaN(km) {
		return 0
	}
	return math.Round(km*100) / 100
}

// percentOfPaisa returns pct percent of amount, rounded half away from zero to the nearest paisa
// (7% of ₹206 is ₹14.42 exactly; a fractional paisa rounds to the nearer one).
func percentOfPaisa(amount int64, pct float64) int64 {
	if amount <= 0 || pct <= 0 {
		return 0
	}
	return int64(math.Round(float64(amount) * pct / 100))
}
