import React, { memo, useCallback } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { hs, vs } from '@/utils/responsive';
import { useRailCardWidth } from '@/theme/cards';
import type { MartDeal } from '../../types';
import MartSectionHeader from './MartSectionHeader';
import MartDealCard from './MartDealCard';
import { useInlineAdTracking } from '@/hooks/useInlineAdTracking';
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

/**
 * Mart deals rail. The server can inject inline sponsored cards into the rows (0208); this rail
 * reports an impression only when such a card actually scrolls into view, and a click on the tap or the
 * quick-add with the token the row was served with.
 */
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
  const { onViewableItemsChanged, viewabilityConfig, reportClick } =
    useInlineAdTracking<MartDeal>(onItemView);

  const renderCard = useCallback(
    ({ item }: { item: MartDeal }) => (
      <MartDealCard
        image={item.imageUrl}
        name={localizedName(item, language)}
        price={item.price}
        originalPrice={item.originalPrice}
        unit={item.size}
        hasOptions={Boolean(item.hasVariants)}
        width={cardWidth}
        quantity={quantityOf?.(item.id) ?? 0}
        isSponsored={item.isSponsored}
        slotId={item.slotId}
        impressionToken={item.impressionToken}
        onPress={() => {
          reportClick(item);
          onDealPress?.(item);
        }}
        onAdd={
          onAdd
            ? () => {
                reportClick(item);
                onAdd(item);
              }
            : undefined
        }
        onIncrement={onIncrement ? () => onIncrement(item.id) : undefined}
        onDecrement={onDecrement ? () => onDecrement(item.id) : undefined}
      />
    ),
    [onDealPress, language, cardWidth, quantityOf, onAdd, onIncrement, onDecrement, reportClick],
  );

  return (
    <View style={styles.wrap}>
      <MartSectionHeader title={title} onViewAll={onViewAll} />
      <FlatList
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scroll}
        testID="deals-of-day-rail"
        data={deals}
        keyExtractor={(deal) => deal.id}
        renderItem={renderCard}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={viewabilityConfig}
      />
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
