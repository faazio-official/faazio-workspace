import React, { useCallback, useMemo, useRef } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { SPACE } from '@/theme/spacing';
import Animated, { useAnimatedScrollHandler, useSharedValue } from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { homeSections } from '@data/home/sections';
import type { HomeSectionKind } from '@data/home/sections';
import type { SduiBanner, SduiCampaign } from '@data/home/sdui';
import type { Product, StoreProfile } from '@data/types';
import type { StoreRecord } from '@data/directory/stores';
import type { SubAppId } from '@/state/uiStore';
import { gateway } from '@/services/api/GatewayClient';
import { useHomeFeed } from './hooks/useHomeFeed';
import { useCartStore } from '@/state/cartStore';
import { useTabBarClearance } from '@/hooks/useTabBarClearance';
import { driveNavBarFromDelta } from '@/hooks/useAutoHideNavBar';
import {
  mensPicks,
  womensPicks,
  childrensPicks,
  hairSkinPicks,
} from '@data/home/demographics';
import { nearbyOffers } from '@data/home/nearbyOffers';

import AdBannerSection from '@/features/home/sections/AdBannerSection';
import HomeFeedSkeleton from '@/features/home/components/HomeFeedSkeleton';
import BrandCampaignsSection from '@/features/home/sections/BrandCampaignsSection';
import DealsOfDaySection from '@/features/home/sections/DealsOfDaySection';
import SponsoredRailSection from '@/features/home/sections/SponsoredRailSection';
import MostRatedRestaurantsSection from '@/features/home/sections/MostRatedRestaurantsSection';
import RecentlyViewedRailSection from '@/features/home/sections/RecentlyViewedRailSection';
import NearbyOffersSection from '@/features/home/sections/NearbyOffersSection';
import MensSection from '@/features/home/sections/MensSection';
import WomensSection from '@/features/home/sections/WomensSection';
import ChildrensSection from '@/features/home/sections/ChildrensSection';
import HairSkinCareSection from '@/features/home/sections/HairSkinCareSection';
import FilterFeedSection from '@/features/home/sections/FilterFeedSection';

import { recentlyViewedMart, recentlyViewedFood, recentlyViewedPharma } from '@data/home/rails';
import { brandRamp } from '@/theme/brandTokens';
import AppText from '@/components/AppText';
import AppRefreshControl from '@/components/shared/AppRefreshControl';
import { ms, vs, hs } from '@/utils/responsive';
import { neutral } from '@/theme/brandTokens';

interface HomeViewProps {
  onLaunchSubApp: (subAppId: SubAppId) => void;
  onProductClick?: (product: any) => void;
  onStoreClick?: (store: StoreProfile) => void;
  onOpenDeals?: (params: { mode: 'campaign' | 'discounts'; campaignId?: string; storeId?: string }) => void;
  /** A promo hero that carries a coupon hands its code to the cart. */
  onCoupon?: (code: string) => void;
  scrollY: SharedValue<number>;
  clamp: SharedValue<number>;
  collapseCap: SharedValue<number>;
  /** Stable outer-container height (does not change during header collapse). */
  viewportH: SharedValue<number>;
  /** Top padding so the first section sits flush below the expanded (overlay) header. */
  contentPaddingTop: number;
}

interface HomeRow {
  id: HomeSectionKind | 'feedLoading';
  products?: Product[];
  stores?: StoreRecord[];
  chipProducts?: Record<string, string[]>;
  campaigns?: SduiCampaign[];
  banners?: SduiBanner[];
}

export default function HomeView({
  onLaunchSubApp,
  onProductClick,
  onStoreClick,
  onOpenDeals,
  onCoupon,
  scrollY,
  clamp,
  collapseCap,
  viewportH,
  contentPaddingTop,
}: HomeViewProps) {
  /**
   * Cards read their own cart line (`useCartLineQuantity`), so this screen does NOT subscribe to the
   * cart array: adding an item used to re-render every rail in the feed. This reader stays for the
   * rails that still receive a `quantityOf` prop and is intentionally non-reactive.
   */
  const quantityOf = useCallback(
    (productId: string) => {
      const line = useCartStore.getState().cart.find((entry) => entry.id === productId);
      return line?.quantity ?? 0;
    },
    [],
  );
  const addToCart = useCartStore((s) => s.addToCart);
  const updateQuantity = useCartStore((s) => s.updateQuantity);

  const onAddToCart = useCallback(
    (product: Product) => {
      void addToCart(product.id, product.name, product.price, product.emoji);
    },
    [addToCart],
  );
  const onUpdateQuantity = useCallback(
    (productId: string, delta: number) => {
      void updateQuantity(productId, delta);
    },
    [updateQuantity],
  );

  const sectionProps = useMemo(
    () => ({
      onLaunchSubApp,
      onProductClick,
      onStoreClick,
      onOpenDeals,
      onCoupon,
      quantityOf,
      onAddToCart,
      onUpdateQuantity,
    }),
    [onLaunchSubApp, onProductClick, onStoreClick, onOpenDeals, onCoupon, quantityOf, onAddToCart, onUpdateQuantity],
  );

  // Server-driven SDUI registry: section order and joined product/store rows come from the
  // gateway doc. The static registry + authored fixtures are used only when the gateway is
  // disabled (offline shell); while online, an empty/failed read shows an honest state.
  const { feed, loading, error, reload, refreshing, refresh } = useHomeFeed();
  const offline = !gateway.remoteEnabled;
  // The hub pill dock overlays the feed, so the scroll tail must clear it.
  const tabBarClearance = useTabBarClearance();

  const rows = useMemo<HomeRow[]>(() => {
    if (offline) {
      return homeSections.map((s): HomeRow => ({ id: s.id }));
    }
    if (!feed) {
      // The hero owns its own read (persisted layout + edge-cached GET /sdui/layout), so it must not
      // wait for the feed: rendering it here puts the published poster on the first frame while the
      // rails are still loading. When the feed lands, the server row order takes over.
      return loading ? [{ id: 'adBanner' }, { id: 'feedLoading' }] : [];
    }
    return feed.map((s): HomeRow => ({
      id: s.id,
      products: s.products as unknown as Product[],
      stores: s.stores,
      campaigns: s.campaigns,
      banners: s.banners,
      chipProducts: s.chips?.length
        ? Object.fromEntries(s.chips.map((c) => [c.id, c.productIds]))
        : undefined,
    }));
  }, [feed, offline, loading]);

  // 1:1 with finger scroll — matches native collapsing toolbars. Damping below 1
  // made content travel faster than the finger (the "surge" while panning down).
  const DAMPING = 1.0;

  // Pull-to-refresh must be a pull, not a fling. A fast swipe to the top rubber-bands past the top
  // and the native control fires onRefresh, which used to reload the feed mid-gesture. We only
  // honour a refresh that started with the finger already at the top: a fling that reaches the top
  // began mid-list, so its drag never arms this.
  const pullArmed = useRef(false);
  const guardedRefresh = useCallback(() => {
    if (!pullArmed.current) return;
    pullArmed.current = false;
    refresh();
  }, [refresh]);

  const scrollHandler = useAnimatedScrollHandler({
    onScroll: (e) => {
      const y = e.contentOffset.y;
      const dy = y - scrollY.value;
      scrollY.value = y;

      if (y <= 0) {
        // The feed is at (or overscrolled past) the top, so the header must end fully expanded.
        // Do NOT teleport `clamp` to 0 here: a one-frame slam visibly snaps the whole header
        // (location row + sector row) open, which reads as the UI "jumping" on a slight scroll.
        // Reach the top smoothly instead: keep applying downward deltas (which already decay
        // `clamp` to 0 as `y` approaches 0) and ignore the rubber-band spring-back's positive dy,
        // which would otherwise re-hide the header a few px while it rests at the very top.
        clamp.value = Math.max(0, clamp.value + Math.min(dy, 0));
      } else {
        // No hard teleport while scrolling: rubber-band deltas decay naturally, so the
        // header re-opens interpolated (Flipkart-style) instead of slamming open.
        clamp.value = Math.min(
          collapseCap.value,
          Math.max(0, clamp.value + dy * DAMPING),
        );
      }

      // Slide the bottom nav with the same gesture: down hides, up reveals, top shows.
      driveNavBarFromDelta(dy, y);
    },
  });

  const renderSection = useCallback(
    ({ id, products, stores, chipProducts, campaigns }: HomeRow): React.ReactElement | null => {
      // Offline: authored fixtures keep the shell usable. Online: only server rows; a section
      // whose server join is empty is omitted rather than padded with fixtures.
      const rail = (fallback: Product[]) => (offline ? fallback : products ?? []);
      const hasRail = (fallback: Product[]) => offline || (products?.length ?? 0) > 0;
      switch (id) {
        case 'adBanner': return <AdBannerSection {...sectionProps} />;
        case 'feedLoading':
          return <HomeFeedSkeleton />;
        case 'hotBrandDeals': return <BrandCampaignsSection {...sectionProps} campaigns={campaigns} />;
        case 'dealsOfDay': return <DealsOfDaySection {...sectionProps} products={products} />;
        case 'sponsoredRail': return <SponsoredRailSection {...sectionProps} />;
        case 'mostRatedDining': return <MostRatedRestaurantsSection {...sectionProps} stores={stores} />;
        case 'recentlyViewedMart':
          return hasRail(recentlyViewedMart)
            ? <RecentlyViewedRailSection {...sectionProps} title="Recently Viewed — Mart" products={rail(recentlyViewedMart)} accent={brandRamp.MART.base} appBrand="MART" />
            : null;
        case 'recentlyViewedFood':
          return hasRail(recentlyViewedFood)
            ? <RecentlyViewedRailSection {...sectionProps} title="Recently Viewed — Food" products={rail(recentlyViewedFood)} accent={brandRamp.FOOD.base} appBrand="FOOD" />
            : null;
        case 'recentlyViewedPharma':
          return hasRail(recentlyViewedPharma)
            ? <RecentlyViewedRailSection {...sectionProps} title="Recently Viewed — Pharma" products={rail(recentlyViewedPharma)} accent={brandRamp.PHARMA.base} appBrand="PHARMA" />
            : null;
        case 'nearbyOffers':
          return hasRail(nearbyOffers) ? <NearbyOffersSection {...sectionProps} products={rail(nearbyOffers)} /> : null;
        case 'mens':
          return hasRail(mensPicks) ? <MensSection {...sectionProps} products={rail(mensPicks)} /> : null;
        case 'womens':
          return hasRail(womensPicks) ? <WomensSection {...sectionProps} products={rail(womensPicks)} /> : null;
        case 'childrens':
          return hasRail(childrensPicks) ? <ChildrensSection {...sectionProps} products={rail(childrensPicks)} /> : null;
        case 'hairSkinCare':
          return hasRail(hairSkinPicks) ? <HairSkinCareSection {...sectionProps} products={rail(hairSkinPicks)} /> : null;
        case 'filterFeed': return <FilterFeedSection {...sectionProps} chipProducts={chipProducts} scrollY={scrollY} viewportH={viewportH} />;
        default: return null;
      }
    },
    [sectionProps, scrollY, viewportH, offline],
  );

  const renderItem = useCallback(
    ({ item }: { item: HomeRow }) => renderSection(item),
    [renderSection],
  );

  const emptyState = offline ? null : loading ? (
    <HomeFeedSkeleton />
  ) : error ? (
    <View style={styles.emptyWrap}>
      <AppText style={styles.emptyTitle}>Could not load your feed</AppText>
      <AppText style={styles.emptySub}>Check your connection and try again.</AppText>
      <TouchableOpacity style={styles.retryBtn} onPress={reload} activeOpacity={0.8} accessibilityRole="button">
        <AppText style={styles.retryText}>Try again</AppText>
      </TouchableOpacity>
    </View>
  ) : (
    <View style={styles.emptyWrap}>
      <AppText style={styles.emptyTitle}>Nothing here yet</AppText>
      <AppText style={styles.emptySub}>Check back soon for new offers.</AppText>
    </View>
  );

  return (
    <Animated.FlatList
      style={styles.list}
      contentContainerStyle={[
        styles.content,
        { paddingTop: contentPaddingTop, paddingBottom: SPACE.LIST_BOTTOM + tabBarClearance },
      ]}
      data={rows}
      keyExtractor={(item) => item.id}
      renderItem={renderItem}
      showsVerticalScrollIndicator={false}
      onScroll={scrollHandler}
      scrollEventThrottle={16}
      onScrollBeginDrag={(e) => {
        pullArmed.current = e.nativeEvent.contentOffset.y <= 0;
      }}
      onScrollEndDrag={() => {
        if (scrollY.value > 0) pullArmed.current = false;
      }}
      refreshControl={
        <AppRefreshControl
          refreshing={refreshing}
          onRefresh={guardedRefresh}
          progressViewOffset={contentPaddingTop}
        />
      }
      initialNumToRender={2}
      maxToRenderPerBatch={10}
      windowSize={10}
      updateCellsBatchingPeriod={30}
      removeClippedSubviews={true}
      ListEmptyComponent={emptyState}
    />
  );
}

const styles = StyleSheet.create({
  list: {
    flex: 1,
    backgroundColor: neutral.card,
  },
  content: {
    paddingBottom: SPACE.LIST_BOTTOM,
  },
  emptyWrap: {
    paddingHorizontal: hs(32),
    paddingVertical: vs(64),
    alignItems: 'center',
  },
  emptyTitle: {
    fontSize: ms(16),
    fontWeight: '600',
    color: neutral.ink,
    textAlign: 'center',
  },
  emptySub: {
    fontSize: ms(13),
    color: neutral.inkMuted,
    textAlign: 'center',
    marginTop: vs(6),
  },
  retryBtn: {
    marginTop: vs(16),
    paddingHorizontal: hs(18),
    paddingVertical: vs(10),
    borderRadius: ms(999),
    backgroundColor: brandRamp.MART.deep,
  },
  retryText: {
    fontSize: ms(13),
    fontWeight: '600',
    color: brandRamp.MART.onDeep,
  },
});
