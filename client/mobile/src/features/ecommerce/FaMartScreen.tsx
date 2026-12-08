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
import { warmDeals, warmVendor } from '@/services/routePrefetch';
import { useViewableTracking } from '@/hooks/useViewableTracking';
import { useNavBarScrollHandler } from '@/hooks/useAutoHideNavBar';
import { useVendorProducts } from '@/features/catalog/hooks/useVendorProducts';
import MartProductCard from '@/features/ecommerce/cards/MartProductCard';

import { dealToProduct } from '@data/mart/deals';
import { essentialToProduct } from './services/martService';
import type { MartDeal, MartEssential } from './types';
import { useMartFeed } from './hooks/useMartFeed';
import { withRefreshToing } from '@/services/refreshToing';
import { priceDeals, priceEssentials } from './services/martService';
import { MART_FEED_SECTION_IDS } from './services/martFeedSections';
import MartHomeSkeleton from './components/skeletons/MartHomeSkeleton';

import DealsOfDayRail from './components/mart-home/DealsOfDayRail';
import DailyEssentialsRail from './components/mart-home/DailyEssentialsRail';
import LocalVendorRail from './components/mart-home/LocalVendorRail';
import SponsoredRail from '@/components/shared/SponsoredRail';
import { VendorProfileView } from './components/vendor';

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

/**
 * A store's drill-in inventory is served by the gateway (`GET /stores/{id}/products`,
 * `catalog.products` filtered by `store_id` + `status = ACTIVE`). The local empty fallback keeps the
 * drill-in renderable offline; the server is the origin.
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
  const grid = useGridMetrics(MART_GRID_COLUMNS);
  const addToCart = useCartStore((s) => s.addToCart);
  const updateQuantity = useCartStore((s) => s.updateQuantity);
  /**
   * Deliberately non-reactive: cards read their own cart line (`useCartLineQuantity` in
   * ProductCardBase), so this screen must not subscribe to the cart array — a tap on one card used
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

  // Feed search mode: full catalog search (FTS on the server, local mirror offline), so results
  // are no longer limited to the local fixture pool. Empty when no query.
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

  // The feed's single batch covers the Deals rail + Daily Essentials (and is shared with the paid
  // shelf via `SponsoredRail discounts`). The vendor drill-in pool self-serves inside
  // `useVendorProducts` (only when a vendor is open), so the shopper price is identical everywhere
  // without a duplicate request while the feed is on screen.
  const discountIds = useMemo(
    () => [
      ...(feed?.deals ?? []).map((d) => d.id),
      ...(feed?.dailyEssentials ?? []).map((i) => i.id),
    ],
    [feed?.deals, feed?.dailyEssentials],
  );
  const discounts = useActiveDiscounts(discountIds);

  const pricedDeals = useMemo(
    () => priceDeals(feed?.deals ?? [], discounts),
    [feed?.deals, discounts],
  );
  const pricedEssentials = useMemo(
    () => priceEssentials(feed?.dailyEssentials ?? [], discounts),
    [feed?.dailyEssentials, discounts],
  );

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

  const handleDealPress = useCallback(
    (deal: MartDeal) => {
      // Canonical catalog row first (same resolver as the paid hero); local projection offline.
      void openCatalogTarget(deal.id, { onProduct: (p) => onProductClick?.(p) }, () =>
        dealToProduct(deal),
      );
    },
    [onProductClick],
  );

  const handleEssentialPress = useCallback(
    (item: MartEssential) => {
      void openCatalogTarget(item.id, { onProduct: (p) => onProductClick?.(p) }, () =>
        essentialToProduct(item),
      );
    },
    [onProductClick],
  );

  // Passive impressions for the two Mart feed rails (deduped per session by trackProductView).
  const handleDealView = useCallback((deal: MartDeal) => trackProductView(deal.id), []);
  const handleEssentialView = useCallback((item: MartEssential) => trackProductView(item.id), []);

  // Rail "View All" → the Deals landing grid (server list mode, no Home-owned fixture).
  const handleViewAllDeals = useCallback(() => {
    const params = {
      mode: 'martDeals' as const,
      productIds: pricedDeals.map((d) => d.id),
      title: 'Deals of the Day',
    };
    warmDeals(params);
    navigation.navigate('DealsLanding', params);
  }, [navigation, pricedDeals]);

  const handleViewAllEssentials = useCallback(() => {
    const params = {
      mode: 'martEssentials' as const,
      productIds: pricedEssentials.map((i) => i.id),
      title: 'Daily Essentials',
    };
    warmDeals(params);
    navigation.navigate('DealsLanding', params);
  }, [navigation, pricedEssentials]);

  /**
   * Open a vendor the way a vendor card does: the in-wrapper profile drill-in, which the wrapper owns
   * so the header/tab-bar hiding and the cart scope follow. The rail only carries nearby stores, so a
   * store outside it is resolved from the gateway and opens that same in-wrapper profile — never a
   * second, look-alike vendor page.
   */
  const openVendorProfile = useCallback(
    async (storeId: string) => {
      const known = feed?.localVendors.find((v) => v.id === storeId);
      if (known && onVendorPress) {
        onVendorPress(known);
        return;
      }
      const store = await gateway.getStore(storeId).catch(() => undefined);
      if (!store) return;
      if (onVendorPress) onVendorPress(store);
    },
    [feed?.localVendors, onVendorPress],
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

  const handleDealAdd = useCallback(
    (deal: MartDeal) => {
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
    },
    [],
  );

  const handleEssentialAdd = useCallback(
    (item: MartEssential) => {
      void requestQuickAdd({
        id: item.id,
        name: item.name,
        price: item.price,
        emoji: item.emoji,
        app: 'MART',
        storeId: item.storeId,
        hasVariants: item.hasVariants,
      });
    },
    [],
  );

  // Section nodes keyed by the registry id; the paid/organic order comes from MART_FEED_SECTIONS
  // (martFeedSections.ts) so the contract has one source. The footer ("vendors") is rendered below.
  const sectionNodes: Record<string, React.ReactNode> = {
    // Paid Mart showcase (SPONSORED_SHOWCASE) — same closed-loop pipeline as the Home rail; collapses
    // to nothing when there is no LIVE fill.
    sponsoredShowcase: (
      <SponsoredRail
        placement="SPONSORED_SHOWCASE"
        layout="grid"
        onProductClick={onProductClick}
        addToCart={addToCart}
        onAdded={(product) => {
          if (product.storeId) openVendorProfile(product.storeId);
        }}
        quantityOf={quantityOf}
        onIncrement={(id) => void updateQuantity(id, 1)}
        onDecrement={(id) => void updateQuantity(id, -1)}
        discounts={discounts}
        renderCard={(product, h) => (
          <MartProductCard
            key={product.id}
            product={product as unknown as Product}
            width={grid.itemWidth}
            variant="grid2"
            imageAspect={1}
            quantity={h.quantity}
            isAdded={h.isAdded}
            onPress={h.onPress}
            onAdd={h.onAdd}
            onIncrement={h.onIncrement}
            onDecrement={h.onDecrement}
          />
        )}
      />
    ),
    deals: (
      <DealsOfDayRail
        deals={pricedDeals}
        onDealPress={handleDealPress}
        onViewAll={handleViewAllDeals}
        quantityOf={quantityOf}
        onAdd={handleDealAdd}
        onIncrement={(id) => void updateQuantity(id, 1)}
        onDecrement={(id) => void updateQuantity(id, -1)}
        onItemView={handleDealView}
      />
    ),
    essentials: (
      <>
        <CoinsPromoBanners onOpenYou={handleOpenYou} />
        <DailyEssentialsRail
          items={pricedEssentials}
          onItemPress={handleEssentialPress}
          onViewAll={handleViewAllEssentials}
          quantityOf={quantityOf}
          onAdd={handleEssentialAdd}
          onIncrement={(id) => void updateQuantity(id, 1)}
          onDecrement={(id) => void updateQuantity(id, -1)}
          onItemView={handleEssentialView}
        />
      </>
    ),
  };

  const feedSectionsData = MART_FEED_SECTION_IDS.map((id) => ({ id, component: sectionNodes[id] }));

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
          data={searchResults}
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

  // The merchandising document itself failed (`GET /sdui/mart` rejected): both organic rails are
  // empty because there is nothing to render, not because the admin published nothing. Say so and
  // offer the retry, instead of two silent blank shelves (the paid showcase above stays whatever the
  // ad server serves, and the vendor footer stays whatever the directory returned).
  if (!feed.feedAuthoritative) {
    return (
      <FlatList
        data={MART_FEED_SECTION_IDS.filter((id) => id === 'sponsoredShowcase').map((id) => ({
          id,
          component: sectionNodes[id],
        }))}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <>{item.component}</>}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.feedContent,
          { paddingBottom: SPACE.LIST_BOTTOM + contentBottomInset },
        ]}
        refreshing={refreshing}
        onRefresh={withRefreshToing(refresh)}
        ListEmptyComponent={
          <View style={styles.emptyWrap}>
            <AppText style={styles.emptyText}>
              Could not load today's deals and essentials. Check your connection and try again.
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
        ListFooterComponent={
          <LocalVendorRail vendors={feed.localVendors} onVendorPress={handleVendorPress} />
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
      ListFooterComponent={
        <LocalVendorRail vendors={feed.localVendors} onVendorPress={handleVendorPress} />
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
    alignItems: 'center',
  },
  emptyText: {
    fontSize: ms(13),
    fontWeight: '500',
    color: neutral.inkMuted,
    textAlign: 'center',
    paddingHorizontal: hs(24),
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
