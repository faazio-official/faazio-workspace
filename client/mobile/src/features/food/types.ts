export interface FoodRestaurant {
  id: string;
  name: string;
  /** Tamil display name (server translation, 0108). Empty → fall back to `name`. */
  nameTa?: string;
  image: string;
  rating: number;
  ratingCount: number;
  distance: number;
  priceForTwo: number;
  cuisine: string;
  cuisines: string[];
  neighborhood: string;
  offerTag?: string;
  address: string;
  /** The seller's FSSAI food licence number (public; shown on the restaurant profile). */
  fssaiNumber?: string;
  latitude: number;
  longitude: number;
  isFavourite: boolean;
  /** Zomato-style venue diet classification for the Veg / Non-Veg filter. */
  dietType: 'veg' | 'nonveg' | 'both';
  /**
   * 0211: the diet the shop itself declared (VEG / NON_VEG / BOTH). `dietType` is the filter
   * vocabulary derived from it; this keeps the shop's own words for the card's badge.
   */
  dietaryMode?: 'VEG' | 'NON_VEG' | 'BOTH';
  /** Advance-order availability (0142). */
  instantDelivery?: boolean;
  acceptsScheduledOrders?: boolean;
  scheduleLeadTimeMinutes?: number;
  scheduleSlots?: string[];
  /** Active hours (0155), `HH:MM` in IST; a closed kitchen's cards render greyscale. */
  openTime?: string;
  closeTime?: string;
  /**
   * The seller's manual pause (0199) and the server's resolved orderable flag. A paused kitchen
   * greys its card immediately, whatever its hours say (`utils/storeHours.isStoreOpenNow`).
   */
  manualClosed?: boolean;
  isOpen?: boolean;
}

export interface FoodType {
  id: string;
  name: string;
  /** Tamil display name (server translation). Empty → fall back to `name`. */
  nameTa?: string;
  image: string;
  rating: number;
  dietType: 'veg' | 'nonveg' | 'both';
}

/** Compact "nearby" restaurant row model, also consumed by the Home hub. */
export interface NearbyRestaurant {
  id: string;
  name: string;
  nameTa?: string;
  image: string;
  cuisine: string;
  rating: number;
  distance: number;
  priceForTwo: number;
  tags: string[];
  dietType: 'veg' | 'nonveg' | 'both';
}

export interface SnackBeverage {
  id: string;
  name: string;
  image: string;
  isVeg?: boolean;
}

export type { SpecialDish } from '@data/types';
