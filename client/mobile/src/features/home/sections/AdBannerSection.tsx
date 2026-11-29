import React, { memo, useCallback } from 'react';
import { StyleSheet } from 'react-native';
import type { StoreProfile } from '@data/types';
import { SduiHeroBand } from '@/components/sdui';
import { parentRamp } from '@/theme/brandTokens';
import { vs } from '@/utils/responsive';
import type { SectionProps } from './common';

/**
 * Home hub top hero. Only the published `home`/`home` promo renders; with none the band is absent
 * rather than an empty box or an editorial stand-in. When a hero is present it sits on the same
 * Faazio blue as the header, so the header and the hero read as one blue band above the deals.
 */
function AdBannerSection({ onProductClick, onStoreClick, onCoupon }: SectionProps) {
  const openProduct = useCallback((product: unknown) => onProductClick?.(product), [onProductClick]);
  const openStore = useCallback((store: StoreProfile) => onStoreClick?.(store), [onStoreClick]);

  return (
    <SduiHeroBand
      vertical="home"
      style={styles.band}
      onProduct={openProduct}
      onStore={openStore}
      onCoupon={onCoupon}
    />
  );
}

const styles = StyleSheet.create({
  band: {
    backgroundColor: parentRamp.base,
    paddingBottom: vs(12),
  },
});

export default memo(AdBannerSection);
