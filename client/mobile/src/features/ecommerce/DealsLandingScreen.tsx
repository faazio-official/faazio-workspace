import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, StyleSheet, FlatList, TouchableOpacity, ActivityIndicator, type ListRenderItemInfo } from 'react-native';
import { ArrowLeft } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { hs, ms, vs } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { useGridMetrics, MART_GRID_COLUMNS } from '@/theme/cards';
import AppText from '@/components/AppText';
import { RouteTransitionGate } from '@/components/shared/WhitePageLoader';
import type { Product, SpecialDish } from '@data/types';
import { gateway, type HomeCampaignDetail } from '@/services/api/GatewayClient';
import { adCampaigns, getCampaignProducts, getCampaignStore } from '@data/home/campaigns';
import { getStoreById } from '@data/directory/stores';
import { isDiscounted } from '@/services/categoryVendors';
import { applyActiveDiscounts, useActiveDiscounts } from '@/services/pricing';
import { useCartStore } from '@/state/cartStore';
import { requestQuickAdd } from '@/services/quickAdd';
import {
  consumePrefetchedData,
  prefetchRouteData,
} from '@/services/routePrefetchCache';
import { ROUTE_PREFETCH_KEYS } from '@/services/routePrefetch';
import type { RootStackParamList } from '@/navigation/types';
import MartProductCard from '@/features/ecommerce/cards/MartProductCard';
import MenuItemRow from '@/features/food/components/MenuItemRow';
import { sectionDishes } from '@/features/food/services/restaurantFeedService';
import { dishToProduct } from '@data/food/specials';
import { localizedDishName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import { parentRamp } from '@/theme/brandTokens';

type Props = NativeStackScreenProps<RootStackParamList, 'DealsLanding'>;

/**
 * Deals landing page — one page, four entry modes:
 * - `campaign`: a brand campaign's full product grid (from the Home "Deals of the
 *   day" carousel "View all").
 * - `discounts`: a vendor's discounted products (from the Mart vendor profile
 *   "View All").
 * - `martDeals` / `martEssentials`: a rail's full row list (from the rail "View
 *   All"), catalog-resolved from the passed `productIds` — and, for a Food rail
 *   (`vertical: 'FOOD'`), the section's dishes drawn as the vertical menu rows.
 */
export function DealsLandingScreen({ navigation, route }: Props) {
  const { mode, campaignId, storeId, productIds, dishIds, sectionId, title: routeTitle, vertical } =
    route.params;
  const insets = useSafeAreaInsets();
  const addToCart = useCartStore((s) => s.addToCart);
  const updateQuantity = useCartStore((s) => s.updateQuantity);
  const language = useLanguageStore((s) => s.language);

  const isListMode = mode === 'martDeals' || mode === 'martEssentials';
  // A Food rail's "View all" opens the section's dishes as the vertical menu list.
  const isFoodDishList = isListMode && (vertical === 'FOOD' || (dishIds?.length ?? 0) > 0);
  // Both modes share the Mart 3-up grid: square images, 2-line names. Daily Essentials keeps no
  // rating badge and no add control.
  const isEssentialsGrid = mode === 'martEssentials';
  const columns = MART_GRID_COLUMNS;
  const grid = useGridMetrics(columns);
  const gridGap = grid.gap;
  const gridCardW = grid.itemWidth;

  // Local campaign fixture is the explicit offline shell only; while the gateway is enabled the
  // server-backed drill-in below is the sole origin. It is never used as an error fallback.
  const campaign = useMemo(
    () =>
      mode === 'campaign' && !gateway.remoteEnabled
        ? adCampaigns.find((c) => c.id === campaignId)
        : undefined,
    [mode, campaignId],
  );
  // Server-backed campaign drill-in (`GET /home/campaigns/{id}`, portal-published on the SDUI
  // `hotBrandDeals` section). When it returns nothing or fails, the honest empty state renders;
  // the local `campaign` above only applies offline.
  const [campaignView, setCampaignView] = useState<HomeCampaignDetail | null>(() =>
    mode === 'campaign' && campaignId
      ? (consumePrefetchedData<HomeCampaignDetail | null>(
          ROUTE_PREFETCH_KEYS.campaign(campaignId),
        ) ?? null)
      : null,
  );
  const [campaignLoading, setCampaignLoading] = useState(false);
  useEffect(() => {
    if (mode !== 'campaign' || !campaignId) {
      setCampaignView(null);
      setCampaignLoading(false);
      return;
    }
    let active = true;
    setCampaignLoading(true);
    prefetchRouteData(ROUTE_PREFETCH_KEYS.campaign(campaignId), () =>
      gateway.getHomeCampaign(campaignId),
    )
      .then((view) => {
        if (active) setCampaignView(view ?? null);
      })
      .catch(() => {
        if (active) setCampaignView(null);
      })
      .finally(() => {
        if (active) setCampaignLoading(false);
      });
    return () => {
      active = false;
    };
  }, [mode, campaignId]);

  const campaignStore = useMemo(
    () => campaignView?.store ?? (campaign ? getCampaignStore(campaign) : undefined),
    [campaignView, campaign],
  );
  // Prefer the bundled fixture (offline); otherwise resolve the store from the server directory so
  // a server-only vendor's "View all" does not dead-end on "Store not found".
  const localStore = useMemo(
    () => (mode === 'discounts' ? getStoreById(storeId ?? '') : undefined),
    [mode, storeId],
  );
  const [remoteStore, setRemoteStore] = useState<{ id: string; name: string } | null>(null);
  const [storeResolving, setStoreResolving] = useState(false);
  useEffect(() => {
    if (mode !== 'discounts' || localStore || !storeId) {
      setRemoteStore(null);
      setStoreResolving(false);
      return;
    }
    let active = true;
    setStoreResolving(true);
    prefetchRouteData(ROUTE_PREFETCH_KEYS.vendorStore(storeId), () => gateway.getStore(storeId))
      .then((s) => {
        if (active) setRemoteStore(s ? { id: s.id, name: s.name } : null);
      })
      .catch(() => {
        if (active) setRemoteStore(null);
      })
      .finally(() => {
        if (active) setStoreResolving(false);
      });
    return () => {
      active = false;
    };
  }, [mode, localStore, storeId]);
  const store = localStore ?? remoteStore;

  // `discounts` mode reads the vendor's ACTIVE catalog rows from the server (the same
  // `GET /stores/{id}/products` the vendor drill-in uses); `martDeals`/`martEssentials` resolve the
  // explicit id list through the batch catalog read. The `@data` local pool is the offline fallback
  // inside `GatewayClient`. `campaign` mode stays on the Home-owned `@data` campaigns.
  const [storeProducts, setStoreProducts] = useState<Product[]>([]);
  const [listProducts, setListProducts] = useState<Product[]>([]);
  const [foodDishes, setFoodDishes] = useState<SpecialDish[]>([]);
  const [foodSettled, setFoodSettled] = useState(!isFoodDishList);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (mode !== 'discounts' || !store) {
      setStoreProducts([]);
      setLoading(false);
      setFailed(false);
      return;
    }
    let active = true;
    setLoading(true);
    setFailed(false);
    prefetchRouteData(ROUTE_PREFETCH_KEYS.vendorProducts(store.id), () =>
      gateway.getStoreProducts(store.id),
    )
      .then((rows) => {
        if (active) setStoreProducts(rows as unknown as Product[]);
      })
      .catch(() => {
        if (active) {
          setStoreProducts([]);
          setFailed(true);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [mode, store, retry]);

  useEffect(() => {
    if (!isListMode || !productIds?.length) {
      setListProducts([]);
      if (!isListMode) {
        setLoading(false);
        setFailed(false);
      }
      return;
    }
    let active = true;
    setLoading(true);
    setFailed(false);
    prefetchRouteData(ROUTE_PREFETCH_KEYS.productsByIds(productIds), () =>
      gateway.getProductsByIds(productIds),
    )
      .then((rows) => {
        if (active) setListProducts(rows as unknown as Product[]);
      })
      .catch(() => {
        if (active) {
          setListProducts([]);
          setFailed(true);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isListMode, productIds, retry]);

  // Food rail drill-in: resolve the section's dishes from the Food SDUI document and keep the rail's
  // own id order, so the full list matches what the shopper just tapped through.
  useEffect(() => {
    if (!isFoodDishList) {
      setFoodDishes([]);
      setFoodSettled(true);
      return;
    }
    let active = true;
    setFoodSettled(false);
    setLoading(true);
    setFailed(false);
    gateway
      .getFoodFeed()
      .then((sections) => {
        if (!active) return;
        const wanted = dishIds ?? [];
        const section =
          (sectionId ? sections.find((row) => row.id === sectionId) : undefined) ??
          sections.find((row) => (row.dishes ?? []).some((dish) => wanted.includes(dish.id)));
        const rows = section ? sectionDishes(section) : [];
        const ordered =
          wanted.length > 0
            ? wanted
                .map((id) => rows.find((dish) => dish.id === id))
                .filter((dish): dish is SpecialDish => Boolean(dish))
            : rows;
        setFoodDishes(ordered);
      })
      .catch(() => {
        if (active) {
          setFoodDishes([]);
          setFailed(true);
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
          setFoodSettled(true);
        }
      });
    return () => {
      active = false;
    };
  }, [isFoodDishList, dishIds, sectionId, retry]);

  // Route gate: "ready" means this route's first read has an answer (or there was nothing to
  // read), so a genuinely empty deals list still reveals its honest empty state.
  const [initialReadDone, setInitialReadDone] = useState(false);
  useEffect(() => {
    if (initialReadDone) return;
    const settled =
      mode === 'campaign'
        ? !campaignLoading && (campaignView !== null || Boolean(campaign))
        : mode === 'discounts'
          ? Boolean(store) && !storeResolving && !loading
          : !loading && (listProducts.length > 0 || failed || !productIds?.length);
    if (settled) setInitialReadDone(true);
  }, [
    initialReadDone,
    mode,
    campaignLoading,
    campaignView,
    campaign,
    store,
    storeResolving,
    loading,
    listProducts.length,
    failed,
    productIds,
  ]);

  const baseProducts = useMemo<Product[]>(() => {
    if (mode === 'campaign') {
      if (campaignView?.products?.length) return campaignView.products as unknown as Product[];
      return campaign ? getCampaignProducts(campaign) : [];
    }
    if (isListMode) return listProducts;
    // The full vendor pool (not just fixture-discounted rows) so an approved festival opt-in on a
    // product without an authored MRP still surfaces once the server discount is overlaid.
    return storeProducts;
  }, [mode, campaignView, campaign, isListMode, listProducts, storeProducts]);

  // Overlay server-owned festival discounts (no-op in mock mode / when none apply), then keep only
  // what is actually on offer in `discounts` mode (authored MRP or an active opt-in).
  const discounts = useActiveDiscounts(baseProducts.map((p) => p.id));
  const products = useMemo(() => {
    const overlaid = applyActiveDiscounts(baseProducts, discounts);
    return mode === 'discounts' ? overlaid.filter(isDiscounted) : overlaid;
  }, [baseProducts, discounts, mode]);

  const handleBack = useCallback(() => navigation.goBack(), [navigation]);

  const handleProductPress = useCallback(
    (product: Product) => navigation.navigate('ProductDetail', { product }),
    [navigation],
  );

  // Non-reactive on purpose: each card reads its own line; a tap must not re-render this list.
  const qtyOf = (id: string) => useCartStore.getState().cart.find((c) => c.id === id)?.quantity ?? 0;

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<Product>) => {
      const qty = qtyOf(item.id);
      if (isEssentialsGrid) {
        return (
          <MartProductCard
            product={item}
            width={gridCardW}
            imageAspect={1}
            nameLines={2}
            showRating={false}
            showBadge={false}
            quantity={qty}
            isAdded={qty > 0}
            compactPrice
            onPress={() => handleProductPress(item)}
            onAdd={() => requestQuickAdd({ id: item.id, name: item.name, price: item.price, emoji: item.emoji, app: 'MART', storeId: item.storeId, hasVariants: item.hasVariants })}
            onIncrement={() => updateQuantity(item.id, 1)}
            onDecrement={() => updateQuantity(item.id, -1)}
          />
        );
      }
      return (
        <MartProductCard
          product={item}
          width={gridCardW}
          nameLines={2}
          showRating={false}
          quantity={qty}
          isAdded={qty > 0}
          onPress={() => handleProductPress(item)}
          onAdd={() => requestQuickAdd({ id: item.id, name: item.name, price: item.price, emoji: item.emoji, app: 'MART', storeId: item.storeId, hasVariants: item.hasVariants })}
          onIncrement={() => updateQuantity(item.id, 1)}
          onDecrement={() => updateQuantity(item.id, -1)}
        />
      );
    },
    [qtyOf, handleProductPress, addToCart, updateQuantity, isEssentialsGrid, gridCardW],
  );

  const openDish = useCallback(
    (dish: SpecialDish) => navigation.navigate('ProductDetail', { product: dishToProduct(dish) }),
    [navigation],
  );

  const addDish = useCallback(
    (dish: SpecialDish) => {
      void requestQuickAdd({
        id: dish.id,
        name: localizedDishName(dish, language),
        price: dish.price,
        emoji: 'dining',
        app: 'FOOD',
        restaurantId: dish.restaurantId,
      });
    },
    [language],
  );

  const renderFoodDish = useCallback(
    ({ item }: ListRenderItemInfo<SpecialDish>) => (
      <MenuItemRow
        dish={item}
        quantity={qtyOf(item.id)}
        onPress={() => openDish(item)}
        onAdd={() => addDish(item)}
        onIncrement={() => updateQuantity(item.id, 1)}
        onDecrement={() => updateQuantity(item.id, -1)}
      />
    ),
    [qtyOf, openDish, addDish, updateQuantity],
  );

  // A Food rail's full list: the section's dishes in the same vertical MenuItemRow layout the
  // restaurant menu and the Food category drill-in use.
  if (isFoodDishList) {
    return (
      <RouteTransitionGate isReady={foodSettled} variant="food">
        <View style={styles.container}>
          <View style={[styles.topBar, { paddingTop: insets.top + vs(4) }]}>
            <TouchableOpacity
              onPress={handleBack}
              style={styles.backBtn}
              activeOpacity={0.7}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityRole="button"
              accessibilityLabel="Go back"
            >
              <ArrowLeft size={ms(20)} color="#1E2022" strokeWidth={2.6} />
            </TouchableOpacity>
            <AppText style={styles.topBarTitle} numberOfLines={1}>
              {routeTitle || 'Dishes'}
            </AppText>
          </View>
          {loading ? (
            <View style={styles.emptyWrap}>
              <ActivityIndicator color={parentRamp.base} />
            </View>
          ) : failed ? (
            <View style={styles.emptyWrap}>
              <AppText style={styles.emptyTitle}>Couldn’t load dishes</AppText>
              <AppText style={styles.emptySub}>Please check your connection and try again.</AppText>
              <TouchableOpacity
                style={styles.retryBtn}
                onPress={() => setRetry((n) => n + 1)}
                accessibilityRole="button"
                accessibilityLabel="Retry loading dishes"
              >
                <AppText style={styles.retryText}>Try again</AppText>
              </TouchableOpacity>
            </View>
          ) : (
            <FlatList
              data={foodDishes}
              keyExtractor={(dish) => dish.id}
              renderItem={renderFoodDish}
              contentContainerStyle={styles.foodListContent}
              showsVerticalScrollIndicator={false}
              ListEmptyComponent={
                <View style={styles.emptyWrap}>
                  <AppText style={styles.emptyTitle}>No dishes right now</AppText>
                  <AppText style={styles.emptySub}>Check back soon for new dishes.</AppText>
                </View>
              }
            />
          )}
        </View>
      </RouteTransitionGate>
    );
  }

  const notFound =
    (mode === 'campaign' && !campaign && !campaignView && !campaignLoading) ||
    (mode === 'discounts' && !store && !storeResolving);

  if (notFound) {
    return (
      <View style={[styles.container, styles.center]}>
        <AppText style={styles.emptyTitle}>
          {mode === 'campaign' ? 'Campaign not found' : 'Store not found'}
        </AppText>
        <AppText style={styles.emptySub}>
          This {mode === 'campaign' ? 'campaign' : 'vendor'} is no longer available.
        </AppText>
      </View>
    );
  }

  const title =
    mode === 'campaign'
      ? (campaignStore?.name ?? routeTitle ?? 'Deals')
      : mode === 'discounts'
        ? (store?.name ?? routeTitle ?? 'Deals')
        : (routeTitle ?? (mode === 'martDeals' ? 'Deals of the Day' : 'Daily Essentials'));

  // Paid items are inline sponsored cards inside the rails (0208), so the landing screen has no
  // standalone ad rail: the sector rail that lived here is gone with the wallet.

  return (
    <RouteTransitionGate isReady={initialReadDone} variant="store">
      <View style={styles.container}>
      <View style={[styles.topBar, { paddingTop: insets.top + vs(4) }]}>
        <TouchableOpacity
          onPress={handleBack}
          style={styles.backBtn}
          activeOpacity={0.7}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <ArrowLeft size={ms(20)} color="#1E2022" strokeWidth={2.6} />
        </TouchableOpacity>
        <AppText style={styles.topBarTitle} numberOfLines={1}>{title}</AppText>
      </View>

      <FlatList
        data={products}
        key={columns}
        keyExtractor={(item) => item.id}
        numColumns={columns}
        columnWrapperStyle={[styles.productRow, { columnGap: gridGap }]}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        renderItem={renderItem}
        ListHeaderComponent={
          mode === 'campaign' ? (
            <View style={styles.hero}>
              <AppText style={styles.heroBrand} numberOfLines={1}>
                {campaignStore?.name}
              </AppText>
              {campaignStore?.offerTag ? (
                <View style={styles.discountPill}>
                  <AppText style={styles.discountText} numberOfLines={1}>
                    {campaignStore.offerTag}
                  </AppText>
                </View>
              ) : null}
            </View>
          ) : mode === 'discounts' ? (
            <View style={styles.hero}>
              <AppText style={styles.heroBrand}>{store?.name}</AppText>
              <AppText style={styles.heroSub}>Discounted Products</AppText>
            </View>
          ) : null
        }
        ListEmptyComponent={
          loading || campaignLoading ? (
            <View style={styles.emptyWrap}>
              <ActivityIndicator color={parentRamp.base} />
            </View>
          ) : failed ? (
            <View style={styles.emptyWrap}>
              <AppText style={styles.emptyTitle}>Couldn’t load deals</AppText>
              <AppText style={styles.emptySub}>Please check your connection and try again.</AppText>
              <TouchableOpacity
                style={styles.retryBtn}
                onPress={() => setRetry((n) => n + 1)}
                accessibilityRole="button"
                accessibilityLabel="Retry loading deals"
              >
                <AppText style={styles.retryText}>Try again</AppText>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.emptyWrap}>
              <AppText style={styles.emptyTitle}>No deals right now</AppText>
              <AppText style={styles.emptySub}>Check back soon for new offers.</AppText>
            </View>
          )
        }
      />
      </View>
    </RouteTransitionGate>
  );
}

export default DealsLandingScreen;

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FFFFFF',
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
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  backBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F1F5F9',
  },
  topBarTitle: {
    fontSize: ms(16),
    fontWeight: '800',
    color: '#1E2022',
    flexShrink: 1,
  },
  listContent: {
    padding: hs(16),
    paddingBottom: SPACE.LIST_BOTTOM,
  },
  foodListContent: {
    paddingHorizontal: hs(12),
    paddingTop: vs(12),
    paddingBottom: SPACE.LIST_BOTTOM,
  },
  productRow: {
    marginBottom: SPACE.ITEM,
  },
  hero: {
    marginBottom: SPACE.BLOCK,
  },
  heroBrand: {
    fontSize: ms(20),
    fontWeight: '900',
    color: '#1E2022',
  },
  discountPill: {
    alignSelf: 'flex-start',
    marginTop: vs(6),
    backgroundColor: '#FEF3C7',
    paddingHorizontal: hs(10),
    paddingVertical: vs(4),
    borderRadius: ms(10),
  },
  discountText: {
    fontSize: ms(9),
    fontWeight: '900',
    color: '#B45309',
  },
  heroSub: {
    fontSize: ms(12),
    fontWeight: '600',
    color: '#64748b',
    marginTop: vs(6),
  },
  emptyWrap: {
    alignItems: 'center',
    paddingVertical: vs(60),
    paddingHorizontal: hs(24),
  },
  emptyTitle: {
    fontSize: ms(13),
    fontWeight: '800',
    color: '#1E2022',
  },
  emptySub: {
    fontSize: ms(13),
    color: '#475569',
    fontWeight: '400',
    marginTop: vs(6),
    textAlign: 'center',
  },
  retryBtn: {
    minHeight: 44,
    marginTop: vs(14),
    paddingHorizontal: hs(20),
    borderRadius: ms(22),
    borderWidth: 1,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryText: {
    fontSize: ms(14),
    fontWeight: '600',
    color: '#0F172A',
  },
});
