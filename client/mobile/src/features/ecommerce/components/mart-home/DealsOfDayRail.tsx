import React, { memo, useCallback, useEffect, useRef } from 'react';
import { View, StyleSheet } from 'react-native';
import { hs, vs } from '@/utils/responsive';
import { MART_GRID_CARD_WIDTH, MART_GRID_COLUMNS, PRODUCT_CARD_GAP } from '@/theme/cards';
import type { MartDeal } from '../../types';
import MartSectionHeader from './MartSectionHeader';
import MartDealCard from './MartDealCard';
import { localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';

interface DealsOfDayRailProps {
  deals: MartDeal[];
  onDealPress?: (deal: MartDeal) => void;
  onViewAll?: () => void;
  quantityOf?: (id: string) => number;
  onAdd?: (deal: MartDeal) => void;
  onIncrement?: (id: string) => void;
  onDecrement?: (id: string) => void;
  /** Passive impression callback, fired once per card that scrolls into view (caller dedupes). */
  onItemView?: (deal: MartDeal) => void;
}

const DealsOfDayRail = memo(function DealsOfDayRail({
  deals,
  onDealPress,
  onViewAll,
  quantityOf,
  onAdd,
  onIncrement,
  onDecrement,
  onItemView,
}: DealsOfDayRailProps) {
  const language = useLanguageStore((s) => s.language);
  const viewedRef = useRef(false);
  useEffect(() => {
    if (viewedRef.current || deals.length === 0) return;
    viewedRef.current = true;
    deals.forEach((deal) => onItemView?.(deal));
  }, [deals, onItemView]);

  const renderItem = useCallback(
    ({ item }: { item: MartDeal }) => (
      <MartDealCard
        image={item.imageUrl}
        name={localizedName(item, language)}
        price={item.price}
        originalPrice={item.originalPrice}
        unit={item.size}
        width={MART_GRID_CARD_WIDTH}
        quantity={quantityOf?.(item.id) ?? 0}
        onPress={() => onDealPress?.(item)}
        onAdd={onAdd ? () => onAdd(item) : undefined}
        onIncrement={onIncrement ? () => onIncrement(item.id) : undefined}
        onDecrement={onDecrement ? () => onDecrement(item.id) : undefined}
        style={styles.gridCard}
      />
    ),
    [onDealPress, language, quantityOf, onAdd, onIncrement, onDecrement],
  );

  return (
    <View style={styles.wrap}>
      <MartSectionHeader title="Deals of the Day" onViewAll={onViewAll} />
      <View style={styles.grid}>
        {deals.map((item) => (
          <View key={item.id}>{renderItem({ item })}</View>
        ))}
      </View>
    </View>
  );
});

export default DealsOfDayRail;

const styles = StyleSheet.create({
  wrap: {
    paddingVertical: vs(8),
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: hs(12),
    columnGap: PRODUCT_CARD_GAP,
    rowGap: vs(8),
  },
  gridCard: {
    marginRight: 0,
  },
});
