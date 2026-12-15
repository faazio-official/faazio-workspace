import React, { memo, useCallback } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import type { StoreProfile } from '@data/types';
import type { SduiBanner } from '@data/home/sdui';
import { SduiHeroBand, SduiHeroCard } from '@/components/sdui';
import { resolveHeroTarget } from '@/components/sdui/heroResolver';
import { gateway } from '@/services/api/GatewayClient';
import type { SduiWidget } from '@/services/api/sduiLayout';
import { AppGradient } from '@/components/shared/AppGradient';
import { SECTOR_ART_H } from '@/features/home/hubHeader';
import { isRenderableBanner } from '@/features/home/bannerGate';
import { neutral, parentRamp } from '@/theme/brandTokens';
import type { SectionProps } from './common';
import { resolveSeeAllRoute } from '@/lib/sduiSeeAll';

interface AdBannerSectionProps extends SectionProps {
  /**
   * Server-authored `heroCarousel` banners. When at least one holds a real https, non-seed poster the
   * section renders them as a paged carousel; otherwise the layout-plane hero widget
   * (`GET /sdui/layout`) is the only source. No editorial stand-in.
   */
  banners?: SduiBanner[];
  /**
   * Whether this section may fall back to the layout-plane hero (`GET /sdui/layout`). Only the
   * canonical Main Home hero owns that poster; any other hero section that arrives without real
   * banners renders nothing instead of repainting the same "Feast On Your Cravings" band twice.
   */
  allowLayoutHero?: boolean;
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

/**
 * Map one feed-plane banner onto the layout-plane hero widget the card renders.
 *
 * Banners are strictly image-only posters: only `media` + `action` cross over, so `SduiHeroCard`
 * resolves `artOnly` and never paints a headline, subtitle or "Ends in" scrim over the artwork.
 * The authored `route` (deep link) is the poster's single action; without one a tap is inert.
 */
function bannerWidget(banner: SduiBanner, index: number): SduiWidget {
  const route = banner.route?.trim();
  return {
    widget_id: banner.id || `home-banner-${index}`,
    type: 'HERO_PROMO_BANNER',
    slot: 'hero_banner',
    priority: index,
    seat: 'heroCarousel',
    ...(banner.imageUrl ? { media: { kind: 'image' as const, url: banner.imageUrl } } : {}),
    ...(route ? { action: { type: 'DEEP_LINK' as const, route } } : {}),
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
function AdBannerSection({
  banners,
  allowLayoutHero,
  onLaunchSubApp,
  onProductClick,
  onStoreClick,
  onCoupon,
}: AdBannerSectionProps) {
  const openProduct = useCallback((product: unknown) => onProductClick?.(product), [onProductClick]);
  const openStore = useCallback((store: StoreProfile) => onStoreClick?.(store), [onStoreClick]);
  // A feed-plane poster opens its authored `banner.route` through the same resolver the
  // layout-plane hero uses; a poster with no route stays inert (no dead CTA, no fake target).
  const handleBannerPress = useCallback(
    (widget: SduiWidget) => {
      const target = resolveHeroTarget(widget);
      if (!target) {
        // A section-level poster ("Shop Mart") has no product/store id to fetch: it opens the
        // sub-app the route names, exactly like the section's own see-all CTA.
        const seeAll = resolveSeeAllRoute(widget.action?.route);
        if (seeAll?.kind === 'subApp') onLaunchSubApp?.(seeAll.app);
        return;
      }
      if (target.kind === 'coupon') {
        onCoupon?.(target.code);
        return;
      }
      void (async () => {
        try {
          if (target.kind === 'product') {
            const res = await gateway.getProduct(target.id);
            if (res?.product) openProduct(res.product);
            return;
          }
          if (target.kind === 'store') {
            const store = await gateway.getStore(target.id);
            if (store) openStore(store);
          }
        } catch {
          // best-effort: an unresolvable route is a no-op, never a broken screen
        }
      })();
    },
    [onCoupon, onLaunchSubApp, openProduct, openStore],
  );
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
              onPress={handleBannerPress}
              flushTop
            />
          </View>
        ))}
      </ScrollView>
    );
  }

  if (!allowLayoutHero) return null;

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
