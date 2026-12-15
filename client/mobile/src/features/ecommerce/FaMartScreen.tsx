import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, StyleSheet, TouchableOpacity, FlatList } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { hs, ms, vs } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { MART_GRID_COLUMNS, useGridMetrics } from '@/theme/cards';
import { neutral } from '@/theme/brandTokens';
import AppText from '@/components/AppText';
import CoinsPromoBanners from '@/components/shared/CoinsPromoBanners';
import { useCartStore } from '@/state/store';
import type { Product, StoreProfile } from '@data/types';
import type { RootStackParamList } from '@/navigation/types';
import { gateway } from '@/services/api/GatewayClient';
import { requestQuickAdd } from '@/services/quickAdd';
import { openCatalogTarget } from '@/services/adsTarget';
import { useActiveDiscounts } from '@/services/pricing';
import { trackProductView } from '@/services/productViews';
import { warmDeals } from '@/services/routePrefetch';
import { useViewableTracking } from '@/hooks/useViewableTracking';
import { useNavBarScrollHandler } from '@/hooks/useAutoHideNavBar';
import { useStoreDistanceMap } from '@/hooks/useStoreDistanceMap';
import { useVendorProducts } from '@/features/catalog/hooks/useVendorProducts';
import MartProductCard from '@/features/ecommerce/cards/MartProductCard';

import { dealToProduct } from '@data/mart/deals';
import type { MartDeal } from './types';
import { useMartFeed } from './hooks/useMartFeed';
import { useNearbyMartStores } from './hooks/useNearbyMartStores';
import { withRefreshToing } from '@/services/refreshToing';
import { priceDeals, type MartFeedSection } from './services/martService';
import MartHomeSkeleton from './components/skeletons/MartHomeSkeleton';

import DealsOfDayRail from './components/mart-home/DealsOfDayRail';
import LocalVendorRail from './components/mart-home/LocalVendorRail';
import MartProductGrid from './components/mart-home/MartProductGrid';
import { VendorProfileView } from './components/vendor';
import {
  openSeeAll,
  resolveSeeAllDestination,
  type SeeAllHandlers,
  type SeeAllSection,
} from '@/lib/sduiSeeAll';

interface FaMartScreenProps {
  searchQuery?: string;
  onProductClick?: (product: any) => void;
  onSearchPress?: (query?: string) => void;
  /** The vendor whose profile drill-in is currently open (owned by the wrapper
   *  so header/tab-bar hiding and the vendor view update atomically). */
  vendor?: StoreProfile | null;
  /** Requests opening (vendor) or closing (null) the vendor profile drill-in. */
  onVendorPress?: (vendor: StoreProfile | null) => void;
  /** Open the Deals landing page for this vendor's discounted products. */
  onViewAllDiscounts?: (vendor: StoreProfile) => void;
  /** Hero poster rendered as the first scroll row so it passes behind the pinned header. */
  headerBanner?: React.ReactNode;
  /**
   * Superadmin-curated category rail (stacked image grid), drawn directly under the hero banner so
   * it is the first thing below the creative instead of scrolling away in the pinned header.
   */
  headerRail?: React.ReactNode;
  /** Static bottom clearance so the last row clears the floating nav (no layout animation). */
  contentBottomInset?: number;
}

/** Ids already reported by `warnUnrenderedSection`, so a re-render never re-logs the same miss. */
const warnedSections = new Set<string>();

/** Headline of the permanent nearby rail; translated in every app language (lib/i18n). */
const NEARBY_RAIL_TITLE = 'Nearby Shops';

/** One dev-only warning per unrenderable section kind (no logging in a release build). */
function warnUnrenderedSection(id: string, kind: string | undefined) {
  if (warnedSections.has(id)) return;
  warnedSections.add(id);
  console.warn(
    `[sdui] mart section "${id}" has no widget renderer (kind=${kind ?? 'missing'})` +
      ' — add the kind to FaMartScreen, or fix the published document.',
  );
}

/**
 * Mart home. Every rail is the published SDUI document: `GET /sdui/mart` answers the sections of
 * this surface in the order the admin authored them, already joined to their products and Mart
 * vendors, so the screen dispatches on `kind` and owns no rail of its own. There is no fixed
 * section registry and no fixture fallback: an unpublished surface renders an honest empty state,
 * and a failed read renders a retry state.
 *
 * The one client-owned piece is the permanent footer rail: real Mart shops within 25 km of the
 * shopper's live fix (`useNearbyMartStores` → `GET /stores/nearby`), below every published section
 * so the Studio cannot remove it. It renders only when it has rows; with no fix or a failed read it
 * stays hidden rather than claiming a radius it cannot measure.
 */
export function FaMartScreen({
  searchQuery = '',
  onProductClick,
  onSearchPress,
  vendor = null,
  onVendorPress,
  onViewAllDiscounts,
  headerBanner,
  headerRail,
  contentBottomInset = 0,
}: FaMartScreenProps) {
  const { feed, refreshing, refresh } = useMartFeed();
  const nearby = useNearbyMartStores();
  // 25 km service radius for this surface: search results and the published store rails hide shops
  // outside it; one directory read serves both.
  const storeDistances = useStoreDistanceMap('MART');
  const grid = useGridMetrics(MART_GRID_COLUMNS);
  const updateQuantity = useCartStore((s) => s.updateQuantity);
  /**
   * Deliberately non-reactive: cards read their own cart line (`useCartLineQuantity` in
   * `ProductCardBase`), so this screen must not subscribe to the cart array — a tap on one card used
   * to re-render the whole grid (and every callback identity below changed with it).
   */
  const quantityOf = useCallback(
    (id: string) => useCartStore.getState().cart.find((c) => c.id === id)?.quantity ?? 0,
    [],
  );
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const handleOpenYou = useCallback(() => navigation.navigate('You'), [navigation]);
  // Hide the Mart sub-app bottom nav while its feed scrolls, mirroring the hub header.
  const onNavScroll = useNavBarScrollHandler();

  const normalizedSearch = searchQuery.trim().toLowerCase();

  // Vendor header enrichment: the rail serves the PII-free list projection, so fetch the single
  // store (authed → full address/phone, anon → redacted). Falls back to the list row when absent.
  const [vendorDetail, setVendorDetail] = useState<StoreProfile | null>(vendor);
  useEffect(() => {
    setVendorDetail(vendor);
    if (!vendor) return;
    let active = true;
    gateway
      .getStore(vendor.id)
      .then((s) => {
        if (active && s) setVendorDetail(s);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [vendor]);

  // Vendor drill-in inventory: one shared hook (server `GET /stores/{id}/products` + approved
  // festival discounts), so the in-wrapper drill-in, the pushed vendor-details page and the deals
  // landing can never render divergent rows or prices. Empty in feed mode.
  const {
    products: vendorProducts,
    discounted: discountedProducts,
    loading: vendorProductsLoading,
  } = useVendorProducts(vendor?.id);

  // Feed search mode: full catalog search (FTS on the server), so results are no longer limited to
  // the local fixture pool. Empty when no query.
  const [searchResults, setSearchResults] = useState<Product[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [searchRetry, setSearchRetry] = useState(0);
  useEffect(() => {
    if (!normalizedSearch || vendor) {
      setSearchResults([]);
      setSearchLoading(false);
      setSearchError(false);
      return;
    }
    let active = true;
    // Drop stale rows so the skeleton is actually visible while the new query resolves,
    // instead of leaving the previous query's results on screen.
    setSearchResults([]);
    setSearchLoading(true);
    setSearchError(false);
    gateway
      .searchProducts(searchQuery.trim(), 'MART')
      .then((rows) => {
        if (!active) return;
        setSearchResults(rows);
        setSearchLoading(false);
        // Behavior analytics (ID-only, allowlisted): the `search` event has no product id of its
        // own, so it is anchored to the top result — mirrors SearchScreen.
        const anchor = rows.find((r) => r?.id)?.id;
        if (anchor) void gateway.trackEvent(String(anchor), 'search').catch(() => {});
      })
      .catch(() => {
        if (!active) return;
        setSearchResults([]);
        setSearchError(true);
        setSearchLoading(false);
      });
    return () => {
      active = false;
    };
  }, [normalizedSearch, searchQuery, vendor, searchRetry]);

  // Passive `view` impressions for the search-result grid and the vendor drill-in "All Products"
  // grid that actually scroll into view (deduped per session by `trackProductView`). PDP opens
  // still emit their own `view`.
  const { onViewableItemsChanged, viewabilityConfig } = useViewableTracking<Product>((p) =>
    trackProductView(p.id),
  );

  // Search results from stores beyond the 25 km service radius never list (an unknown store id or
  // an unanswered directory read stays visible — the radius never blanks the page).
  const visibleSearchResults = useMemo(
    () => searchResults.filter((row) => storeDistances.isWithinRadius(row.storeId)),
    [searchResults, storeDistances],
  );

  // The feed's single batch covers every published rail. One set keeps the overlay read short: the
  // same row can sit on more than one rail, and a festival price must be the same card to card.
  const discountIds = useMemo(() => {
    const ids = new Set<string>();
    for (const section of feed?.sections ?? []) {
      for (const deal of section.deals) ids.add(deal.id);
    }
    return [...ids];
  }, [feed?.sections]);
  const discounts = useActiveDiscounts(discountIds);

  const filteredVendorProducts = useMemo(
    () =>
      normalizedSearch
        ? vendorProducts.filter((p) => p.name.toLowerCase().includes(normalizedSearch))
        : vendorProducts,
    [vendorProducts, normalizedSearch],
  );

  const handleVendorPress = useCallback(
    (v: StoreProfile) => {
      onVendorPress?.(v);
    },
    [onVendorPress],
  );

  // Permanent footer: real Mart shops within 25 km of the live fix, under every published section.
  // The rows carry real store ids, so a tap runs the same `handleVendorPress` → real products flow.
  const nearbyFooter = useMemo(
    () =>
      nearby.stores.length > 0 ? (
        <LocalVendorRail
          title={NEARBY_RAIL_TITLE}
          vendors={nearby.stores}
          onVendorPress={handleVendorPress}
        />
      ) : null,
    [nearby.stores, handleVendorPress],
  );

  const handleDealPress = useCallback(
    (deal: MartDeal) => {
      // Canonical catalog row first (same resolver as the paid hero); local projection offline.
      void openCatalogTarget(deal.id, { onProduct: (p) => onProductClick?.(p) }, () =>
        dealToProduct(deal),
      );
    },
    [onProductClick],
  );

  // Passive impressions for the published product rails (deduped per session by trackProductView).
  const handleDealView = useCallback((deal: MartDeal) => trackProductView(deal.id), []);

  /** The rail's full list: the shared auto-wired destination, else the server list page seeded
   *  with the rail's own row order. */
  const seeAllHandlers = useMemo<SeeAllHandlers>(
    () => ({
      onLaunchSubApp: (app) => {
        if (app === 'FOOD') navigation.navigate('FoodApp');
        else navigation.navigate('SubApp', { subAppId: app });
      },
      onOpenDeals: (params) => navigation.navigate('DealsLanding', params),
      onOpenFoodCategory: (categoryId, title) =>
        navigation.navigate('FoodApp', {
          screen: 'FoodCategoryDrillIn',
          params: { categoryId, title },
        }),
      onOpenCategoryDrillIn: (app, categoryId, title) =>
        navigation.navigate('CategoryDrillIn', { tabId: categoryId, title, app }),
      onOpenSectionList: (list) => {
        const params = {
          mode: 'martDeals' as const,
          productIds: list.productIds,
          dishIds: list.dishIds,
          sectionId: list.sectionId,
          title: list.title || 'Offers',
          vertical: list.vertical,
        };
        if (list.productIds.length > 0) {
          warmDeals({ mode: 'martDeals', productIds: list.productIds });
        }
        navigation.navigate('DealsLanding', params);
      },
      onOpenStoreList: (list) =>
        navigation.navigate('DealsLanding', {
          mode: 'storeList',
          storeIds: list.storeIds,
          title: list.title,
          vertical: list.vertical,
        }),
    }),
    [navigation],
  );

  const handleSectionViewAll = useCallback(
    (section: MartFeedSection) => {
      const seeAllSection: SeeAllSection = {
        id: section.id,
        kind: section.kind,
        title: section.title,
        seeAllLabel: section.seeAllLabel,
        seeAllRoute: section.seeAllRoute,
        taxonomyCategoryIds: section.taxonomyCategoryIds,
        products: section.deals.map((deal) => ({ id: deal.id })),
        // The rail hides shops beyond the 25 km service radius; its "View all" lists the same set.
        stores: section.stores
          .filter((store) => storeDistances.isWithinRadius(store.id))
          .map((store) => ({ id: store.id })),
      };
      const destination = resolveSeeAllDestination(seeAllSection, 'MART');
      if (destination) {
        openSeeAll(destination, seeAllHandlers);
        return;
      }
      const productIds = section.deals.map((deal) => deal.id);
      if (productIds.length === 0) return;
      const params = {
        mode: 'martDeals' as const,
        productIds,
        title: section.title || 'Offers',
      };
      warmDeals(params);
      navigation.navigate('DealsLanding', params);
    },
    [navigation, seeAllHandlers, storeDistances],
  );

  const handleAddProduct = useCallback(
    (product: Product) => {
      void requestQuickAdd({
        id: product.id,
        name: product.name,
        price: product.price,
        emoji: product.emoji,
        app: 'MART',
        storeId: product.storeId ?? vendor?.id,
        category: product.category,
        hasVariants: product.hasVariants,
      });
    },
    [vendor],
  );

  const handleDealAdd = useCallback((deal: MartDeal) => {
    void requestQuickAdd({
      id: deal.id,
      name: deal.name,
      price: deal.price,
      emoji: 'mart',
      app: 'MART',
      storeId: deal.storeId,
      // Carried so the Add opens the pack sheet instead of adding one arbitrary pack.
      hasVariants: deal.hasVariants,
    });
  }, []);

  /** One published Mart section, drawn by the widget kind the admin authored. */
  const renderSection = (section: MartFeedSection): React.ReactNode => {
    if (section.hideWhenEmpty && section.deals.length === 0 && section.stores.length === 0) {
      return null;
    }
    const priced = priceDeals(section.deals, discounts);
    const seeAll = section.seeAllLabel.trim()
      ? () => handleSectionViewAll(section)
      : undefined;
    switch (section.kind) {
      case 'productRail':
        return (
          <DealsOfDayRail
            title={section.title || 'Offers'}
            deals={priced}
            onDealPress={handleDealPress}
            onViewAll={seeAll}
            quantityOf={quantityOf}
            onAdd={handleDealAdd}
            onIncrement={(id) => void updateQuantity(id, 1)}
            onDecrement={(id) => void updateQuantity(id, -1)}
            onItemView={handleDealView}
          />
        );
      case 'storeRail': {
        // 25 km service radius: a Mart store rail never lists a shop beyond it.
        const nearbyStores = section.stores.filter((store) =>
          storeDistances.isWithinRadius(store.id),
        );
        if (nearbyStores.length === 0) return null;
        return (
          <LocalVendorRail
            title={section.title || 'Mart Vendors'}
            vendors={nearbyStores}
            onVendorPress={handleVendorPress}
            onViewAll={seeAll}
          />
        );
      }
      case 'geoRail':
        // The gateway already filtered these rows to the section's `maxDistanceKm`, so the geo rail
        // is the same product rail the authored copy describes.
        return (
          <DealsOfDayRail
            title={section.title || 'Nearby Offers'}
            deals={priced}
            onDealPress={handleDealPress}
            onViewAll={seeAll}
            quantityOf={quantityOf}
            onAdd={handleDealAdd}
            onIncrement={(id) => void updateQuantity(id, 1)}
            onDecrement={(id) => void updateQuantity(id, -1)}
            onItemView={handleDealView}
          />
        );
      case 'audienceGrid':
      case 'chipGrid':
        return (
          <MartProductGrid
            title={section.title}
            deals={priced}
            onViewAll={seeAll}
            onDealPress={handleDealPress}
            onAdd={handleDealAdd}
            onIncrement={(id) => void updateQuantity(id, 1)}
            onDecrement={(id) => void updateQuantity(id, -1)}
          />
        );
      case 'promoPair':
        return <CoinsPromoBanners onOpenYou={handleOpenYou} />;
      default:
        // A section with no widget kind (or one this screen does not draw) has no renderer; say so
        // once per id in dev instead of silently rendering a guessed rail.
        if (__DEV__) warnUnrenderedSection(section.id, section.kind);
        return null;
    }
  };

  // The render list is the published document itself, in the authored order: the hero band is the
  // list header (painted by the wrapper), then every section the admin published.
  const feedSectionsData = (feed?.sections ?? []).flatMap((section) => {
    const component = renderSection(section);
    return component === null ? [] : [{ id: section.id, component }];
  });

  const handleBackToFeed = useCallback(() => {
    onVendorPress?.(null);
  }, [onVendorPress]);

  const handleRateVendor = useCallback(
    (v: StoreProfile) => navigation.navigate('RateVendor', { vendorId: v.id, vendorName: v.name }),
    [navigation],
  );

  const renderProductItem = useCallback(
    ({ item }: { item: Product }) => (
      <MartProductCard
        product={item}
        width={grid.itemWidth}
        onPress={() => onProductClick?.(item)}
        onAdd={() => handleAddProduct(item)}
        onIncrement={() => updateQuantity(item.id, 1)}
        onDecrement={() => updateQuantity(item.id, -1)}
      />
    ),
    [onProductClick, handleAddProduct, updateQuantity],
  );

  // ---- Store Drill-in Mode ----
  if (vendor) {
    return (
      <VendorProfileView
        vendor={vendorDetail ?? vendor}
        products={filteredVendorProducts}
        discountedProducts={discountedProducts}
        onBack={handleBackToFeed}
        onProductClick={onProductClick}
        onAddToCart={handleAddProduct}
        onUpdateQuantity={updateQuantity}
        onSearchPress={() => onSearchPress?.()}
        onViewAllDiscounts={onViewAllDiscounts ? () => onViewAllDiscounts(vendor) : undefined}
        onRateVendor={handleRateVendor}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={viewabilityConfig}
        loading={vendorProductsLoading}
      />
    );
  }

  // ---- Search Mode ----
  if (normalizedSearch) {
    return (
      <View style={styles.drillContainer}>
        <FlatList
          data={visibleSearchResults}
          keyExtractor={(item) => item.id}
          numColumns={MART_GRID_COLUMNS}
          contentContainerStyle={[
            styles.productGrid,
            { paddingBottom: SPACE.LIST_BOTTOM + contentBottomInset },
          ]}
          columnWrapperStyle={[styles.productRow, { gap: grid.gap }]}
          showsVerticalScrollIndicator={false}
          renderItem={renderProductItem}
          onViewableItemsChanged={onViewableItemsChanged}
          viewabilityConfig={viewabilityConfig}
          onScroll={onNavScroll}
          scrollEventThrottle={16}
          ListEmptyComponent={
            <View style={styles.emptyWrap}>
              {searchLoading ? (
                <SearchResultsSkeleton />
              ) : searchError ? (
                <>
                  <AppText style={styles.emptyText}>Could not reach search. Check your connection and try again.</AppText>
                  <TouchableOpacity
                    style={styles.retryBtn}
                    onPress={() => setSearchRetry((n) => n + 1)}
                    accessibilityRole="button"
                    accessibilityLabel="Retry search"
                  >
                    <AppText style={styles.retryText}>Try again</AppText>
                  </TouchableOpacity>
                </>
              ) : (
                <AppText style={styles.emptyText}>No products found for "{searchQuery}"</AppText>
              )}
            </View>
          }
        />
      </View>
    );
  }

  // ---- Feed Mode ----
  if (!feed) {
    return <MartHomeSkeleton />;
  }

  // The merchandising document itself failed (`GET /sdui/mart` rejected): the list is empty
  // because there is nothing to render, not because the admin published an empty surface. Say so and
  // offer the retry instead of a silent blank shelf.
  if (!feed.feedAuthoritative) {
    return (
      <FlatList
        data={[]}
        renderItem={() => null}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.feedContent,
          { paddingBottom: SPACE.LIST_BOTTOM + contentBottomInset },
        ]}
        refreshing={refreshing}
        onRefresh={withRefreshToing(refresh)}
        ListHeaderComponent={
          headerBanner || headerRail ? (
            <>
              {headerBanner}
              {headerRail}
            </>
          ) : null
        }
        ListFooterComponent={nearbyFooter}
        ListEmptyComponent={
          <View style={styles.emptyWrap}>
            <AppText style={styles.emptyText}>
              {feed.feedErrorCode === 'sdui_unavailable'
                ? 'Mart is temporarily unavailable. Please try again in a moment.'
                : feed.feedErrorCode === 'offline'
                  ? 'You are offline. Connect to the internet and try again.'
                  : 'Could not load Mart. Check your connection and try again.'}
            </AppText>
            <TouchableOpacity
              style={styles.retryBtn}
              onPress={refresh}
              accessibilityRole="button"
              accessibilityLabel="Retry Mart feed"
            >
              <AppText style={styles.retryText}>Try again</AppText>
            </TouchableOpacity>
          </View>
        }
      />
    );
  }

  return (
    <FlatList
      data={feedSectionsData}
      keyExtractor={(item) => item.id}
      renderItem={({ item }) => <>{item.component}</>}
      showsVerticalScrollIndicator={false}
      contentContainerStyle={[
        styles.feedContent,
        { paddingBottom: SPACE.LIST_BOTTOM + contentBottomInset },
      ]}
      ListHeaderComponent={
        headerBanner || headerRail ? (
          <>
            {headerBanner}
            {headerRail}
          </>
        ) : null
      }
      refreshing={refreshing}
      onRefresh={withRefreshToing(refresh)}
      onScroll={onNavScroll}
      scrollEventThrottle={16}
      ListFooterComponent={nearbyFooter}
      ListEmptyComponent={
        <View style={styles.emptyWrap}>
          <AppText style={styles.emptyText}>Nothing is published for Mart yet.</AppText>
          <AppText style={styles.emptySubText}>
            Add a banner, a product rail or a vendor rail in the Super Admin studio and publish it.
          </AppText>
        </View>
      }
    />
  );
}

/** Static placeholder grid while a Mart search is in flight — no shimmer, so it
 *  needs no Reduce-Motion guard. */
function SearchResultsSkeleton() {
  return (
    <View style={styles.skeletonGrid} accessible accessibilityLabel="Loading results">
      {Array.from({ length: 6 }).map((_, index) => (
        <View key={index} style={styles.skeletonCard}>
          <View style={styles.skeletonThumb} />
          <View style={styles.skeletonLine} />
          <View style={[styles.skeletonLine, styles.skeletonLineShort]} />
        </View>
      ))}
    </View>
  );
}

export default FaMartScreen;

const styles = StyleSheet.create({
  feedContent: {
    paddingBottom: SPACE.LIST_BOTTOM,
  },
  drillContainer: {
    flex: 1,
    backgroundColor: neutral.card,
  },
  skeletonGrid: {
    width: '100%',
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    paddingHorizontal: hs(12),
    paddingTop: vs(8),
  },
  skeletonCard: {
    width: '48%',
    marginBottom: vs(16),
  },
  skeletonThumb: {
    width: '100%',
    aspectRatio: 1,
    borderRadius: ms(12),
    backgroundColor: neutral.surfaceAlt,
  },
  skeletonLine: {
    height: vs(10),
    borderRadius: ms(5),
    backgroundColor: neutral.surfaceAlt,
    marginTop: vs(8),
  },
  skeletonLineShort: {
    width: '60%',
  },
  productGrid: {
    padding: hs(16),
    paddingBottom: SPACE.LIST_BOTTOM,
  },
  productRow: {},
  emptyWrap: {
    paddingTop: vs(60),
    paddingHorizontal: hs(24),
    alignItems: 'center',
  },
  emptyText: {
    fontSize: ms(13),
    fontWeight: '500',
    color: neutral.inkMuted,
    textAlign: 'center',
  },
  emptySubText: {
    fontSize: ms(12),
    color: neutral.inkMuted,
    textAlign: 'center',
    marginTop: vs(6),
  },
  retryBtn: {
    minHeight: 44,
    marginTop: vs(12),
    paddingHorizontal: hs(20),
    borderRadius: ms(22),
    borderWidth: 1,
    borderColor: neutral.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryText: {
    fontSize: ms(14),
    fontWeight: '600',
    color: neutral.ink,
  },
});
