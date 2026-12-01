import React, { memo } from 'react';
import { View, StyleSheet } from 'react-native';
import { vs } from '@/utils/responsive';
import type { PharmaFeaturedBrand } from '../../types';
import PharmaSectionHeader from './PharmaSectionHeader';
import PharmaGrid, { usePharmaGridItemWidth } from './PharmaGrid';
import FeaturedBrandCard from './cards/FeaturedBrandCard';

interface FeaturedBrandsRailProps {
  brands: PharmaFeaturedBrand[];
  onPress?: (brand: PharmaFeaturedBrand) => void;
  onViewAll?: () => void;
}

const FeaturedBrandsRail = memo(function FeaturedBrandsRail({
  brands,
  onPress,
  onViewAll,
}: FeaturedBrandsRailProps) {
  const itemWidth = usePharmaGridItemWidth();
  return (
    <View style={styles.wrap}>
      <PharmaSectionHeader title="Featured Brands" onViewAll={onViewAll} />
      <PharmaGrid>
        {brands.map((brand) => (
          <FeaturedBrandCard
            key={brand.id}
            item={brand}
            width={itemWidth}
            onPress={() => onPress?.(brand)}
          />
        ))}
      </PharmaGrid>
    </View>
  );
});

export default FeaturedBrandsRail;

const styles = StyleSheet.create({
  wrap: {
    paddingVertical: vs(8),
  },
});
