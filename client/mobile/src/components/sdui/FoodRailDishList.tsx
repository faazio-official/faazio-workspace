import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  TouchableOpacity,
  View,
  type ListRenderItemInfo,
} from 'react-native';
import { hs, vs } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import AppText from '@/components/AppText';
import { gateway } from '@/services/api/GatewayClient';
import { useCartStore } from '@/state/cartStore';
import { requestQuickAdd } from '@/services/quickAdd';
import { localizedDishName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import { useRefreshStore } from '@/state/refreshStore';
import { parentRamp } from '@/theme/brandTokens';
import MenuItemRow from '@/features/food/components/MenuItemRow';
import { sectionDishes } from '@/features/food/services/restaurantFeedService';
import type { SpecialDish } from '@data/types';

interface FoodRailDishListProps {
  /** The SDUI section whose full list this is. */
  sectionId?: string | undefined;
  /** The rail's row ids, in the order the shopper just saw them. */
  dishIds?: string[] | undefined;
  onDishPress: (dish: SpecialDish) => void;
}

/**
 * The full vertical dish list of one Food SDUI rail — what a Food rail's "View all" opens. It
 * resolves the section's dishes from the Food SDUI document (`GET /sdui/food`) and renders them with
 * the same `MenuItemRow` the restaurant menu uses, with the shared quick-add and cart stepper.
 *
 * It lives under components/sdui so the ecommerce entry screen (Deals Landing) can render it without
 * importing the Food feature directly, which the dependency boundaries forbid.
 */
export function FoodRailDishList({ sectionId, dishIds, onDishPress }: FoodRailDishListProps) {
  const language = useLanguageStore((s) => s.language);
  const updateQuantity = useCartStore((s) => s.updateQuantity);
  const [dishes, setDishes] = useState<SpecialDish[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  // A usable fix (or a pull) bumps the shared `food` counter: the list re-reads with the
  // shopper's coordinate so the 25 km radius applies here too.
  const foodTick = useRefreshStore((s) => s.food);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setFailed(false);
    gateway
      .getFoodFeed()
      .then((sections) => {
        if (!active) return;
        const wanted = dishIds ?? [];
        const section =
          (sectionId ? sections.find((row) => row.id === sectionId) : undefined) ??
          sections.find((row) => (row.dishes ?? []).some((dish) => wanted.includes(dish.id)));
        const rows = section ? sectionDishes(section) : [];
        const ordered =
          wanted.length > 0
            ? wanted
                .map((id) => rows.find((dish) => dish.id === id))
                .filter((dish): dish is SpecialDish => Boolean(dish))
            : rows;
        setDishes(ordered);
      })
      .catch(() => {
        if (active) {
          setDishes([]);
          setFailed(true);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [sectionId, dishIds, retry, foodTick]);

  // Non-reactive on purpose: each row reads its own cart line; a tap must not re-render the list.
  const qtyOf = (id: string) => useCartStore.getState().cart.find((c) => c.id === id)?.quantity ?? 0;

  const addDish = useCallback(
    (dish: SpecialDish) => {
      void requestQuickAdd({
        id: dish.id,
        name: localizedDishName(dish, language),
        price: dish.price,
        emoji: 'dining',
        app: 'FOOD',
        restaurantId: dish.restaurantId,
      });
    },
    [language],
  );

  const renderDish = useCallback(
    ({ item }: ListRenderItemInfo<SpecialDish>) => (
      <MenuItemRow
        dish={item}
        quantity={qtyOf(item.id)}
        onPress={() => onDishPress(item)}
        onAdd={() => addDish(item)}
        onIncrement={() => updateQuantity(item.id, 1)}
        onDecrement={() => updateQuantity(item.id, -1)}
      />
    ),
    [onDishPress, addDish, updateQuantity],
  );

  if (loading) {
    return (
      <View style={styles.state}>
        <ActivityIndicator color={parentRamp.base} />
      </View>
    );
  }

  if (failed) {
    return (
      <View style={styles.state}>
        <AppText style={styles.title}>Couldn’t load dishes</AppText>
        <AppText style={styles.sub}>Please check your connection and try again.</AppText>
        <TouchableOpacity
          style={styles.retryBtn}
          onPress={() => setRetry((n) => n + 1)}
          accessibilityRole="button"
          accessibilityLabel="Retry loading dishes"
        >
          <AppText style={styles.retryText}>Try again</AppText>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <FlatList
      data={dishes}
      keyExtractor={(dish) => dish.id}
      renderItem={renderDish}
      contentContainerStyle={styles.list}
      showsVerticalScrollIndicator={false}
      ListEmptyComponent={
        <View style={styles.state}>
          <AppText style={styles.title}>No dishes right now</AppText>
          <AppText style={styles.sub}>Check back soon for new dishes.</AppText>
        </View>
      }
    />
  );
}

export default FoodRailDishList;

const styles = StyleSheet.create({
  list: {
    paddingHorizontal: hs(12),
    paddingTop: vs(12),
    paddingBottom: SPACE.LIST_BOTTOM,
  },
  state: {
    alignItems: 'center',
    paddingVertical: vs(60),
    paddingHorizontal: hs(24),
  },
  title: {
    fontSize: vs(13),
    fontWeight: '600',
    color: '#1E2022',
  },
  sub: {
    fontSize: vs(13),
    color: '#475569',
    fontWeight: '400',
    marginTop: vs(6),
    textAlign: 'center',
  },
  retryBtn: {
    minHeight: 44,
    marginTop: vs(14),
    paddingHorizontal: hs(20),
    borderRadius: 22,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryText: {
    fontSize: vs(14),
    fontWeight: '600',
    color: '#0F172A',
  },
});
