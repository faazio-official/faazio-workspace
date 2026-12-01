import React, { memo } from 'react';
import { View, ScrollView, StyleSheet } from 'react-native';
import { hs, ms } from '@/utils/responsive';
import { GUTTER, SPACE } from '@/theme/spacing';
import { neutral } from '@/theme/brandTokens';
import { useRailCardWidth } from '@/theme/cards';
import UniversalFeedCard from '@/features/home/cards/UniversalFeedCard';
import { usePricedProducts } from './common';
import type { SectionProps } from './common';
import type { AppBrand, Product } from '@data/types';
import AppText from '@/components/AppText';

interface RecentlyViewedRailSectionProps extends SectionProps {
  title: string;
  products: Product[];
  accent: string;
  appBrand: AppBrand;
}

function RecentlyViewedRailSection({
  title, products, appBrand,
  onProductClick, quantityOf, onAddToCart, onUpdateQuantity,
}: RecentlyViewedRailSectionProps) {
  const priced = usePricedProducts(products);
  const railWidth = useRailCardWidth();
  return (
    <>
      <View style={styles.header}>
        <AppText style={styles.title} numberOfLines={1}>{title}</AppText>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.scroll}>
        {priced.map((product) => {
          const quantity = quantityOf?.(product.id) ?? 0;
          return (
            <UniversalFeedCard
              key={product.id}
              product={product}
              variant="rail"
              width={railWidth}
              imageAspect={1}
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

export default memo(RecentlyViewedRailSection);

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: GUTTER,
    marginTop: SPACE.BLOCK,
    marginBottom: SPACE.BLOCK,
  },
  title: {
    fontSize: ms(17),
    fontWeight: '800',
    color: neutral.ink,
    letterSpacing: 0.2,
  },
  scroll: {
    paddingLeft: GUTTER,
    paddingRight: hs(4),
    paddingBottom: SPACE.BLOCK,
    gap: hs(8),
  },
});
