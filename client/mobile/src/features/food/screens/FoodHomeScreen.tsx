import React, { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  View,
  StyleSheet,
  TouchableOpacity,
  type NativeSyntheticEvent,
  type NativeScrollEvent,
} from 'react-native';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { useSharedValue } from 'react-native-reanimated';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { hs, ms } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { foodTheme } from '../constants/theme';
import AppText from '@/components/AppText';
import { useRestaurantFeed } from '../hooks/useRestaurantFeed';
import {
  sectionDishes,
  storeToRestaurant,
  type FoodFeedSection,
} from '../services/restaurantFeedService';
import type { FoodStackParamList, RootStackParamList } from '@/navigation/types';
import type { FoodRestaurant, SpecialDish, FoodType } from '../types';
import { dishToProduct } from '@data/food/specials';
import { useFoodFilterStore } from '@/state/foodFilterStore';
import { venueMatches, dishMatches } from '../utils/dietFilter';
import { dishMatchesQuery } from '../utils/foodSearch';
import FoodHeader from '../components/FoodHeader';
import FoodDietBar from '../components/FoodDietBar';
import FoodCategoryRail from '../components/FoodCategoryRail';
import FoodSduiDishRail from '../components/FoodSduiDishRail';
import FoodSduiStoreRail from '../components/FoodSduiStoreRail';
import FoodSectionHeader from '../components/FoodSectionHeader';
import MindGridRail from '../components/MindGridRail';
import RestaurantGrid from '../components/RestaurantGrid';
import DietEmptyNote from '../components/DietEmptyNote';
import FoodBottomNav, { type FoodTab } from '../components/FoodBottomNav';
import LoadingSkeleton from '../components/LoadingSkeleton';
import FoodStatusBarStrip from '../components/FoodStatusBarStrip';
import SectorCartPill from '@/components/shared/SectorCartPill';
import { RouteTransitionGate } from '@/components/shared/WhitePageLoader';
import { useRoutePrefetchReady } from '@/hooks/useRoutePrefetchReady';
import { ROUTE_PREFETCH_KEYS } from '@/services/routePrefetch';
import { runAuthGate } from '@/services/authGate';
import { useCartStore } from '@/state/cartStore';
import { useQuickAdd, type QuickAddInput } from '@/hooks/useQuickAdd';
import { gateway } from '@/services/api/GatewayClient';
import { SduiHeroBand, selectHeroWidget, useSduiScreenLayout } from '@/components/sdui';
import Button from '@/components/Button';
import { driveNavBarFromDelta } from '@/hooks/useAutoHideNavBar';
import { useServiceabilityStore } from '@/state/serviceabilityStore';
import { useVerticalGate } from '@/hooks/useVerticalGate';
import { useStoreDistanceMap } from '@/hooks/useStoreDistanceMap';
import { VerticalUnavailablePage } from '@/components/shared/VerticalUnavailablePage';
import {
  openSeeAll,
  resolveSeeAllDestination,
  seeAllLabelFor,
  shouldShowSeeAll,
  type SeeAllHandlers,
} from '@/lib/sduiSeeAll';

type Props = NativeStackScreenProps<FoodStackParamList, 'FoodHome'>;

/**
 * Food-first sub-app home. Single scroll surface: the pre-grid sections
 * (FoodHeader, the SDUI hero, the category rail, the horizontal SDUI dish / venue
 * rails with their "View all" CTA, "What's on your mind?") render as the RestaurantGrid's
 * list header, and the "Restaurants" grid is the body — no nested vertical lists.
 */
export function FoodHomeScreen({ navigation }: Props) {
  const { feed, error, reload, refreshing, refresh } = useRestaurantFeed();
  // Lifts the transition gate as soon as the tap-time prefetch settles (cold deep links count ready).
  const foodPrefetchReady = useRoutePrefetchReady(ROUTE_PREFETCH_KEYS.foodFeed);
  // District switch (0178): the Food vertical can be off for the customer's district.
  const foodGate = useVerticalGate('food');
  const updateQuantity = useCartStore((s) => s.updateQuantity);
  const [activeTab, setActiveTab] = useState<FoodTab>('Home');
  const [searchQuery, setSearchQuery] = useState('');
  const scrollY = useSharedValue(0);
  const dietFilter = useFoodFilterStore((s) => s.dietFilter);
  const districtCode = useServiceabilityStore((s) => s.districtCode);
  // 25 km service radius: venue rails and the restaurant grid never list a shop beyond it.
  const storeDistances = useStoreDistanceMap('FOOD');
  // Published SDUI layout for this district (PAN_INDIA when null). Null payload = no layout,
  // and the home keeps its own paid hero + untinted header.
  const sdui = useSduiScreenLayout('food', 'home', districtCode ?? undefined);

  // Header search narrows the dish rail as well as the restaurant grid. Empty query = no filtering.
  const searching = searchQuery.trim().length > 0;
  const visibleSpecials = useMemo(
    () =>
      feed
        ? feed.specials.filter(
            (d) => dishMatches(dietFilter, d) && dishMatchesQuery(d, searchQuery),
          )
        : [],
    [feed, dietFilter, searchQuery],
  );

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const y = e.nativeEvent.contentOffset.y;
      const dy = y - scrollY.value;
      scrollY.value = y;
      // Hide/show the Food bottom nav on the same gesture, like the other sub-apps.
      driveNavBarFromDelta(dy, y);
    },
    [scrollY],
  );

  const openRestaurant = useCallback(
    (restaurant: FoodRestaurant, focusDish?: { id: string; name: string }) =>
      navigation.navigate('RestaurantProfile', { restaurant, focusDish }),
    [navigation],
  );

  const openDishProduct = useCallback(
    (dish: SpecialDish) => {
      navigation
        .getParent<NativeStackNavigationProp<RootStackParamList>>()
        ?.navigate('ProductDetail', { product: dishToProduct(dish) });
    },
    [navigation],
  );

  /** Resolve an SDUI hero venue target to a known restaurant; the vendor feed already includes
   *  seller-owned FOOD stores, so the fallback only covers an id the feed does not carry (e.g. a
   *  delisted store) — resolve it directly so a paid tap is never a silent no-op. Unknown ids stay a
   *  safe no-op. */
  const openVenue = useCallback(
    async (venueId: string) => {
      const known = feed?.restaurants.find((r) => r.id === venueId);
      if (known) {
        openRestaurant(known);
        return;
      }
      const store = await gateway.getStore(venueId).catch(() => undefined);
      if (!store) return;
      openRestaurant(storeToRestaurant(store));
    },
    [feed, openRestaurant],
  );

  const openSearch = useCallback(
    (query?: string) => navigation.navigate('Search', query ? { initialQuery: query } : undefined),
    [navigation],
  );

  const openCoins = useCallback(() => {
    runAuthGate(() =>
      navigation.getParent<NativeStackNavigationProp<RootStackParamList>>()?.navigate('FaazioRewards'),
    );
  }, [navigation]);

  /** Add a "Today's Special" dish and open that dish's restaurant profile with the dish focused.
   *  Real add-ons come first when the dish has them — never a silent plain add. */
  const openDishRestaurant = useCallback(
    async (item: QuickAddInput) => {
      const restaurantId = item.restaurantId ?? item.storeId;
      if (!restaurantId) return;
      const focusDish = { id: item.id, name: item.name };
      const known = feed?.restaurants.find((r) => r.id === restaurantId);
      if (known) {
        openRestaurant(known, focusDish);
        return;
      }
      const store = await gateway.getStore(restaurantId).catch(() => undefined);
      if (store) openRestaurant(storeToRestaurant(store), focusDish);
    },
    [feed, openRestaurant],
  );

  const { request: requestQuickAdd, sheets: quickAddSheets } = useQuickAdd({
    onAdded: (item) => {
      void openDishRestaurant(item);
    },
  });

  const addDishAndOpen = useCallback(
    (dish: SpecialDish) => {
      void requestQuickAdd({
        id: dish.id,
        name: dish.dishName,
        price: dish.price,
        emoji: 'dining',
        app: 'FOOD',
        restaurantId: dish.restaurantId,
      });
    },
    [requestQuickAdd],
  );

  const incrementDish = useCallback(
    (dish: SpecialDish) => void updateQuantity(dish.id, 1),
    [updateQuantity],
  );
  const decrementDish = useCallback(
    (dish: SpecialDish) => void updateQuantity(dish.id, -1),
    [updateQuantity],
  );

  const openMindSearch = useCallback((item: FoodType) => openSearch(item.name), [openSearch]);

  const handleTabChange = useCallback(
    (tab: FoodTab) => {
      if (tab === 'Search') {
        navigation.navigate('Search');
      } else {
        setActiveTab(tab);
      }
    },
    [navigation],
  );

  // Food pill: every restaurant line in the shared cart, whichever restaurant added it.
  const foodCartCount = useCartStore((s) =>
    s.cart.reduce(
      (units, line) => (line.category === 'FOOD' || line.restaurantId ? units + line.quantity : units),
      0,
    ),
  );
  const openCart = useCallback(() => {
    navigation
      .getParent<NativeStackNavigationProp<RootStackParamList>>()
      ?.navigate('Cart', { app: 'FOOD' });
  }, [navigation]);

  const openYou = useCallback(() => {
    navigation.getParent<NativeStackNavigationProp<RootStackParamList>>()?.navigate('You');
  }, [navigation]);

  const openHubHome = useCallback(() => {
    navigation.getParent<NativeStackNavigationProp<RootStackParamList>>()?.navigate('MainTabs', { screen: 'Home' });
  }, [navigation]);

  const goBack = useCallback(() => navigation.goBack(), [navigation]);

  // The shared "View all" navigators: the Food stack owns the category drill-in, the root stack owns
  // the cross-app destinations (category drill-in, deals list, other sub-apps).
  const rootNavigation = navigation.getParent<NativeStackNavigationProp<RootStackParamList>>();
  const seeAllHandlers = useMemo<SeeAllHandlers>(
    () => ({
      onLaunchSubApp: (app) => {
        if (app === 'FOOD') return;
        rootNavigation?.navigate('SubApp', { subAppId: app });
      },
      onOpenDeals: (params) => rootNavigation?.navigate('DealsLanding', params),
      onOpenFoodCategory: (categoryId, title) =>
        navigation.navigate('FoodCategoryDrillIn', { categoryId, title }),
      onOpenCategoryDrillIn: (app, categoryId, title) =>
        rootNavigation?.navigate('CategoryDrillIn', { tabId: categoryId, title, app }),
      onOpenSectionList: (list) =>
        rootNavigation?.navigate('DealsLanding', {
          mode: 'martDeals',
          productIds: list.productIds,
          dishIds: list.dishIds,
          sectionId: list.sectionId,
          title: list.title,
          vertical: list.vertical,
        }),
      onOpenStoreList: (list) =>
        rootNavigation?.navigate('DealsLanding', {
          mode: 'storeList',
          storeIds: list.storeIds,
          title: list.title,
          vertical: list.vertical,
        }),
    }),
    [navigation, rootNavigation],
  );

  /** One published Food section as a horizontal rail: dish / product rails as dish cards, store
   *  rails as restaurant cards. Hero and unknown kinds are drawn elsewhere / skipped. */
  const renderFoodRail = useCallback(
    (section: FoodFeedSection): ReactNode => {
      const kind = section.kind ?? '';
      if (kind === 'storeRail') {
        const stores = (section.stores ?? []).filter(
          (store) =>
            venueMatches(dietFilter, storeToRestaurant(store)) &&
            storeDistances.isWithinRadius(store.id),
        );
        if (stores.length === 0) return null;
        const onSeeAll = shouldShowSeeAll(section, stores.length)
          ? () => openSeeAll(resolveSeeAllDestination({ ...section, stores }, 'FOOD'), seeAllHandlers)
          : undefined;
        return (
          <FoodSduiStoreRail
            key={section.id}
            title={section.title || 'Restaurants'}
            subtitle={section.subtitle}
            stores={stores}
            actionLabel={seeAllLabelFor(section)}
            onSeeAll={onSeeAll}
            onStorePress={(store) => openRestaurant(storeToRestaurant(store))}
          />
        );
      }
      if (kind === 'dishRail' || kind === 'productRail' || section.id === 'foodSpecials') {
        const dishes = sectionDishes(section).filter(
          (dish) => dishMatches(dietFilter, dish) && dishMatchesQuery(dish, searchQuery),
        );
        if (dishes.length === 0) return null;
        const onSeeAll = shouldShowSeeAll(section, dishes.length)
          ? () => openSeeAll(resolveSeeAllDestination(section, 'FOOD'), seeAllHandlers)
          : undefined;
        return (
          <FoodSduiDishRail
            key={section.id}
            title={section.title || (searching ? 'Dishes' : "Today's Special Near You")}
            subtitle={section.subtitle}
            dishes={dishes}
            actionLabel={seeAllLabelFor(section)}
            onSeeAll={onSeeAll}
            onDishPress={openDishProduct}
            onAdd={addDishAndOpen}
            onIncrement={incrementDish}
            onDecrement={decrementDish}
          />
        );
      }
      return null;
    },
    [
      dietFilter,
      searchQuery,
      searching,
      seeAllHandlers,
      storeDistances,
      openRestaurant,
      openDishProduct,
      addDishAndOpen,
      incrementDish,
      decrementDish,
    ],
  );

  const renderTopSections = useCallback((): ReactNode => {
    if (!feed) return null;
    const specials = visibleSpecials;
    const mind = feed.topFoods.filter((f) => venueMatches(dietFilter, f));
    // Every published dish / product / venue rail, in the Studio's document order.
    const foodRails = feed.sections.filter((section) => {
      const kind = section.kind ?? '';
      return (
        kind === 'dishRail' ||
        kind === 'productRail' ||
        kind === 'storeRail' ||
        section.id === 'foodSpecials'
      );
    });
    const railNodes = foodRails.map(renderFoodRail).filter((node) => node !== null);
    // Published promo for this screen: the header drops its foot gap so the poster meets it flush.
    const hasHero = sdui.layout
      ? selectHeroWidget(sdui.layout.widgets, Date.now() + sdui.clockOffset) !== null
      : false;
    return (
      <>
        <Animated.View entering={FadeIn.duration(260)}>
          <FoodHeader
            onBack={goBack}
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            theme={sdui.layout?.header_theme}
            flushBottom={hasHero}
            onCoinsPress={openCoins}
          />
        </Animated.View>
        <Animated.View entering={FadeIn.duration(260)}>
          <SduiHeroBand
            vertical="food"
            flushTop
            layout={sdui.layout}
            clockOffset={sdui.clockOffset}
            onCoupon={(code) =>
              navigation
                .getParent<NativeStackNavigationProp<RootStackParamList>>()
                ?.navigate('Cart', { couponCode: code })
            }
            onProduct={(product) =>
              navigation
                .getParent<NativeStackNavigationProp<RootStackParamList>>()
                ?.navigate('ProductDetail', { product })
            }
            onStore={(store) => void openVenue(store.id)}
          />
        </Animated.View>
        {/* All / Veg / Non-Veg filter under the hero banner (moved out of the header). */}
        <FoodDietBar />
        {/* Plain (non-animated) block: a layout entry inside the FlashList header starts the rail
            offset under the hero at opacity 0 and leaves it invisible if that entry is interrupted. */}
        <View style={styles.categoryRailWrap}>
          <FoodCategoryRail />
        </View>
        {foodRails.length > 0 ? (
          <Animated.View entering={FadeInDown.duration(360)}>
            {railNodes}
            {railNodes.length === 0 && specials.length === 0 && feed.specials.length > 0 && !searching ? (
              <DietEmptyNote />
            ) : null}
          </Animated.View>
        ) : (
          <Animated.View entering={FadeInDown.duration(360)}>
            <View style={styles.sectionHeaderWrap}>
              <FoodSectionHeader title={searching ? 'Dishes' : "Today's Special Near You"} />
            </View>
            {feed.specials.length === 0 ? (
              feed.feedAuthoritative ? (
                <View style={styles.sectionEmpty}>
                  <AppText style={styles.emptySub}>No specials available right now.</AppText>
                </View>
              ) : (
                // The Food document itself failed: the rail is empty because nothing loaded, so it
                // says that and offers the retry instead of claiming the district has no dishes.
                <View style={styles.sectionEmpty}>
                  <AppText style={styles.emptySub}>
                    {feed.feedErrorCode === 'offline'
                      ? 'You are offline. Connect to load dishes near you.'
                      : "Could not load today's dishes. Check your connection and try again."}
                  </AppText>
                  <TouchableOpacity
                    style={styles.sectionRetryBtn}
                    onPress={reload}
                    accessibilityRole="button"
                    accessibilityLabel="Retry Food feed"
                  >
                    <AppText style={styles.sectionRetryText}>Try again</AppText>
                  </TouchableOpacity>
                </View>
              )
            ) : (
              <DietEmptyNote />
            )}
          </Animated.View>
        )}
        {mind.length > 0 ? (
          <Animated.View entering={FadeInDown.duration(380)}>
            <FoodSectionHeader title="What's on your mind?" />
            <MindGridRail items={mind} onPress={openMindSearch} />
          </Animated.View>
        ) : null}
      </>
    );
  }, [
    feed,
    dietFilter,
    openDishProduct,
    addDishAndOpen,
    incrementDish,
    decrementDish,
    openMindSearch,
    openSearch,
    goBack,
    openVenue,
    navigation,
    renderFoodRail,
    searchQuery,
    searching,
    visibleSpecials,
    sdui.layout,
    sdui.clockOffset,
  ]);

  if (foodGate.blocked) {
    return <VerticalUnavailablePage vertical="food" onBack={goBack} />;
  }

  if (!feed) {
    return (
      <RouteTransitionGate
        isReady={foodPrefetchReady || Boolean(error)}
        variant="food"
        skeleton={
          <View style={styles.container}>
            <LoadingSkeleton />
          </View>
        }
      >
        <View style={styles.container}>
          {error ? (
            <View style={styles.errorState}>
              <AppText style={styles.errorTitle}>Could not load restaurants</AppText>
              <AppText style={styles.errorSub}>Check your connection and try again.</AppText>
              <Button label="Try again" onPress={reload} accent={foodTheme.primary} style={styles.errorButton} />
            </View>
          ) : (
            <LoadingSkeleton />
          )}
          <FoodBottomNav activeTab={activeTab} onChange={handleTabChange} onCartPress={openCart} onYouPress={openYou} onHomePress={openHubHome} />
        </View>
      </RouteTransitionGate>
    );
  }

  const restaurants = feed.restaurants.filter(
    (r) => venueMatches(dietFilter, r) && storeDistances.isWithinRadius(r.id),
  );

  // Honest empty state: the server authoritatively lists no vendors (all delisted / state-filtered)
  // and no filter is hiding anything — don't fall back to stale fixture restaurants.
  const gridEmpty =
    restaurants.length > 0 ? undefined
    : feed.vendorsAuthoritative && feed.restaurants.length === 0 ? (
      <View style={styles.emptyState}>
        <AppText style={styles.emptyTitle}>No restaurants available right now</AppText>
        <AppText style={styles.emptySub}>Please check back soon.</AppText>
      </View>
    ) : (
      <DietEmptyNote />
    );

  return (
    <RouteTransitionGate
      isReady={foodPrefetchReady || Boolean(error)}
      variant="food"
      skeleton={
        <View style={styles.container}>
          <LoadingSkeleton />
        </View>
      }
    >
      <View style={styles.container}>
        <RestaurantGrid
          restaurants={restaurants}
          searchQuery={searchQuery}
          searchEmptyText={
            visibleSpecials.length === 0
              ? 'No dishes or restaurants match your search.'
              : 'No restaurants match your search.'
          }
          header={renderTopSections()}
          empty={gridEmpty}
          onPress={openRestaurant}
          onScroll={onScroll}
          refreshing={refreshing}
          onRefresh={refresh}
        />
        <FoodStatusBarStrip scrollY={scrollY} color={sdui.layout?.header_theme?.background_hex} />
        <SectorCartPill count={foodCartCount} tone="FOOD" dock="tabs" onPress={openCart} />
        <FoodBottomNav activeTab={activeTab} onChange={handleTabChange} onCartPress={openCart} onYouPress={openYou} onHomePress={openHubHome} />
        {quickAddSheets}
      </View>
    </RouteTransitionGate>
  );
}

export default FoodHomeScreen;

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: foodTheme.background,
  },
  errorState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: hs(32),
  },
  errorTitle: {
    fontSize: ms(16),
    fontWeight: '600',
    color: foodTheme.textPrimary,
    textAlign: 'center',
  },
  errorSub: {
    fontSize: ms(14),
    color: foodTheme.textMuted,
    textAlign: 'center',
    marginTop: 6,
  },
  errorButton: {
    marginTop: 20,
    alignSelf: 'stretch',
  },
  categoryRailWrap: {
    marginTop: SPACE.BLOCK,
  },
  /** The wide dish rows share the screen's own side gutter. */
  dishList: {
    paddingHorizontal: hs(12),
  },
  sectionHeaderWrap: {
    paddingHorizontal: hs(12),
    marginTop: SPACE.BLOCK,
  },
  sectionEmpty: {
    paddingHorizontal: hs(12),
    paddingVertical: 12,
  },
  sectionRetryBtn: {
    minHeight: 44,
    alignSelf: 'flex-start',
    justifyContent: 'center',
    marginTop: 8,
    paddingHorizontal: hs(18),
    borderRadius: 22,
    borderWidth: 1,
    borderColor: foodTheme.primary,
  },
  sectionRetryText: {
    fontSize: ms(13),
    fontWeight: '600',
    color: foodTheme.primary,
  },
  emptyState: {
    paddingHorizontal: hs(24),
    paddingVertical: 48,
    alignItems: 'center',
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: foodTheme.textPrimary,
    textAlign: 'center',
  },
  emptySub: {
    fontSize: 13,
    color: foodTheme.textSecondary,
    textAlign: 'center',
    marginTop: 6,
  },
});
