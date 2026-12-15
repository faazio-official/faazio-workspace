import React, { memo, useCallback } from 'react';
import { FlatList, StyleSheet } from 'react-native';
import { hs } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { useRailCardWidth } from '@/theme/cards';
import type { Product } from '@data/types';
import UniversalFeedCard from '@/features/home/cards/UniversalFeedCard';
import { useInlineAdTracking } from '@/hooks/useInlineAdTracking';
import { SectionHeader, limitRows, sectionSeeAllHandlers } from './common';
import type { SectionProps } from './common';
import { seeAllHeaderProps } from '@/lib/sduiSeeAll';

interface DealsOfDaySectionProps extends SectionProps {
  /** Server-joined SDUI `dealsOfDay` rows — the only source. Empty renders nothing. */
  products?: Product[];
}

/**
 * Home product rail: the authored title, its CTA and its `limit` — nothing defaulted. The server may
 * have injected inline sponsored cards (0208) into the rows; the rail measures those with the card's own
 * slot, so an impression is reported only when the card actually scrolls into view.
 */
function DealsOfDaySection({
  products,
  title,
  subtitle,
  accent,
  limit,
  seeAllLabel,
  seeAllRoute,
  seeAllSection,
  onLaunchSubApp,
  onOpenDeals,
  onOpenFoodCategory,
  onOpenCategoryDrillIn,
  onOpenSectionList,
  onOpenStoreList,
  onProductClick,
  quantityOf,
  onAddToCart,
  onUpdateQuantity,
}: DealsOfDaySectionProps) {
  const rows = limitRows(products ?? [], limit);
  const railWidth = useRailCardWidth();
  const { onViewableItemsChanged, viewabilityConfig, reportClick } = useInlineAdTracking<Product>();

  const renderCard = useCallback(
    ({ item: product }: { item: Product }) => {
      const quantity = quantityOf?.(product.id) ?? 0;
      return (
        // One card for every vertical: `UniversalFeedCard` dispatches on `product.app`, so a Food
        // dish on a Main Home rail wears the Food skin (veg mark, restaurant line, price) instead
        // of the Mart one, exactly as it does on the Food screens.
        <UniversalFeedCard
          product={product}
          originalPrice={product.originalPrice}
          variant="rail"
          width={railWidth}
          imageAspect={1}
          showDescription
          showPrice
          quantity={quantity}
          isAdded={quantity > 0}
          showRating={false}
          showBadge={false}
          nameLines={2}
          compactPrice
          onPress={() => {
            reportClick(product);
            onProductClick?.(product);
          }}
          onAdd={() => {
            reportClick(product);
            onAddToCart?.(product);
          }}
          onIncrement={() => onUpdateQuantity?.(product.id, 1)}
          onDecrement={() => onUpdateQuantity?.(product.id, -1)}
        />
      );
    },
    [railWidth, quantityOf, onProductClick, onAddToCart, onUpdateQuantity, reportClick],
  );

  if (rows.length === 0) return null;

  return (
    <>
      <SectionHeader
        title={title ?? ''}
        subtitle={subtitle}
        accent={accent}
        {...seeAllHeaderProps(
          seeAllSection ?? { title, seeAllLabel, seeAllRoute },
          'FA_MART',
          sectionSeeAllHandlers({
            onLaunchSubApp,
            onOpenDeals,
            onOpenFoodCategory,
            onOpenCategoryDrillIn,
            onOpenSectionList,
            onOpenStoreList,
          }),
        )}
      />
      <FlatList
        horizontal
        data={rows}
        keyExtractor={(product) => product.id}
        renderItem={renderCard}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scroll}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={viewabilityConfig}
      />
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
