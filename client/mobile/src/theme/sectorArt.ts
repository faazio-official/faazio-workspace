import type { ImageSourcePropType } from 'react-native';
import type { AppBrand } from '@data/types';
import martArt from '@/assets/sectors/mart.png';
import foodArt from '@/assets/sectors/food.png';
import pharmaArt from '@/assets/sectors/pharma.png';

/** Transparent cutouts for the Home sector tiles. Swap the PNGs to restyle. */
export const SECTOR_ART: Record<AppBrand, ImageSourcePropType> = {
  MART: martArt,
  FOOD: foodArt,
  PHARMA: pharmaArt,
};

export interface DefaultSectorTile {
  id: string;
  label: string;
  app: AppBrand;
}

/**
 * The app's own three sector tiles. The Home header draws this strip whenever the published
 * `header_theme.sector_tiles` carries no enabled tile, so the Mart | Food | Pharma entry points are
 * always present without any `@data/*` fixture fallback.
 */
export const DEFAULT_SECTOR_TILES: readonly DefaultSectorTile[] = [
  { id: 'mart', label: 'Mart', app: 'MART' },
  { id: 'food', label: 'Food', app: 'FOOD' },
  { id: 'pharma', label: 'Pharma', app: 'PHARMA' },
];
