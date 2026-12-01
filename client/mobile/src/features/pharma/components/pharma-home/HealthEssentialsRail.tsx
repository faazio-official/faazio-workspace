import React, { memo, useCallback } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { hs, vs } from '@/utils/responsive';
import { useRailCardWidth } from '@/theme/cards';
import type { PharmaHealthEssential } from '../../types';
import PharmaSectionHeader from './PharmaSectionHeader';
import HealthEssentialCard from './cards/HealthEssentialCard';

interface HealthEssentialsRailProps {
  items: PharmaHealthEssential[];
  onPress?: (item: PharmaHealthEssential) => void;
  onViewAll?: () => void;
}

/** Horizontal peek rail — ~3.15 cards visible so the next one edges in from the right. */
const HealthEssentialsRail = memo(function HealthEssentialsRail({
  items,
  onPress,
  onViewAll,
}: HealthEssentialsRailProps) {
  const cardWidth = useRailCardWidth();

  const renderCard = useCallback(
    (item: PharmaHealthEssential) => (
      <HealthEssentialCard
        key={item.id}
        item={item}
        width={cardWidth}
        onPress={() => onPress?.(item)}
      />
    ),
    [cardWidth, onPress],
  );

  return (
    <View style={styles.wrap}>
      <PharmaSectionHeader title="Health Essentials" onViewAll={onViewAll} />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scroll}
        testID="health-essentials-rail"
      >
        {items.map(renderCard)}
      </ScrollView>
    </View>
  );
});

export default HealthEssentialsRail;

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
