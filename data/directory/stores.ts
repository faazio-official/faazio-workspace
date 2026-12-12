/**
 * @mock Simulates a Go + PostgreSQL store-directory microservice. Consolidates
 * the per-app store fixtures (`mart/stores`, `food/stores`, `grocery/stores`,
 * `pharma/stores`) into one relational table, deduped by `id`. Screens keep
 * using the legacy fixtures until the Gateway surface
 * (src/services/api/GatewayClient) is verified. See data/DATA_CONTROL.md.
 */
import type { AppBrand, StoreProfile } from '../types';
import { withStoreGeo } from '../storeGeo';
import { martStores } from '../mart/stores';
import { foodStores } from '../food/stores';
import { pharmaStores } from '../pharma/stores';

/** A store-directory row (PostgreSQL `stores` table). */
export interface StoreRecord {
  id: string;
  app: AppBrand;
  name: string;
  /** Tamil display copy (server translation, 0108). Empty → fall back to `name`/`desc`. */
  nameTa?: string;
  descTa?: string;
  categories: string[];
  rating: number;
  reviewsCount?: number;
  deliveryTime: string;
  distance: string;
  coverImage: string;
  emoji: string;
  desc: string;
  offerTag?: string;
  isVeg?: boolean;
  /**
   * 0211: the diet the shop itself declared (VEG / NON_VEG / BOTH) and every taxonomy leaf it is
   * bound to. Both are only sent by a gateway that has migration 0211; a row without them falls back
   * to `isVeg` and the single sub-category.
   */
  dietaryMode?: string;
  sellerSubCategoryIds?: string[];
  /** Pickup address. Present → the store itself is a valid self-pickup point. */
  address?: string;
  /** Pickup contact phone for the store. */
  phone?: string;
  /** Pickup hours for the store. */
  hours?: string;
  /** Shop's public FSSAI food licence number; absent when not supplied. */
  fssaiNumber?: string;
  /** Pharmacy's public drug-selling licence number; absent when not supplied. */
  drugLicenseNumber?: string;
  /**
   * Active hours (0155), `HH:MM` in IST — the window the shop accepts orders in. Cards of a closed
   * shop render greyscale; absent/equal clocks mean "always open" (see `utils/storeHours`).
   */
  openTime?: string;
  closeTime?: string;
  /**
   * The seller's manual pause (0199) and the server's resolved orderable flag (published, approved,
   * not paused, rush or hours). Both travel on every Store read now, so a card greys a paused shop
   * the moment the seller stops — no reload, no clock arithmetic (see `utils/storeHours`).
   */
  manualClosed?: boolean;
  isOpen?: boolean;
  /** Advance-order availability (0142): instant delivery / scheduled pre-orders. */
  instantDelivery?: boolean;
  acceptsScheduledOrders?: boolean;
  scheduleLeadTimeMinutes?: number;
  scheduleSlots?: string[];
  /** Store location (public business data). */
  latitude?: number;
  longitude?: number;
  /** Straight-line distance from the shopper's live location (nearby reads). */
  distanceKm?: number;
}

function fromStoreProfile(store: StoreProfile): StoreRecord {
  const { latitude, longitude } = withStoreGeo(store);
  return {
    id: store.id,
    app: store.app,
    name: store.name,
    categories: store.categories,
    rating: store.rating,
    reviewsCount: store.reviewsCount,
    deliveryTime: store.deliveryTime,
    distance: store.distance,
    coverImage: store.coverImage,
    emoji: store.emoji,
    desc: store.desc,
    offerTag: store.offerTag,
    isVeg: store.isVeg,
    address: store.address,
    phone: store.phone,
    hours: store.hours,
    fssaiNumber: store.fssaiNumber,
    drugLicenseNumber: store.drugLicenseNumber,
    openTime: store.openTime,
    closeTime: store.closeTime,
    latitude,
    longitude,
  };
}

export const storeDirectory: StoreRecord[] = [
  ...martStores.map(fromStoreProfile),
  ...foodStores.map(fromStoreProfile),
  ...pharmaStores.map(fromStoreProfile),
];

export function getStoreById(id: string): StoreRecord | undefined {
  return storeDirectory.find((s) => s.id === id);
}

export function getStoresByApp(app: StoreRecord['app']): StoreRecord[] {
  return storeDirectory.filter((s) => s.app === app);
}
