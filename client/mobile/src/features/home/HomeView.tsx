import React, { useCallback, useMemo } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { SPACE } from '@/theme/spacing';
import Animated, { useAnimatedScrollHandler, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { homeSections } from '@data/home/sections';
import type { SduiCampaign, SduiSection } from '@data/home/sdui';
import type { Product, StoreProfile } from '@data/types';
import type { StoreRecord } from '@data/directory/stores';
import type { SubAppId } from '@/state/uiStore';
import type { SduiScreenLayout } from '@/services/api/sduiLayout';
import { gateway, type DishCard } from '@/services/api/GatewayClient';
import { useHomeFeed } from './hooks/useHomeFeed';
import { SECTOR_ART_H } from './hubHeader';
import { usePullToRefreshGate } from '@/hooks/usePullToRefreshGate';
import { useQuickAdd, type QuickAddInput } from '@/hooks/useQuickAdd';
import { useCartStore } from '@/state/cartStore';
import { useBootCache } from '@/state/bootCacheStore';
import { useTabBarClearance } from '@/hooks/useTabBarClearance';
import { driveNavBarFromDelta } from '@/hooks/useAutoHideNavBar';

import HomeHero from '@/features/home/sections/HomeHero';
import HomeFeedSkeleton from '@/features/home/components/HomeFeedSkeleton';
import DealsOfDaySection from '@/features/home/sections/DealsOfDaySection';
import DishRailSection from '@/features/home/sections/DishRailSection';
import CoinsPromoBanners from '@/components/shared/CoinsPromoBanners';
import MostRatedRestaurantsSection from '@/features/home/sections/MostRatedRestaurantsSection';
import RecentlyViewedRailSection from '@/features/home/sections/RecentlyViewedRailSection';
import NearbyOffersSection from '@/features/home/sections/NearbyOffersSection';
import MensSection from '@/features/home/sections/MensSection';
import AudienceGridSection from '@/features/home/sections/AudienceGridSection';
import WomensSection from '@/features/home/sections/WomensSection';
import ChildrensSection from '@/features/home/sections/ChildrensSection';
import HairSkinCareSection from '@/features/home/sections/HairSkinCareSection';
import FilterFeedSection from '@/features/home/sections/FilterFeedSection';

import { brandRamp } from '@/theme/brandTokens';
import AppText from '@/components/AppText';
import AppRefreshControl from '@/components/shared/AppRefreshControl';
import type { SeeAllSection, SeeAllSectionList } from '@/lib/sduiSeeAll';
import { ms, vs, hs } from '@/utils/responsive';
import { neutral } from '@/theme/brandTokens';

interface HomeViewProps {
  onLaunchSubApp: (subAppId: SubAppId) => void;
  onProductClick?: (product: any) => void;
  onStoreClick?: (store: StoreProfile) => void;
  /** After an Add increments to 1, open the product's vendor/restaurant/medical store page. */
  onAddOpenStore?: (product: QuickAddInput) => void;
  onOpenDeals?: (params: { mode: 'campaign' | 'discounts'; campaignId?: string; storeId?: string }) => void;
  /** A category-bound rail CTA opens the Food vertical list for that category / sub-category. */
  onOpenFoodCategory?: (categoryId: string, title: string) => void;
  /** A Mart / Pharma category-bound rail CTA opens the root category vertical list. */
  onOpenCategoryDrillIn?: (app: 'FA_MART' | 'PHARMA', categoryId: string, title: string) => void;
  /** A metric-only rail's CTA opens its full row list. */
  onOpenSectionList?: (list: SeeAllSectionList) => void;
  /** A store rail's CTA opens its own venue list. */
  onOpenStoreList?: (list: import('@/lib/sduiSeeAll').SeeAllStoreList) => void;
  /** Coins promo cards above the shopping rails open the "You" streak page. */
  onOpenYou?: () => void;
  /** A promo hero that carries a coupon hands its code to the cart. */
  onCoupon?: (code: string) => void;
  scrollY: SharedValue<number>;
  clamp: SharedValue<number>;
  collapseCap: SharedValue<number>;
  /** Stable outer-container height (does not change during header collapse). */
  viewportH: SharedValue<number>;
  /** Top padding so the first section sits flush below the expanded (overlay) header. */
  contentPaddingTop: number;
  /** 0 = sector artwork shown, 1 = collapsed. Drives the content-top spacer, never the frame. */
  artProgress: SharedValue<number>;
  /** The Home layout the header already reads: the hero renders from the same document. */
  sduiLayout?: SduiScreenLayout | null | undefined;
  sduiClockOffset?: number | undefined;
}

/**
 * One Home row exactly as the SDUI document published it. Every field is forwarded to the section
 * renderer: the screen adds no title, order, geometry or CTA of its own, so what Admin publishes is
 * what the shopper sees.
 */
interface HomeRow {
  id: string;
  /** Server widget kind; when absent (legacy document) dispatch falls back to `LEGACY_KIND`. */
  kind?: string;
  /** Authored copy. */
  title?: string;
  subtitle?: string;
  accent?: string;
  /** Trailing CTA from the SDUI document; absent means the section draws no CTA. */
  seeAllLabel?: string;
  seeAllRoute?: string;
  /** Taxonomy leaves the rail is scoped to; its CTA drills into the first one. */
  taxonomyCategoryIds?: string[];
  /** Locked native geometry published with the kind (`columns`, `radiusKm`, `placement`, `liveGeo`…). */
  preset?: Record<string, unknown>;
  /** Studio metadata published alongside the preset (display hints only). */
  layout?: Record<string, unknown>;
  /** How the compile pass fills the rail (`pinned` / `pinned_auto` / `auto`). */
  fillMode?: 'pinned' | 'pinned_auto' | 'auto';
  /** Upper bound on the rows the section renders. */
  limit?: number;
  /** Row order the compile pass applied (`newest`, `discount`, `top_rated`, `price_asc`). */
  sort?: string;
  /** District codes the section is restricted to; empty means every district. */
  districtIds?: string[];
  /** Dynamic rails drop out when their server join is empty; defaults to true. */
  hideWhenEmpty?: boolean;
  products?: Product[];
  /** `directory.menus` dishes a Food `dishRail` resolved (never a catalog row). */
  dishes?: DishCard[];
  stores?: StoreRecord[];
  chipProducts?: Record<string, string[]>;
  chips?: SduiSection['chips'];
  campaigns?: SduiCampaign[];
}

/**
 * Legacy section id → widget kind. The compiler always ships `kind` (`sdui.legacy.go` stamps any
 * known id whose document omits one); this map mirrors `NormalizeKinds` so a row that still arrives
 * without a kind — an older cached body, a hand-written document from before `kind` existed —
 * renders its real widget instead of vanishing.
 *
 * Keep in step with `server/gateway/internal/sdui/legacy.go` (`LegacySectionKinds`) and
 * `client/web/platform/src/lib/sdui/studio.ts` (`LEGACY_SECTION_KIND`).
 */
const VERTICAL_SECTION_ID = /^(mart|food|pharma)/;

const isVerticalSection = (id: string) => VERTICAL_SECTION_ID.test(id);
/** A legacy hero row from an older cached feed: the hero is a widget now, never a section. */
const isLegacyHeroRow = (row: { id: string; kind?: string }) =>
  row.kind === 'heroCarousel' || /^(adBanner|martHero|foodHero|pharmaHero)$/.test(row.id);

const LEGACY_KIND: Record<string, string> = {
  hotBrandDeals: 'adShelves',
  coinsPromo: 'promoPair',
  dealsOfDay: 'productRail',
  /** Dining specials are a second product rail on the legacy Home document. */
  diningSpecials: 'productRail',
  sponsoredRail: 'adRail',
  martDeals: 'productRail',
  martEssentials: 'productRail',
  foodSpecials: 'productRail',
  mostRatedVenues: 'storeRail',
  pharmaPopular: 'productRail',
  pharmaEssentials: 'productRail',
  mostRatedDining: 'storeRail',
  recentlyViewedMart: 'recentRail',
  recentlyViewedFood: 'recentRail',
  recentlyViewedPharma: 'recentRail',
  nearbyOffers: 'geoRail',
  mens: 'audienceGrid',
  womens: 'audienceGrid',
  childrens: 'audienceGrid',
  hairSkinCare: 'audienceGrid',
  filterFeed: 'chipGrid',
  feedLoading: 'feedLoading',
};

/** Ids already reported by `warnUnrenderedSection`, so a re-render never re-logs the same miss. */
const warnedSections = new Set<string>();

/** One dev-only warning per unrenderable section id (no logging in a release build). */
function warnUnrenderedSection(id: string, kind: string | undefined) {
  if (warnedSections.has(id)) return;
  warnedSections.add(id);
  console.warn(
    `[sdui] home section "${id}" has no widget renderer (kind=${kind ?? 'missing'})` +
      ' — add the kind to HomeView.LEGACY_KIND and its renderer, or fix the published document.',
  );
}

const RECENT_BRAND: Record<string, { appBrand: 'MART' | 'FOOD' | 'PHARMA'; accent: string }> = {
  recentlyViewedMart: { appBrand: 'MART', accent: brandRamp.MART.base },
  recentlyViewedFood: { appBrand: 'FOOD', accent: brandRamp.FOOD.base },
  recentlyViewedPharma: { appBrand: 'PHARMA', accent: brandRamp.PHARMA.base },
};

function HomeView({
  onLaunchSubApp,
  onProductClick,
  onStoreClick,
  onAddOpenStore,
  onOpenDeals,
  onOpenFoodCategory,
  onOpenCategoryDrillIn,
  onOpenSectionList,
  onOpenStoreList,
  onCoupon,
  onOpenYou,
  scrollY,
  clamp,
  collapseCap,
  viewportH,
  contentPaddingTop,
  artProgress,
  sduiLayout,
  sduiClockOffset,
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
  const updateQuantity = useCartStore((s) => s.updateQuantity);

  // Add on the home feed asks for real options first (dish add-ons, product variants), then
  // opens the owning vendor/restaurant page with the item selected; see `useQuickAdd`.
  const { request: requestQuickAdd, sheets: quickAddSheets } = useQuickAdd({
    onAdded: onAddOpenStore,
  });
  const onAddToCart = useCallback(
    (product: Product) => {
      void requestQuickAdd(product);
    },
    [requestQuickAdd],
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
      onOpenFoodCategory,
      onOpenCategoryDrillIn,
      onOpenSectionList,
      onOpenStoreList,
      onCoupon,
      quantityOf,
      onAddToCart,
      onUpdateQuantity,
      onAddOpenStore,
    }),
    [
      onLaunchSubApp,
      onProductClick,
      onStoreClick,
      onOpenDeals,
      onOpenFoodCategory,
      onOpenCategoryDrillIn,
      onOpenSectionList,
      onOpenStoreList,
      onCoupon,
      quantityOf,
      onAddToCart,
      onUpdateQuantity,
      onAddOpenStore,
    ],
  );

  // Server-driven SDUI: section order, kind and joined rows all come from the gateway document.
  // The static registry is used only when the gateway is disabled (offline shell), and it carries
  // shell widgets only — never authored product rows.
  const { feed, loading, error, errorCode, reload, refreshing, refresh } = useHomeFeed();
  const offline = !gateway.remoteEnabled;
  // The hub pill dock overlays the feed, so the scroll tail must clear it.
  const tabBarClearance = useTabBarClearance();

  // The last compiled feed the boot cache holds. It is real server data (never a fixture), so a
  // cold start paints the admin's own section order as the skeleton instead of a made-up two-row list.
  const cachedFeed = useBootCache((s) => s.homeFeed);

  const rows = useMemo<HomeRow[]>(() => {
    if (offline) {
      return homeSections.map((s): HomeRow => ({ id: s.id }));
    }
    if (!feed) {
      // The hero owns its own read (persisted layout + edge-cached GET /sdui/layout), so it must not
      // wait for the feed: rendering it here puts the published poster on the first frame while the
      // rails are still loading. When the feed lands, the server row order takes over.
      if (!loading) return [];
      const skeleton = (cachedFeed ?? []).filter(
        (s) => !isVerticalSection(s.id) && !isLegacyHeroRow(s),
      );
      if (skeleton.length === 0) return [{ id: 'feedLoading' }];
      return skeleton.map((s): HomeRow => ({ id: s.id, kind: s.kind, preset: s.preset }));
    }
    return feed
      .filter((s) => !isVerticalSection(s.id) && !isLegacyHeroRow(s))
      .map((s): HomeRow => ({
        id: s.id,
        kind: s.kind,
        title: s.title,
        subtitle: s.subtitle,
        accent: s.accent,
        seeAllLabel: s.seeAllLabel,
        seeAllRoute: s.seeAllRoute,
        taxonomyCategoryIds: s.taxonomyCategoryIds,
        preset: s.preset,
        layout: s.layout,
        fillMode: s.fillMode,
        limit: s.limit,
        sort: s.sort,
        districtIds: s.districtIds,
        hideWhenEmpty: s.hideWhenEmpty,
        products: s.products as unknown as Product[],
        // A Food dish rail ships `directory.menus` rows instead of catalog products; both travel so
        // the renderer can pick the right card without a second read.
        ...(s.dishes && s.dishes.length > 0 ? { dishes: s.dishes } : {}),
        stores: s.stores,
        campaigns: s.campaigns,
        chips: s.chips,
        chipProducts: s.chips?.length
          ? Object.fromEntries(s.chips.map((c) => [c.id, c.productIds]))
          : undefined,
      }));
  }, [feed, offline, loading, cachedFeed]);

  // 1:1 with finger scroll — matches native collapsing toolbars. Damping below 1
  // made content travel faster than the finger (the "surge" while panning down).
  const DAMPING = 1.0;

  // The collapsing sector artwork shrinks the header by SECTOR_ART_H, and that gap is closed inside
  // the list's CONTENT (the spacer below), never by translating the FlatList. Moving the scrollable's
  // frame changes the local touch coordinate Android's RecyclerView reads, which comes back through
  // onScroll as a phantom delta and re-triggers the art latch while a finger rests on the screen.
  const collapsedHeaderH = Math.max(0, contentPaddingTop - SECTOR_ART_H);
  const headerSpacerH = contentPaddingTop - collapsedHeaderH;
  const headerSpacerStyle = useAnimatedStyle(
    () => ({ height: headerSpacerH * (1 - artProgress.value) }),
    [headerSpacerH],
  );

  // Pull-to-refresh must be a pull, not a fling: a swipe that reaches the top mid-gesture must not
  // reload the feed. The shared gate disables the native control for that gesture; this ref rejects
  // the pull anyway if the JS state update landed a frame late.
  const refreshGate = usePullToRefreshGate();
  const guardedRefresh = useCallback(() => {
    if (!refreshGate.atTopOnDragStart.current) return;
    refresh();
  }, [refresh, refreshGate.atTopOnDragStart]);

  const scrollHandler = useAnimatedScrollHandler({
    onScroll: (e) => {
      const y = e.contentOffset.y;
      const dy = y - scrollY.value;
      scrollY.value = y;

      // Bottom rubber-band: the last content px is reached, so further travel is the spring, not a
      // scroll. Feeding it to `clamp`/the nav bar flips the header and the bottom bar on a bounce
      // the user never asked for.
      const maxY = e.contentSize.height - e.layoutMeasurement.height;
      if (maxY > 0 && y >= maxY - 0.5) return;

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
    (row: HomeRow): React.ReactElement | null => {
      const { id, kind, products } = row;
      const widget = kind ?? LEGACY_KIND[id];
      const rows = products ?? [];
      // Dynamic rails default to dropping out when the server join returned nothing.
      const drops = row.hideWhenEmpty !== false;
      const emptyRail = rows.length === 0;
      // Every authored field (title, subtitle, accent, CTA, preset, limit, sort …) travels with the
      // row; the renderer never substitutes copy the document did not publish.
      const seeAllSection: SeeAllSection = {
        id,
        kind: widget,
        title: row.title,
        seeAllLabel: row.seeAllLabel,
        seeAllRoute: row.seeAllRoute,
        taxonomyCategoryIds: row.taxonomyCategoryIds,
        products: rows.map((product) => ({ id: product.id })),
        dishes: row.dishes,
        stores: row.stores,
      };
      const authored = {
        title: row.title,
        subtitle: row.subtitle,
        accent: row.accent,
        preset: row.preset,
        layout: row.layout,
        fillMode: row.fillMode,
        limit: row.limit,
        sort: row.sort,
        districtIds: row.districtIds,
        seeAllLabel: row.seeAllLabel,
        seeAllRoute: row.seeAllRoute,
        seeAllSection,
      };

      switch (widget) {
        case 'feedLoading':
          return <HomeFeedSkeleton />;
        case 'adShelves':
          // Retired with 0208: paid items are inline sponsored cards inside the organic rails, so a
          // document that still carries the old ad shelf renders nothing for it.
          return null;
        case 'promoPair':
          return onOpenYou ? <CoinsPromoBanners onOpenYou={onOpenYou} /> : null;
        case 'dishRail':
        case 'productRail': {
          // The payload says which id space the rail resolved: a `dishRail` carries
          // `directory.menus` dishes, a `productRail` carries `catalog.products`. One case renders
          // both, so a Food dish wears the Food card and a product keeps the product card.
          const dishes = row.dishes ?? [];
          if (dishes.length > 0) {
            return <DishRailSection {...sectionProps} {...authored} dishes={dishes} />;
          }
          if (widget === 'dishRail') return null;
          return drops && emptyRail ? null : (
            <DealsOfDaySection {...sectionProps} {...authored} products={products} />
          );
        }
        case 'adRail':
          // Retired with 0208 for the same reason as `adShelves`.
          return null;
        case 'storeRail':
          return drops && (row.stores?.length ?? 0) === 0 ? null : (
            <MostRatedRestaurantsSection {...sectionProps} {...authored} stores={row.stores} />
          );
        case 'recentRail': {
          const brand = RECENT_BRAND[id];
          if (!brand || rows.length === 0) return null;
          return (
            <RecentlyViewedRailSection
              {...sectionProps}
              {...authored}
              title={row.title ?? 'Recently Viewed'}
              products={rows}
              accent={row.accent ?? brand.accent}
              appBrand={brand.appBrand}
            />
          );
        }
        case 'geoRail':
          return drops && emptyRail ? null : (
            <NearbyOffersSection {...sectionProps} {...authored} products={products} />
          );
        case 'audienceGrid': {
          if (emptyRail) return null;
          const gridProps = { ...sectionProps, ...authored, products: rows };
          switch (id) {
            case 'mens': return <MensSection {...gridProps} />;
            case 'womens': return <WomensSection {...gridProps} />;
            case 'childrens': return <ChildrensSection {...gridProps} />;
            case 'hairSkinCare': return <HairSkinCareSection {...gridProps} />;
            default: return <AudienceGridSection {...gridProps} />;
          }
        }
        case 'chipGrid':
          return (
            <FilterFeedSection
              {...sectionProps}
              {...authored}
              chips={row.chips}
              chipProducts={row.chipProducts}
              scrollY={scrollY}
              viewportH={viewportH}
            />
          );
        default:
          // A section with no widget kind has no renderer. Saying so once per id keeps a publisher's
          // typo (or a kind added to the server without a client widget) visible in dev instead of a
          // silently missing rail; production renders nothing rather than guessing a widget.
          if (__DEV__) {
            warnUnrenderedSection(id, kind);
          }
          return null;
      }
    },
    [sectionProps, scrollY, viewportH, onOpenYou],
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
      {/* A server-side compile failure is not the shopper's connection: name the real cause. */}
      <AppText style={styles.emptySub}>
        {errorCode === 'sdui_unavailable'
          ? 'The feed is temporarily unavailable. Please try again in a moment.'
          : errorCode === 'offline'
            ? 'You are offline. Connect to the internet and try again.'
            : 'Check your connection and try again.'}
      </AppText>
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
    <>
      <Animated.FlatList
        style={styles.list}
      contentContainerStyle={[
        styles.content,
        { paddingTop: collapsedHeaderH, paddingBottom: SPACE.LIST_BOTTOM + tabBarClearance },
      ]}
      data={rows}
      keyExtractor={(item) => item.id}
      ListHeaderComponent={
        <View>
          <Animated.View style={headerSpacerStyle} />
          <HomeHero
            layout={sduiLayout}
            clockOffset={sduiClockOffset}
            onProductClick={onProductClick}
            onStoreClick={onStoreClick}
            onCoupon={onCoupon}
          />
        </View>
      }
      renderItem={renderItem}
      showsVerticalScrollIndicator={false}
      onScroll={scrollHandler}
      scrollEventThrottle={16}
      onScrollBeginDrag={refreshGate.onScrollBeginDrag}
      onScrollEndDrag={refreshGate.onScrollEndDrag}
      refreshControl={
        <AppRefreshControl
          enabled={refreshGate.enabled}
          refreshing={refreshing}
          onRefresh={guardedRefresh}
          progressViewOffset={contentPaddingTop}
        />
      }
      initialNumToRender={2}
      maxToRenderPerBatch={10}
      windowSize={10}
      updateCellsBatchingPeriod={30}
      ListEmptyComponent={emptyState}
      />
      {quickAddSheets}
    </>
  );
}

// Memoized: HomeTabScreen re-renders on cart-count changes and screen focus; the feed itself only
// needs to re-render when its data or callbacks change.
export default React.memo(HomeView);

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
