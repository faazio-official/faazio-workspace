import { dealToProduct } from '@data/mart/deals';
import { gateway, GatewayHttpError, GatewayOfflineError, type ActiveDiscount, type ProductView } from '@/services/api/GatewayClient';
import { applyActiveDiscount } from '@/services/pricing';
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
 * joined. `FaMartScreen` draws this list by `kind`, so a rail added in the Studio reaches the app
 * without a release — the screen no longer renders a fixed registry of ids.
 */
export interface MartFeedSection {
  id: string;
  title: string;
  subtitle: string;
  /** Server widget kind (`heroCarousel`, `productRail`, `storeRail`, `geoRail`, …). */
  kind: string;
  accent: string;
  /** Trailing CTA label and the deep link it opens; empty means the rail has no "View all". */
  seeAllLabel: string;
  seeAllRoute: string;
  /** Taxonomy leaves the rail was scoped to; its CTA drills into the first one. */
  taxonomyCategoryIds: string[];
  /** Row cap the compile pass applied; 0 means the rail's own default. */
  limit: number;
  /** Collapse to 0px when this scope resolved no rows for the section. */
  hideWhenEmpty: boolean;
  /** Locked native geometry published with the kind (columns, radiusKm, placement, liveGeo…). */
  preset: Record<string, unknown>;
  deals: MartDeal[];
  /** Store/dining rows of a store rail; empty for every product rail. */
  stores: StoreProfile[];
}

export interface MartFeed {
  /** Every published Mart section in authored document order (the screen's render list). */
  sections: MartFeedSection[];
  /**
   * True when `GET /sdui/mart` answered. False means the merchandising document itself failed to
   * load — the list is empty because there is nothing to join, not because the admin published an
   * empty surface — so the screen must offer a retry instead of an honest "nothing here" state.
   */
  feedAuthoritative: boolean;
  /** `GatewayHttpError.code` of the failed feed read (e.g. `sdui_unavailable`), for the copy. */
  feedErrorCode: string | null;
}

/** Project one catalog row onto a Mart deal card when no authored `md-*` copy exists (a portal
 *  re-merchandise of an arbitrary product). Money is the server's.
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
    // An inline sponsored row (0208) keeps its slot + impression token so the card measures itself.
    ...(p.isSponsored ? { isSponsored: true } : {}),
    ...(p.slotId ? { slotId: p.slotId } : {}),
    ...(p.impressionToken ? { impressionToken: p.impressionToken } : {}),
  };
}

/**
 * Overlay the server-owned festival discount onto a rail's rows so the shopper pays the same price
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

/** Same price authority for a daily-essentials row (see `priceDeals`). */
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
 * Mart home feed — one read. `GET /sdui/mart` is the whole merchandising document: the gateway has
 * already filtered it to this surface and joined every rail's products and stores in the authored
 * order, so the screen renders it directly and there is no second directory read, no client-owned
 * footer rail and no fixture fallback. A rejected read is reported (never flattened into "the admin
 * published nothing"), which is what lets the screen show a retry state.
 */
export async function fetchMartFeed(): Promise<MartFeed> {
  let feed: Awaited<ReturnType<typeof gateway.getMartFeed>>;
  try {
    feed = await gateway.getMartFeed();
  } catch (reason) {
    return { sections: [], feedAuthoritative: false, feedErrorCode: gatewayErrorCode(reason) };
  }
  const sections: MartFeedSection[] = feed.map((section) => ({
    id: section.id,
    title: section.title ?? '',
    subtitle: section.subtitle ?? '',
    kind: section.kind ?? '',
    accent: section.accent ?? '',
    seeAllLabel: section.seeAllLabel ?? '',
    seeAllRoute: section.seeAllRoute ?? '',
    taxonomyCategoryIds: section.taxonomyCategoryIds ?? [],
    limit: section.limit ?? 0,
    hideWhenEmpty: section.hideWhenEmpty ?? false,
    preset: section.preset ?? {},
    deals: (section.products ?? []).map(dealFromProduct),
    stores: section.stores ?? [],
  }));
  return { sections, feedAuthoritative: true, feedErrorCode: null };
}

/**
 * The envelope code a rejected read carries — `sdui_unavailable` for a 503, `offline` when the
 * gateway is disabled — or null for a transport error the phone never got an answer for.
 */
function gatewayErrorCode(reason: unknown): string | null {
  if (reason instanceof GatewayHttpError) return reason.code ?? `http_${reason.status}`;
  if (reason instanceof GatewayOfflineError) return 'offline';
  return null;
}
