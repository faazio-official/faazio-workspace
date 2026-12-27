import type { CartItem } from '@/state/cartStore';
import type { FulfillmentMode } from '@data/types';
import { brandRamp } from '@/theme/brandTokens';

export interface AppLabel {
  name: string;
  bgColor: string;
  textColor: string;
  border: string;
  icon: string;
}

export interface CartGroup {
  label: AppLabel;
  items: CartItem[];
}

export interface CartTotals {
  subtotal: number;
  /** Customer-visible delivery fee in whole rupees (0 for self-pickup). */
  deliveryFee: number;
  /**
   * Always 0 in the customer view: catalog prices are GST-inclusive, so the
   * product GST is inside `subtotal` and never added as a separate line.
   */
  tax: number;
  discountAmount: number;
  finalTotal: number;
}

export interface AppliedDiscount {
  code: string;
  amount: number;
}

export type CheckoutStep =
  | 'BAG'
  | 'FULFILLMENT'
  | 'PAYMENT'
  | 'PAYMENT_STATUS'
  | 'PAYMENT_FAILED'
  | 'RECEIPT';

/**
 * Dynamic delivery fee rate card. The server is the road-distance authority
 * (GET /checkout/delivery-fee); these constants power the honest client-side
 * estimate when the gateway is unreachable.
 */
export const DELIVERY_FEE_BASE_KM = 3;
export const DELIVERY_FEE_BASE_PAISA = 3500;
export const DELIVERY_FEE_PER_EXTRA_KM_PAISA = 700;

/** Base delivery fee (whole rupees) when no distance is known yet. */
export const DEFAULT_DELIVERY_FEE_PAISA = DELIVERY_FEE_BASE_PAISA;

/**
 * Server-authoritative delivery bill (GET /checkout/delivery-fee). The server resolves the drop
 * zone and every active surge; the fallback estimate fills only base + extra distance.
 */
export interface DeliveryFeeBreakdown {
  distanceKm: number;
  zoneId?: string;
  baseDistanceKm?: number;
  baseFeePaisa: number;
  extraKmPaisa: number;
  nightSurgePaisa: number;
  weatherSurgePaisa: number;
  festivalSurgePaisa: number;
  /**
   * True when the server could not reach live weather data (transient outage): the weather surge is
   * waived and the quote is an honest estimate, not a fabricated "not raining" bill.
   */
  degraded?: boolean;
  totalPaisa: number;
  /** Legacy alias for totalPaisa. */
  feePaisa: number;
  surgeReasons?: string[];
  /** True for the free Stage-1 preview quote (H3 road estimate, no Google call). */
  estimate?: boolean;
  /** Road-distance engine behind the quote: google | h3_fallback. */
  routeProvider?: 'google' | 'h3_fallback' | string;
  /** Hash binding the pinned store coordinates + rounded drop fix of this quote. */
  quoteHash?: string;
}

/**
 * Server-authoritative formula (mirrors tax.delivery_fee_settings): ≤3 km → ₹35;
 * beyond that ₹7 per extra km (fractional), same rate the rider is paid. Paisa math.
 */
export function computeDeliveryFeePaisa(distanceKm: number): number {
  const base = Math.max(0, DELIVERY_FEE_BASE_KM);
  const km = Math.round(Math.max(0, distanceKm || 0) * 100) / 100;
  const extraKm = Math.max(0, km - base);
  if (extraKm <= 0) return DELIVERY_FEE_BASE_PAISA;
  return DELIVERY_FEE_BASE_PAISA + Math.round(extraKm * DELIVERY_FEE_PER_EXTRA_KM_PAISA);
}

/** Honest offline estimate: base + extra only (surges need the server's zone/weather/festival). */
export function estimateDeliveryBreakdown(distanceKm: number): DeliveryFeeBreakdown {
  const total = computeDeliveryFeePaisa(distanceKm);
  return {
    distanceKm,
    baseDistanceKm: DELIVERY_FEE_BASE_KM,
    baseFeePaisa: DELIVERY_FEE_BASE_PAISA,
    extraKmPaisa: Math.max(0, total - DELIVERY_FEE_BASE_PAISA),
    nightSurgePaisa: 0,
    weatherSurgePaisa: 0,
    festivalSurgePaisa: 0,
    totalPaisa: total,
    feePaisa: total,
    surgeReasons: [],
  };
}

/** Dynamic delivery fee in whole rupees for a straight-line distance. */
export function computeDeliveryFee(distanceKm: number): number {
  return computeDeliveryFeePaisa(distanceKm) / 100;
}

export const getAppLabel = (itemId: string): AppLabel => {
  const id = itemId.toLowerCase();
  if (id.startsWith('ph-') || id.includes('pharma') || id.includes('med')) {
    return { name: 'Pharma', bgColor: brandRamp.PHARMA.tint, textColor: brandRamp.PHARMA.deep, border: brandRamp.PHARMA.tint, icon: '\u{1F48A}' };
  }
  if (id.startsWith('fm-') || id.startsWith('gr-') || id.includes('mart') || id.includes('grocery') || id.startsWith('cat-mt') || id.startsWith('cat-mf') || id.startsWith('cat-gr') || id.startsWith('cat-fb')) {
    return { name: 'Mart', bgColor: brandRamp.MART.tint, textColor: brandRamp.MART.deep, border: brandRamp.MART.tint, icon: '\u{1F6CD}' };
  }
  return { name: 'Food', bgColor: brandRamp.FOOD.tint, textColor: brandRamp.FOOD.deep, border: brandRamp.FOOD.tint, icon: '\u{1F354}' };
};

export function groupCartItems(items: CartItem[]): CartGroup[] {
  const grouped: Record<string, CartGroup> = {};
  for (const item of items) {
    const label = getAppLabel(item.id);
    if (!grouped[label.name]) {
      grouped[label.name] = { label, items: [] };
    }
    grouped[label.name].items.push(item);
  }
  return Object.values(grouped);
}

/**
 * Customer price summary. GST is already inside the GST-inclusive prices, so the
 * customer total is exactly `subtotal + deliveryFee − discount` — the server is the
 * money authority at settlement and the 2-row breakdown mirrors its invoice total.
 *
 * `deliveryFeeOverridePaisa` (server quote or client distance estimate) replaces the
 * default base fee; PICKUP always waives delivery.
 */
/**
 * Safe, code-specific copy for a failed `POST /orders`. The gateway returns a machine `code`
 * (`out_of_stock`, `store_closed`, `item_unavailable`, `duplicate`, ...); collapsing every 409 into
 * one "already being processed" line hides the real red-line cause. Unknown codes fall back to a
 * status-aware line.
 *
 * `store`, when the screen holds the shop's own row, names WHY it is closed (0213): a manual pause,
 * an hours-free shop, or a kitchen that just closed are three different problems for the shopper, and
 * the gateway's message already carries the specific one when it can.
 */
export function checkoutErrorMessage(
  status: number,
  code?: string,
  serverMessage?: string,
  itemName?: string,
  store?: {
    manualClosed?: boolean;
    isOpen?: boolean;
    openOverrideUntil?: string;
    pausedUntil?: string;
  },
  apps?: string,
): string {
  switch (code) {
    case 'item_unavailable':
      // The gateway names the closed item and when it reopens; its message is already shopper copy,
      // so prefer it over a generic line and fall back to a precise local sentence if it is absent.
      if (serverMessage?.trim()) return serverMessage.trim();
      return itemName?.trim()
        ? `${itemName.trim()} is unavailable right now. Remove it and try again.`
        : 'An item in your cart is unavailable right now. Remove it and try again.';
    case 'vertical_mix': {
      const labels = (apps ?? '')
        .split(',')
        .map((a) => a.trim())
        .filter(Boolean);
      return labels.length > 1
        ? `Items from ${labels.join(' and ')} can't be ordered together. Remove one section's items or switch to that section to order them separately.`
        : "Items from different sections can't be ordered together. Remove one section's items or order them separately.";
    }
    case 'rx_required':
      return 'A prescribed medicine in your cart needs a valid prescription. Upload it in the Pharma section and try again.';
    case 'rx_online_only':
      return 'Prescription orders must be paid online. Choose UPI to place this order.';
    case 'min_order_value':
      return serverMessage?.trim() || 'Your order is below the minimum order value for this store. Add a few more items and try again.';
    case 'duplicate':
    case 'duplicate_order':
      return 'This order is already being placed. Please check My Orders before trying again.';
    case 'out_of_stock':
      return 'One or more items just went out of stock. Remove or replace them, then try again.';
    case 'store_closed':
      // The server is the authority; only fall back to the row's own flags when it sent no copy.
      if (!serverMessage?.trim() && store?.manualClosed === true) {
        return 'This store is temporarily paused. Try again when it reopens.';
      }
      if (!serverMessage?.trim() && store?.isOpen === false) {
        return 'This store is outside its operating hours right now. Try again when it opens.';
      }
      return (
        serverMessage?.trim() ||
        'This store has stopped taking orders for now. Order during its open hours or pick another store.'
      );
    case 'unserviceable_district':
      return 'This address is outside the delivery area for these stores. Choose another address.';
    case 'invalid_address':
      return 'That delivery address is not on your account. Pick one of your saved addresses.';
    case 'insufficient_coins':
      return 'You do not have enough FaazioCoins for this redemption. Lower the coins or pay the full amount.';
    case 'coins_not_redeemable':
      return 'Coins can only be redeemed on food orders. Remove the coin redemption and try again.';
    case 'invalid_coupon':
      return 'This coupon is no longer valid for your cart. Remove it and try again.';
    case 'invalid_discount_card':
      return 'This discount card is no longer valid. Remove it and try again.';
    case 'empty_items':
      return 'Your cart is empty. Add items before placing the order.';
    default:
      return status >= 500
        ? 'Something went wrong at our end while placing your order. Please try again in a moment.'
        : status === 409
          ? 'Your cart changed while placing the order. Review the items and try again.'
          : 'We could not place your order. Please review your address and items and try again.';
  }
}

export function computeTotals(
  items: CartItem[],
  discountAmount: number,
  mode: FulfillmentMode = 'DELIVERY',
  deliveryFeeOverridePaisa?: number,
): CartTotals {
  const subtotal = items.reduce(
    (acc, curr) => acc + (curr.price + (curr.addonPrice ?? 0)) * curr.quantity,
    0,
  );
  const deliveryFeePaisa =
    mode === 'PICKUP' ? 0 : deliveryFeeOverridePaisa ?? DEFAULT_DELIVERY_FEE_PAISA;
  const deliveryFee = deliveryFeePaisa / 100;
  const finalTotal = Math.max(0, subtotal + deliveryFee - discountAmount);
  return { subtotal, deliveryFee, tax: 0, discountAmount, finalTotal };
}