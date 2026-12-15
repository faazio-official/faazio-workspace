import React, { memo } from 'react';
import { StyleSheet } from 'react-native';
import type { StoreProfile } from '@data/types';
import { SduiHeroBand } from '@/components/sdui';
import type { SduiScreenLayout } from '@/services/api/sduiLayout';
import { AppGradient } from '@/components/shared/AppGradient';
import { SECTOR_ART_H } from '@/features/home/hubHeader';
import { neutral, parentRamp } from '@/theme/brandTokens';

interface HomeHeroProps {
  /** The Home layout the header already reads (same scope, no second fetch). */
  layout?: SduiScreenLayout | null | undefined;
  clockOffset?: number | undefined;
  onProductClick?: (product: any) => void;
  onStoreClick?: (store: StoreProfile) => void;
  onCoupon?: (code: string) => void;
}

/** Solid Faazio blue behind the poster, then a smooth fade into the white feed. */
const HeroFade = memo(function HeroFade() {
  return (
    <AppGradient
      style={StyleSheet.absoluteFill}
      colors={[parentRamp.base, parentRamp.base, neutral.card]}
      locations={[0, 0.62, 1]}
    />
  );
});

/**
 * Main Home hero: the published `home` document's `HERO_PROMO_BANNER` widget (`GET /sdui/layout`).
 * It is the only hero source — there is no section-plane banner and no editorial stand-in.
 *
 * When a hero is present it sits on the header's Faazio blue, fading to the white feed at its
 * bottom. The backdrop is padded up by `SECTOR_ART_H` and pulled back with a negative margin: that
 * tucked strip hides under the (opaque) header, so as the header collapses the visible top of the
 * banner always meets the header bottom. Hero absent → no backdrop band at all.
 */
function HomeHero({
  layout,
  clockOffset,
  onProductClick,
  onStoreClick,
  onCoupon,
}: HomeHeroProps) {
  return (
    <SduiHeroBand
      vertical="home"
      layout={layout}
      clockOffset={clockOffset ?? 0}
      style={styles.band}
      flushTop
      backdrop={<HeroFade />}
      onProduct={onProductClick}
      onStore={(store) => onStoreClick?.(store)}
      onCoupon={onCoupon}
    />
  );
}

const styles = StyleSheet.create({
  band: {
    marginTop: -SECTOR_ART_H,
    paddingTop: SECTOR_ART_H,
  },
});

export default memo(HomeHero);
