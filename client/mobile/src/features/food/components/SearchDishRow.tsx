import React, { memo, useCallback } from 'react';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { dishToProduct } from '@data/food/specials';
import { useCartStore } from '@/state/cartStore';
import { useQuickAdd } from '@/hooks/useQuickAdd';
import type { RootStackParamList } from '@/navigation/types';
import type { SpecialDish } from '../types';
import MenuItemRow from './MenuItemRow';

/**
 * One Food search result, drawn with the same wide dish row the restaurant page renders, so a
 * searched dish carries its veg mark, restaurant, description, price and Add — not the compact
 * product card the Mart results use. The Add runs the shared quick-add flow, which opens the dish's
 * approved extras first and then adds it.
 */
const SearchDishRow = memo(function SearchDishRow({ dish }: { dish: SpecialDish }) {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const updateQuantity = useCartStore((s) => s.updateQuantity);
  const { request } = useQuickAdd();

  const open = useCallback(() => {
    navigation.navigate('ProductDetail', { product: dishToProduct(dish) });
  }, [navigation, dish]);

  const add = useCallback(() => {
    void request({
      id: dish.id,
      name: dish.dishName,
      price: dish.price,
      emoji: 'dining',
      app: 'FOOD',
      restaurantId: dish.restaurantId,
    });
  }, [request, dish]);

  const increment = useCallback(() => void updateQuantity(dish.id, 1), [updateQuantity, dish.id]);
  const decrement = useCallback(() => void updateQuantity(dish.id, -1), [updateQuantity, dish.id]);

  // A primitive selector, so an add repaints this row only — never the whole result list.
  const quantity = useCartStore(
    (s) => s.cart.find((entry) => entry.id === dish.id)?.quantity ?? 0,
  );

  return (
    <MenuItemRow
      dish={dish}
      quantity={quantity}
      onPress={open}
      onAdd={add}
      onIncrement={increment}
      onDecrement={decrement}
    />
  );
});

export default SearchDishRow;
