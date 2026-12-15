import React, { memo } from 'react';
import { View, StyleSheet } from 'react-native';
import { PRODUCT_CARD_COLUMNS, useGridMetrics } from '@/theme/cards';
import MartProductCard from '@/features/ecommerce/cards/MartProductCard';
import { SectionHeader, limitRows, presetColumns, sectionSeeAllHandlers, usePricedProducts } from './common';
import type { SectionProps } from './common';
import { seeAllHeaderProps } from '@/lib/sduiSeeAll';
import type { Product } from '@data/types';

interface AudienceGridSectionProps extends SectionProps {
  products: Product[];
}

// Product grid for a single-brand curated audience (Men/Women/Children). The column count is the
// authored `preset.columns`; the app's 3-up rhythm is only the fallback when none is published.
function AudienceGridSection({
  title,
  subtitle,
  accent,
  products,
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
}: AudienceGridSectionProps) {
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
            <MartProductCard
              key={product.id}
              product={product}
              width={grid.itemWidth}
              imageAspect={1}
              nameLines={2}
              quantity={quantity}
              isAdded={quantity > 0}
              showBadge={false}
              showRating={false}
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

export default memo(AudienceGridSection);

const styles = StyleSheet.create({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
});
