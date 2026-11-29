import React, { memo, useMemo } from 'react';
import type { AdSlide, AppBrand } from '@data/types';
import type { SduiBanner } from '@data/home/sdui';
import AdBannerCarousel from '@/components/shared/AdBannerCarousel';

interface HouseHeroProps {
  /** Editorial house banners from the SDUI doc (`adBanner` / `martHero` / `foodHero` / `pharmaHero`). */
  banners: SduiBanner[];
  app: AppBrand;
}

/**
 * The editorial hero beneath a promo slot: the SDUI doc's `banners[]` for a surface, shown
 * when no published promo fills the slot. Presentation is the shared `AdBannerCarousel`, but
 * there is no AD pill, no impression/click POST and no tap target - this is house content,
 * not a paid placement. Collapses to `null` when empty so the slot never leaves a blank band.
 */
const HouseHero = memo(function HouseHero({ banners, app }: HouseHeroProps) {
  const slides = useMemo<AdSlide[]>(() => {
    return banners
      .filter((b) => b.imageUrl)
      .map((b) => ({
        title: b.title,
        tagline: b.subtitle ?? '',
        badge: '',
        imageUrl: b.imageUrl ?? '',
        targetApp: app,
      }));
  }, [banners, app]);

  if (slides.length === 0) return null;

  return <AdBannerCarousel slides={slides} />;
});

export default HouseHero;
