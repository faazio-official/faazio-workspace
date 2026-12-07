import React, { memo } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { hs } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { useRailCardWidth } from '@/theme/cards';
import type { Product } from '@data/types';
import MartProductCard from '@/features/ecommerce/cards/MartProductCard';
import { SectionHeader, limitRows } from './common';
import type { SectionProps } from './common';
import { seeAllHeaderProps } from './seeAll';

interface DealsOfDaySectionProps extends SectionProps {
  /** Server-joined SDUI `dealsOfDay` rows — the only source. Empty renders nothing. */
  products?: Product[];
}

/** Home product rail: the authored title, its CTA and its `limit` — nothing defaulted. */
function DealsOfDaySection({
  products,
  title,
  subtitle,
  accent,
  limit,
  seeAllLabel,
  seeAllRoute,
  onLaunchSubApp,
  onOpenDeals,
  onProductClick,
  quantityOf,
  onAddToCart,
  onUpdateQuantity,
}: DealsOfDaySectionProps) {
  const rows = limitRows(products ?? [], limit);
  const railWidth = useRailCardWidth();
  if (rows.length === 0) return null;

  return (
    <>
      <SectionHeader
        title={title ?? ''}
        subtitle={subtitle}
        accent={accent}
        {...seeAllHeaderProps(seeAllLabel, seeAllRoute, 'FA_MART', { onLaunchSubApp, onOpenDeals })}
      />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.scroll}>
        {rows.map((product) => {
          const quantity = quantityOf?.(product.id) ?? 0;
          return (
            <MartProductCard
              key={product.id}
              product={product}
              originalPrice={product.originalPrice}
              variant="rail"
              width={railWidth}
              imageAspect={1}
              showDescription
              quantity={quantity}
              isAdded={quantity > 0}
              showRating={false}
              showBadge={false}
              nameLines={2}
              compactPrice
              onPress={() => onProductClick?.(product)}
              onAdd={() => onAddToCart?.(product)}
              onIncrement={() => onUpdateQuantity?.(product.id, 1)}
              onDecrement={() => onUpdateQuantity?.(product.id, -1)}
            />
          );
        })}
      </ScrollView>
    </>
  );
}

export default memo(DealsOfDaySection);

const styles = StyleSheet.create({
  scroll: {
    paddingLeft: hs(12),
    paddingRight: hs(4),
    paddingBottom: SPACE.BLOCK,
    gap: hs(8),
  },
});
