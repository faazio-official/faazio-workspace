import React, { memo, useCallback } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import type { StoreProfile } from '@data/types';
import type { SduiBanner } from '@data/home/sdui';
import { SduiHeroBand, SduiHeroCard } from '@/components/sdui';
import type { SduiWidget } from '@/services/api/sduiLayout';
import { AppGradient } from '@/components/shared/AppGradient';
import { SECTOR_ART_H } from '@/features/home/hubHeader';
import { isRenderableBanner } from '@/features/home/bannerGate';
import { neutral, parentRamp } from '@/theme/brandTokens';
import type { SectionProps } from './common';

interface AdBannerSectionProps extends SectionProps {
  /**
   * Server-authored `heroCarousel` banners. When at least one holds a real https, non-seed poster the
   * section renders them as a paged carousel; otherwise the layout-plane hero widget
   * (`GET /sdui/layout`) is the only source. No editorial stand-in.
   */
  banners?: SduiBanner[];
}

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

/** Map one feed-plane banner onto the layout-plane hero widget the card renders. */
function bannerWidget(banner: SduiBanner, index: number): SduiWidget {
  return {
    widget_id: banner.id || `home-banner-${index}`,
    type: 'HERO_PROMO_BANNER',
    slot: 'hero_banner',
    priority: index,
    ...(banner.imageUrl ? { media: { kind: 'image' as const, url: banner.imageUrl } } : {}),
    copy: { headline: banner.title, body: banner.subtitle },
  };
}

/**
 * Home hub top hero. A server-authored `heroCarousel` list with at least one real (https, non-seed)
 * poster renders as a paged carousel; otherwise only the published `home`/`home` layout promo
 * (`GET /sdui/layout`) renders, so a stale seed banner can never mask the studio's hero. With
 * neither the band is absent rather than an empty box or an editorial stand-in.
 *
 * When a hero is present it sits on the header's Faazio blue, fading to the white feed at its bottom.
 * The backdrop is padded up by `SECTOR_ART_H` and pulled back with a negative margin: that tucked
 * strip hides under the (opaque) header, so as the header collapses the visible top of the banner
 * always meets the header bottom — no white or blue gap — while the poster itself stays in place and
 * scrolls under the header. Hero absent → no backdrop band at all.
 */
/**
 * Feed-plane banners carry no schedule window and no target link, so the card renders in its live
 * state and press is inert. (Layout-plane heroes get their clock and press from `SduiHeroBand`.)
 */
const noopBannerPress = () => {};

function AdBannerSection({ banners, onProductClick, onStoreClick, onCoupon }: AdBannerSectionProps) {
  const openProduct = useCallback((product: unknown) => onProductClick?.(product), [onProductClick]);
  const openStore = useCallback((store: StoreProfile) => onStoreClick?.(store), [onStoreClick]);
  const { width } = useWindowDimensions();
  // Only real authored slides beat the published layout hero; seed/legacy entries fall through to it.
  const slides = banners?.filter(isRenderableBanner) ?? [];

  if (slides.length > 0) {
    return (
      <ScrollView
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        style={{ width }}
        contentContainerStyle={styles.carousel}
      >
        {slides.map((banner, index) => (
          <View key={banner.id || `banner-${index}`} style={{ width }}>
            <SduiHeroCard
              widget={bannerWidget(banner, index)}
              now={0}
              onPress={noopBannerPress}
              flushTop
            />
          </View>
        ))}
      </ScrollView>
    );
  }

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
  },
  carousel: {
    alignItems: 'stretch',
  },
});

export default memo(AdBannerSection);
