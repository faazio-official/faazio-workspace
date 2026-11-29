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
/** Height of the pinned header category rail (Home hub only — below the search bar). */
export const HEADER_RAIL_H = vs(30);
/**
 * Raw scroll offset (px) at which the Mart/Food/Pharma sector art is fully gone. The art is visible
 * only while the Home feed rests near the top (or is overscrolled above it), so it is driven by
 * `scrollY` — never by the header `clamp` accumulator, which saturates at the collapse cap and would
 * otherwise re-show the images after scrolling down then part-way back up.
 *
 * The window equals the art's own height (`SECTOR_ART_H`), so the image slides up exactly as far as
 * the finger scrolls (a 1:1 collapse) instead of covering `SECTOR_ART_H` in a few px. A sub-pixel
 * window used to make the image snap out/in within the first few px, which read as flicker on a
 * slight scroll and left the art fighting the header `clamp` at the top. A full-height window keeps
 * the labels/rail/blue reclaiming the space in the same beat (no blank band) while every partial
 * scroll maps to a stable partial fade, so tiny finger movement can no longer toggle the images.
 */
export const SECTOR_ART_HIDE_AT = SECTOR_ART_H;

/** Vertical space above the top content row, incl. the OS status-bar inset. */
export const headerTopInset = (topInset: number) => topInset + HEADER_TOP_GAP;
/** Full expanded height of the Home hub header, incl. the inset. Pass `hasRail`
 *  false when the superadmin category rail has no curated chips to drop its slot. */
export const expandedHeaderH = (topInset: number, hasRail = true) =>
  headerTopInset(topInset) +
  HEADER_ROW_H +
  HEADER_ROW_GAP +
  HEADER_SECTORS_H +
  HEADER_ROW_GAP +
  HEADER_SEARCH_H +
  (hasRail ? HEADER_ROW_GAP + HEADER_RAIL_H : 0) +
  HEADER_BOTTOM_PAD;
