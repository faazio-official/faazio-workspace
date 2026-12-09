/**
 * Mart home feed section registry — the client-owned half of the `FaMartScreen` feed contract.
 *
 * The Mart scroll list is the **published** section document now (`GET /sdui/mart`, drawn in the
 * order the admin authored it), so a rail added in the Studio reaches the app without a release.
 * Two sections stay client-owned, and this module is the one place that says which:
 *
 * - `sponsoredShowcase` — **paid**. Fed by the ad server through `SponsoredRail`, always
 *   AD-labelled, with closed-loop impression/click events. It is pinned ahead of the published
 *   rails because it is not part of the SDUI document.
 * - `vendors` — **organic**, rendered as the list footer rather than a scroll row.
 *
 * Keeping the classification in one place means no paid section can be added as "paid" without a
 * placement, and the docs (`PAGE_CATALOG.md` §2, `mobile-app.md`) have a single source to point at.
 *
 * The hero is **organic** and lives in the sub-app header band (`SduiHeroBand` inside
 * `SubAppHeader`, fed by the SDUI control plane via `GET /sdui/layout`), not in this scroll list —
 * so there is no `MART_HERO` ad placement left to buy and no feed slot for it here.
 */
export type MartSectionKind = 'paid' | 'organic';

export interface MartFeedSection {
  id: string;
  kind: MartSectionKind;
  /** Paid placement served by the ad-server (`GET /ads/live`); absent for organic sections. */
  placement?: string;
  /** Human label (docs / dev assertions). */
  label: string;
}

/** The two client-owned sections, in the order the screen draws them. */
export const MART_FEED_SECTIONS: readonly MartFeedSection[] = [
  {
    id: 'sponsoredShowcase',
    kind: 'paid',
    placement: 'SPONSORED_SHOWCASE',
    label: 'Sponsored picks shelf',
  },
  { id: 'vendors', kind: 'organic', label: 'Local Vendors Near You' },
] as const;

/** Paid placement rendered by the DealsLanding "View All" header on the Mart rails. */
export const MART_VIEW_ALL_PLACEMENT = 'SECTOR_RAIL';

/** Footer section id (rendered via the list footer, not the scrollable section list). */
export const MART_FOOTER_SECTION_ID = 'vendors';

/** Whether a section id is a paid placement (drives AD labelling + ad-event reporting). */
export function isPaidMartSection(id: string): boolean {
  return MART_FEED_SECTIONS.some((s) => s.id === id && s.kind === 'paid');
}

// Dev guard: a paid section without a placement would render unlabelled / uninstrumented.
if (__DEV__) {
  for (const section of MART_FEED_SECTIONS) {
    if (section.kind === 'paid' && !section.placement) {
      console.warn(
        `[faazio:martFeedSections] paid section "${section.id}" declares no placement — add one to MART_FEED_SECTIONS.`,
      );
    }
  }
}
