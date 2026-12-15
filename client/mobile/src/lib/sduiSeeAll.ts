import type { SubAppId } from '@/state/uiStore';
import type { SduiSection } from '@data/home/sdui';
import type { DishCard } from '@/services/api/GatewayClient';

/**
 * The one "View all ›" resolver every surface shares (Home, Mart, Food). It lives under `lib/`
 * because the sub-apps may not import each other, and the CTA rule is identical on all of them.
 *
 * The SDUI document owns the destination as a `faazio://` deep link; the resolver reads both the
 * host (which vertical) and the pathname (which list), and falls back to the section's own taxonomy
 * category / section id so a CTA authored before auto-wiring still opens its full list instead of a
 * dead control.
 */
export type SeeAllTarget = { kind: 'subApp'; app: SubAppId } | { kind: 'deals' };

/** One section as the CTA resolver reads it: the authored fields plus the rows it carries. */
export interface SeeAllSection {
  id?: string | undefined;
  kind?: string | undefined;
  title?: string | undefined;
  seeAllLabel?: string | undefined;
  seeAllRoute?: string | undefined;
  taxonomyCategoryIds?: string[] | undefined;
  products?: { id: string }[] | undefined;
  dishes?: DishCard[] | undefined;
  stores?: { id: string }[] | undefined;
}

/** The surface the CTA was tapped on; `HOME` derives the vertical from the section itself. */
export type SeeAllVertical = 'HOME' | 'MART' | 'FOOD' | 'PHARMA';

/** The list a metric-only rail's "View all" opens (its own full row list). */
export interface SeeAllSectionList {
  vertical: 'MART' | 'FOOD' | 'PHARMA';
  sectionId: string;
  title: string;
  productIds: string[];
  dishIds: string[];
}

/** The venue list a store rail's "View all" opens (its own shops, outside the sub-app homes). */
export interface SeeAllStoreList {
  vertical: 'MART' | 'FOOD' | 'PHARMA';
  title: string;
  storeIds: string[];
}

export type SeeAllDestination =
  | { kind: 'subApp'; app: SubAppId }
  | { kind: 'deals' }
  | { kind: 'foodCategory'; categoryId: string; title: string }
  | { kind: 'categoryDrillIn'; app: 'FA_MART' | 'PHARMA'; categoryId: string; title: string }
  | ({ kind: 'sectionList' } & SeeAllSectionList)
  | ({ kind: 'storeList' } & SeeAllStoreList);

const ROUTE_RE = /^faazio:\/\/([a-z0-9][a-z0-9-]*)(?:\/([^?#]*))?(?:\?[^#]*)?$/i;

const VERTICAL_HOSTS: Record<string, 'MART' | 'FOOD' | 'PHARMA'> = {
  mart: 'MART',
  food: 'FOOD',
  pharma: 'PHARMA',
};

interface ParsedRoute {
  host: string;
  segments: string[];
}

function parseRoute(route?: string): ParsedRoute | null {
  const match = route?.trim().match(ROUTE_RE);
  if (!match) return null;
  const host = (match[1] ?? '').toLowerCase();
  const path = match[2] ?? '';
  const segments = path
    .split('/')
    .filter((part) => part.length > 0)
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
  return { host, segments };
}

/** The app a section belongs to when its route names none (or names something unknown). */
export const SEE_ALL_FALLBACK_APP: Partial<Record<string, SubAppId>> = {
  productRail: 'FA_MART',
  // A dish rail belongs to the Food sub-app, so an authored CTA with no route lands there.
  dishRail: 'FOOD',
  audienceGrid: 'FA_MART',
  chipGrid: 'FA_MART',
  geoRail: 'FA_MART',
  adShelves: 'FA_MART',
  adRail: 'FA_MART',
  recentRail: 'FA_MART',
  storeRail: 'FOOD',
};

/**
 * Resolve a stored route to a root target (the historical host-only read used by hero posters).
 * Unknown hosts return `null` so the caller falls back to the section's own app instead of opening
 * something arbitrary.
 */
export function resolveSeeAllRoute(route?: string): SeeAllTarget | null {
  const host = parseRoute(route)?.host;
  switch (host) {
    case 'mart':
      return { kind: 'subApp', app: 'FA_MART' };
    case 'food':
      return { kind: 'subApp', app: 'FOOD' };
    case 'pharma':
      return { kind: 'subApp', app: 'PHARMA' };
    case 'deals':
      return { kind: 'deals' };
    default:
      return null;
  }
}

function verticalTarget(vertical: 'MART' | 'FOOD' | 'PHARMA'): SeeAllDestination {
  if (vertical === 'FOOD') return { kind: 'subApp', app: 'FOOD' };
  if (vertical === 'PHARMA') return { kind: 'subApp', app: 'PHARMA' };
  return { kind: 'subApp', app: 'FA_MART' };
}

/** The vertical a section belongs to when its route and screen name none: its own kind decides. */
function sectionVertical(section: SeeAllSection, current?: SeeAllVertical): 'MART' | 'FOOD' | 'PHARMA' {
  if (current === 'MART' || current === 'FOOD' || current === 'PHARMA') return current;
  if (section.kind === 'dishRail' || section.kind === 'storeRail') return 'FOOD';
  if ((section.dishes?.length ?? 0) > 0) return 'FOOD';
  return 'MART';
}

/** The title the opened list shows: the authored CTA label when it is more than a generic default. */
function ctaTitle(section: SeeAllSection): string {
  const label = section.seeAllLabel?.trim() ?? '';
  if (label && label !== 'View all' && label !== 'See all') return label;
  return section.title?.trim() ?? '';
}

/**
 * True when a category id can open a drill-in: it is one of the section's own taxonomy leaves or a
 * real taxonomy row id (`cat_…` root / `sub_…` leaf). Legacy documents carry placeholder paths such
 * as `faazio://mart/category/mens` whose id is not a taxonomy row; those keep the historical
 * root-host destination instead of opening a drill-in that would fall back to an unrelated category.
 */
function isResolvableCategoryId(id: string | undefined, section: SeeAllSection): boolean {
  const value = id?.trim();
  if (!value) return false;
  if ((section.taxonomyCategoryIds ?? []).includes(value)) return true;
  return /^(cat|sub)_/i.test(value);
}

/**
 * Resolve a section's CTA into the screen that actually opens.
 *
 *  - `faazio://food/category/:id` (or a Food section carrying `taxonomyCategoryIds[0]`) → the Food
 *    category drill-in, a vertical list of that category / sub-category.
 *  - `faazio://mart|pharma/category/:id` (or a Mart/Pharma section with a category) → the root
 *    category drill-in for that app.
 *  - `faazio://deals/section/:sectionId` (a metric-only rail: discount, newest, today's specials) →
 *    the deals list carrying the section's own row ids.
 *  - A store rail (or `faazio://<vertical>/stores`) that carries store rows → the store-list page
 *    seeded with those rows.
 *  - Any other rail that carries product / dish rows → the section-list page seeded with those
 *    rows. Opening the sub-app root instead was a no-op on the sub-app's own home, which is where
 *    most of these rails live.
 *  - `faazio://deals` and a row-less root host (`faazio://food`, `faazio://mart`,
 *    `faazio://pharma`) keep the historical destination — the deals page or the sub-app.
 */
export function resolveSeeAllDestination(
  section: SeeAllSection,
  currentVertical?: SeeAllVertical,
): SeeAllDestination | null {
  const parsed = parseRoute(section.seeAllRoute);
  const host = parsed?.host ?? '';
  const segments = parsed?.segments ?? [];
  const head = (segments[0] ?? '').toLowerCase();

  // Metric-only section list: the full row list of one section (Today's Special, discounts, newest).
  if (host === 'deals' && head === 'section') {
    const vertical = sectionVertical(section, currentVertical);
    const sectionId = segments[1] || section.id || '';
    if (!sectionId) return { kind: 'deals' };
    return {
      kind: 'sectionList',
      vertical,
      sectionId,
      title: ctaTitle(section),
      productIds: (section.products ?? []).map((product) => product.id),
      dishIds: (section.dishes ?? []).map((dish) => dish.id),
    };
  }

  const routed = VERTICAL_HOSTS[host];
  const vertical = routed ?? sectionVertical(section, currentVertical);

  const rawCategoryId =
    head === 'category' && segments[1] ? segments[1] : section.taxonomyCategoryIds?.[0]?.trim();
  const categoryId = isResolvableCategoryId(rawCategoryId, section) ? rawCategoryId : undefined;
  if (categoryId) {
    const title = ctaTitle(section);
    if (vertical === 'FOOD') return { kind: 'foodCategory', categoryId, title };
    if (vertical === 'PHARMA') {
      return { kind: 'categoryDrillIn', app: 'PHARMA', categoryId, title };
    }
    return { kind: 'categoryDrillIn', app: 'FA_MART', categoryId, title };
  }

  if (host === 'deals') return { kind: 'deals' };

  // A store rail's CTA lists its own venues — never re-opens the sub-app whose home it sits on.
  if (section.kind === 'storeRail' || head === 'stores') {
    const storeIds = (section.stores ?? []).map((store) => store.id);
    if (storeIds.length > 0) {
      return { kind: 'storeList', vertical, title: ctaTitle(section), storeIds };
    }
  }

  // Any other rail with rows opens its own full list, for the same reason: the sub-app root it fell
  // through to was the screen the CTA was already on, so the tap did nothing.
  const productIds = (section.products ?? []).map((product) => product.id);
  const dishIds = (section.dishes ?? []).map((dish) => dish.id);
  if (productIds.length > 0 || dishIds.length > 0) {
    return {
      kind: 'sectionList',
      vertical,
      sectionId: section.id ?? '',
      title: ctaTitle(section),
      productIds,
      dishIds,
    };
  }

  // A row-less root host (or no route at all) keeps the historical destination.
  if (routed) return verticalTarget(routed);
  if (host !== '') return null; // unknown host: caller falls back to the section's own app
  return verticalTarget(vertical);
}

/** Whether a rail should draw a "View all" CTA: an authored label, a category link, or a long rail. */
export function shouldShowSeeAll(section: SeeAllSection, itemCount: number): boolean {
  if (section.seeAllLabel?.trim()) return true;
  if (itemCount > 4) return true;
  return Boolean(section.taxonomyCategoryIds?.length);
}

/** The label a rail draws for its CTA: the authored label, else the app's "View all". */
export function seeAllLabelFor(section: SeeAllSection): string {
  return section.seeAllLabel?.trim() || 'View all';
}

export interface SeeAllHandlers {
  onLaunchSubApp: (app: SubAppId) => void;
  onOpenDeals?: ((params: { mode: 'campaign' | 'discounts'; campaignId?: string; storeId?: string }) => void) | undefined;
  /** Open the Food category drill-in (vertical list of one category / sub-category). */
  onOpenFoodCategory?: ((categoryId: string, title: string) => void) | undefined;
  /** Open the Mart / Pharma category drill-in (vertical list of one category / sub-category). */
  onOpenCategoryDrillIn?: ((app: 'FA_MART' | 'PHARMA', categoryId: string, title: string) => void) | undefined;
  /** Open the full row list of a metric-only section (DealsLanding). */
  onOpenSectionList?: ((list: SeeAllSectionList) => void) | undefined;
  /** Open the venue list of a store rail (DealsLanding store-list page). */
  onOpenStoreList?: ((list: SeeAllStoreList) => void) | undefined;
}

/** Perform a resolved CTA destination through the screen's own navigators. */
export function openSeeAll(
  destination: SeeAllDestination | null,
  handlers: SeeAllHandlers,
): void {
  if (!destination) return;
  switch (destination.kind) {
    case 'deals':
      handlers.onOpenDeals?.({ mode: 'campaign' });
      return;
    case 'subApp':
      handlers.onLaunchSubApp(destination.app);
      return;
    case 'foodCategory':
      if (handlers.onOpenFoodCategory) {
        handlers.onOpenFoodCategory(destination.categoryId, destination.title);
      } else {
        handlers.onLaunchSubApp('FOOD');
      }
      return;
    case 'categoryDrillIn':
      if (handlers.onOpenCategoryDrillIn) {
        handlers.onOpenCategoryDrillIn(destination.app, destination.categoryId, destination.title);
      } else {
        handlers.onLaunchSubApp(destination.app);
      }
      return;
    case 'sectionList':
      handlers.onOpenSectionList?.({
        vertical: destination.vertical,
        sectionId: destination.sectionId,
        title: destination.title,
        productIds: destination.productIds,
        dishIds: destination.dishIds,
      });
      return;
    case 'storeList':
      handlers.onOpenStoreList?.({
        vertical: destination.vertical,
        title: destination.title,
        storeIds: destination.storeIds,
      });
      return;
  }
}

/**
 * The `SectionHeader` props for a section's authored CTA. A section with no authored label draws no
 * CTA — there is no `"View all"` default, because that would invent a control the SDUI document
 * never published.
 */
export function seeAllHeaderProps(
  section: SeeAllSection,
  fallbackApp: SubAppId,
  handlers: SeeAllHandlers,
  currentVertical?: SeeAllVertical,
): { actionLabel?: string; onAction?: () => void } {
  const authored = section.seeAllLabel?.trim();
  if (!authored) return {};
  return {
    actionLabel: authored,
    onAction: () => {
      const destination = resolveSeeAllDestination(section, currentVertical ?? 'HOME');
      if (destination) {
        openSeeAll(destination, handlers);
        return;
      }
      const legacy = resolveSeeAllRoute(section.seeAllRoute);
      if (legacy?.kind === 'subApp') handlers.onLaunchSubApp(legacy.app);
      else if (legacy?.kind === 'deals') handlers.onOpenDeals?.({ mode: 'campaign' });
      else handlers.onLaunchSubApp(fallbackApp);
    },
  };
}

/** True when the section carries a CTA the header should draw. */
export function hasSeeAll(
  section: Pick<SduiSection, 'seeAllLabel' | 'seeAllRoute'>,
): boolean {
  return Boolean(section.seeAllLabel || section.seeAllRoute);
}
