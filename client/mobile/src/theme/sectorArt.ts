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
