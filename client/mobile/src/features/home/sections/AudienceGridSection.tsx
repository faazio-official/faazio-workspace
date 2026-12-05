import React, { memo } from 'react';
import { View, StyleSheet } from 'react-native';
import { useGridMetrics } from '@/theme/cards';
import MartProductCard from '@/features/ecommerce/cards/MartProductCard';
import { SectionHeader, usePricedProducts } from './common';
import type { SectionProps } from './common';
import type { Product } from '@data/types';

interface AudienceGridSectionProps extends SectionProps {
  title: string;
  accent?: string;
  products: Product[];
}

// 3-column product grid for a single-brand curated audience (Men/Women/Children).
function AudienceGridSection({
  title, accent, products,
  onProductClick, quantityOf, onAddToCart, onUpdateQuantity,
}: AudienceGridSectionProps) {
  const priced = usePricedProducts(products);
  const grid = useGridMetrics();
  return (
    <>
      <SectionHeader title={title} accent={accent} />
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
