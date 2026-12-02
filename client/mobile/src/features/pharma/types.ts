export interface PharmaQuickReorderItem {
  id: string;
  name: string;
  /** Tamil display name (server translation). Empty → fall back to `name`. */
  nameTa?: string;
  stripDetails: string;
  price: number;
  /** List price (MRP) when an approved server discount lowered `price`; absent otherwise. */
  mrp?: number;
  /** Medical store this item belongs to; present on server rows. */
  storeId?: string;
}

export interface PharmaTopOffer {
  id: string;
  title: string;
  subtitle: string;
  code: string;
  iconName: 'percent' | 'truck' | 'wallet';
}

export interface PharmaPopularMedicine {
  id: string;
  name: string;
  /** Tamil display name (server translation). Empty → fall back to `name`. */
  nameTa?: string;
  details: string;
  rating: number;
  price: number;
  /** List price (MRP) when an approved server discount lowered `price`; absent otherwise. */
  mrp?: number;
  imageUrl: string;
  /** Medical store this medicine belongs to; present on server rows. */
  storeId?: string;
  /** The medicine has sibling pack SKUs; its Add pill reads "Add ⌃". */
  hasVariants?: boolean;
}

export interface PharmaHealthEssential {
  id: string;
  title: string;
  imageUrl: string;
}

export interface PharmaFeaturedBrand {
  id: string;
  name: string;
  logoUrl: string;
}

export interface PharmaHealthCornerArticle {
  id: string;
  title: string;
  subtitle: string;
  imageUrl: string;
}