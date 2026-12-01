import { hs, SCREEN_W } from '@/utils/responsive';

/**
 * One product-card size for every feed surface: the 3-up grid width.
 * Horizontal product rails reuse the same width and a 1:1 image so grid and
 * rail cards stay visually identical.
 */
export const PRODUCT_CARD_COLUMNS = 3;
export const PRODUCT_CARD_GAP = hs(8);
export const PRODUCT_CARD_WIDTH =
  (SCREEN_W - hs(16) * 2 - PRODUCT_CARD_GAP * (PRODUCT_CARD_COLUMNS - 1)) / PRODUCT_CARD_COLUMNS;

/**
 * Mart product grids (vendor "All Products", Daily Essentials landing) are denser than the
 * shared 3-up feed: 4 cards per row. Rails keep `PRODUCT_CARD_WIDTH` so horizontal rails still
 * show 3 *visible* cards.
 */
export const MART_GRID_COLUMNS = 4;
export const MART_GRID_CARD_WIDTH =
  (SCREEN_W - hs(16) * 2 - PRODUCT_CARD_GAP * (MART_GRID_COLUMNS - 1)) / MART_GRID_COLUMNS;

