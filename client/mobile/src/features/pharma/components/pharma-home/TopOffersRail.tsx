import React, { memo } from 'react';
import { View, StyleSheet } from 'react-native';
import { vs } from '@/utils/responsive';
import type { PharmaTopOffer } from '../../types';
import PharmaSectionHeader from './PharmaSectionHeader';
import PharmaGrid, { usePharmaGridItemWidth } from './PharmaGrid';
import TopOfferCard from './cards/TopOfferCard';

interface TopOffersRailProps {
  offers: PharmaTopOffer[];
  onPress?: (offer: PharmaTopOffer) => void;
  onViewAll?: () => void;
}

const TopOffersRail = memo(function TopOffersRail({
  offers,
  onPress,
  onViewAll,
}: TopOffersRailProps) {
  const itemWidth = usePharmaGridItemWidth();
  return (
    <View style={styles.wrap}>
      <PharmaSectionHeader title="Top Offers" onViewAll={onViewAll} />
      <PharmaGrid>
        {offers.map((offer) => (
          <TopOfferCard
            key={offer.id}
            item={offer}
            width={itemWidth}
            onPress={() => onPress?.(offer)}
          />
        ))}
      </PharmaGrid>
    </View>
  );
});

export default TopOffersRail;

const styles = StyleSheet.create({
  wrap: {
    paddingVertical: vs(8),
  },
});
