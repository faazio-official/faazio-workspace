import React, { memo, useCallback } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { hs, vs } from '@/utils/responsive';
import { useRailCardWidth } from '@/theme/cards';
import type { PharmaPopularMedicine } from '../../types';
import PharmaSectionHeader from './PharmaSectionHeader';
import PopularMedicineCard from './cards/PopularMedicineCard';

interface PopularMedicinesRailProps {
  items: PharmaPopularMedicine[];
  onPress?: (item: PharmaPopularMedicine) => void;
  onAdd?: (item: PharmaPopularMedicine) => void;
  quantityOf?: (id: string) => number;
  onIncrement?: (item: PharmaPopularMedicine) => void;
  onDecrement?: (item: PharmaPopularMedicine) => void;
  onViewAll?: () => void;
}

/** Horizontal peek rail — ~3.15 cards visible so the next one edges in from the right. */
const PopularMedicinesRail = memo(function PopularMedicinesRail({
  items,
  onPress,
  onAdd,
  quantityOf,
  onIncrement,
  onDecrement,
  onViewAll,
}: PopularMedicinesRailProps) {
  const cardWidth = useRailCardWidth();

  const renderCard = useCallback(
    (item: PharmaPopularMedicine) => (
      <PopularMedicineCard
        key={item.id}
        item={item}
        width={cardWidth}
        quantity={quantityOf?.(item.id) ?? 0}
        onPress={() => onPress?.(item)}
        onAdd={onAdd ? () => onAdd(item) : undefined}
        onIncrement={onIncrement ? () => onIncrement(item) : undefined}
        onDecrement={onDecrement ? () => onDecrement(item) : undefined}
      />
    ),
    [cardWidth, quantityOf, onPress, onAdd, onIncrement, onDecrement],
  );

  return (
    <View style={styles.wrap}>
      <PharmaSectionHeader title="Popular Medicines" onViewAll={onViewAll} />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scroll}
        testID="popular-medicines-rail"
      >
        {items.map(renderCard)}
      </ScrollView>
    </View>
  );
});

export default PopularMedicinesRail;

const styles = StyleSheet.create({
  wrap: {
    paddingVertical: vs(8),
  },
  scroll: {
    paddingHorizontal: hs(12),
    paddingBottom: vs(4),
    gap: hs(8),
  },
});
