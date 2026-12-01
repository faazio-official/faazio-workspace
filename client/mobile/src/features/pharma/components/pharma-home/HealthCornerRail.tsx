import React, { memo } from 'react';
import { View, StyleSheet } from 'react-native';
import { vs } from '@/utils/responsive';
import type { PharmaHealthCornerArticle } from '../../types';
import PharmaSectionHeader from './PharmaSectionHeader';
import PharmaGrid, { usePharmaGridItemWidth } from './PharmaGrid';
import HealthCornerCard from './cards/HealthCornerCard';

interface HealthCornerRailProps {
  items: PharmaHealthCornerArticle[];
  onPress?: (item: PharmaHealthCornerArticle) => void;
  onViewAll?: () => void;
}

const HealthCornerRail = memo(function HealthCornerRail({
  items,
  onPress,
  onViewAll,
}: HealthCornerRailProps) {
  const itemWidth = usePharmaGridItemWidth();
  return (
    <View style={styles.wrap}>
      <PharmaSectionHeader title="Health Corner" onViewAll={onViewAll} />
      <PharmaGrid>
        {items.map((item) => (
          <HealthCornerCard
            key={item.id}
            item={item}
            width={itemWidth}
            onPress={onPress ? () => onPress(item) : undefined}
          />
        ))}
      </PharmaGrid>
    </View>
  );
});

export default HealthCornerRail;

const styles = StyleSheet.create({
  wrap: {
    paddingVertical: vs(8),
  },
});
