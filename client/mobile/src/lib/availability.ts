/**
 * Item selling windows (migration 0195). The gateway evaluates each item against its IST windows on
 * every read and returns `isAvailableNow` + `nextAvailableAt`; the app never computes a window
 * itself, it only renders what the server decided (see CommonProductDetailView, the cards).
 */
import type { AvailabilitySlot } from '@data/types';

/** The minimum a card needs to know: `false` means "outside every window right now". */
export interface ItemAvailability {
  isAvailableNow?: boolean;
  nextAvailableAt?: string;
}

/**
 * True only when the server said the item is closed. `undefined` means the item inherits its shop's
 * hours (or the row predates 0195) and must not be greyed out.
 */
export function isOutsideWindow(item: ItemAvailability | null | undefined): boolean {
  return item?.isAvailableNow === false;
}

/**
 * Pill copy for a closed item. The server label already reads "Today, 4:00 PM" / "Tomorrow, 7:00 AM",
 * so the prefix is the only word added — never "Available Available …".
 */
export function availabilityLabel(nextAvailableAt?: string): string {
  const next = nextAvailableAt?.trim();
  return next ? `Available ${next}` : 'Unavailable now';
}

/** Spoken form for the disabled Add control. */
export function availabilityA11y(name: string, nextAvailableAt?: string): string {
  const next = nextAvailableAt?.trim();
  return next ? `${name} is unavailable, available ${next}` : `${name} is unavailable right now`;
}

/**
 * The window fields to copy onto a view model when a server row (Product / DishCard / MenuDish) is
 * mapped into a card model (SpecialDish). Only present values are copied, so a row that predates 0195
 * stays "inherit the shop window" instead of turning into a hard `isAvailableNow: false`.
 */
export function availabilityFields(src: {
  availabilitySlots?: AvailabilitySlot[];
  isAvailableNow?: boolean;
  nextAvailableAt?: string;
}): { availabilitySlots?: AvailabilitySlot[]; isAvailableNow?: boolean; nextAvailableAt?: string } {
  const out: { availabilitySlots?: AvailabilitySlot[]; isAvailableNow?: boolean; nextAvailableAt?: string } = {};
  if (src.availabilitySlots !== undefined) out.availabilitySlots = src.availabilitySlots;
  if (typeof src.isAvailableNow === 'boolean') out.isAvailableNow = src.isAvailableNow;
  if (src.nextAvailableAt) out.nextAvailableAt = src.nextAvailableAt;
  return out;
}
