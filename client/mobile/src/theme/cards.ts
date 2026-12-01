import { useWindowDimensions } from 'react-native';
import { hs, SCREEN_W } from '@/utils/responsive';

/**
 * One product-card size for every feed surface: the 3-up grid width.
 * Horizontal product rails reuse the same width and a 1:1 image so grid and
 * rail cards stay visually identical.
 *
 * The exported constants are the module-load snapshot (legacy/static callers).
 * Anything that lays cards out in a grid or rail should read the reactive hooks
 * below so the width follows rotation and split-screen.
 */
export const PRODUCT_CARD_COLUMNS = 3;
export const PRODUCT_CARD_GAP = hs(8);
export const PRODUCT_CARD_WIDTH =
  (SCREEN_W - hs(16) * 2 - PRODUCT_CARD_GAP * (PRODUCT_CARD_COLUMNS - 1)) / PRODUCT_CARD_COLUMNS;

/** Mart product grids use the same 3-up rhythm as every other product surface. */
export const MART_GRID_COLUMNS = PRODUCT_CARD_COLUMNS;
export const MART_GRID_CARD_WIDTH = PRODUCT_CARD_WIDTH;

/** Baseline of the responsive scale (`hs`/`vs`), in dp. */
const BASELINE_W = 375;
/** Grid gutter and card gap, at the baseline width. */
const GUTTER_AT_BASELINE = 12;
const GAP_AT_BASELINE = 8;
/** Cards one viewport shows on a peek rail: three full cards plus the fourth card's edge. */
const RAIL_VISIBLE_CARDS = 3.15;

export interface GridMetrics {
  /** Horizontal padding of the grid row. */
  gutter: number;
  /** Gap between cards, horizontally and vertically. */
  gap: number;
  /** Whole-pixel card width so a row never overflows its container. */
  itemWidth: number;
}

/** Card metrics for a `columns`-up grid inside `width` dp of container. */
export function gridMetrics(width: number, columns = PRODUCT_CARD_COLUMNS): GridMetrics {
  const scale = width / BASELINE_W;
  const gutter = GUTTER_AT_BASELINE * scale;
  const gap = GAP_AT_BASELINE * scale;
  const itemWidth = Math.floor((width - gutter * 2 - gap * (columns - 1)) / columns);
  return { gutter, gap, itemWidth };
}

/** Reactive `columns`-up grid metrics; use the same object for padding, gap and card width. */
export function useGridMetrics(columns = PRODUCT_CARD_COLUMNS): GridMetrics {
  const { width } = useWindowDimensions();
  return gridMetrics(width, columns);
}

/** Whole-pixel card width for a vertical listing grid. */
export function useGridItemWidth(columns = PRODUCT_CARD_COLUMNS): number {
  const { width } = useWindowDimensions();
  return gridMetrics(width, columns).itemWidth;
}

/** One rail card width that leaves the next card peeking in from the right edge. */
export function railCardWidth(width: number): number {
  const scale = width / BASELINE_W;
  const gutter = GUTTER_AT_BASELINE * scale;
  const gap = GAP_AT_BASELINE * scale;
  return Math.floor((width - gutter - gap * 3) / RAIL_VISIBLE_CARDS);
}

/** Reactive horizontal-carousel card width (~3.15 cards visible). */
export function useRailCardWidth(): number {
  const { width } = useWindowDimensions();
  return railCardWidth(width);
}
