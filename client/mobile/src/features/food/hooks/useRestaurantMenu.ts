import { useEffect, useState } from 'react';
import type { SpecialDish } from '@data/types';
import { gateway, type MenuDish } from '@/services/api/GatewayClient';
import type { FoodRestaurant } from '../types';
import { availabilityFields } from '@/lib/availability';

/** Map one durable `directory.menus` dish onto the app's `SpecialDish` card shape. */
function toSpecialDish(dish: MenuDish, restaurantId: string, restaurantName: string): SpecialDish {
  return {
    id: dish.id,
    dishName: dish.name,
    ...(dish.nameTa ? { dishNameTa: dish.nameTa } : {}),
    ...(dish.descTa ? { descriptionTa: dish.descTa } : {}),
    restaurant: restaurantName,
    restaurantId: restaurantId,
    price: dish.price,
    mrp: dish.mrp,
    image: dish.image ?? '',
    isVeg: dish.isVeg ?? true,
    description: dish.description ?? '',
    cuisine: dish.cuisine,
    rating: dish.rating,
    // The menu taxonomy the gateway resolved (0124): the screens group by section → sub-category in
    // the server's own sort order instead of guessing from the free-text cuisine.
    ...(dish.sectionId ? { sectionId: dish.sectionId } : {}),
    ...(dish.sectionName ? { sectionName: dish.sectionName } : {}),
    ...(dish.subCategoryId ? { subCategoryId: dish.subCategoryId } : {}),
    ...(dish.subCategoryName ? { subCategoryName: dish.subCategoryName } : {}),
    ...(dish.dietaryType ? { dietaryType: dish.dietaryType } : {}),
    ...(dish.attributeOptionIds?.length ? { attributeOptionIds: dish.attributeOptionIds } : {}),
    // The same facet selection resolved to group + label by the gateway, so the card and the dish
    // detail can badge "Grilled Chicken · Brioche" without a taxonomy read.
    ...(dish.attributes?.length ? { attributes: dish.attributes } : {}),
    // The seller's stock toggle travels with the dish: a sold-out row stays on the menu and shows
    // "Sold out" instead of an Add the kitchen cannot honour.
    inStock: dish.inStock !== false,
    ...(dish.storeSectionId ? { storeSectionId: dish.storeSectionId } : {}),
    ...(dish.storeSectionName ? { storeSectionName: dish.storeSectionName } : {}),
    ...(dish.variantGroups?.length ? { variantGroups: dish.variantGroups } : {}),
    ...(dish.modifierGroups?.length ? { modifierGroups: dish.modifierGroups } : {}),
    ...availabilityFields(dish),
  };
}

export interface RestaurantMenuState {
  /** The venue's durable dishes as served by the gateway (`[]` until loaded / offline). */
  menu: SpecialDish[];
  /** True while the remote menu is in flight, so an honest empty state is not flashed first. */
  loading: boolean;
}

/**
 * The restaurant's menu, server-only from `directory.menus` (`GET /stores/{id}/menu`) through
 * `GatewayClient.fetchMenu`. No `@data` fixture is substituted: a live `[]` is the restaurant's real
 * menu, and a failed/offline read shows an honest empty menu instead of mock dishes.
 *
 * Festival discounts are deliberately NOT overlaid here: `promo.festival_optins` keys on
 * `catalog.products.product_id` and checkout never settles a discount for a `directory.menus` row, so a
 * menu-dish discount would be display-only (a price the cart can't honour). Discounted menu
 * dishes instead carry their own authored `mrp_paisa > price_paisa` strike (migration 0022).
 */
export function useRestaurantMenu(restaurant: FoodRestaurant): RestaurantMenuState {
  const [menu, setMenu] = useState<SpecialDish[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setMenu([]);
    setLoading(true);
    gateway
      .fetchMenu(restaurant.id)
      .then((dishes) => {
        if (!active) return;
        // Authoritative: an empty live list is the venue's real menu (seller emptied it).
        setMenu(dishes.map((d) => toSpecialDish(d, restaurant.id, restaurant.name)));
      })
      .catch(() => {
        // Offline / HTTP error: show the honest empty menu, never fixture dishes.
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [restaurant.id, restaurant.name]);

  return { menu, loading };
}
