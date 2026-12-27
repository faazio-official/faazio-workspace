/**
 * The customer bill, mirrored from the gateway's `pricing.ComputeBill` so the superadmin page can
 * show the effect of an edit before it is saved. Both implementations are pinned by the same two
 * examples (₹245.42 delivery / ₹212.18 pickup for a ₹200 menu); keep them in step.
 */
export type FulfillmentMode = "DELIVERY" | "PICKUP";

export interface BillRates {
  menuMarkupPct: number;
  deliveryChargePct: number;
  pickupChargePct: number;
  rainSurgePaisa: number;
  festivalDiscountPct: number;
  baseDistanceKm: number;
  baseFeePaisa: number;
  perExtraKmPaisa: number;
}

export interface Bill {
  mode: FulfillmentMode;
  restaurantMenuPaisa: number;
  markupPct: number;
  markupPaisa: number;
  faazioMenuPaisa: number;
  chargesPct: number;
  chargesPaisa: number;
  distanceKm: number;
  baseDistanceKm: number;
  baseFeePaisa: number;
  perExtraKmPaisa: number;
  extraKmPaisa: number;
  deliveryFeePaisa: number;
  rainSurgePaisa: number;
  festivalDiscountPaisa: number;
  couponDiscountPaisa: number;
  discountPaisa: number;
  totalPaisa: number;
}

const clampPct = (pct: number) => (!Number.isFinite(pct) || pct <= 0 ? 0 : pct > 100 ? 100 : pct);
const nonNegative = (n: number) => (!Number.isFinite(n) || n < 0 ? 0 : n);
const roundKm = (km: number) => (!Number.isFinite(km) || km <= 0 ? 0 : Math.round(km * 100) / 100);

/** `pct` percent of `amount`, rounded half away from zero to the nearest paisa. */
export const percentOfPaisa = (amount: number, pct: number): number => {
  if (amount <= 0 || pct <= 0) return 0;
  return Math.round((amount * pct) / 100);
};

/** The delivery card alone: ₹base for the first `baseDistanceKm`, then ₹perExtraKm per extra km. */
export function deliveryCard(rates: BillRates, distanceKm: number): { base: number; extra: number; total: number } {
  const km = roundKm(distanceKm);
  const base = nonNegative(rates.baseFeePaisa);
  const extraKm = km - roundKm(nonNegative(rates.baseDistanceKm));
  const extra = extraKm > 0 ? Math.round(extraKm * nonNegative(rates.perExtraKmPaisa)) : 0;
  return { base, extra, total: base + extra };
}

/**
 * restaurant menu → + markup → Faazio menu → + the mode's charges % → + delivery card + rain
 * surge → − festival and coupon discounts → total. Self pickup never pays the delivery card or the
 * rain surge, and is charged the pickup percentage instead of the delivery one.
 */
export function computeBill(
  restaurantMenuPaisa: number,
  rates: BillRates,
  mode: FulfillmentMode,
  distanceKm: number,
  couponDiscountPaisa = 0,
): Bill {
  const resolved: FulfillmentMode = mode === "PICKUP" ? "PICKUP" : "DELIVERY";
  const menu = nonNegative(Math.round(restaurantMenuPaisa));
  const markupPct = clampPct(rates.menuMarkupPct);
  const markupPaisa = percentOfPaisa(menu, markupPct);
  const faazioMenuPaisa = menu + markupPaisa;

  const km = roundKm(distanceKm);
  const card = deliveryCard(rates, km);
  const isPickup = resolved === "PICKUP";

  const chargesPct = clampPct(isPickup ? rates.pickupChargePct : rates.deliveryChargePct);
  const chargesPaisa = percentOfPaisa(faazioMenuPaisa, chargesPct);
  const rainSurgePaisa = isPickup ? 0 : nonNegative(Math.round(rates.rainSurgePaisa));
  const extraKmPaisa = isPickup ? 0 : card.extra;
  const deliveryFeePaisa = isPickup ? 0 : card.total;

  const festivalDiscountPaisa = percentOfPaisa(faazioMenuPaisa, clampPct(rates.festivalDiscountPct));
  const coupon = nonNegative(Math.round(couponDiscountPaisa));
  const discountPaisa = festivalDiscountPaisa + coupon;

  return {
    mode: resolved,
    restaurantMenuPaisa: menu,
    markupPct,
    markupPaisa,
    faazioMenuPaisa,
    chargesPct,
    chargesPaisa,
    distanceKm: km,
    baseDistanceKm: roundKm(nonNegative(rates.baseDistanceKm)),
    baseFeePaisa: card.base,
    perExtraKmPaisa: nonNegative(rates.perExtraKmPaisa),
    extraKmPaisa,
    deliveryFeePaisa,
    rainSurgePaisa,
    festivalDiscountPaisa,
    couponDiscountPaisa: coupon,
    discountPaisa,
    totalPaisa: Math.max(
      0,
      faazioMenuPaisa + chargesPaisa + deliveryFeePaisa + rainSurgePaisa - discountPaisa,
    ),
  };
}

/** ₹200.00 → "₹200", ₹245.42 → "₹245.42". */
export const formatPaisa = (paisa: number): string => {
  const rupees = paisa / 100;
  const whole = paisa % 100 === 0;
  return `₹${rupees.toLocaleString("en-IN", {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  })}`;
};
