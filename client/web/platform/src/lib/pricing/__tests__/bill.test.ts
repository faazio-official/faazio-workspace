import { describe, expect, it } from "vitest";
import { computeBill, deliveryCard, formatPaisa, type BillRates } from "@/lib/pricing/bill";

// The owner's stated card: ₹200 menu, 3% markup, 7% charges on delivery, 3% on pickup,
// ₹25 for the first 2 km and ₹8.50 per extra km.
const ownerRates: BillRates = {
  menuMarkupPct: 3,
  deliveryChargePct: 7,
  pickupChargePct: 3,
  rainSurgePaisa: 0,
  festivalDiscountPct: 0,
  baseDistanceKm: 2,
  baseFeePaisa: 2500,
  perExtraKmPaisa: 850,
};

describe("computeBill", () => {
  it("prices the owner's delivery example: ₹200 → ₹206 → ₹14.42 charges → ₹245.42", () => {
    const bill = computeBill(20000, ownerRates, "DELIVERY", 1.2);
    expect(bill.faazioMenuPaisa).toBe(20600);
    expect(bill.chargesPaisa).toBe(1442);
    expect(bill.deliveryFeePaisa).toBe(2500);
    expect(bill.totalPaisa).toBe(24542);
  });

  it("prices the owner's pickup example: ₹206 → ₹6.18 charges → ₹212.18, no delivery fee", () => {
    const bill = computeBill(20000, ownerRates, "PICKUP", 1.2);
    expect(bill.chargesPaisa).toBe(618);
    expect(bill.deliveryFeePaisa).toBe(0);
    expect(bill.rainSurgePaisa).toBe(0);
    expect(bill.totalPaisa).toBe(21218);
  });

  it("charges ₹8.50 for each km past the base distance, on top of the base fee", () => {
    const bill = computeBill(20000, ownerRates, "DELIVERY", 3.5);
    expect(bill.extraKmPaisa).toBe(1275);
    expect(bill.deliveryFeePaisa).toBe(3775);
    expect(bill.totalPaisa).toBe(25817);
  });

  it("takes festival and coupon discounts off after the charges", () => {
    const bill = computeBill(20000, { ...ownerRates, festivalDiscountPct: 10 }, "DELIVERY", 1, 500);
    expect(bill.festivalDiscountPaisa).toBe(2060);
    expect(bill.discountPaisa).toBe(2560);
    expect(bill.totalPaisa).toBe(20600 + 1442 + 2500 - 2560);
  });

  it("never lets a discount push the total below zero", () => {
    expect(computeBill(10000, ownerRates, "PICKUP", 0, 500000).totalPaisa).toBe(0);
  });

  it("rounds to the nearest paisa", () => {
    const bill = computeBill(3333, ownerRates, "DELIVERY", 0);
    expect(bill.markupPaisa).toBe(100);
    expect(bill.chargesPaisa).toBe(240);
  });
});

describe("deliveryCard", () => {
  it("charges the base fee inside the base distance and adds the extra km beyond it", () => {
    expect(deliveryCard(ownerRates, 1.9).total).toBe(2500);
    expect(deliveryCard(ownerRates, 4)).toEqual({ base: 2500, extra: 1700, total: 4200 });
  });
});

describe("formatPaisa", () => {
  it("drops the decimals on whole rupees and keeps them on paisa", () => {
    expect(formatPaisa(20000)).toBe("₹200");
    expect(formatPaisa(1442)).toBe("₹14.42");
  });
});
