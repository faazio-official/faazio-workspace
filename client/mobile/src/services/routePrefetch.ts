import { gateway, type Category } from './api/GatewayClient';
import { fetchMartFeed } from '@/features/ecommerce/services/martService';
import { fetchPharmaFeed } from '@/features/pharma/services/pharmaService';
import { fetchRestaurantFeed } from '@/features/food/services/restaurantFeedService';
import type { VendorApp } from './categoryVendors';
import type { AppBrand, CategoryApp } from '@data/types';
import { prefetchRouteData } from './routePrefetchCache';

/**
 * Route-facing prefetch warmers. Each warmer starts the same server read the destination screen's
 * hook will ask for, under the same key, so the screen can attach to the in-flight promise on mount.
 *
 * Call sites fire the warmer on tap (t = 0ms) and then navigate immediately — the navigation is
 * never blocked on the network. Warmer failures are swallowed here; the destination screen owns the
 * visible error/empty state.
 */

type Origin = { latitude: number; longitude: number } | null;
type SectorId = 'FA_MART' | 'PHARMA' | 'FOOD';

const brandOf = (app: VendorApp, treeApp?: CategoryApp): AppBrand => {
  if (treeApp && treeApp !== 'MAIN_APP_HEADER') return treeApp;
  return app === 'PHARMA' ? 'PHARMA' : 'MART';
};

export const ROUTE_PREFETCH_KEYS = {
  homeFeed: 'home:feed',
  martFeed: 'sector:mart:feed',
  pharmaFeed: 'sector:pharma:feed',
  foodFeed: 'sector:food:feed',
  vendorStore: (storeId: string) => `vendor:${storeId}:store`,
  vendorProducts: (storeId: string) => `vendor:${storeId}:products`,
  productsByIds: (ids: readonly string[]) => `products:${ids.join(',')}`,
  campaign: (campaignId: string) => `campaign:${campaignId}`,
  categories: (brand: CategoryApp) => `categories:${brand}`,
  categoryStores: (brand: CategoryApp) => `stores:${brand}`,
  categorySearch: (brand: CategoryApp, query: string, nodeId?: string) =>
    `search:${brand}:${nodeId ?? ''}:${query.trim().toLowerCase()}`,
} as const;

/** Warm the destination feed for a sector launch. */
export function warmSectorFeed(id: SectorId, origin?: Origin): void {
  if (id === 'FA_MART') {
    // Mart's feed is one SDUI read (district-scoped by the gateway, not by a client coordinate).
    void prefetchRouteData(ROUTE_PREFETCH_KEYS.martFeed, () => fetchMartFeed()).catch(
      () => undefined,
    );
    return;
  }
  if (id === 'PHARMA') {
    void prefetchRouteData(ROUTE_PREFETCH_KEYS.pharmaFeed, () => fetchPharmaFeed()).catch(
      () => undefined,
    );
    return;
  }
  void prefetchRouteData(ROUTE_PREFETCH_KEYS.foodFeed, () => fetchRestaurantFeed()).catch(
    () => undefined,
  );
}

/** Warm a vendor page: the store row and its inventory, in parallel. */
export function warmVendor(storeId: string): void {
  void prefetchRouteData(ROUTE_PREFETCH_KEYS.vendorStore(storeId), () =>
    gateway.getStore(storeId),
  ).catch(() => undefined);
  void prefetchRouteData(ROUTE_PREFETCH_KEYS.vendorProducts(storeId), () =>
    gateway.getStoreProducts(storeId),
  ).catch(() => undefined);
}

/** Warm a vendor's inventory only (deals "View all" from a store). */
export function warmVendorProducts(storeId: string): void {
  void prefetchRouteData(ROUTE_PREFETCH_KEYS.vendorProducts(storeId), () =>
    gateway.getStoreProducts(storeId),
  ).catch(() => undefined);
}

/** Warm the category drill-in: the taxonomy, then the first sub-category's vendors. */
export function warmCategoryDrillIn(tabId: string, app: VendorApp, treeApp?: CategoryApp): void {
  const brand = brandOf(app, treeApp);
  const tree = prefetchRouteData(ROUTE_PREFETCH_KEYS.categories(brand), () =>
    gateway.fetchCategories(brand),
  );
  void prefetchRouteData(ROUTE_PREFETCH_KEYS.categoryStores(brand), () =>
    gateway.getStores(brand),
  ).catch(() => undefined);
  void tree
    .then((categories) => {
      const query = firstLeafQuery(categories, tabId);
      if (!query) return undefined;
      return prefetchRouteData(ROUTE_PREFETCH_KEYS.categorySearch(brand, query), () =>
        gateway.searchProducts(query, brand),
      );
    })
    .catch(() => undefined);
}

/** Warm the deals landing page for whichever mode opened it. */
export function warmDeals(params: {
  mode: 'campaign' | 'discounts' | 'martDeals' | 'martEssentials';
  campaignId?: string;
  storeId?: string;
  productIds?: string[];
}): void {
  if (params.mode === 'campaign' && params.campaignId) {
    const campaignId = params.campaignId;
    void prefetchRouteData(ROUTE_PREFETCH_KEYS.campaign(campaignId), () =>
      gateway.getHomeCampaign(campaignId),
    ).catch(() => undefined);
  }
  if (params.storeId) warmVendor(params.storeId);
  if (params.productIds?.length) {
    const ids = params.productIds;
    void prefetchRouteData(ROUTE_PREFETCH_KEYS.productsByIds(ids), () =>
      gateway.getProductsByIds(ids),
    ).catch(() => undefined);
  }
}

/**
 * First leaf (childless node) under the tapped tab, matching the drill-in panel's walk so the
 * prefetched search is the one the panel auto-selects. Falls back to the tab itself when childless.
 */
function firstLeafQuery(categories: Category[], tabId: string): string | null {
  const byParent = new Map<string | null, Category[]>();
  for (const c of categories) {
    const parent = c.parentId ?? null;
    const bucket = byParent.get(parent);
    if (bucket) bucket.push(c);
    else byParent.set(parent, [c]);
  }
  const active = categories.find((c) => c.id === tabId) ?? byParent.get(null)?.[0];
  if (!active) return null;
  let node = active;
  const seen = new Set<string>();
  while (!seen.has(node.id)) {
    seen.add(node.id);
    const kids = byParent.get(node.id);
    if (!kids || kids.length === 0) break;
    node = kids[0];
  }
  return node.searchQuery || node.name;
}
