import React, { memo, useCallback, useEffect, useRef } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { hs, vs } from '@/utils/responsive';
import { useRailCardWidth } from '@/theme/cards';
import type { MartDeal } from '../../types';
import MartSectionHeader from './MartSectionHeader';
import MartDealCard from './MartDealCard';
import { localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';

interface DealsOfDayRailProps {
  deals: MartDeal[];
  /** The authored section headline; defaults to the legacy "Deals of the Day" label. */
  title?: string;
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
  title = 'Deals of the Day',
  onDealPress,
  onViewAll,
  quantityOf,
  onAdd,
  onIncrement,
  onDecrement,
  onItemView,
}: DealsOfDayRailProps) {
  const language = useLanguageStore((s) => s.language);
  const cardWidth = useRailCardWidth();
  const viewedRef = useRef(false);
  useEffect(() => {
    if (viewedRef.current || deals.length === 0) return;
    viewedRef.current = true;
    deals.forEach((deal) => onItemView?.(deal));
  }, [deals, onItemView]);

  const renderCard = useCallback(
    (item: MartDeal) => (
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
        onPress={() => onDealPress?.(item)}
        onAdd={onAdd ? () => onAdd(item) : undefined}
        onIncrement={onIncrement ? () => onIncrement(item.id) : undefined}
        onDecrement={onDecrement ? () => onDecrement(item.id) : undefined}
      />
    ),
    [onDealPress, language, cardWidth, quantityOf, onAdd, onIncrement, onDecrement],
  );

  return (
    <View style={styles.wrap}>
      <MartSectionHeader title={title} onViewAll={onViewAll} />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scroll}
        testID="deals-of-day-rail"
      >
        {deals.map(renderCard)}
      </ScrollView>
    </View>
  );
});

export default DealsOfDayRail;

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
