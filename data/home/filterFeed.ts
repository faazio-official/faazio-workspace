/**
 * @static Chip presentation only (label + accent). The Discover rail's rows are resolved on the
 * server from the chip's taxonomy leaves in the shopper's district — there is no authored pool.
 * See data/DATA_CONTROL.md.
 */

export interface FilterChip {
  id: string;
  label: string;
  accent: string;
}

export const filterChips: FilterChip[] = [
  { id: 'forYou', label: 'For You', accent: '#8B5CF6' },
  { id: 'trendy', label: 'Trendy', accent: '#8B5CF6' },
  { id: 'fashion', label: 'Fashion', accent: '#1627E9' },
  { id: 'homeAppliances', label: 'Home Appliances', accent: '#1627E9' },
  { id: 'fastFood', label: 'Fast Food', accent: '#C2410C' },
  { id: 'snacks', label: 'Snacks', accent: '#10B981' },
  { id: 'hotMeals', label: 'Hot Meals', accent: '#C2410C' },
  { id: 'skincare', label: 'Skincare', accent: '#0F766E' },
  { id: 'freshVeggies', label: 'Fresh Veggies', accent: '#10B981' },
  { id: 'coughSyrup', label: 'Cough Syrup', accent: '#0F766E' },
];

export type FilterChipId = (typeof filterChips)[number]['id'];
