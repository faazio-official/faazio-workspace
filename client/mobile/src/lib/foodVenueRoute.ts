import type { StoreRecord } from '@data/directory/stores';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RootStackParamList } from '@/navigation/types';
import { storeToRestaurant } from '@/features/food/services/restaurantFeedService';

/**
 * Open one FOOD store's restaurant profile from a root-stack screen (the store-list page).
 *
 * The Food sub-app is a nested stack (`FoodApp → RestaurantProfile`), so the store row is mapped to
 * the restaurant model that route takes — the same route quick-add and Food search open. It lives
 * under `lib/` so `features/ecommerce` can open a Food venue without importing the Food feature
 * directly, which the dependency boundaries forbid.
 */
export function openFoodStore(
  navigation: NativeStackNavigationProp<RootStackParamList>,
  store: StoreRecord,
): void {
  const nav = navigation as unknown as { navigate: (name: string, params?: object) => void };
  nav.navigate('FoodApp', {
    screen: 'RestaurantProfile',
    params: { restaurant: storeToRestaurant(store) },
  });
}
