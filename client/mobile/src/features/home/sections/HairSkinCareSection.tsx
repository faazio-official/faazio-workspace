import React, { memo } from 'react';
import { View, StyleSheet } from 'react-native';
import { PRODUCT_CARD_COLUMNS, useGridMetrics } from '@/theme/cards';
import type { Product } from '@data/types';
import UniversalFeedCard from '@/features/home/cards/UniversalFeedCard';
import { SectionHeader, limitRows, presetColumns, sectionSeeAllHandlers, usePricedProducts } from './common';
import type { SectionProps } from './common';
import { seeAllHeaderProps } from '@/lib/sduiSeeAll';

interface HairSkinCareSectionProps extends SectionProps {
  /** SDUI feed rows — the only source; an empty grid is hidden by the screen. */
  products: Product[];
}

// Hair & Skin Care pulls from BOTH the Mart Beauty catalog and Pharma OTC/wellness.
// Items carry their own `app`, so UniversalFeedCard renders each with its native skin.
function HairSkinCareSection({
  products,
  title,
  subtitle,
  accent,
  preset,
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
}: HairSkinCareSectionProps) {
  const priced = usePricedProducts(limitRows(products, limit));
  const grid = useGridMetrics(presetColumns(preset, PRODUCT_CARD_COLUMNS));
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
      <View style={[styles.grid, { columnGap: grid.gap, paddingHorizontal: grid.gutter }]}>
        {priced.map((product) => {
          const quantity = quantityOf?.(product.id) ?? 0;
          return (
            <UniversalFeedCard
              key={product.id}
              product={product}
              width={grid.itemWidth}
              imageAspect={1}
              nameLines={2}
              quantity={quantity}
              isAdded={quantity > 0}
              showRating={false}
              showBadge={false}
              compactPrice
              onPress={() => onProductClick?.(product)}
              onAdd={() => onAddToCart?.(product)}
              onIncrement={() => onUpdateQuantity?.(product.id, 1)}
              onDecrement={() => onUpdateQuantity?.(product.id, -1)}
            />
          );
        })}
      </View>
    </>
  );
}

export default memo(HairSkinCareSection);

const styles = StyleSheet.create({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
});
