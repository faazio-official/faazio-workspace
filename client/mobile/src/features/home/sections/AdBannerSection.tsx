import React, { memo, useCallback } from 'react';
import { StyleSheet } from 'react-native';
import type { StoreProfile } from '@data/types';
import { SduiHeroBand } from '@/components/sdui';
import { AppGradient } from '@/components/shared/AppGradient';
import { SECTOR_ART_H } from '@/features/home/hubHeader';
import { neutral, parentRamp } from '@/theme/brandTokens';
import { vs } from '@/utils/responsive';
import type { SectionProps } from './common';

/** Solid Faazio blue behind the poster, then a smooth fade into the white feed. */
const HOLD = 0.62;

const HeroFade = memo(function HeroFade() {
  return (
    <AppGradient
      style={StyleSheet.absoluteFill}
      colors={[parentRamp.base, parentRamp.base, neutral.card]}
      locations={[0, HOLD, 1]}
    />
  );
});

/**
 * Home hub top hero. Only the published `home`/`home` promo renders; with none the band is absent
 * rather than an empty box or an editorial stand-in.
 *
 * When a hero is present it sits on the header's Faazio blue, fading to the white feed at its bottom.
 * The backdrop is padded up by `SECTOR_ART_H` and pulled back with a negative margin: that tucked
 * strip hides under the (opaque) header, so as the header collapses the visible top of the banner
 * always meets the header bottom — no white or blue gap — while the poster itself stays in place and
 * scrolls under the header. Hero absent → no backdrop band at all.
 */
function AdBannerSection({ onProductClick, onStoreClick, onCoupon }: SectionProps) {
  const openProduct = useCallback((product: unknown) => onProductClick?.(product), [onProductClick]);
  const openStore = useCallback((store: StoreProfile) => onStoreClick?.(store), [onStoreClick]);

  return (
    <SduiHeroBand
      vertical="home"
      style={styles.band}
      flushTop
      backdrop={<HeroFade />}
      onProduct={openProduct}
      onStore={openStore}
      onCoupon={onCoupon}
    />
  );
}

const styles = StyleSheet.create({
  band: {
    marginTop: -SECTOR_ART_H,
    paddingTop: SECTOR_ART_H,
    paddingBottom: vs(12),
  },
});

export default memo(AdBannerSection);
