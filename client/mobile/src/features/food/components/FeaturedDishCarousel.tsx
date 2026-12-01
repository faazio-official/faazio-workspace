import React, { memo, useCallback } from 'react';
import { StyleSheet } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { hs, vs } from '@/utils/responsive';
import type { SpecialDish } from '../types';
import SpecialDishCard from './SpecialDishCard';

interface FeaturedDishCarouselProps {
  dishes: SpecialDish[];
  onPress?: (dish: SpecialDish) => void;
  onAdd?: (dish: SpecialDish) => void;
  onIncrement?: (dish: SpecialDish) => void;
  onDecrement?: (dish: SpecialDish) => void;
}

/**
 * "Today's Special Near You" — horizontal rail of compact square-image cards.
 */
const FeaturedDishCarousel = memo(function FeaturedDishCarousel({
  dishes,
  onPress,
  onAdd,
  onIncrement,
  onDecrement,
}: FeaturedDishCarouselProps) {
  const renderItem = useCallback(
    ({ item }: { item: SpecialDish }) => (
      <SpecialDishCard
        dish={item}
        onPress={onPress}
        onAdd={onAdd}
        onIncrement={onIncrement}
        onDecrement={onDecrement}
      />
    ),
    [onPress, onAdd, onIncrement, onDecrement],
  );

  return (
    <FlashList
      data={dishes}
      keyExtractor={(item) => item.id}
      renderItem={renderItem}
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.content}
      bounces={false}
    />
  );
});

export default FeaturedDishCarousel;

const styles = StyleSheet.create({
  content: {
    paddingLeft: hs(12),
    paddingRight: hs(4),
    paddingBottom: vs(8),
    gap: hs(8),
  },
});
