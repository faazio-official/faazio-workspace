import type { SpecialDish } from '../types';

/**
 * Free-text match for the Food home header search. Searches the fields a shopper can see on a dish
 * card, in both languages, so a query like "biryani" or "dosa" narrows the "Today's Special" rail as
 * well as the restaurant grid. Empty query matches everything.
 */
export function dishMatchesQuery(dish: SpecialDish, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const fields = [dish.dishName, dish.dishNameTa, dish.cuisine, dish.restaurant, dish.restaurantTa, dish.description, dish.descriptionTa];
  return fields.some((value) => typeof value === 'string' && value.toLowerCase().includes(needle));
}
