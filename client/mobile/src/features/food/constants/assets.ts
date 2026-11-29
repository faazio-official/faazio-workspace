/**
 * Network fallbacks. Used when a web image fails to load. Kept in the same
 * shape so consuming components can swap transparently.
 *
 * The URLs live in `@data/home/sdui` (`sduiPosterFallbacks`) so there is one
 * poster owner for every surface; this module only names them for Food.
 */
import { sduiPosterFallbacks } from '@data/home/sdui';

export const FALLBACK_RESTAURANT_IMAGE = sduiPosterFallbacks.foodRestaurant;

export const FALLBACK_DISH_IMAGE = sduiPosterFallbacks.foodDish;
