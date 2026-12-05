import React, { memo } from 'react';
import { View, StyleSheet } from 'react-native';
import { useGridMetrics } from '@/theme/cards';
import type { Product } from '@data/types';
import UniversalFeedCard from '@/features/home/cards/UniversalFeedCard';
import { SectionHeader, usePricedProducts } from './common';
import type { SectionProps } from './common';

interface HairSkinCareSectionProps extends SectionProps {
  /** SDUI feed rows — the only source; an empty grid is hidden by the screen. */
  products: Product[];
  title?: string;
  accent?: string;
}

// Hair & Skin Care pulls from BOTH the Mart Beauty catalog and Pharma OTC/wellness.
// Items carry their own `app`, so UniversalFeedCard renders each with its native skin.
function HairSkinCareSection({
  products,
  title = 'Hair & Skin Care',
  accent,
  onProductClick,
  quantityOf,
  onAddToCart,
  onUpdateQuantity,
}: HairSkinCareSectionProps) {
  const priced = usePricedProducts(products);
  const grid = useGridMetrics();
  return (
    <>
      <SectionHeader title={title} accent={accent} />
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
