import React, { memo, useCallback } from 'react';
import type { SduiBanner } from '@data/home/sdui';
import type { StoreProfile } from '@data/types';
import { HouseHero, SduiHeroBand } from '@/components/sdui';
import type { SectionProps } from './common';

interface AdBannerSectionProps extends SectionProps {
  /** Editorial house banners (`adBanner.banners`) - the fallback when no promo is live. */
  banners?: SduiBanner[];
}

/**
 * Home hub top hero. The published `home`/`home` promo renders first; with none, the SDUI
 * `adBanner` house banners show, and with neither the band is absent rather than an empty box.
 */
function AdBannerSection({ banners, onProductClick, onStoreClick, onCoupon }: AdBannerSectionProps) {
  const openProduct = useCallback((product: unknown) => onProductClick?.(product), [onProductClick]);
  const openStore = useCallback((store: StoreProfile) => onStoreClick?.(store), [onStoreClick]);

  return (
    <SduiHeroBand
      vertical="home"
      onProduct={openProduct}
      onStore={openStore}
      onCoupon={onCoupon}
      fallback={banners?.length ? <HouseHero banners={banners} app="MART" /> : null}
    />
  );
}

export default memo(AdBannerSection);
