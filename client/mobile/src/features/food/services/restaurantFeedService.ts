import {
  gateway,
  GatewayHttpError,
  GatewayOfflineError,
  type CuisinePill,
  type DishCard,
  type ProductView,
} from '@/services/api/GatewayClient';
import type { StoreRecord } from '@data/directory/stores';
import type { SduiSection } from '@data/home/sdui';
import type { FoodType, FoodRestaurant } from '../types';
import type { SpecialDish } from '@data/types';
import { availabilityFields } from '@/lib/availability';

export interface RestaurantFeed {
  specials: SpecialDish[];
  /** Every section of the published Food layout, in the Studio's order (rails + hero). */
  sections: FoodFeedSection[];
  restaurants: FoodRestaurant[];
  /** Cuisine / category pills derived from the district's real ACTIVE dishes (`foodSpecials.cuisines`). */
  cuisines: CuisinePill[];
  topFoods: FoodType[];
  /**
   * True when the restaurant grid came back from the authoritative server (even when empty). False
   * when the read failed / offline. When true, the screen must NOT fall back to fixture venues on an
   * empty list — an all-delisted/state-filtered catalog should show an honest empty state, not stale
   * restaurants that open dead profiles.
   */
  vendorsAuthoritative: boolean;
  /** True when the Food SDUI feed answered, so an empty `specials`/`topFoods` rail is authoritative. */
  feedAuthoritative: boolean;
  /**
   * The gateway code of the failed `GET /sdui/food` (`sdui_unavailable` for a 503, `offline` when
   * the gateway is disabled), or null when the feed answered or the leg failed without an answer.
   * It is what turns an empty "Today's Special Near You" into a retry state instead of a claim that
   * the district has no specials.
   */
  feedErrorCode: string | null;
  /** The gateway code of a failed restaurant directory read, null when it answered. */
  vendorsErrorCode: string | null;
}

/** One compiled Food SDUI section (ID-only leaf + joined rows). */
export type FoodFeedSection = SduiSection & {
  products: ProductView[];
  stores?: StoreRecord[];
  /** Newest approved ACTIVE dishes of the shopper's district. */
  dishes?: DishCard[];
  /** Cuisine / category pills of the district. */
  cuisines?: CuisinePill[];
};

/** Map a server catalog row to the Food specials rail model (server money/image wins). */
export function productToDish(p: ProductView): SpecialDish {
  const dietary = String(p.attributes?.dietary ?? '');
  return {
    id: p.id,
    dishName: p.name,
    ...(p.nameTa ? { dishNameTa: p.nameTa } : {}),
    ...(p.descTa ? { descriptionTa: p.descTa } : {}),
    restaurant: p.shop ?? '',
    ...(p.storeId ? { restaurantId: p.storeId } : {}),
    price: p.price,
    mrp: p.originalPrice,
    image: p.image,
    isVeg: !/non-?veg/i.test(dietary),
    description: p.desc,
    rating: p.rating,
    ...availabilityFields(p),
  };
}

/**
 * The shop's declared diet (0211), or `undefined` when it declared none — so a store row written
 * before the diet existed keeps its `isVeg` reading instead of being forced to BOTH.
 */
function dietaryMode(s: StoreRecord): 'VEG' | 'NON_VEG' | 'BOTH' | undefined {
  const mode = s.dietaryMode;
  return mode === 'VEG' || mode === 'NON_VEG' || mode === 'BOTH' ? mode : undefined;
}

/**
 * Build a `FoodRestaurant` for a seller-owned FOOD `directory.stores` vendor — every Food restaurant,
 * including the ones that used to live in `directory.dining_venues` (dropped in 0206). The store id is
 * also a `directory.menus.venue_id`, so the menu resolves through `GET /stores/{id}/menu`.
 */
export function storeToRestaurant(s: StoreRecord): FoodRestaurant {
  const parsedDistance = s.distanceKm ?? parseFloat(s.distance);
  return {
    id: s.id,
    name: s.name,
    ...(s.nameTa ? { nameTa: s.nameTa } : {}),
    image: s.coverImage,
    rating: s.rating ?? 0,
    ratingCount: s.reviewsCount ?? 0,
    distance: Number.isFinite(parsedDistance) ? parsedDistance : 0,
    priceForTwo: 0,
    cuisine: s.categories.join(' • '),
    cuisines: s.categories,
    neighborhood: s.address ?? '',
    offerTag: s.offerTag,
    address: s.address ?? '',
    ...(s.fssaiNumber ? { fssaiNumber: s.fssaiNumber } : {}),
    latitude: s.latitude ?? 0,
    longitude: s.longitude ?? 0,
    isFavourite: false,
    // 0211: the shop's own diet is the authority when it declared one; `isVeg` is the older flag a
    // shop written before the diet existed still carries.
    ...(dietaryMode(s)
      ? {
          dietaryMode: dietaryMode(s),
          dietType:
            dietaryMode(s) === 'VEG' ? 'veg' : dietaryMode(s) === 'NON_VEG' ? 'nonveg' : 'both',
        }
      : { dietType: s.isVeg === undefined ? 'both' : s.isVeg ? 'veg' : 'nonveg' }),
    instantDelivery: s.instantDelivery ?? true,
    acceptsScheduledOrders: s.acceptsScheduledOrders ?? false,
    scheduleLeadTimeMinutes: s.scheduleLeadTimeMinutes ?? 60,
    scheduleSlots: s.scheduleSlots ?? [],
    openTime: s.openTime,
    closeTime: s.closeTime,
    ...(s.manualClosed !== undefined ? { manualClosed: s.manualClosed } : {}),
    ...(s.isOpen !== undefined ? { isOpen: s.isOpen } : {}),
  };
}

/**
 * Map one server `DishCard` (an ACTIVE `directory.menus` row of a live store in the shopper's
 * district) onto the rail's `SpecialDish`. Menu rows carry no rating/cuisine of their own, so only
 * the fields the server actually owns are set.
 */
export function dishCardToDish(d: DishCard): SpecialDish {
  return {
    id: d.id,
    dishName: d.name,
    ...(d.nameTa ? { dishNameTa: d.nameTa } : {}),
    restaurant: d.venue ?? '',
    restaurantId: d.venueId,
    price: d.price,
    ...(d.originalPrice ? { mrp: d.originalPrice } : {}),
    image: d.image ?? '',
    isVeg: d.isVeg ?? true,
    description: '',
    ...(d.cuisine ? { cuisine: d.cuisine } : {}),
    ...(d.rating ? { rating: d.rating } : {}),
    // The menu taxonomy the gateway resolved (0124) and the seller's stock flag: a home card shows
    // the section its dish came from, and "Sold out" instead of an Add the kitchen cannot take.
    ...(d.sectionId ? { sectionId: d.sectionId } : {}),
    ...(d.sectionName ? { sectionName: d.sectionName } : {}),
    ...(d.subCategoryId ? { subCategoryId: d.subCategoryId } : {}),
    ...(d.subCategoryName ? { subCategoryName: d.subCategoryName } : {}),
    inStock: d.inStock !== false,
    ...availabilityFields(d),
  };
}

/**
 * One Food SDUI section's dish rows: the server-joined `products` (legacy Food rails) first, then the
 * compiled `dishes` the catalog join did not already carry, de-duplicated by id so a product rail and
 * a dish rail never draw two cards for one dish.
 */
export function sectionDishes(section: FoodFeedSection): SpecialDish[] {
  const joined = (section.products ?? []).map(productToDish);
  const seen = new Set(joined.map((dish) => dish.id));
  const newest = (section.dishes ?? [])
    .filter((dish) => !seen.has(dish.id))
    .map(dishCardToDish);
  return [...joined, ...newest];
}

/**
 * Food-first home feed. Online, every rail is server-derived:
 * - the restaurant grid from the authoritative `GET /stores?app=FOOD` read (`is_live`-filtered
 *   server-side), the single restaurant source since `directory.dining_venues` was dropped (0206),
 * - "Today's Special" from the `foodSpecials` joined products, then the newest approved dishes of
 *   the shopper's district (`foodSpecials.dishes`) the catalog join did not already carry,
 * - the cuisine pill rail from the district's real ACTIVE dishes (`foodSpecials.cuisines`),
 * - the hero only from the published `food`/`food` promo widget.
 * The grid is ordered by rating (null/0 last), then name. A network/HTTP error leaves the affected
 * read out (honest empty state) — there is no bundled fixture to substitute while the gateway is
 * enabled. When the gateway is disabled the feed is empty (offline shell) rather than a bundled demo
 * catalog.
 */
/**
 * "What's on your mind?" rows, derived from the district's real ACTIVE dish cards: one entry per
 * cuisine carrying a real dish image, the average dish rating and the veg/non-veg mix. An empty
 * district yields no rows — the rail hides instead of showing authored categories.
 */
function mindFoods(dishes: DishCard[]): FoodType[] {
  const groups = new Map<string, { dishes: DishCard[]; veg: number; nonVeg: number }>();
  for (const dish of dishes) {
    const label = (dish.cuisine ?? '').trim();
    if (!label) continue;
    const group = groups.get(label) ?? { dishes: [], veg: 0, nonVeg: 0 };
    group.dishes.push(dish);
    if (dish.isVeg === true) group.veg += 1;
    else if (dish.isVeg === false) group.nonVeg += 1;
    groups.set(label, group);
  }
  return [...groups.entries()]
    .sort((a, b) => b[1].dishes.length - a[1].dishes.length)
    .slice(0, 8)
    .map(([label, group]) => {
      const rated = group.dishes.filter((d) => typeof d.rating === 'number' && d.rating > 0);
      const rating = rated.length
        ? rated.reduce((sum, d) => sum + (d.rating ?? 0), 0) / rated.length
        : 0;
      const dietType: FoodType['dietType'] =
        group.nonVeg > 0 && group.veg > 0 ? 'both' : group.nonVeg > 0 ? 'nonveg' : group.veg > 0 ? 'veg' : 'both';
      return {
        id: `mind-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        name: label,
        image: group.dishes.find((d) => d.image)?.image ?? '',
        rating: Math.round(rating * 10) / 10,
        dietType,
      };
    });
}

export async function fetchRestaurantFeed(): Promise<RestaurantFeed> {
  const offline = !gateway.remoteEnabled;
  if (offline) {
    return {
      specials: [],
      sections: [],
      restaurants: [],
      topFoods: [],
      cuisines: [],
      vendorsAuthoritative: false,
      feedAuthoritative: false,
      feedErrorCode: 'offline',
      vendorsErrorCode: 'offline',
    };
  }

  // Independent legs — one failing route never blanks the whole feed (Mart W43 pattern). A failed
  // leg keeps its gateway code so the screen can say *why* a rail is empty and offer the retry.
  const foodLeg = gateway
    .getFoodFeed()
    .then((rows) => ({ rows, code: null as string | null }))
    .catch((err: unknown) => ({ rows: null, code: gatewayErrorCode(err) }));

  let stores: StoreRecord[] = [];
  let storesAuthoritative = false;
  let storesErrorCode: string | null = null;
  await gateway
    .fetchStores('FOOD')
    .then((rows) => {
      stores = rows;
      storesAuthoritative = true;
    })
    .catch((err: unknown) => {
      // Server-only read failed: keep the grid empty, never a stale fixture.
      storesErrorCode = gatewayErrorCode(err);
    });

  const food = await foodLeg;
  const feedAuthoritative = food.rows !== null;
  const foodFeed = food.rows ?? [];

  const specials = foodFeed.find((s) => (s.id as string) === 'foodSpecials');

  // Restaurant grid: the server's FOOD stores, rated first (null/0 last), then by name. The list is
  // one id space by construction, so no cross-table de-duplication is needed.
  const vendors = stores
    .map(storeToRestaurant)
    .sort((a, b) => b.rating - a.rating || a.name.localeCompare(b.name));

  // Specials: the server-joined `foodSpecials` rows (money/image/rating from the gateway), then the
  // newest approved dishes of the shopper's district that the join did not carry. An empty pair is
  // an honest empty rail online, never an authored fixture list.
  const joinedSpecials = (specials?.products ?? []).map(productToDish);
  const joinedIds = new Set(joinedSpecials.map((d) => d.id));
  const newestDishes = (specials?.dishes ?? [])
    .filter((d) => !joinedIds.has(d.id))
    .map(dishCardToDish);
  const specialDishes = feedAuthoritative ? [...joinedSpecials, ...newestDishes] : [];

  return {
    specials: specialDishes,
    sections: feedAuthoritative ? foodFeed : [],
    restaurants: vendors,
    cuisines: feedAuthoritative ? (specials?.cuisines ?? []) : [],
    // "What's on your mind?" is the district's real ACTIVE dish cards grouped by cuisine — no
    // authored category list, and an honest empty when the feed has no dishes.
    topFoods: feedAuthoritative ? mindFoods(specials?.dishes ?? []) : [],
    vendorsAuthoritative: storesAuthoritative,
    feedAuthoritative,
    feedErrorCode: food.code,
    vendorsErrorCode: storesErrorCode,
  };
}

/**
 * The envelope code a rejected leg carries — `sdui_unavailable` for a 503, `offline` when the
 * gateway is disabled — or null for a transport error the phone never got an answer for.
 */
function gatewayErrorCode(reason: unknown): string | null {
  if (reason instanceof GatewayHttpError) return reason.code ?? `http_${reason.status}`;
  if (reason instanceof GatewayOfflineError) return 'offline';
  return null;
}
