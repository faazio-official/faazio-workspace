import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  ScrollView,
  StyleSheet,
  AppState,
  type NativeSyntheticEvent,
  type NativeScrollEvent,
} from 'react-native';
import { hs, vs, ms } from '@/utils/responsive';
import { SPACE, GUTTER } from '@/theme/spacing';
import { neutral, parentRamp } from '@/theme/brandTokens';
import type { Product } from '@data/types';
import type { SponsoredProduct } from '@/services/api/GatewayClient';
import { useSponsoredAds } from '@/hooks/useSponsoredAds';
import { useServiceabilityStore } from '@/state/serviceabilityStore';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import AdProductCard from '@/features/home/cards/AdProductCard';
import { SectionHeader, limitRows, type SectionProps } from './common';
import { adSlideKeys } from './adSlideKey';
import { seeAllHeaderProps } from './seeAll';
import AppText from '@/components/AppText';

/** Ads per slide: the same 3-up rhythm the Home grids use. */
const ADS_PER_SLIDE = 3;
const AUTO_ADVANCE_MS = 4500;
/** The Home ad shelf's paid placement. */
const PLACEMENT = 'HOME_TOP';

/**
 * Per-session shuffle: ads from different sellers interleave instead of one carousel per store, and
 * the order stays stable while Home is mounted (a fresh open re-shuffles). Only position changes —
 * the rows themselves are the identical paid objects, so attribution is untouched.
 */
function shuffleStable<T>(rows: T[]): T[] {
  const out = rows.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const AdSlides = memo(function AdSlides({
  ads,
  label,
  onProductClick,
  quantityOf,
  onAddToCart,
  onUpdateQuantity,
  reportClick,
}: {
  ads: SponsoredProduct[];
  onProductClick?: (product: Product) => void;
  quantityOf?: (productId: string) => number;
  onAddToCart?: (product: Product) => void;
  onUpdateQuantity?: (productId: string, delta: number) => void;
  reportClick: (product: SponsoredProduct) => void;
  /** Screen-reader label only — the shelves carry no visible title. */
  label: string;
}) {
  // Per-card paging: each swipe/auto-advance moves one card, so the stack reads as a carousel even
  // when a shelf only holds one row of cards; the next card peeks to invite the swipe.
  const [width, setWidth] = useState(0);
  const step = useMemo(() => Math.max(0, (width - GUTTER - hs(24)) / ADS_PER_SLIDE), [width]);
  const count = ads.length;
  const slideKeys = useMemo(() => adSlideKeys(ads), [ads]);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [appActive, setAppActive] = useState(true);
  const scrollRef = useRef<ScrollView>(null);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    if (count < 2 || step <= 0 || reduceMotion || paused || !appActive) return;
    const timer = setInterval(() => {
      setIndex((prev) => {
        const next = (prev + 1) % count;
        scrollRef.current?.scrollTo({ x: next * step, animated: !reduceMotion });
        return next;
      });
    }, AUTO_ADVANCE_MS);
    return () => clearInterval(timer);
  }, [step, count, reduceMotion, paused, appActive]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => setAppActive(state === 'active'));
    return () => sub.remove();
  }, []);

  const onMomentumScrollEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = Math.round(e.nativeEvent.contentOffset.x / Math.max(step, 1));
    setIndex(Math.min(Math.max(next, 0), count - 1));
    setPaused(false);
  };

  return (
    <View style={styles.viewport} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {step > 0 && (
        <ScrollView
          ref={scrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          snapToInterval={step}
          decelerationRate="fast"
          contentContainerStyle={styles.row}
          onMomentumScrollEnd={onMomentumScrollEnd}
          onScrollBeginDrag={() => setPaused(true)}
          onTouchStart={() => setPaused(true)}
          onTouchEnd={() => setPaused(false)}
        >
          {ads.map((ad, i) => (
            <View key={slideKeys[i]} style={[styles.cell, { width: step }]}>
              <AdProductCard
                product={ad}
                quantity={quantityOf?.(ad.id) ?? 0}
                onPress={() => {
                  reportClick(ad);
                  onProductClick?.(ad);
                }}
                onAdd={() => onAddToCart?.(ad)}
                onIncrement={() => onUpdateQuantity?.(ad.id, 1)}
                onDecrement={() => onUpdateQuantity?.(ad.id, -1)}
              />
            </View>
          ))}
        </ScrollView>
      )}
      {step > 0 && count > 1 && (
        <View
          style={styles.dots}
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={label}
          accessibilityValue={{
            min: 1,
            max: count,
            now: index + 1,
            text: `Card ${index + 1} of ${count}`,
          }}
        >
          {ads.map((ad, i) => (
            <View key={slideKeys[i]} style={[styles.dot, i === index && styles.dotActive]} />
          ))}
        </View>
      )}
    </View>
  );
});

/**
 * Home "Hot Brand Deals" shelf, now one sponsored carousel instead of one per store: paid ads mixed
 * across sellers and shuffled per session, scoped to the shopper's district
 * (district → `GET /ads/live?district=`, migration 0165). Cards carry the AD disclosure; the
 * impression/click loop is the shared `useSponsoredAds` pipeline. Fill-rate contract: no LIVE ads,
 * offline or error → an honest empty line, never a blank shelf and never fixture products.
 *
 * The section's copy and its rows come from the SDUI document. Authored `products` (the compiled
 * section rows) win; the live ad plane is read only for a section configured as a live ad placement
 * with no authored rows, so a curated shelf is never silently replaced by the ad fill.
 */
function SponsoredAdsSection({
  title,
  subtitle,
  accent,
  products: authored,
  limit,
  preset,
  seeAllLabel,
  seeAllRoute,
  onLaunchSubApp,
  onOpenDeals,
  onProductClick,
  quantityOf,
  onAddToCart,
  onUpdateQuantity,
}: SectionProps & { products?: SponsoredProduct[] }) {
  const authoredRows = limitRows((authored ?? []) as SponsoredProduct[], limit);
  const placement =
    preset && typeof preset.placement === 'string' && preset.placement.trim()
      ? preset.placement.trim()
      : PLACEMENT;
  // A curated shelf (authored rows) never reads the ad plane; only a live placement does.
  const livePlane = authoredRows.length === 0;
  const district = useServiceabilityStore((s) => s.districtCode) ?? undefined;
  const { products: liveProducts, reportClick } = useSponsoredAds(placement, district, livePlane);
  const products = livePlane ? (limit ? liveProducts.slice(0, limit) : liveProducts) : authoredRows;

  // Two stacked shelves, both shuffled across stores: mart + pharma first, food second. The split is
  // by each ad product's app, so a seller's ad lands on the shelf that matches what it sells.
  const [martPharma, food] = useMemo(() => {
    const shuffled = shuffleStable(products);
    return [
      shuffled.filter((ad) => ad.app !== 'FOOD'),
      shuffled.filter((ad) => ad.app === 'FOOD'),
    ];
  }, [products]);

  const slides = (ads: SponsoredProduct[], label: string) =>
    ads.length > 0 ? (
      <AdSlides
        ads={ads}
        label={label}
        onProductClick={onProductClick}
        quantityOf={quantityOf}
        onAddToCart={onAddToCart}
        onUpdateQuantity={onUpdateQuantity}
        reportClick={reportClick}
      />
    ) : null;

  return (
    <View style={styles.container}>
      {title ? (
        <SectionHeader
          title={title}
          subtitle={subtitle}
          accent={accent}
          {...seeAllHeaderProps(seeAllLabel, seeAllRoute, 'FA_MART', { onLaunchSubApp, onOpenDeals })}
        />
      ) : null}
      {martPharma.length === 0 && food.length === 0 ? (
        <AppText style={styles.stateText}>No sponsored picks in your area right now.</AppText>
      ) : (
        <View style={styles.stacks}>
          {slides(martPharma, 'Sponsored mart and pharmacy ads')}
          {slides(food, 'Sponsored food ads')}
        </View>
      )}
    </View>
  );
}

export default memo(SponsoredAdsSection);

const styles = StyleSheet.create({
  container: {
    marginBottom: SPACE.BLOCK,
  },
  stacks: {
    gap: vs(12),
  },
  stateText: {
    fontSize: ms(12),
    fontWeight: '600',
    color: neutral.inkSubtle,
    textAlign: 'center',
    paddingVertical: SPACE.BLOCK,
  },
  viewport: {
    marginHorizontal: GUTTER,
    position: 'relative',
  },
  slide: {
    flexDirection: 'row',
    paddingHorizontal: hs(4),
    paddingBottom: vs(12),
  },
  cell: {
    paddingHorizontal: hs(4),
    paddingBottom: vs(12),
  },
  row: {
    paddingRight: hs(8),
  },
  dots: {
    alignSelf: 'center',
    flexDirection: 'row',
    gap: hs(4),
    marginTop: vs(6),
  },
  dot: {
    width: hs(5),
    height: vs(5),
    borderRadius: ms(3),
    backgroundColor: neutral.border,
  },
  dotActive: {
    width: hs(12),
    backgroundColor: parentRamp.deep,
  },
});
