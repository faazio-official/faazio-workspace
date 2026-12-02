import { hs, vs } from '@/utils/responsive';

export const HEADER_TOP_GAP = vs(4);
/** 24px location/actions row + its 6px paddingBottom (the row's real flow height). */
export const HEADER_ROW_H = vs(30);
export const HEADER_ROW_GAP = vs(6);
export const HEADER_SEARCH_H = Math.max(44, vs(44));
export const HEADER_BOTTOM_PAD = vs(10);
/** Real measured height of the sector tiles row (art + label + underline). */
export const HEADER_SECTORS_H = vs(70);
/** Height of the sector tile art image (collapses to 0 while the header hides). */
export const SECTOR_ART_H = vs(46);
/** Height of the header category rail (Home hub only — below the search bar). The Home hub no
 *  longer renders the rail as of now (see `HeaderCategoryRail`); kept so it can be reinstated. */
export const HEADER_RAIL_H = vs(30);
/**
 * Sector art visibility is a **latched, hysteretic toggle**, not a per-pixel fade. It collapses only
 * after the feed scrolls past `SECTOR_ART_HIDE_AT` and reappears only when the feed is back within
 * `SECTOR_ART_SHOW_AT` of the top; the gap between them is a dead-band where a held finger's
 * micro-jitter, or a very slight scroll, leaves the images exactly as they are. Both edges animate
 * via `withTiming` (see `HomeTabScreen`), so the images can never "decide to hide or show" on every
 * frame the way a raw `scrollY → 0..1` fade did. Driving it from `scrollY` (never the header
 * `clamp`, which saturates at the collapse cap) also keeps it hidden for the whole scroll after
 * returning part-way up.
 */
export const SECTOR_ART_SHOW_AT = vs(4);
export const SECTOR_ART_HIDE_AT = vs(20);
export const SECTOR_ART_SHOW_MS = 200;
export const SECTOR_ART_HIDE_MS = 160;

/** Vertical space above the top content row, incl. the OS status-bar inset. */
export const headerTopInset = (topInset: number) => topInset + HEADER_TOP_GAP;
/** Full expanded height of the Home hub header, incl. the inset. Pass `hasRail` true only when a
 *  category rail is rendered under the search bar — the Home hub renders none as of now. */
export const expandedHeaderH = (topInset: number, hasRail = false) =>
  headerTopInset(topInset) +
  HEADER_ROW_H +
  HEADER_ROW_GAP +
  HEADER_SECTORS_H +
  HEADER_ROW_GAP +
  HEADER_SEARCH_H +
  (hasRail ? HEADER_ROW_GAP + HEADER_RAIL_H : 0) +
  HEADER_BOTTOM_PAD;
