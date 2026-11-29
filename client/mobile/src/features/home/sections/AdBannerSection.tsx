import React, { memo, useCallback } from 'react';
import type { StoreProfile } from '@data/types';
import { SduiHeroBand } from '@/components/sdui';
import type { SectionProps } from './common';

/**
 * Home hub top hero. Only the published `home`/`home` promo renders; with none the band is absent
 * rather than an empty box or an editorial stand-in.
 */
function AdBannerSection({ onProductClick, onStoreClick, onCoupon }: SectionProps) {
  const openProduct = useCallback((product: unknown) => onProductClick?.(product), [onProductClick]);
  const openStore = useCallback((store: StoreProfile) => onStoreClick?.(store), [onStoreClick]);

  return (
    <SduiHeroBand
      vertical="home"
      onProduct={openProduct}
      onStore={openStore}
      onCoupon={onCoupon}
    />
  );
}

export default memo(AdBannerSection);
