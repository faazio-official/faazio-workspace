import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  StyleSheet,
  FlatList,
  ActivityIndicator,
  TouchableOpacity,
  type ListRenderItemInfo,
  type TextInput,
} from 'react-native';
import { ArrowLeft, MapPin, Search, X } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppImage } from '@/components/shared/AppImage';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import AppText from '@/components/AppText';
import { localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import AppTextInput from '@/components/AppTextInput';
import { hs, ms, vs } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { getStoreById, type StoreRecord } from '@data/directory/stores';
import { gateway } from '@/services/api/GatewayClient';
import {
  consumePrefetchedData,
  prefetchRouteData,
} from '@/services/routePrefetchCache';
import { ROUTE_PREFETCH_KEYS } from '@/services/routePrefetch';
import type { Product } from '@data/types';
import { matchesQuery } from '@/services/categoryVendors';
import { useVendorProducts } from '@/features/catalog/hooks/useVendorProducts';
import type { RootStackParamList } from '@/navigation/types';
import SearchPharmaProductCard from '@/features/pharma/components/SearchPharmaProductCard';
import ProductCardBase from '@/components/shared/ProductCardBase';
import { useCartProductActions } from '@/components/shared/hooks';
import { MART_GRID_COLUMNS, useGridMetrics } from '@/theme/cards';
import { neutral, parentRamp, semantic } from '@/theme/brandTokens';
import { formatRating } from '@/components/shared/format';
import { RouteTransitionGate } from '@/components/shared/WhitePageLoader';
import VendorProfileSkeleton from '@/features/ecommerce/components/vendor/VendorProfileSkeleton';

type Props = NativeStackScreenProps<RootStackParamList, 'VendorDetails'>;

/** One-per-row product card for Pharma — the Mart store uses the 3-up grid below. */
const ProductRow = memo(function ProductRow({
  product,
  onPress,
}: {
  product: Product;
  onPress?: (product: Product) => void;
}) {
  return <SearchPharmaProductCard product={product} onPress={onPress} showStoreHeader={false} />;
});

/** Mart store-search result: the same 3-up grid card the vendor page uses (own cart line). */
const MartGridItem = memo(function MartGridItem({
  product,
  onPress,
}: {
  product: Product;
  onPress?: (product: Product) => void;
}) {
  const cart = useCartProductActions(product);
  const grid = useGridMetrics(MART_GRID_COLUMNS);
  return (
    <ProductCardBase
      product={product}
      appBrand="MART"
      variant="grid2"
      width={grid.itemWidth}
      imageAspect={1}
      roundedImageBottom
      showRating={false}
      showBadge={false}
      quantity={cart.quantity}
      isAdded={cart.isAdded}
      onPress={() => onPress?.(product)}
      onAdd={cart.onAdd}
      onIncrement={cart.onIncrement}
      onDecrement={cart.onDecrement}
    />
  );
});

/**
 * Vendor Details page: a single store's products with an inline searchbar to its
 * right of the back arrow. The tapped sub-category's query is pre-applied; typing
 * re-filters that vendor's product pool live. The field does not autofocus, so the
 * store header stays visible on open.
 */
export function VendorDetailScreen({ navigation, route }: Props) {
  const { storeId, app, initialQuery, autoFocusSearch } = route.params;
  const insets = useSafeAreaInsets();
  const language = useLanguageStore((s) => s.language);
  const grid = useGridMetrics(MART_GRID_COLUMNS);
  const [query, setQuery] = useState(initialQuery ?? '');
  const searchRef = useRef<TextInput>(null);

  // Focus the search field after the navigation transition settles when opened from a
  // store search action — `autoFocus` alone is unreliable on Android.
  useEffect(() => {
    if (!autoFocusSearch) return;
    const timer = setTimeout(() => searchRef.current?.focus(), 250);
    return () => clearTimeout(timer);
  }, [autoFocusSearch]);

  // The server row (directory.stores) is the origin while the gateway is enabled; the
  // local directory entry is used only as an explicit offline shell. A failed live read
  // resolves to the "Store not found" empty state — never a fixture store shown as live.
  // Tap-time prefetch seeds the row so the route gate can open without a second read.
  const [store, setStore] = useState<StoreRecord | undefined>(() =>
    gateway.remoteEnabled
      ? consumePrefetchedData<StoreRecord | undefined>(ROUTE_PREFETCH_KEYS.vendorStore(storeId)) ??
        undefined
      : getStoreById(storeId),
  );
  const [resolved, setResolved] = useState(
    () =>
      !gateway.remoteEnabled ||
      consumePrefetchedData<StoreRecord | undefined>(ROUTE_PREFETCH_KEYS.vendorStore(storeId)) !==
        undefined,
  );
  useEffect(() => {
    let active = true;
    prefetchRouteData(ROUTE_PREFETCH_KEYS.vendorStore(storeId), () => gateway.getStore(storeId))
      .then((s) => {
        if (active && s) setStore(s);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setResolved(true);
      });
    return () => {
      active = false;
    };
  }, [storeId]);

  // Vendor inventory: one shared hook (server `GET /stores/{id}/products` + approved festival
  // discounts), so this page, the in-wrapper drill-in and the deals landing can never diverge.
  const {
    products: pricedProducts,
    loading: productsLoading,
    error: productsError,
    retry: retryProducts,
  } = useVendorProducts(storeId);

  const filtered = useMemo(() => {
    if (!query.trim()) return pricedProducts;
    return pricedProducts.filter((p) => matchesQuery(p, query));
  }, [pricedProducts, query]);

  const handleBack = useCallback(() => navigation.goBack(), [navigation]);

  const handleProductPress = useCallback(
    (product: Product) => navigation.navigate('ProductDetail', { product }),
    [navigation],
  );

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<Product>) =>
      app === 'FA_MART' ? (
        <MartGridItem product={item} onPress={handleProductPress} />
      ) : (
        <ProductRow product={item} onPress={handleProductPress} />
      ),
    [app, handleProductPress],
  );

  const storeReady = resolved;

  return (
    <RouteTransitionGate
      isReady={storeReady}
      variant="store"
      status={store ? `Opening ${localizedName(store, language)}...` : 'Opening this store...'}
      skeleton={<VendorProfileSkeleton />}
    >
    {store ? (
    <View style={styles.container}>
      {/* Top bar: back arrow + inline searchbar filling the rest. */}
      <View style={[styles.topBar, { paddingTop: insets.top + vs(4) }]}>
        <TouchableOpacity
          onPress={handleBack}
          style={styles.backBtn}
          activeOpacity={0.7}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <ArrowLeft size={ms(20)} color={neutral.ink} strokeWidth={1.75} />
        </TouchableOpacity>
        <View style={styles.searchWrap}>
          <Search size={ms(16)} color={neutral.inkSubtle} strokeWidth={1.75} />
          <AppTextInput
            ref={searchRef}
            style={styles.searchInput}
            value={query}
            onChangeText={setQuery}
            placeholder={`Search in ${localizedName(store, language)}`}
            placeholderTextColor={neutral.inkSubtle}
            returnKeyType="search"
            clearButtonMode="never"
            accessibilityLabel={`Search in ${localizedName(store, language)}`}
            autoCorrect={false}
          />
          {query.length > 0 && (
            <TouchableOpacity
              onPress={() => setQuery('')}
              activeOpacity={0.7}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityRole="button"
              accessibilityLabel="Clear search"
            >
              <X size={ms(16)} color={neutral.inkSubtle} strokeWidth={1.75} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      <FlatList
        key={app === 'FA_MART' ? 'mart-grid' : 'pharma-rows'}
        data={filtered}
        keyExtractor={(item) => item.id}
        numColumns={app === 'FA_MART' ? MART_GRID_COLUMNS : 1}
        columnWrapperStyle={
          app === 'FA_MART'
            ? [styles.gridRow, { paddingHorizontal: grid.gutter, gap: grid.gap }]
            : undefined
        }
        renderItem={renderItem}
        ListHeaderComponent={
          <View>
            {/* Compact profile block. */}
            <View style={styles.board}>
              <AppImage source={{ uri: store.coverImage }} style={styles.cover} contentFit="cover" cachePolicy="memory-disk" />
              <View style={styles.storeInfoRow}>
                <View style={styles.logoContainer}>
                  <AppImage source={{ uri: store.coverImage }} style={styles.logo} contentFit="cover" cachePolicy="memory-disk" />
                  <View style={styles.ratingBadge}>
                    <AppText style={styles.ratingText}>{formatRating(store.rating)}</AppText>
                  </View>
                </View>
                <View style={styles.storeDetails}>
                  <AppText style={styles.storeName} numberOfLines={1}>{localizedName(store, language)}</AppText>
                  <View style={styles.metaRow}>
                    <MapPin size={ms(13)} color={neutral.inkSubtle} />
                    <AppText style={styles.metaText} numberOfLines={1}>
                      {store.address ? store.address.split(',').slice(0, 2).join(',') : store.distance} · {store.distance}
                    </AppText>
                  </View>
                  <View style={styles.metaRow}>
                    <AppText style={styles.metaText}>{store.deliveryTime} delivery</AppText>
                    {store.offerTag ? (
                      <View style={styles.offerBadge}>
                        <AppText style={styles.offerText} numberOfLines={1}>{store.offerTag}</AppText>
                      </View>
                    ) : null}
                  </View>
                </View>
              </View>
            </View>

            <View style={styles.resultsHeader}>
              <AppText style={styles.resultsCount}>
                {filtered.length} {filtered.length === 1 ? 'item' : 'items'}
              </AppText>
            </View>
          </View>
        }
        ListEmptyComponent={
          <View style={styles.emptyWrap}>
            {productsLoading ? (
              <ActivityIndicator color={parentRamp.base} />
            ) : productsError ? (
              <>
                <AppText style={styles.emptyTitle}>Could not load products</AppText>
                <AppText style={styles.emptySub}>Check your connection and try again.</AppText>
                <TouchableOpacity
                  onPress={retryProducts}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityLabel="Retry loading store products"
                  style={styles.retryBtn}
                >
                  <AppText style={styles.retryText}>Try again</AppText>
                </TouchableOpacity>
              </>
            ) : query.trim() ? (
              <>
                <AppText style={styles.emptyTitle}>No matches found</AppText>
                <AppText style={styles.emptySub}>Try a different search for this store.</AppText>
              </>
            ) : (
              <>
                <AppText style={styles.emptyTitle}>No products yet</AppText>
                <AppText style={styles.emptySub}>This store hasn’t listed any products.</AppText>
              </>
            )}
          </View>
        }
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      />
    </View>
    ) : (
      <View style={[styles.container, styles.center]}>
        <AppText style={styles.emptyTitle}>Store not found</AppText>
        <AppText style={styles.emptySub}>This vendor is no longer available.</AppText>
      </View>
    )}
    </RouteTransitionGate>
  );
}

export default VendorDetailScreen;

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: neutral.surfaceAlt,
  },
  center: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    paddingHorizontal: hs(12),
    paddingBottom: vs(10),
    backgroundColor: neutral.card,
  },
  backBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: neutral.surfaceAlt,
  },
  searchWrap: {
    flex: 1,
    minHeight: 44,
    borderRadius: ms(22),
    backgroundColor: neutral.surfaceAlt,
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(8),
    paddingHorizontal: hs(14),
  },
  searchInput: {
    flex: 1,
    fontSize: ms(12),
    color: neutral.ink,
    paddingVertical: 0,
  },
  listContent: {
    paddingBottom: SPACE.LIST_BOTTOM,
  },
  gridRow: {
    flexDirection: 'row',
  },
  board: {
    paddingHorizontal: hs(12),
    paddingTop: vs(4),
  },
  cover: {
    width: '100%',
    height: vs(110),
    borderRadius: ms(16),
  },
  storeInfoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(12),
    marginTop: SPACE.ITEM,
  },
  logoContainer: {
    position: 'relative',
  },
  logo: {
    width: ms(56),
    height: ms(56),
    borderRadius: ms(14),
  },
  ratingBadge: {
    position: 'absolute',
    bottom: -ms(6),
    alignSelf: 'center',
    backgroundColor: semantic.success,
    borderRadius: ms(8),
    paddingHorizontal: hs(6),
    paddingVertical: vs(1),
  },
  ratingText: {
    fontSize: ms(11),
    fontWeight: '600',
    color: '#FFFFFF',
  },
  storeDetails: {
    flex: 1,
    gap: vs(4),
  },
  storeName: {
    fontSize: ms(16),
    fontWeight: '600',
    color: neutral.ink,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(5),
    flexWrap: 'wrap',
  },
  metaText: {
    fontSize: ms(12),
    fontWeight: '500',
    color: neutral.inkMuted,
  },
  offerBadge: {
    backgroundColor: parentRamp.tint,
    borderRadius: ms(6),
    paddingHorizontal: hs(6),
    paddingVertical: vs(2),
    maxWidth: hs(200),
  },
  offerText: {
    fontSize: ms(11),
    fontWeight: '600',
    color: parentRamp.deep,
  },
  resultsHeader: {
    paddingHorizontal: hs(12),
    paddingTop: vs(16),
    paddingBottom: vs(8),
  },
  resultsCount: {
    fontSize: ms(12),
    fontWeight: '600',
    color: neutral.inkMuted,
  },
  emptyWrap: {
    alignItems: 'center',
    paddingVertical: SPACE.LIST_BOTTOM,
    paddingHorizontal: hs(24),
  },
  emptyTitle: {
    fontSize: ms(14),
    fontWeight: '600',
    color: neutral.ink,
  },
  emptySub: {
    fontSize: ms(12),
    color: neutral.inkMuted,
    fontWeight: '500',
    marginTop: vs(4),
    textAlign: 'center',
  },
  retryBtn: {
    minHeight: 44,
    justifyContent: 'center',
    marginTop: vs(10),
    paddingHorizontal: hs(12),
  },
  retryText: {
    fontSize: ms(13),
    fontWeight: '600',
    color: parentRamp.base,
    textDecorationLine: 'underline',
  },
});
