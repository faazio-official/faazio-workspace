import type { SubAppId } from '@/state/uiStore';
import type { SduiSection } from '@data/home/sdui';

/**
 * Where a section's trailing "View all ›" CTA goes. The SDUI document owns the destination as a
 * `faazio://` deep link; the app only needs the cheap half of that vocabulary — which sub-app to
 * open, or the deals surface — because Home has no router for arbitrary deep links.
 */
export type SeeAllTarget = { kind: 'subApp'; app: SubAppId } | { kind: 'deals' };

const ROUTE_HOST = /^faazio:\/\/([a-z0-9][a-z0-9-]*)/i;

/** The app a section belongs to when its route names none (or names something unknown). */
export const SEE_ALL_FALLBACK_APP: Partial<Record<string, SubAppId>> = {
  heroCarousel: 'FA_MART',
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
 * Resolve a stored route to a target. Unknown hosts return `null` so the caller falls back to the
 * section's own app instead of opening something arbitrary.
 */
export function resolveSeeAllRoute(route?: string): SeeAllTarget | null {
  const host = route?.trim().match(ROUTE_HOST)?.[1]?.toLowerCase();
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

export interface SeeAllHandlers {
  onLaunchSubApp: (app: SubAppId) => void;
  onOpenDeals?: (params: { mode: 'campaign' | 'discounts'; campaignId?: string; storeId?: string }) => void;
}

/**
 * The `SectionHeader` props for a section's authored CTA. A section with no authored label draws no
 * CTA — there is no `"View all"` default, because that would invent a control the SDUI document
 * never published.
 */
export function seeAllHeaderProps(
  label: string | undefined,
  route: string | undefined,
  fallbackApp: SubAppId,
  handlers: SeeAllHandlers,
): { actionLabel?: string; onAction?: () => void } {
  const authored = label?.trim();
  if (!authored) return {};
  const target = resolveSeeAllRoute(route);
  return {
    actionLabel: authored,
    onAction: () => {
      if (target?.kind === 'deals') {
        handlers.onOpenDeals?.({ mode: 'campaign' });
        return;
      }
      handlers.onLaunchSubApp(target?.kind === 'subApp' ? target.app : fallbackApp);
    },
  };
}

/** True when the section carries a CTA the header should draw. */
export function hasSeeAll(
  section: Pick<SduiSection, 'seeAllLabel' | 'seeAllRoute'>,
): boolean {
  return Boolean(section.seeAllLabel || section.seeAllRoute);
}
