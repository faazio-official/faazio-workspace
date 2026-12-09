import React, { memo } from 'react';
import { View, StyleSheet } from 'react-native';
import { dealToProduct } from '@data/mart/deals';
import { PRODUCT_CARD_COLUMNS, useGridMetrics } from '@/theme/cards';
import { vs } from '@/utils/responsive';
import type { MartDeal } from '../../types';
import MartProductCard from '../../cards/MartProductCard';
import MartSectionHeader from './MartSectionHeader';

interface MartProductGridProps {
  deals: MartDeal[];
  /** The authored section headline; empty draws no header row. */
  title?: string;
  onViewAll?: () => void;
  onDealPress?: (deal: MartDeal) => void;
  onAdd?: (deal: MartDeal) => void;
  onIncrement?: (id: string) => void;
  onDecrement?: (id: string) => void;
}

/**
 * The Mart product grid: one wrapped grid of Mart cards for a `audienceGrid`/`chipGrid` section
 * whose rows the gateway already resolved. It is the ecommerce-local counterpart of Home's
 * `AudienceGridSection` (Mart must not import the Home sub-app) and draws the section's own
 * authored title, CTA and rows — never a fixed list.
 */
const MartProductGrid = memo(function MartProductGrid({
  deals,
  title,
  onViewAll,
  onDealPress,
  onAdd,
  onIncrement,
  onDecrement,
}: MartProductGridProps) {
  const grid = useGridMetrics(PRODUCT_CARD_COLUMNS);
  if (deals.length === 0) return null;
  return (
    <View style={styles.wrap}>
      {title ? <MartSectionHeader title={title} onViewAll={onViewAll} /> : null}
      <View style={[styles.grid, { columnGap: grid.gap, paddingHorizontal: grid.gutter }]}>
        {deals.map((deal) => (
          <MartProductCard
            key={deal.id}
            product={dealToProduct(deal)}
            width={grid.itemWidth}
            imageAspect={1}
            nameLines={2}
            showBadge={false}
            showRating={false}
            compactPrice
            onPress={() => onDealPress?.(deal)}
            onAdd={onAdd ? () => onAdd(deal) : undefined}
            onIncrement={onIncrement ? () => onIncrement(deal.id) : undefined}
            onDecrement={onDecrement ? () => onDecrement(deal.id) : undefined}
          />
        ))}
      </View>
    </View>
  );
});

export default MartProductGrid;

const styles = StyleSheet.create({
  wrap: {
    paddingBottom: vs(4),
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
});
