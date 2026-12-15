import React, { memo, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { StyleSheet, View, TouchableOpacity, ScrollView, BackHandler, StatusBar } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { TextInput } from 'react-native';
import {
  Home,
  LayoutGrid,
  ShoppingBag,
  FileText,
  Check,
  Plus,
  Minus,
  IndianRupee,
  Search,
  Bell,
  Droplet,
  User,
} from 'lucide-react-native';
import type { LucideIcon } from 'lucide-react-native';
import { hs, vs, ms, SCREEN_W } from '@/utils/responsive';
import { FLOATING_NAV, SPACE } from '@/theme/spacing';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { SubAppId } from '@/state/uiStore';
import type { RootStackParamList } from '@/navigation/types';
import { runAuthGate } from '@/services/authGate';
import { useServiceabilityStore } from '@/state/serviceabilityStore';
import NavbarHomeShortcut from '@/components/shared/NavbarHomeShortcut';

import { FaMartScreen } from '../features/ecommerce/FaMartScreen';
import { PharmaScreen } from '../features/pharma/PharmaScreen';
import SectorCartPill from '@/components/shared/SectorCartPill';
import { useCartStore } from '@/state/cartStore';
import { warmCategoryDrillIn, warmDeals } from '@/services/routePrefetch';
import { inScope, scopeCount, type CartScope } from '@/utils/cartScope';
import AppText from '@/components/AppText';
import { FaazioLogo } from '@/components/FaazioLogo';
import EnterpriseIcon from '@/components/EnterpriseIcon';
import SubAppHeader from './shared/SubAppHeader';
import { subAppHeaderH } from './shared/SubAppHeader';
import CategoryImageRail from '@/components/shared/CategoryImageRail';
import { SduiHeroBand } from '@/components/sdui';
import { useSduiScreenLayout, selectHeroWidget } from '@/components/sdui';
import { AppGradient } from '@/components/shared/AppGradient';
import type { CategoryRailItem } from '@/services/categoryRail';
import { brandTokens } from '@/theme/brandTokens';
import type { AppBrand, StoreProfile } from '@data/types';
import { gateway } from '@/services/api/GatewayClient';
import { useBloodDonorStore } from '@/state/bloodDonorStore';
import { brandRamp } from '@/theme/brandTokens';
import { parentRamp } from '@/theme/brandTokens';
import { revealNavBar, useNavBarHideStyle } from '@/hooks/useAutoHideNavBar';

type SubAppKey = 'FA_MART' | 'FOOD' | 'PHARMA';

/**
 * Brand-coloured backdrop behind the promo poster. It continues the header gradient (`baseLift` at
 * the seam, `base` at the foot) and carries the rounded bottom corners, so header + banner read as
 * one band (the header itself is squared off while this is shown). A published `header_theme`
 * replaces both stops with its own colour so the band still joins the themed header.
 */
function SubAppHeroBackdrop({
  brand,
  color,
}: {
  brand: 'MART' | 'PHARMA';
  color?: string | null | undefined;
}) {
  return (
    <AppGradient
      style={styles.heroBackdrop}
      colors={color ? [color, color] : [brandRamp[brand].baseLift, brandRamp[brand].base]}
    />
  );
}

interface SubAppPreset {
  name: string;
  primaryColor: string;
  textColor: string;
  tabs: { name: string; icon: LucideIcon }[];
}

const SUB_APP_PRESETS: Record<SubAppKey, SubAppPreset> = {
  FA_MART: {
    name: 'Mart',
    primaryColor: brandRamp.MART.deep,
    textColor: brandRamp.MART.deep,
    tabs: [
      { name: 'Home', icon: Home },
      { name: 'Search', icon: Search },
      { name: 'You', icon: User },
      { name: 'Cart', icon: ShoppingBag },
    ],
  },
  FOOD: {
    name: 'Food',
    primaryColor: brandRamp.FOOD.deep,
    textColor: brandRamp.FOOD.deep,
    tabs: [
      { name: 'Home', icon: Home },
      { name: 'Menu', icon: LayoutGrid },
      { name: 'Cart', icon: ShoppingBag },
    ],
  },
  PHARMA: {
    name: 'Pharma',
    primaryColor: brandRamp.PHARMA.deep,
    textColor: brandRamp.PHARMA.deep,
    tabs: [
      { name: 'Home', icon: Home },
      { name: 'Alerts', icon: Bell },
      { name: 'Cart', icon: ShoppingBag },
      { name: 'History', icon: FileText },
      { name: 'Donor', icon: Droplet },
    ],
  },
};

/** Never-undefined fallback so an unknown id degrades in-app instead of
 *  dereferencing `config.tabs` on `undefined`. */
const FALLBACK_SUB_APP_PRESET: SubAppPreset = {
  name: 'Faazio',
  primaryColor: brandRamp.MART.deep,
  textColor: brandRamp.MART.deep,
  tabs: [],
};

const SUPPORTED_SUB_APPS: readonly string[] = ['FA_MART', 'FOOD', 'PHARMA'];

/**
 * The sub-app "Basket" fallback tab. It subscribes to the cart itself, so `SubAppWrapper` never
 * reads the cart array: a tap on one card no longer re-renders the whole sub-app feed.
 */
const SubAppBasket = memo(function SubAppBasket({
  primaryColor,
  onCheckout,
}: {
  primaryColor: string;
  onCheckout?: () => void;
}) {
  const cartItems = useCartStore((s) => s.cart);
  const updateCartQuantity = useCartStore((s) => s.updateQuantity);

  if (cartItems.length === 0) {
    return (
      <View style={styles.basketContainer}>
        <AppText style={styles.basketTitle}>Your Basket</AppText>
        <View style={styles.noDataState}>
          <ShoppingBag size={ms(36)} color="#94a3b8" strokeWidth={1.5} style={{ marginBottom: SPACE.BLOCK }} />
          <AppText style={styles.noDataTitle}>Your basket is empty</AppText>
          <AppText style={styles.noDataSub}>Browse products and add them to your basket.</AppText>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.basketContainer}>
      <AppText style={styles.basketTitle}>Your Basket</AppText>
      {cartItems.map((item) => (
        <View key={item.id} style={styles.basketRow}>
          <View style={styles.basketRowLeft}>
            <EnterpriseIcon emoji={item.emoji} size={28} variant="square" />
            <AppText style={styles.basketRowName} numberOfLines={1}>{item.name}</AppText>
          </View>
          <View style={styles.basketStepper}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: hs(4), marginRight: hs(4) }}>
              <IndianRupee size={ms(8)} color="#94a3b8" />
              <AppText style={styles.basketRowPrice}>{item.price}×{item.quantity}</AppText>
            </View>
            <TouchableOpacity onPress={() => updateCartQuantity(item.id, -1)} style={styles.basketStepperBtn} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} accessibilityRole="button" accessibilityLabel={`Remove one ${item.name}`}>
              <Minus size={ms(12)} color="#64748b" />
            </TouchableOpacity>
            <AppText style={styles.basketStepperText}>{item.quantity}</AppText>
            <TouchableOpacity onPress={() => updateCartQuantity(item.id, 1)} style={styles.basketStepperBtn} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} accessibilityRole="button" accessibilityLabel={`Add one more ${item.name}`}>
              <Plus size={ms(12)} color="#64748b" />
            </TouchableOpacity>
          </View>
        </View>
      ))}
      <View style={styles.basketTotalCard}>
        <View style={styles.basketTotalRow}>
          <AppText style={styles.basketTotalLabel}>Subtotal</AppText>
          <AppText style={styles.basketTotalValue}>
            ₹{cartItems.reduce((s, i) => s + i.price * i.quantity, 0)}
          </AppText>
        </View>
        <TouchableOpacity style={[styles.basketCheckoutBtn, { backgroundColor: primaryColor }]} onPress={onCheckout} activeOpacity={0.8}>
          <AppText style={styles.basketCheckoutText}>Checkout</AppText>
        </TouchableOpacity>
      </View>
    </View>
  );
});

interface SubAppWrapperProps {
  subAppId: 'FA_MART' | 'FOOD' | 'PHARMA';
  /** If set (Mart), the vendor profile drill-in opens directly on mount. */
  initialVendorStoreId?: string;
  onExit: () => void;
  addToCart: (id: string, name: string, price: number, emoji: string) => void;
  updateCartQuantity: (id: string, delta: number) => void;
  onProductClick?: (product: any) => void;
  /** Opens the first-class Search screen (Mart/Grocery/Pharma Search tab).
   *  An optional initial query pre-fills the search results. */
  onSearchPress?: (query?: string) => void;
  /** Opens the central Cart page (root stack). */
  onCartPress?: () => void;
}

function SubAppWrapper({
  subAppId,
  initialVendorStoreId,
  onExit,
  addToCart,
  updateCartQuantity,
  onProductClick,
  onSearchPress,
  onCartPress,
}: SubAppWrapperProps) {
  const [activeTab, setActiveTab] = useState<string>('Home');
  const [searchQuery, setSearchQuery] = useState('');
  const [martVendor, setMartVendor] = useState<StoreProfile | null>(null);
  // Measured height of the sub-app header (which now owns the SDUI hero band). The viewport is
  // padded by this so the feed starts below the header; `null` until the first layout pass.
  const [measuredHeaderH, setMeasuredHeaderH] = useState<number | null>(null);
  const searchInputRef = useRef<TextInput | null>(null);
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  // Mart's and Pharma's own SDUI reads, so the wrapper knows whether a hero is live (to square the
  // header bottom and paint the brand banner backdrop) and can hand the same layout to the band
  // without a duplicate fetch. Other sub-apps opt out (null → no poll). The scope is the shopper's
  // resolved district — exactly like Home (`HomeTabScreen`) — so a district-targeted Mart hero and
  // header theme reach this screen instead of only the global document.
  const districtCode = useServiceabilityStore((s) => s.districtCode) ?? undefined;
  const martSdui = useSduiScreenLayout(subAppId === 'FA_MART' ? 'mart' : null, 'home', districtCode);
  const pharmaSdui = useSduiScreenLayout(subAppId === 'PHARMA' ? 'pharma' : null, 'home', districtCode);

  // The published `header_theme` (same document the hero comes from): without one the header keeps
  // its built-in brand band exactly as before. Mart and Pharma share `SubAppHeader`, so both read it.
  const headerTheme =
    subAppId === 'FA_MART'
      ? martSdui.layout?.header_theme
      : subAppId === 'PHARMA'
        ? pharmaSdui.layout?.header_theme
        : undefined;

  // Deep-link vendor resolution: the drill-in is seeded from the server directory (`GET /store/:id`,
  // the same id-space the rail + ad targets speak). A failed or absent read leaves the vendor null
  // — there is no bundled store to fall back on.
  useEffect(() => {
    if (subAppId !== 'FA_MART' || !initialVendorStoreId) return;
    let active = true;
    gateway
      .getStore(initialVendorStoreId)
      .then((store) => {
        if (active) setMartVendor(store ?? null);
      })
      .catch(() => {
        if (active) setMartVendor(null);
      });
    return () => {
      active = false;
    };
  }, [subAppId, initialVendorStoreId]);

  useEffect(() => {
    setSearchQuery('');
  }, [activeTab]);

  useEffect(() => {
    if (activeTab !== 'Search') return;
    const timer = setTimeout(() => searchInputRef.current?.focus(), 300);
    return () => clearTimeout(timer);
  }, [activeTab]);

  const handleBack = useCallback(() => {
    if (martVendor) {
      setMartVendor(null);
      return;
    }
    if (activeTab !== 'Home') {
      setActiveTab('Home');
      return;
    }
    onExit();
  }, [activeTab, martVendor, onExit]);

  useFocusEffect(
    useCallback(() => {
      revealNavBar();
      const onBackPress = () => {
        handleBack();
        return true;
      };
      const subscription = BackHandler.addEventListener('hardwareBackPress', onBackPress);
      return () => subscription.remove();
    }, [handleBack]),
  );

  // The header is server-tinted, so the status-bar icons follow its published style while this
  // sub-app is focused (mirroring `HomeTabScreen`). With no published theme nothing is pushed, so the
  // app's own default bar style stays exactly as before.
  const headerStatusBar = headerTheme?.status_bar_style ?? null;
  useFocusEffect(
    useCallback(() => {
      if (headerStatusBar === null) return;
      const entry = StatusBar.pushStackEntry({
        barStyle: headerStatusBar === 'dark' ? 'dark-content' : 'light-content',
      });
      return () => StatusBar.popStackEntry(entry);
    }, [headerStatusBar]),
  );

  const config = SUB_APP_PRESETS[subAppId as SubAppKey] ?? FALLBACK_SUB_APP_PRESET;

  // With >4 tabs the fixed 56px items overflow narrow (320dp) screens, so widen
  // them to share the floating capsule's inner width evenly when the count grows.
  const tabs = config.tabs;
  const tabCount = tabs.length;
  const capsuleInnerW = SCREEN_W - 2 * FLOATING_NAV.MARGIN - hs(48);
  const adaptiveTabWidth = tabCount > 0 ? capsuleInnerW / tabCount : 0;

  const compactHeader = subAppId === 'FA_MART' || subAppId === 'PHARMA';

  // The Mart category rail now lives under the hero banner as a stacked image grid (0167), not in
  // the pinned search header, so the header has no rail band to reserve.
  const subHeaderWithRail = false;

  // The pinned Mart category rail below the searchbar opens the category drill-in
  // page for the tapped main category (same behaviour as the Home hub header's rail).
  const handleRailCategoryPress = useCallback(
    (item: CategoryRailItem) => {
      warmCategoryDrillIn(item.id, item.app, item.treeApp);
      navigation.navigate('CategoryDrillIn', {
        tabId: item.id,
        title: item.name,
        app: item.app,
        treeApp: item.treeApp,
      });
    },
    [navigation],
  );

  // Mart hides its app chrome while a vendor profile drill-in is open
  // (martVendor != null).
  const isChromeHidden = subAppId === 'FA_MART' && martVendor !== null;

  // Base navbar height. The app root is edge-to-edge, so the dock adds the real bottom inset
  // itself (below) and content clearance includes it — keeping the capsule the same distance above
  // the gesture pill while no fixed white safe-area strip is painted under the screen.
  const navBarH = vs(72);
  // The bar is a floating capsule: `FLOATING_NAV.MARGIN` off each side, `FLOATING_NAV.GAP` above the
  // bottom edge plus the device inset, so content clearance must include all of them.
  const navBarClearance = navBarH + FLOATING_NAV.GAP + insets.bottom;
  // Slide the floating nav away on scroll-down; clear the raised Home shortcut too.
  const navBarHideStyle = useNavBarHideStyle(navBarH + FLOATING_NAV.GAP + insets.bottom + ms(56));
  /**
   * Bottom clearance the scroll content reserves so its last row clears the floating nav. It must be
   * a STATIC content inset (like HomeView) — never an animated `paddingBottom` on the viewport,
   * because resizing the scroll container every frame is a full-list layout pass and was the source
   * of the scroll jitter. Content scrolls behind the bar; a hidden bar needs no reclaimed space.
   */
  const contentBottomInset = isChromeHidden ? 0 : navBarClearance;
  // Switching sub-app tabs always starts with the nav shown.
  useEffect(() => {
    revealNavBar();
  }, [activeTab]);

  // Registered-donor dashboard (Pharma Donor tab) renders in-wrapper WITH the
  // pharma bottom navbar but its own "Hi, …" header — so header hiding is
  // decoupled from navbar hiding: only the header + viewport paddingTop use
  // this flag; the navbar + paddingBottom keep using `isChromeHidden`.
  const donorRegistered = useBloodDonorStore((s) => s.registration !== null);
  const hideAppHeader = isChromeHidden || (subAppId === 'PHARMA' && activeTab === 'Donor' && donorRegistered);

  // Mart / Pharma show their SDUI hero as the FIRST scroll row on the Home tab, so it scrolls up
  // behind the pinned search bar and returns when the feed reaches the top (mirroring Home). It is
  // never mounted inside the fixed header — the header stays pinned and the poster travels with the
  // content. Hidden while the vendor drill-in or a search is open.
  const showHeaderHero =
    !hideAppHeader &&
    activeTab === 'Home' &&
    !searchQuery.trim() &&
    (subAppId === 'FA_MART' || subAppId === 'PHARMA');

  const baseHeaderH = subAppHeaderH(insets.top, compactHeader, subHeaderWithRail);
  const headerH = hideAppHeader ? 0 : measuredHeaderH ?? baseHeaderH;

  const handleHeaderHeroProduct = useCallback(
    (product: unknown) => {
      if (onProductClick) onProductClick(product);
      else navigation.navigate('ProductDetail', { product });
    },
    [onProductClick, navigation],
  );
  const handleHeaderHeroCoupon = useCallback(
    (code: string) => navigation.navigate('Cart', { couponCode: code }),
    [navigation],
  );
  // A hero deep link of either kind (`store` or `venue`) arrives here as a store row: a Food
  // restaurant is a FOOD store (0206), so `SduiHeroBand` resolves both through `getStore`.
  const handleHeaderHeroStore = useCallback(
    (store: StoreProfile) => {
      if (subAppId === 'FA_MART') setMartVendor(store);
      else navigation.navigate('MedicalShopDetails', { storeId: store.id });
    },
    [subAppId, navigation],
  );

  // Sector pill scope: the whole vertical's lines on the sub-app home; while a Mart
  // vendor page is open the pill stays Mart-yellow but counts only that vendor.
  const sectorScope = useMemo<CartScope>(
    () => ({
      app: subAppId === 'FA_MART' ? 'MART' : subAppId === 'PHARMA' ? 'PHARMA' : 'FOOD',
      storeId: subAppId === 'FA_MART' ? martVendor?.id : undefined,
    }),
    [subAppId, martVendor],
  );
  const sectorCartCount = useCartStore((s) => scopeCount(s.cart, sectorScope));
  // Keep the Pharma "Upload Prescription" FAB above the floating bottom nav; when a sector cart pill
  // is showing, stack it above that too so the two pills never overlap.
  const prescriptionFabBottom =
    sectorCartCount > 0
      ? (isChromeHidden ? insets.bottom + vs(14) : navBarClearance + vs(8)) +
        FLOATING_NAV.BAR_H +
        vs(12)
      : isChromeHidden
        ? insets.bottom + vs(16)
        : navBarClearance + vs(16);
  const handleSectorCartPress = useCallback(() => {
    navigation.navigate('Cart', { app: sectorScope.app, storeId: sectorScope.storeId });
  }, [navigation, sectorScope]);

  // A live hero joins the brand header into one rounded-bottom band: the header's bottom stays
  // square and the banner backdrop owns the rounded corners.
  const martHeroLive =
    subAppId === 'FA_MART' &&
    showHeaderHero &&
    martSdui.layout != null &&
    selectHeroWidget(martSdui.layout.widgets, Date.now() + martSdui.clockOffset) != null;
  const pharmaHeroLive =
    subAppId === 'PHARMA' &&
    showHeaderHero &&
    pharmaSdui.layout != null &&
    selectHeroWidget(pharmaSdui.layout.widgets, Date.now() + pharmaSdui.clockOffset) != null;
  const heroLive = martHeroLive || pharmaHeroLive;

  const headerHeroBanner = showHeaderHero ? (
    <SduiHeroBand
      vertical={subAppId === 'FA_MART' ? 'mart' : 'pharma'}
      layout={subAppId === 'FA_MART' ? martSdui.layout : pharmaSdui.layout}
      clockOffset={subAppId === 'FA_MART' ? martSdui.clockOffset : pharmaSdui.clockOffset}
      backdrop={
        heroLive ? (
          <SubAppHeroBackdrop
            brand={subAppId === 'FA_MART' ? 'MART' : 'PHARMA'}
            color={headerTheme?.background_hex}
          />
        ) : undefined
      }
      flushTop
      onProduct={handleHeaderHeroProduct}
      onStore={handleHeaderHeroStore}
      onCoupon={handleHeaderHeroCoupon}
    />
  ) : null;

  if (!SUPPORTED_SUB_APPS.includes(subAppId)) {
    return (
      <View style={styles.unsupportedContainer}>
        <View accessible accessibilityRole="image" accessibilityLabel="Faazio">
          <FaazioLogo size={32} variant="welcome" />
        </View>
        <AppText style={styles.unsupportedTitle}>Unsupported sub-app</AppText>
        <AppText style={styles.unsupportedSub}>This section isn&apos;t available yet.</AppText>
        <TouchableOpacity style={styles.unsupportedBtn} onPress={onExit} activeOpacity={0.8}>
          <AppText style={styles.unsupportedBtnText}>Go back</AppText>
        </TouchableOpacity>
      </View>
    );
  }

  const HEADER_TITLES: Record<SubAppWrapperProps['subAppId'], string> = {
    FA_MART: 'Mart',
    FOOD: 'Food',
    PHARMA: 'Pharma',
  };
  const brandKey: AppBrand = subAppId === 'FA_MART' ? 'MART' : subAppId;
  const tokens = brandTokens[brandKey];
  const searchPlaceholder =
    subAppId === 'FA_MART'
      ? 'Search products in Mart...'
      : subAppId === 'FOOD'
        ? 'Search on Food'
        : 'Search medicines...';

  const renderSubAppContent = () => {
    if (subAppId === 'PHARMA') {
      return (
        <PharmaScreen
          addToCart={addToCart}
          updateCartQuantity={updateCartQuantity}
          onProductClick={onProductClick}
          onSearchPress={onSearchPress}
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          searchQuery={searchQuery}
          headerBanner={headerHeroBanner}
          headerRail={
            <CategoryImageRail
              app="PHARMA"
              categoryApp="PHARMA"
              title="Shop by health need"
              onCategoryPress={handleRailCategoryPress}
            />
          }
          contentBottomInset={contentBottomInset}
          prescriptionFabBottom={prescriptionFabBottom}
        />
      );
    }

    switch (subAppId) {
      case 'FA_MART':
        if (activeTab === 'Home') {
          return (
            <FaMartScreen
              onProductClick={onProductClick}
              onSearchPress={onSearchPress}
              searchQuery={searchQuery}
              vendor={martVendor}
              onVendorPress={setMartVendor}
              headerBanner={headerHeroBanner}
              headerRail={
                <CategoryImageRail
                  app="FA_MART"
                  categoryApp="MART"
                  onCategoryPress={handleRailCategoryPress}
                />
              }
              contentBottomInset={contentBottomInset}
              onViewAllDiscounts={(vendor) => {
                warmDeals({ mode: 'discounts', storeId: vendor.id });
                navigation.navigate('DealsLanding', {
                  mode: 'discounts',
                  storeId: vendor.id,
                });
              }}
            />
          );
        }
        break;

    }

    return <SubAppBasket primaryColor={config.primaryColor} onCheckout={onCartPress} />;
  };

  return (
    <View style={styles.container}>
      {!hideAppHeader && (
        <SubAppHeader
          title={HEADER_TITLES[subAppId]}
          gradient={tokens.headerGradient}
          textColor={tokens.headerTextColor}
          theme={headerTheme}
          onBack={handleBack}
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder={searchPlaceholder}
          onCoinsPress={() => runAuthGate(() => navigation.navigate('FaazioRewards'))}
          inputRef={searchInputRef}
          hideBrandRow={compactHeader}
          roundedBottom={compactHeader && !heroLive}
          onHeightChange={setMeasuredHeaderH}
          belowSearchSlot={undefined}
        />
      )}

      <Animated.View
        style={[
          styles.viewport,
          { paddingTop: headerH },
        ]}
      >
        {renderSubAppContent()}
      </Animated.View>

      {/* Sector cart pill — Mart yellow / Pharma teal; vendor-scoped while a Mart
          vendor page is open (dock='screen' sits above the safe area there). */}
      {subAppId !== 'FOOD' && (
        <SectorCartPill
          count={sectorCartCount}
          tone={subAppId === 'FA_MART' ? 'MART' : 'PHARMA'}
          dock={isChromeHidden ? 'screen' : 'tabs'}
          lift={navBarH + FLOATING_NAV.GAP + insets.bottom + vs(8)}
          onPress={handleSectorCartPress}
        />
      )}

      {!isChromeHidden && (
        <Animated.View
          style={[styles.tabBarDock, { paddingBottom: FLOATING_NAV.GAP + insets.bottom }, navBarHideStyle]}
          pointerEvents="box-none"
        >
          <View style={[styles.tabBar, { height: navBarH }]}>
            {tabs.map((tab, idx) => {
              const isCurrent = activeTab === tab.name;
              const Icon = tab.icon;
              const activeColor = tokens.tabActiveColor;

              return (
                <TouchableOpacity
                  key={idx}
                  onPress={() => {
                    const lower = tab.name.toLowerCase();
                    if (lower.includes('cart')) onCartPress?.();
                    else if (tab.name === 'Search') onSearchPress?.();
                    else if (tab.name === 'Alerts') navigation.navigate('Notifications');
                    else if (tab.name === 'You') navigation.navigate('You');
                    else if (tab.name === 'Donor') {
                      // Registered → dashboard inside the Pharma wrapper (navbar
                      // stays); not registered → push the wizard route.
                      if (useBloodDonorStore.getState().registration !== null) {
                        setActiveTab('Donor');
                      } else {
                        navigation.navigate('BloodDonor');
                      }
                    }
                    else setActiveTab(tab.name);
                  }}
                  style={[styles.tabItem, tabCount > 4 && { width: adaptiveTabWidth }]}
                  activeOpacity={0.8}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: isCurrent }}
                  accessibilityLabel={tab.name}
                >
                  <View style={styles.iconContainer}>
                    <Icon size={ms(18)} color={isCurrent ? activeColor : '#64748B'} strokeWidth={isCurrent ? 2.25 : 1.75} fill={isCurrent ? activeColor : 'transparent'} />
                  </View>
                  <AppText style={[styles.tabLabel, isCurrent && { color: activeColor }]}>
                    {tab.name}
                  </AppText>
                </TouchableOpacity>
              );
            })}
            <NavbarHomeShortcut
              centerX={hs(24) + (tabCount > 4 ? adaptiveTabWidth : ms(56)) / 2}
              barHeight={navBarH}
              onPress={() => navigation.navigate('MainTabs', { screen: 'Home' })}
            />
          </View>
        </Animated.View>
      )}
    </View>
  );
}

export default memo(SubAppWrapper);

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#ffffff',
  },
  viewport: {
    flex: 1,
    backgroundColor: '#ffffff',
  },
  /** Sub-app hero backdrop: fills the hero band and rounds only its bottom two corners. */
  heroBackdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderBottomLeftRadius: ms(20),
    borderBottomRightRadius: ms(20),
    overflow: 'hidden',
  },
  tabScroll: {
    flex: 1,
  },
  centeredPadding: {
    padding: hs(20),
    alignItems: 'center',
  },
  noDataState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: vs(50),
    paddingHorizontal: hs(24),
  },
  noDataTitle: {
    fontSize: ms(12),
    fontWeight: '900',
    color: '#1e293b',
    textAlign: 'center',
  },
  noDataSub: {
    fontSize: ms(9.5),
    color: '#94a3b8',
    fontWeight: '500',
    textAlign: 'center',
    lineHeight: vs(14),
    marginTop: vs(6),
  },
  infoSection: {
    padding: hs(16),
  },
  infoTitle: {
    fontSize: ms(11),
    fontWeight: '900',
    color: '#0f172a',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: SPACE.BLOCK,
  },
  gridContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: hs(12),
  },
  mallCard: {
    backgroundColor: '#ffffff',
    borderRadius: ms(16),
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: hs(14),
    width: '48%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(12),
  },
  mallIcon: {
    fontSize: ms(22),
    width: ms(44),
    height: ms(44),
    borderRadius: ms(10),
    backgroundColor: '#f8fafc',
    textAlign: 'center',
    lineHeight: ms(44),
  },
  mallName: {
    fontSize: ms(11),
    fontWeight: '900',
    color: '#0f172a',
  },
  mallDesc: {
    fontSize: ms(9),
    color: '#94a3b8',
    fontWeight: '600',
    marginTop: vs(2),
  },
  browsePartnersBtn: {
    height: Math.max(40, vs(40)),
    borderRadius: ms(12),
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: vs(12),
    flexDirection: 'row',
    gap: hs(6),
  },
  browsePartnersText: {
    fontSize: ms(10),
    color: '#ffffff',
    fontWeight: '900',
  },
  tabBarDock: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 30,
    paddingHorizontal: FLOATING_NAV.MARGIN,
    paddingBottom: FLOATING_NAV.GAP,
  },
  tabBar: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: 'rgba(226,232,240,0.9)',
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: hs(24),
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.1,
    shadowRadius: 16,
    elevation: 10,
    borderRadius: ms(28),
  },
  tabItem: {
    width: 56,
    height: 56,
    justifyContent: 'center',
    alignItems: 'center',
    position: 'relative',
  },
  iconContainer: {
    position: 'relative',
  },
  tabLabel: {
    fontSize: ms(11),
    color: '#64748B',
    fontWeight: '600',
    marginTop: vs(3),
  },
  basketContainer: {
    padding: hs(16),
    flex: 1,
  },
  basketTitle: {
    fontSize: ms(14),
    fontWeight: '900',
    color: '#0f172a',
    marginBottom: SPACE.BLOCK,
  },
  basketRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: vs(8),
    borderBottomWidth: 1,
    borderColor: '#e2e8f0',
  },
  basketRowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(8),
    flex: 1,
  },
  basketRowName: {
    fontSize: ms(11),
    fontWeight: '600',
    color: '#334155',
    flex: 1,
  },
  basketRowPrice: {
    fontSize: ms(11),
    color: '#94a3b8',
  },
  basketStepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(6),
  },
  basketStepperBtn: {
    width: 44,
    height: 44,
    borderRadius: ms(10),
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  basketStepperText: {
    fontSize: ms(11),
    fontWeight: '600',
    color: '#334155',
  },
  basketTotalCard: {
    backgroundColor: '#ffffff',
    borderRadius: ms(12),
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: hs(16),
    marginTop: vs(16),
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.02,
    shadowRadius: 6,
    elevation: 1,
  },
  basketTotalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: vs(8),
  },
  basketTotalLabel: {
    fontSize: ms(10),
    color: '#64748b',
  },
  basketTotalValue: {
    fontSize: ms(11),
    fontWeight: '900',
    color: '#0f172a',
  },
  basketCheckoutBtn: {
    height: Math.max(44, vs(44)),
    borderRadius: ms(12),
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: vs(12),
  },
  basketCheckoutText: {
    fontSize: ms(12),
    color: '#ffffff',
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  unsupportedContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: hs(24),
    backgroundColor: '#ffffff',
  },
  unsupportedTitle: {
    fontSize: ms(15),
    fontWeight: '900',
    color: '#1e293b',
    marginBottom: vs(8),
  },
  unsupportedSub: {
    fontSize: ms(11),
    color: '#64748b',
    textAlign: 'center',
    marginBottom: SPACE.SECTION,
  },
  unsupportedBtn: {
    height: Math.max(44, vs(44)),
    borderRadius: ms(12),
    backgroundColor: parentRamp.base,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: hs(24),
  },
  unsupportedBtnText: {
    fontSize: ms(12),
    color: '#ffffff',
    fontWeight: '900',
  },
});
