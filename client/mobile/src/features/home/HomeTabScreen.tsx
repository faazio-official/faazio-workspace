import React, { useCallback, useEffect, useRef, useState } from 'react';
import { neutral, parentRamp, semantic } from '@/theme/brandTokens';
import { SEARCH_FIELD } from '@/theme/tokens';
import { StyleSheet, View, TouchableOpacity, StatusBar, Linking } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { hs, vs, ms } from '@/utils/responsive';
import { MapPin, ChevronDown, Search, X, Bell } from 'lucide-react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  useAnimatedReaction,
  useDerivedValue,
  withTiming,
  interpolate,
  Extrapolation,
} from 'react-native-reanimated';
import type { CompositeScreenProps } from '@react-navigation/native';
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import type { Product, StoreProfile } from '@data/types';
import type { QuickAddInput } from '@/hooks/useQuickAdd';
import { gateway } from '@/services/api/GatewayClient';
import { storeProfileToFoodRestaurant } from '@/features/food/utils/restaurantForProduct';
import ExploreSectorsSection from '@/features/home/sections/ExploreSectorsSection';
import { useSduiScreenLayout } from '@/components/sdui/useSduiScreenLayout';
import HomeView from '@/features/home/HomeView';
import AppText from '@/components/AppText';
import { HubGradient } from '@/features/home/HubGradient';
import {
  HEADER_ROW_GAP,
  HEADER_TOP_GAP,
  HEADER_BOTTOM_PAD,
  HEADER_SEARCH_H,
  SECTOR_ART_H,
  SECTOR_ART_SHOW_AT,
  SECTOR_ART_HIDE_AT,
  SECTOR_ART_SHOW_MS,
  SECTOR_ART_HIDE_MS,
  headerTopInset,
  expandedHeaderH,
} from '@/features/home/hubHeader';
import type { MainTabParamList, RootStackParamList } from '@/navigation/types';
import type { SeeAllSectionList, SeeAllStoreList } from '@/lib/sduiSeeAll';
import type { SubAppId } from '@/state/uiStore';
import SectorCartPill from '@/components/shared/SectorCartPill';
import FaazioCoinButton from '@/components/shared/FaazioCoinButton';
import { useCartStore } from '@/state/cartStore';
import { useRefreshStore } from '@/state/refreshStore';
import { askForNotificationPermission } from '@/state/notificationPermissionStore';
import { warmSectorFeed } from '@/services/routePrefetch';
import { runAuthGate } from '@/services/authGate';
import { useLocationStore, selectOrigin } from '@/state/locationStore';
import { useServiceabilityStore } from '@/state/serviceabilityStore';
import { useAuthStore } from '@/state/authStore';
import { useNotificationsStore } from '@/state/notificationsStore';
import { revealNavBar } from '@/hooks/useAutoHideNavBar';

type Props = CompositeScreenProps<
  BottomTabScreenProps<MainTabParamList, 'Home'>,
  NativeStackScreenProps<RootStackParamList>
>;

const launchSubApp = (
  navigation: Props['navigation'],
  id: SubAppId,
  origin: { latitude: number; longitude: number } | null,
) => {
  // Fire the destination's server read at t = 0ms; navigation is never blocked on it.
  warmSectorFeed(id, origin);
  if (id === 'FOOD') {
    navigation.navigate('FoodApp');
  } else {
    navigation.navigate('SubApp', { subAppId: id });
  }
};

/**
 * True when a `#RRGGBB` surface is light enough to need dark ink on it. Used for the server-published
 * search bar tint so the hint stays readable whatever colour an admin picks.
 */
const isLightHex = (hex: string): boolean => {
  const value = hex.replace('#', '');
  if (value.length !== 6) return true;
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.55;
};

export function HomeTabScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const savedAddress = useLocationStore((s) => s.activeLocation?.address ?? '');
  const originLat = useLocationStore((s) => selectOrigin(s)?.latitude ?? null);
  const originLng = useLocationStore((s) => selectOrigin(s)?.longitude ?? null);
  const locationStatus = useLocationStore((s) => s.status);
  const locationSource = useLocationStore((s) => s.activeLocation?.source ?? null);
  const permissionGranted = useLocationStore((s) => s.permissionGranted);
  const addressLabel = savedAddress || 'Set your location';
  const [nudgeDismissed, setNudgeDismissed] = useState(false);
  // The header is server-owned: background, search bar, hints and sector tiles all come from the
  // widget plane the Studio publishes, so an admin edit lands here on the next focus. The scope is
  // the shopper's resolved district, so a district-targeted publish reaches this header too.
  const districtCode = useServiceabilityStore((s) => s.districtCode) ?? undefined;
  const sdui = useSduiScreenLayout('home', 'home', districtCode);
  const headerTheme = sdui.layout?.header_theme ?? null;

  // A pull on the Home body asks for fresh server state, so reload the widget plane now with the ETag
  // bypassed (load(true)) instead of waiting for the next 30s poll — a header or hero the admin just
  // published renders on the pull that follows it. The hook's `reload` is a fresh closure each render,
  // so it goes through a ref and the effect keys on the tick alone.
  const homeTick = useRefreshStore((s) => s.home);
  const reloadLayout = useRef(sdui.reload);
  reloadLayout.current = sdui.reload;
  useEffect(() => {
    if (homeTick === 0) return;
    reloadLayout.current();
  }, [homeTick]);

  const hints = headerTheme?.search_placeholders ?? [];
  const [hintIndex, setHintIndex] = useState(0);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const unreadNotifications = useNotificationsStore((s) => s.unread);
  const refreshUnreadNotifications = useNotificationsStore((s) => s.refreshUnread);

  // A GPS origin is missing while the user may still want nearby sorting. A chosen origin (saved
  // address / pin) is a deliberate choice and never gets nagged; `idle` is handled upstream.
  const showLocationNudge =
    !nudgeDismissed &&
    locationSource === 'gps' &&
    (locationStatus === 'denied' ||
      locationStatus === 'blocked' ||
      (!permissionGranted && locationStatus !== 'ready'));

  // Rotating search hints, exactly as authored: one hint at a time, four seconds apart.
  useEffect(() => {
    if (hints.length < 2) {
      setHintIndex(0);
      return;
    }
    const timer = setInterval(() => setHintIndex((i) => (i + 1) % hints.length), 4000);
    return () => clearInterval(timer);
  }, [hints.length]);

  const searchHint = hints[hintIndex % Math.max(hints.length, 1)] ?? null;
  const searchBarTint = headerTheme?.search_bar_bg_hex ?? null;
  const searchBarIsLight = searchBarTint ? isLightHex(searchBarTint) : true;

  // Notifications: raise the native OS prompt on the first Home visit when the permission is still
  // undetermined. The store skips a granted user and respects the cooldown for a blocked one.
  useEffect(() => {
    const timer = setTimeout(() => askForNotificationPermission('sign-in'), 600);
    return () => clearTimeout(timer);
  }, []);

  // The Home header sits on the blue gradient, so the status-bar icons must be
  // light while this tab is focused. Restore dark icons when it blurs.
  useFocusEffect(
    useCallback(() => {
      const entry = StatusBar.pushStackEntry({
        barStyle: headerTheme?.status_bar_style === 'dark' ? 'dark-content' : 'light-content',
      });
      // Freshly-focused Home starts with the bottom nav shown.
      revealNavBar();
      // Refresh the header bell badge from the server on every focus.
      if (isAuthenticated) {
        void refreshUnreadNotifications().catch(() => {});
      }
      return () => StatusBar.popStackEntry(entry);
    }, [headerTheme?.status_bar_style, isAuthenticated, refreshUnreadNotifications]),
  );

  const handleLaunchSubApp = useCallback(
    (id: SubAppId) =>
      launchSubApp(
        navigation,
        id,
        originLat !== null && originLng !== null
          ? { latitude: originLat, longitude: originLng }
          : null,
      ),
    [navigation, originLat, originLng],
  );
  /**
   * A FOOD product opens its restaurant profile directly, scrolled to the tapped dish — no PDP hop
   * and no Food home. Without a store id or a server store row the PDP is the honest fallback (no
   * invented restaurant). Non-food products keep the PDP.
   */
  const handleProductClick = useCallback(
    (product: Product) => {
      const storeId = product.storeId;
      if (product.app === 'FOOD' && storeId) {
        void gateway
          .getStore(storeId)
          .then((row) => {
            if (!row) {
              navigation.navigate('ProductDetail', { product });
              return;
            }
            navigation.navigate('FoodApp', {
              screen: 'RestaurantProfile',
              params: {
                restaurant: storeProfileToFoodRestaurant(row),
                focusDish: { id: product.id, name: product.name },
              },
            });
          })
          .catch(() => navigation.navigate('ProductDetail', { product }));
        return;
      }
      navigation.navigate('ProductDetail', { product });
    },
    [navigation],
  );
  const handleOpenYou = useCallback(() => navigation.navigate('You'), [navigation]);

  /** SDUI hero store target → the vendor page, or the medical-shop page for Pharma. */
  const handleStoreClick = useCallback(
    (store: StoreProfile) => {
      if (store.app === 'PHARMA') navigation.navigate('MedicalShopDetails', { storeId: store.id });
      else navigation.navigate('SubApp', { subAppId: 'FA_MART', initialVendorStoreId: store.id });
    },
    [navigation],
  );

  /**
   * After an Add increments the line to 1, open the product's own store: the restaurant profile for
   * FOOD, the medical-shop page for PHARMA, and the vendor page for MART. Rows without a store id
   * (authored copy) stay a safe no-op.
   */
  const handleAddOpenStore = useCallback(
    (item: QuickAddInput) => {
      const storeId = item.storeId ?? item.restaurantId;
      if (!storeId) return;
      if (item.app === 'PHARMA') {
        navigation.navigate('MedicalShopDetails', { storeId, initialQuery: item.category });
        return;
      }
      if (item.app === 'FOOD') {
        void gateway
          .getStore(storeId)
          .then((row) => {
            if (!row) return;
            navigation.navigate('FoodApp', {
              screen: 'RestaurantProfile',
              params: {
                restaurant: storeProfileToFoodRestaurant(row),
                focusDish: { id: item.id, name: item.name },
              },
            });
          })
          .catch(() => {});
        return;
      }
      navigation.navigate('SubApp', { subAppId: 'FA_MART', initialVendorStoreId: storeId });
    },
    [navigation],
  );

  const handleOpenDeals = useCallback(
    (params: { mode: 'campaign' | 'discounts'; campaignId?: string; storeId?: string }) => {
      navigation.navigate('DealsLanding', params);
    },
    [navigation],
  );

  /** A rail CTA bound to a Food category / sub-category opens the Food vertical list. */
  const handleOpenFoodCategory = useCallback(
    (categoryId: string, title: string) =>
      navigation.navigate('FoodApp', {
        screen: 'FoodCategoryDrillIn',
        params: { categoryId, title },
      }),
    [navigation],
  );

  /** A Mart / Pharma rail CTA bound to a category opens the root category vertical list. */
  const handleOpenCategoryDrillIn = useCallback(
    (app: 'FA_MART' | 'PHARMA', categoryId: string, title: string) =>
      navigation.navigate('CategoryDrillIn', { tabId: categoryId, title, app }),
    [navigation],
  );

  /** A metric-only rail's CTA opens the full row list on the deals landing page. */
  const handleOpenSectionList = useCallback(
    (list: SeeAllSectionList) =>
      navigation.navigate('DealsLanding', {
        mode: 'martDeals',
        productIds: list.productIds,
        dishIds: list.dishIds,
        sectionId: list.sectionId,
        title: list.title,
        vertical: list.vertical,
      }),
    [navigation],
  );

  /** A store rail's CTA opens its own venue list (never re-opens the sub-app it sits on). */
  const handleOpenStoreList = useCallback(
    (list: SeeAllStoreList) =>
      navigation.navigate('DealsLanding', {
        mode: 'storeList',
        storeIds: list.storeIds,
        title: list.title,
        vertical: list.vertical,
      }),
    [navigation],
  );

  /** A promo hero's coupon goes straight to the cart, which settles it at checkout. */
  const handleCoupon = useCallback(
    (code: string) => {
      navigation
        .getParent<NativeStackNavigationProp<RootStackParamList>>()
        ?.navigate('Cart', { couponCode: code });
    },
    [navigation],
  );

  /** The coin token beside the search field: the wallet door on every shopping home. */
  const openFaazioCoins = useCallback(() => {
    runAuthGate(() =>
      navigation.getParent<NativeStackNavigationProp<RootStackParamList>>()?.navigate('FaazioRewards'),
    );
  }, [navigation]);

  /** Common-cart pill: every unit in the one cart, whatever vertical added it. */
  const commonCartCount = useCartStore((s) =>
    s.cart.reduce((units, line) => units + line.quantity, 0),
  );
  const handleOpenCommonCart = useCallback(() => {
    navigation
      .getParent<NativeStackNavigationProp<RootStackParamList>>()
      ?.navigate('Cart', {});
  }, [navigation]);

  const scrollY = useSharedValue(0);
  const clamp = useSharedValue(0);
  const collapseCap = useSharedValue(0);
  const [stackH, setStackH] = useState(expandedHeaderH(insets.top));
  // Measured height of the location/nudge block above the search bar. The header slides by exactly
  // this (plus its own top gap) so the search bar rests at the status-bar inset when collapsed.
  const [topBlockH, setTopBlockH] = useState(vs(44));
  const viewportH = useSharedValue(0);

  const headerSlideStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -Math.min(clamp.value, collapseCap.value) }],
  }));

  // 0 at full expand → 1 at full collapse (guarded against a zero measured cap).
  const clampProgress = useDerivedValue(() => {
    const cap = collapseCap.value;
    if (cap <= 0) return 0;
    return Math.max(0, Math.min(1, clamp.value / cap));
  });

  // Only the location row dissolves; the Mart/Food/Pharma sectors and the search bar stay pinned.
  // The sector art collapses too, so the header itself shrinks by the art height.
  // The fade finishes only as the block has fully slid out (`clampProgress` 1). Fading it to 0 at the
  // half-way stop used to leave an invisible-but-still-present location row reserving blank blue
  // between the status bar and the search bar while the header was only part-way collapsed.
  const fadeTopBlockStyle = useAnimatedStyle(() => ({
    opacity:
      1 - interpolate(clampProgress.value, [0.55, 1], [0, 1], Extrapolation.CLAMP),
  }));

  // The Mart/Food/Pharma sector art is a latched, hysteretic toggle (0 = shown, 1 = hidden) rather
  // than a raw `scrollY → 0..1` fade. A per-pixel fade made the images track every micro-delta, so
  // holding the screen and nudging a few px made them flicker between hide/show; it also stacked the
  // art collapse on top of the header `clamp` slide, so the top of the UI moved ~2× the finger (a
  // "surge" that reads as a jump). Here a slight/held scroll inside the dead-band changes nothing,
  // and crossing an edge animates once via `withTiming`. It is still driven by `scrollY` (never the
  // `clamp` accumulator, which saturates at the collapse cap) so it stays hidden after scrolling
  // down and part-way back up, and only returns within `SECTOR_ART_SHOW_AT` of the very top.
  const sectorArtProgress = useSharedValue(0);
  const sectorArtHidden = useSharedValue(0);
  useAnimatedReaction(
    () => scrollY.value,
    (y) => {
      if (y <= SECTOR_ART_SHOW_AT) {
        if (sectorArtHidden.value !== 0) {
          sectorArtHidden.value = 0;
          sectorArtProgress.value = withTiming(0, { duration: SECTOR_ART_SHOW_MS });
        }
      } else if (y >= SECTOR_ART_HIDE_AT) {
        if (sectorArtHidden.value !== 1) {
          sectorArtHidden.value = 1;
          sectorArtProgress.value = withTiming(1, { duration: SECTOR_ART_HIDE_MS });
        }
      }
      // Between the two edges: hold the current state so jitter cannot flip the images.
    },
  );

  // The blue band reclaims the sector art height in the same beat as the art collapses, so its
  // bottom never drifts away from the pinned rows; the slow, top-anchored scale then continues to
  // shrink the band as the header itself slides up with `clamp`.
  const blueScaleStyle = useAnimatedStyle(() => {
    const art = SECTOR_ART_H * sectorArtProgress.value;
    const visible = Math.max(0, stackH - art - Math.min(clamp.value, collapseCap.value));
    return { transform: [{ scaleY: stackH > 0 ? visible / stackH : 1 }] };
  }, [stackH]);

  // The feed's top gap is closed inside the list CONTENT (HomeView's header spacer), not by
  // translating the feed's frame here: moving the scrollable under a resting finger changes the
  // local touch coordinate Android's RecyclerView reads from, which returns as a phantom onScroll
  // delta and re-triggers the art latch. See HomeView's `headerSpacerStyle`.

  // Slide exactly the top block (location row + its gaps) out of view; the pinned search bar then
  // sits at the status-bar inset. Independent of the sector row, so it stays correct as the art
  // collapses the header's height.
  useEffect(() => {
    collapseCap.value = Math.max(0, HEADER_TOP_GAP + topBlockH + HEADER_ROW_GAP);
  }, [topBlockH, collapseCap]);

  const onTopBlockLayout = useCallback((e: any) => {
    const h = e.nativeEvent.layout.height;
    setTopBlockH((prev) => (Math.abs(prev - h) > 1 ? h : prev));
  }, []);

  const onStackLayout = useCallback((e: any) => {
    // The stack's layout height is constant now (all collapse motion is transform-only), so this
    // only needs to settle the expanded measurement once, while the header rests at the top.
    if (clamp.value > 4) return;
    const h = e.nativeEvent.layout.height;
    setStackH((prev) => (Math.abs(prev - h) > 1 ? h : prev));
  }, [clamp]);

  return (
    <View style={styles.container} onLayout={(e) => { viewportH.value = e.nativeEvent.layout.height; }}>
      <Animated.View style={[styles.headerOuter, { height: stackH }]} collapsable={false} pointerEvents="box-none">
        {/* The blue is a static full-height field scaled from the top. Scaling never re-lays-out the
            rows, and because it is behind the sliding stack no white band can appear under them. */}
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { transformOrigin: 'top' }, blueScaleStyle]}
        >
          <HubGradient backgroundHex={headerTheme?.background_hex} />
        </Animated.View>
        <Animated.View style={[styles.headerSlid, headerSlideStyle]} collapsable={false}>
          <View style={[styles.headerStack, { paddingTop: headerTopInset(insets.top) }]} onLayout={onStackLayout}>
            <Animated.View style={[styles.fadeBlock, fadeTopBlockStyle]} renderToHardwareTextureAndroid>
              <View style={styles.topBlock} onLayout={onTopBlockLayout}>
                <View style={styles.headerTopRow}>
                  <TouchableOpacity
                    style={styles.locationRow}
                    activeOpacity={0.7}
                    onPress={() => navigation.navigate('PinLocation')}
                    accessibilityRole="button"
                    accessibilityLabel={`Change delivery location. Current: ${addressLabel}`}
                  >
                    <MapPin size={ms(17)} color={parentRamp.onBase} fill={parentRamp.onBase} />
                    <AppText style={styles.locationText} numberOfLines={1}>
                      {addressLabel}
                    </AppText>
                    <ChevronDown size={ms(15)} color="rgba(255,255,255,0.7)" />
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.bellButton}
                    activeOpacity={0.7}
                    onPress={() => navigation.navigate('Notifications')}
                    accessibilityRole="button"
                    accessibilityLabel={
                      unreadNotifications > 0
                        ? `Notifications, ${unreadNotifications} unread`
                        : 'Notifications'
                    }
                  >
                    <Bell size={ms(21)} color={parentRamp.onBase} />
                    {unreadNotifications > 0 ? <View style={styles.bellDot} /> : null}
                  </TouchableOpacity>
                </View>

                {showLocationNudge ? (
                  <View
                    style={styles.locationNudge}
                    accessibilityRole="alert"
                  >
                    <View style={styles.nudgeCopy}>
                      <AppText style={styles.nudgeTitle}>Location following is off</AppText>
                      <AppText style={styles.nudgeBody} numberOfLines={2}>
                        {locationStatus === 'blocked'
                          ? 'Nearby stores may be wrong. Enable location in Settings or set an address.'
                          : 'Nearby stores may be wrong. Allow location or set an address.'}
                      </AppText>
                      <View style={styles.nudgeActions}>
                        <TouchableOpacity
                          onPress={() => void Linking.openSettings()}
                          style={styles.nudgeAction}
                          activeOpacity={0.7}
                          accessibilityRole="button"
                          accessibilityLabel="Open device settings"
                        >
                          <AppText style={styles.nudgeActionText}>Open Settings</AppText>
                        </TouchableOpacity>
                        <TouchableOpacity
                          onPress={() => navigation.navigate('Location')}
                          style={styles.nudgeAction}
                          activeOpacity={0.7}
                          accessibilityRole="button"
                          accessibilityLabel="Enter an address"
                        >
                          <AppText style={styles.nudgeActionText}>Enter address</AppText>
                        </TouchableOpacity>
                      </View>
                    </View>
                    <TouchableOpacity
                      onPress={() => setNudgeDismissed(true)}
                      style={styles.nudgeDismiss}
                      activeOpacity={0.7}
                      accessibilityRole="button"
                      accessibilityLabel="Dismiss location notice"
                    >
                      <X size={ms(13)} color="rgba(255,255,255,0.85)" />
                    </TouchableOpacity>
                  </View>
                ) : null}
              </View>
            </Animated.View>

            <View style={styles.searchRow}>
              <TouchableOpacity
                style={[
                  styles.searchBar,
                  searchBarTint ? { backgroundColor: searchBarTint } : null,
                ]}
                activeOpacity={0.7}
                onPress={() => navigation.navigate('Search', { subApp: 'HOME' })}
                accessibilityRole="button"
                accessibilityLabel="Search"
              >
                <Search
                  size={ms(16)}
                  color={searchBarIsLight ? neutral.inkSubtle : 'rgba(255,255,255,0.86)'}
                  strokeWidth={2.2}
                />
                <AppText
                  style={[
                    styles.searchText,
                    searchBarTint && !searchBarIsLight ? { color: 'rgba(255,255,255,0.86)' } : null,
                  ]}
                  numberOfLines={1}
                >
                  {searchHint ?? 'Search for food, groceries or more...'}
                </AppText>
              </TouchableOpacity>
              <FaazioCoinButton onPress={openFaazioCoins} size={HEADER_SEARCH_H} />
            </View>

            <View style={styles.sectorsRow}>
              <ExploreSectorsSection
                onLaunchSubApp={handleLaunchSubApp}
                artProgress={sectorArtProgress}
                tiles={headerTheme?.sector_tiles ?? null}
              />
            </View>
          </View>
        </Animated.View>
      </Animated.View>

      <View style={styles.viewport}>
        <HomeView
          onLaunchSubApp={handleLaunchSubApp}
          onProductClick={handleProductClick}
          onStoreClick={handleStoreClick}
          onAddOpenStore={handleAddOpenStore}
          onOpenDeals={handleOpenDeals}
          onOpenFoodCategory={handleOpenFoodCategory}
          onOpenCategoryDrillIn={handleOpenCategoryDrillIn}
          onOpenSectionList={handleOpenSectionList}
          onOpenStoreList={handleOpenStoreList}
          onOpenYou={handleOpenYou}
          onCoupon={handleCoupon}
          scrollY={scrollY}
          clamp={clamp}
          collapseCap={collapseCap}
          viewportH={viewportH}
          contentPaddingTop={stackH}
          artProgress={sectorArtProgress}
          sduiLayout={sdui.layout}
          sduiClockOffset={sdui.clockOffset}
        />
      </View>

      {/* Common cart: every line across Mart / Food / Pharma, in the teal anchor. */}
      <SectorCartPill count={commonCartCount} tone="COMMON" dock="tabs" onPress={handleOpenCommonCart} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: neutral.card },
  viewport: { flex: 1 },
  headerOuter: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 30,
    overflow: 'hidden',
  },
  headerSlid: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  headerStack: {
    paddingHorizontal: hs(12),
    paddingBottom: HEADER_BOTTOM_PAD,
    gap: HEADER_ROW_GAP,
  },
  fadeBlock: {
    width: '100%',
  },
  topBlock: {
    width: '100%',
    gap: HEADER_ROW_GAP,
  },
  sectorsRow: {
    width: '100%',
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  locationRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(4),
    flexShrink: 1,
    maxWidth: hs(250),
  },
  bellButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: hs(8),
  },
  bellDot: {
    position: 'absolute',
    top: hs(9),
    right: hs(9),
    width: ms(10),
    height: ms(10),
    borderRadius: ms(5),
    backgroundColor: semantic.danger,
    borderWidth: 1.5,
    borderColor: parentRamp.base,
  },
  locationText: {
    fontSize: ms(15),
    fontWeight: '700',
    color: 'rgba(255,255,255,0.95)',
    maxWidth: hs(220),
  },
  locationNudge: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: hs(8),
    borderRadius: ms(12),
    backgroundColor: 'rgba(255,255,255,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.25)',
    paddingHorizontal: hs(12),
    paddingVertical: vs(10),
  },
  nudgeCopy: { flex: 1 },
nudgeTitle: {
      fontSize: ms(11),
      fontWeight: '600',
      color: neutral.ink,
    },
nudgeBody: {
      fontSize: ms(10),
      lineHeight: ms(14),
      color: neutral.inkSubtle,
      marginTop: vs(2),
    },
  nudgeActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(16),
    marginTop: vs(6),
  },
  nudgeAction: { minHeight: 32, justifyContent: 'center' },
  nudgeActionText: {
    fontSize: ms(11),
    fontWeight: '600',
    color: neutral.card,
    textDecorationLine: 'underline',
  },
  nudgeDismiss: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(8),
  },
  searchBar: {
    flex: 1,
    height: HEADER_SEARCH_H,
    borderRadius: ms(22),
    backgroundColor: neutral.card,
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(8),
    paddingHorizontal: hs(12),
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.05)',
  },
  searchText: {
    ...SEARCH_FIELD,
    flex: 1,
    fontSize: ms(12),
    fontWeight: '600',
    color: neutral.inkSubtle,
  },
});
