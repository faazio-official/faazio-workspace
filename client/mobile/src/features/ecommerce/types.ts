export interface MartEssential {
  id: string;
  brand: string;
  name: string;
  /** Tamil display name (server translation). Empty → fall back to `name`. */
  nameTa?: string;
  size: string;
  price: number;
  originalPrice: number;
  discountTag: string;
  rating?: number;
  imageUrl: string;
  emoji: string;
  /** Vendor/store this item is sold by; present on server rows, absent on authored copy. */
  storeId?: string;
  /** The item has sibling size/pack SKUs; its Add pill reads "Add ⌃". */
  hasVariants?: boolean;
}

export type { MartDeal } from '@data/types';