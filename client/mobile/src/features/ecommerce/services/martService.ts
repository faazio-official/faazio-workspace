import { dealToProduct } from '@data/mart/deals';
import {
  gateway,
  GatewayHttpError,
  GatewayOfflineError,
  type ActiveDiscount,
  type ProductView,
} from '@/services/api/GatewayClient';
import { applyActiveDiscount } from '@/services/pricing';
import type { Coordinates } from '@/services/location';
import { formatDistanceKm } from '@/utils/distance';
import type { MartDeal, MartEssential } from '../types';
import type { Product, StoreProfile } from '@data/types';

/** Project a daily-essentials card onto the unified catalog product (used for discount pricing). */
export const essentialToProduct = (item: MartEssential): Product => ({
  id: item.id,
  app: 'MART',
  category: 'Groceries',
  name: item.name,
  ...(item.nameTa ? { nameTa: item.nameTa } : {}),
  price: item.price,
  emoji: item.emoji,
  rating: item.rating ?? 4.5,
  desc: `${item.brand} · ${item.size}`,
  badgeBg: '#F25C3D',
  image: item.imageUrl,
});

/**
 * One published Mart section, in the document order the admin authored it, with the rows the gateway
 * joined. `FaMartScreen` draws this list, so a rail added in the Studio reaches the app without a
 * release — the screen no longer renders a fixed registry of ids.
 */
export interface MartFeedSection {
  id: string;
  title: string;
  subtitle: string;
  /** Server widget kind (`productRail`, `storeRail`, `chipGrid`, …); empty on legacy documents. */
  kind: string;
  accent: string;
  /** Trailing CTA label and the deep link it opens; empty means the rail has no "View all". */
  seeAllLabel: string;
  seeAllRoute: string;
  /** Row cap the compile pass applied; 0 means the rail's own default. */
  limit: number;
  /** Collapse to 0px when this scope resolved no rows for the section. */
  hideWhenEmpty: boolean;
  deals: MartDeal[];
  /** Store/dining rows of a store rail; empty for every product rail. */
  stores: StoreProfile[];
}

export interface MartFeed {
  deals: MartDeal[];
  dailyEssentials: MartEssential[];
  localVendors: StoreProfile[];
  /** Every published Mart section in authored document order (the screen's render list). */
  sections: MartFeedSection[];
  /**
   * True when `GET /sdui/mart` answered. False means the merchandising document itself failed to
   * load — the two rails are empty because there is nothing to join, not because the admin
   * published an empty rail — so the screen must offer a retry instead of an honest "nothing here".
   */
  feedAuthoritative: boolean;
  /** `GatewayHttpError.code` of the failed feed read (e.g. `sdui_unavailable`), for the retry copy. */
  feedErrorCode: string | null;
}

/** Project one catalog row onto a Mart deal card when no authored `md-*` copy exists (a portal
 *  re-merchandise of an arbitrary product). Mirrors `essentialFromProduct`; money is the server's.
 */
function dealFromProduct(p: ProductView): MartDeal {
  const original = p.originalPrice && p.originalPrice > p.price ? p.originalPrice : p.price;
  const brand = p.shop ?? (typeof p.attributes?.brand === 'string' ? p.attributes.brand : '');
  const size = p.unit ?? (typeof p.attributes?.packSize === 'string' ? p.attributes.packSize : '');
  return {
    id: p.id,
    ...(p.storeId ? { storeId: p.storeId } : {}),
    brand,
    name: p.name,
    ...(p.nameTa ? { nameTa: p.nameTa } : {}),
    size,
    price: p.price,
    originalPrice: original,
    discountTag: p.badge ?? '',
    rating: p.rating,
    imageUrl: p.image,
    emoji: p.emoji,
    ...(p.hasVariants ? { hasVariants: true } : {}),
  };
}

/** Project one catalog row onto the daily-essentials card. Presentation fields (brand/size) come
 * from the entry's own `shop`/`unit`/attributes; a discount tag is derived from MRP when the
 * catalog has no authored badge. Money is always the server's.
 */
function essentialFromProduct(p: ProductView): MartEssential {
  const original = p.originalPrice && p.originalPrice > p.price ? p.originalPrice : p.price;
  const brand = p.shop ?? (typeof p.attributes?.brand === 'string' ? p.attributes.brand : '');
  const size = p.unit ?? (typeof p.attributes?.packSize === 'string' ? p.attributes.packSize : '');
  return {
    id: p.id,
    ...(p.storeId ? { storeId: p.storeId } : {}),
    brand,
    name: p.name,
    ...(p.nameTa ? { nameTa: p.nameTa } : {}),
    size,
    price: p.price,
    originalPrice: original,
    discountTag: p.badge ?? '',
    rating: p.rating,
    imageUrl: p.image,
    emoji: p.emoji,
    ...(p.hasVariants ? { hasVariants: true } : {}),
  };
}

/** Find a Mart section by id in the compiled Home SDUI feed (ids are plain strings, not the Home registry). */
function martSection<T extends { id: unknown }>(feed: T[], id: string): T | undefined {
  return feed.find((s) => (s.id as string) === id);
}

/**
 * Overlay the server-owned festival discount onto the Deals rail so the shopper pays the same price
 * here as on the paid shelf / vendor drill-in. Presentation copy is kept; only money moves, and only
 * when the server discount actually lowers it (`{}` → untouched — no synthesized discount).
 */
export function priceDeals(deals: MartDeal[], map: Record<string, ActiveDiscount>): MartDeal[] {
  return deals.map((deal) => {
    const priced = applyActiveDiscount(dealToProduct(deal), map[deal.id]);
    return {
      ...deal,
      price: priced.price,
      originalPrice: priced.originalPrice ?? deal.originalPrice,
    };
  });
}

/** Same price authority for the Daily-Essentials rail (see `priceDeals`). */
export function priceEssentials(
  items: MartEssential[],
  map: Record<string, ActiveDiscount>,
): MartEssential[] {
  return items.map((item) => {
    const priced = applyActiveDiscount(essentialToProduct(item), map[item.id]);
    return {
      ...item,
      price: priced.price,
      originalPrice: priced.originalPrice ?? item.originalPrice,
    };
  });
}

/**
 * Mart home feed. Vendors are **server-backed** (`directory.stores`, app=MART). The `martDeals` and
 * `martEssentials` rails are **server-controlled** through the Mongo SDUI home doc
 * (`martDeals.productIds` / `martEssentials.productIds`) via `GET /sdui/mart`, so merchandising is
 * portal-editable without a release. The Mart hero is only the published `hero_mart` widget: no
 * house banner stands in for a missing promo. There are no bundled store/deal fixtures: a failed leg or an absent
 * section leaves that rail empty (a portal typo is visible, not masked).
 * Each leg (feed doc, vendor directory) settles independently via `Promise.allSettled`, so one
 * failing route never discards a successful response; the caller never sees a rejected promise
 * (fixes skeleton-forever). The feed leg's outcome — and its error code — travels on the result as
 * `feedAuthoritative`/`feedErrorCode`, so a failed document surfaces as a retry state on screen
 * rather than two blank rails.
 *
 * Every published section also travels as `sections`, in the authored document order, so the screen
 * draws whatever the admin arranged instead of a fixed registry of two ids.
 */
export async function fetchMartFeed(origin?: Coordinates | null): Promise<MartFeed> {
  const [feedResult, storesResult, nearbyResult] = await Promise.allSettled([
    gateway.getMartFeed(),
    gateway.getStores('MART'),
    // Live nearby vendor rail: nearest-first rows with a server-computed distance. No fix →
    // skip this leg and use the full directory below.
    origin
      ? gateway.getStoresNearby(origin, { app: 'MART', radiusKm: 25 })
      : Promise.resolve(null),
  ]);
  const feed = feedResult.status === 'fulfilled' ? feedResult.value : [];
  // A rejected `/sdui/mart` is reported, never flattened into "the admin's rails are empty". The
  // rails still read as absent below (there is no bundled fallback and none is invented); the flag
  // is what lets FaMartScreen render the retry state instead of two silent blank shelves.
  const feedAuthoritative = feedResult.status === 'fulfilled';
  const feedErrorCode = feedResult.status === 'rejected' ? gatewayErrorCode(feedResult.reason) : null;
  const nearby = nearbyResult.status === 'fulfilled' ? nearbyResult.value : null;
  // Prefer the live nearby list when a fix existed (even if empty, so we never show a distance-less
  // directory as if it were nearby). Without a fix or when the directory leg fails, the rail is
  // empty — there is no bundled store fixture to fall back on.
  const localVendors =
    nearby !== null
      ? nearby.map((store) => ({
          ...store,
          distance: formatDistanceKm(store.distanceKm) || store.distance,
        }))
      : storesResult.status === 'fulfilled'
        ? storesResult.value
        : [];

  const dealsSection = martSection(feed, 'martDeals');
  const essentials = martSection(feed, 'martEssentials');

  // Section present → trust its joined products (server projections); section absent (offline / older
  // doc) → the rail is empty, never a bundled fixture.
  const deals = dealsSection ? dealsSection.products.map(dealFromProduct) : [];

  const dailyEssentials = essentials ? essentials.products.map(essentialFromProduct) : [];

  // Every published section, in the order the admin authored it. The two rails above stay the
  // specialised cards; this list is what lets a Studio-created rail render at all.
  const sections: MartFeedSection[] = feed.map((section) => ({
    id: section.id,
    title: section.title ?? '',
    subtitle: section.subtitle ?? '',
    kind: section.kind ?? '',
    accent: section.accent ?? '',
    seeAllLabel: section.seeAllLabel ?? '',
    seeAllRoute: section.seeAllRoute ?? '',
    limit: section.limit ?? 0,
    hideWhenEmpty: section.hideWhenEmpty ?? false,
    deals: (section.products ?? []).map(dealFromProduct),
    stores: section.stores ?? [],
  }));

  return {
    deals,
    dailyEssentials,
    localVendors,
    sections,
    feedAuthoritative,
    feedErrorCode,
  };
}

/**
 * The envelope code a rejected leg carries — `sdui_unavailable` for a 503, `offline` when the
 * gateway is disabled — or null for a transport error the phone never got an answer for.
 */
function gatewayErrorCode(reason: unknown): string | null {
  if (reason instanceof GatewayHttpError) return reason.code ?? `http_${reason.status}`;
  if (reason instanceof GatewayOfflineError) return 'offline';
  return null;
}
