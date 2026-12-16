/**
 * @mock Simulates a Rust + Tantivy search-index microservice. Flat, deduplicated,
 * pre-tokenized product records — consolidates mart/grocery/food/pharma/home/explore/
 * categories product data. See data/DATA_CONTROL.md.
 */
import type { Product, ExploreItem, ExploreStack } from '../types';
import { martProducts } from '../mart/products';
import { foodProducts } from '../food/products';
import { TODAYS_SPECIALS, dishToProduct } from '../food/specials';
import { pharmaProducts, PHARMA_CATEGORIES } from '../pharma/products';
import { mensPicks, womensPicks, childrensPicks, hairSkinPicks } from '../home/demographics';
import { instantFeed } from '../home/instantFeed';
import { recentlyViewedMart, recentlyViewedFood, recentlyViewedPharma, hotBrandDeals } from '../home/rails';
import { exploreStacks } from '../explore/stacks';
import { categoriesSearchDatabase } from '../categories/searchDatabase';

export interface CatalogEntry {
  id: string;
  app: 'FOOD' | 'MART' | 'PHARMA';
  category: string;
  name: string;
  searchTokens: string[];
  price: number;
  originalPrice?: number;
  packType?: string;
  netQty?: number;
  netUnit?: string;
  gallery?: string[];
  isPrescription?: boolean;
  variants?: import('../types').ProductVariant[];
  rating: number;
  emoji: string;
  image: string;
  desc: string;
  /** Tamil display name (server translation, 0107). Empty/absent → fall back to `name`. */
  nameTa?: string;
  /** Tamil display description (server translation, 0107). Empty/absent → fall back to `desc`. */
  descTa?: string;
  /**
   * The entry's name/description in Tamil, Kannada, Hindi and Malayalam, keyed by language
   * (migration 0214). Server-set on the detail read only; the display helpers read it before the
   * legacy `nameTa`/`descTa` columns and fall back to English.
   */
  translations?: Record<string, { name?: string; desc?: string } | string | undefined>;
  badge?: string;
  shop?: string;
  reviewsCount?: number;
  unit?: string;
  attributes?: Record<string, string | number | string[]>;
  /** Id of the `StoreProfile` this entry is sold by (mirrors `Product.storeId`). */
  storeId?: string;
  /** Selling store's IST open window (empty when the store has no window). Server rows only. */
  openTime?: string;
  /** Selling store's IST close window (empty when the store has no window). Server rows only. */
  closeTime?: string;
  /** The entry has another ACTIVE sibling SKU, so its product page offers size/option chips. */
  hasVariants?: boolean;
  /** Item's own IST selling windows (0195); absent/empty means "inherit the store window". */
  availabilitySlots?: import('../types').AvailabilitySlot[];
  /** Server-computed: false when the item is outside every one of its own windows (0195). */
  isAvailableNow?: boolean;
  /** Label for the next opening, e.g. "Today, 4:00 PM" (0195). */
  nextAvailableAt?: string;
  /** Inline sponsored card (0208): the server's "Ad" flag, its slot and its impression token. */
  isSponsored?: boolean;
  slotId?: string;
  impressionToken?: string;
}

export interface CatalogFacetCategory {
  id: string;
  name: string;
  count: string;
  icon: string;
}

export const pharmaFacetCategories: CatalogFacetCategory[] = PHARMA_CATEGORIES.map((c) => ({
  id: c.id,
  name: c.name,
  count: c.count,
  icon: c.icon,
}));

function tokenize(...parts: Array<string | undefined>): string[] {
  const text = parts.filter((part): part is string => !!part).join(' ').toLowerCase();
  const tokens = text.split(/[^a-z0-9]+/).filter(Boolean);
  return Array.from(new Set(tokens));
}

function fromProduct(p: Product): CatalogEntry {
  return {
    id: p.id,
    app: p.app,
    category: p.category,
    name: p.name,
    searchTokens: tokenize(p.name, p.desc, p.category, p.shop),
    price: p.price,
    originalPrice: p.originalPrice,
    packType: p.packType,
    netQty: p.netQty,
    netUnit: p.netUnit,
    gallery: p.gallery,
    isPrescription: p.isPrescription,
    variants: p.variants,
    rating: p.rating,
    emoji: p.emoji,
    image: p.image,
    desc: p.desc,
    badge: p.badge,
    shop: p.shop,
    reviewsCount: p.reviewsCount,
    unit: p.unit,
    attributes: p.attributes,
    storeId: p.storeId,
  };
}

function fromExploreItem(item: ExploreItem, stack: ExploreStack): CatalogEntry {
  const desc = `Featured pick from ${item.shop}`;
  return {
    id: item.id,
    app: stack.type,
    category: stack.title,
    name: item.name,
    searchTokens: tokenize(item.name, desc, stack.title, item.shop),
    price: item.price,
    rating: Number(item.rating),
    emoji: item.emoji,
    image: item.img,
    desc,
    shop: item.shop,
  };
}

const allEntries: CatalogEntry[] = [
  ...martProducts.map(fromProduct),
  ...foodProducts.map(fromProduct),
  ...TODAYS_SPECIALS.map(dishToProduct).map(fromProduct),
  ...pharmaProducts.map(fromProduct),
  ...mensPicks.map(fromProduct),
  ...womensPicks.map(fromProduct),
  ...childrensPicks.map(fromProduct),
  ...hairSkinPicks.map(fromProduct),
  ...instantFeed.map(fromProduct),
  ...recentlyViewedMart.map(fromProduct),
  ...recentlyViewedFood.map(fromProduct),
  ...recentlyViewedPharma.map(fromProduct),
  ...hotBrandDeals.map(fromProduct),
  ...exploreStacks.flatMap((stack) => stack.items.map((item) => fromExploreItem(item, stack))),
  ...Object.values(categoriesSearchDatabase).flat().map(fromProduct),
];

const seenIds = new Set<string>();
export const catalogIndex: CatalogEntry[] = [];
for (const entry of allEntries) {
  if (seenIds.has(entry.id)) continue;
  seenIds.add(entry.id);
  catalogIndex.push(entry);
}

export function getCatalogEntryById(id: string): CatalogEntry | undefined {
  return catalogIndex.find((e) => e.id === id);
}

export function getCatalogEntriesByIds(ids: string[]): CatalogEntry[] {
  return ids.map(getCatalogEntryById).filter((e): e is CatalogEntry => !!e);
}

/**
 * Entries sold by one store (mirrors the server's `GET /stores/{id}/products`). Optionally
 * app-scoped. Backs the offline mock fallback for the vendor drill-in; the server is the origin.
 */
export function getCatalogEntriesByStore(
  storeId: string,
  app?: CatalogEntry['app'],
): CatalogEntry[] {
  return catalogIndex.filter((e) => e.storeId === storeId && (!app || e.app === app));
}

/**
 * Resolve a real `Product` by id from the four domain fixture arrays (plus the
 * converted deal/special products). Used to link an order back to a full product
 * detail page (image, rating, reviews, description, add-to-bag). Returns undefined
 * if the id is unknown — callers hide any drill-in affordance in that case.
 */
export function getProductById(id: string): Product | undefined {
  const candidates: Product[] = [
    ...martProducts,
    ...foodProducts,
    ...pharmaProducts,
    ...TODAYS_SPECIALS.map(dishToProduct),
  ];
  return candidates.find((p) => p.id === id);
}
