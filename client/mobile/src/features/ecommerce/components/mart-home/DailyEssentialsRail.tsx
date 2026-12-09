import React, { memo, useCallback, useEffect, useRef } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { hs, vs } from '@/utils/responsive';
import { useRailCardWidth } from '@/theme/cards';
import type { MartEssential } from '../../types';
import MartSectionHeader from './MartSectionHeader';
import MartDealCard from './MartDealCard';
import { localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';

interface DailyEssentialsRailProps {
  items: MartEssential[];
  /** The authored section headline; defaults to the legacy "Daily Essentials" label. */
  title?: string;
  onItemPress?: (item: MartEssential) => void;
  onViewAll?: () => void;
  quantityOf?: (id: string) => number;
  onAdd?: (item: MartEssential) => void;
  onIncrement?: (id: string) => void;
  onDecrement?: (id: string) => void;
  /** Passive impression callback, fired once per card that scrolls into view (caller dedupes). */
  onItemView?: (item: MartEssential) => void;
}

const DailyEssentialsRail = memo(function DailyEssentialsRail({
  items,
  title = 'Daily Essentials',
  onItemPress,
  onViewAll,
  quantityOf,
  onAdd,
  onIncrement,
  onDecrement,
  onItemView,
}: DailyEssentialsRailProps) {
  const language = useLanguageStore((s) => s.language);
  const cardWidth = useRailCardWidth();
  const viewedRef = useRef(false);
  useEffect(() => {
    if (viewedRef.current || items.length === 0) return;
    viewedRef.current = true;
    items.forEach((item) => onItemView?.(item));
  }, [items, onItemView]);

  const renderCard = useCallback(
    (item: MartEssential) => (
      <MartDealCard
        key={item.id}
        image={item.imageUrl}
        name={localizedName(item, language)}
        price={item.price}
        originalPrice={item.originalPrice}
        unit={item.size}
        hasOptions={Boolean(item.hasVariants)}
        width={cardWidth}
        quantity={quantityOf?.(item.id) ?? 0}
        onPress={() => onItemPress?.(item)}
        onAdd={onAdd ? () => onAdd(item) : undefined}
        onIncrement={onIncrement ? () => onIncrement(item.id) : undefined}
        onDecrement={onDecrement ? () => onDecrement(item.id) : undefined}
      />
    ),
    [onItemPress, language, cardWidth, quantityOf, onAdd, onIncrement, onDecrement],
  );

  return (
    <View style={styles.wrap}>
      <MartSectionHeader title={title} onViewAll={onViewAll} />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scroll}
        testID="daily-essentials-rail"
      >
        {items.map(renderCard)}
      </ScrollView>
    </View>
  );
});

export default DailyEssentialsRail;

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
