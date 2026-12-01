import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  type LayoutChangeEvent,
  type NativeSyntheticEvent,
  type NativeScrollEvent,
} from 'react-native';
import type { NativeStackScreenProps, NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSharedValue } from 'react-native-reanimated';
import {
  ArrowLeft,
  Search,
  MapPin,
  Star,
  CheckCircle2,
  UtensilsCrossed,
  ChevronRight,
  NotebookText,
} from 'lucide-react-native';
import { hs, vs, ms } from '@/utils/responsive';
import { FLOATING_NAV, SPACE } from '@/theme/spacing';
import { neutral } from '@/theme/brandTokens';
import AppText from '@/components/AppText';
import { localizedDishName, localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import { useStoreClosed } from '@/state/storeHoursStore';
import { VendorReviewsSection } from '@/components/shared';
import RemoteImage from '../components/RemoteImage';
import FoodStatusBarStrip from '../components/FoodStatusBarStrip';
import MenuItemRow from '../components/MenuItemRow';
import MenuJumpSheet from '../components/MenuJumpSheet';
import SectorCartPill from '@/components/shared/SectorCartPill';
import AddonPickerSheet from '../components/AddonPickerSheet';
import { gateway, type DishAddon } from '@/services/api/GatewayClient';
import { foodTheme } from '../constants/theme';
import type { FoodStackParamList, RootStackParamList } from '@/navigation/types';
import type { SpecialDish } from '@data/types';
import { getMenuSections } from '../utils/menuSections';
import { getOfferDishes } from '../utils/menu';
import { useRestaurantMenu } from '../hooks/useRestaurantMenu';
import { useBestCoupon } from '../hooks/useBestCoupon';
import { useCartStore } from '@/state/cartStore';
import { useFoodFilterStore, type DietFilter } from '@/state/foodFilterStore';
import { dishMatches } from '../utils/dietFilter';
import DietToggle from '../components/DietToggle';

type Props = NativeStackScreenProps<FoodStackParamList, 'RestaurantProfile'>;

const GREEN = '#16A34A';
const RED = '#DC2626';

export function RestaurantProfileScreen({ navigation, route }: Props) {
  const restaurant = route.params.restaurant;
  const language = useLanguageStore((s) => s.language);
  // Active hours (0155): a kitchen outside its window greys every dish row and hides Add.
  const storeClosed = useStoreClosed(restaurant.id);
  const insets = useSafeAreaInsets();
  const [picker, setPicker] = useState<{ dish: SpecialDish; addons: DishAddon[] } | null>(null);
  const [menuSheetOpen, setMenuSheetOpen] = useState(false);
  const [addonLoadingId, setAddonLoadingId] = useState<string | null>(null);

  // Screen-local diet override seeded once from the shared store. Toggling here
  // never writes back, so home/search keep their value; re-opening this screen
  // re-seeds from home ("follows home by default").
  const [dietFilter, setDietFilter] = useState<DietFilter>(
    () => useFoodFilterStore.getState().dietFilter,
  );

  // Authoritative Food coupon for the offer slot (server-owned, strict). Falls back to the
  // decorative `offerTag` when there is no live coupon.
  const bestCoupon = useBestCoupon('FOOD');

  const addToCart = useCartStore((s) => s.addToCart);
  const updateQuantity = useCartStore((s) => s.updateQuantity);

  // This restaurant's isolated cart slice — untagged/other-restaurant lines don't
  // show here, so the footer + steppers never reflect the common cart. Primitive selector: the
  // screen repaints only when this restaurant's count changes, not on every cart write app-wide.
  const restaurantCartCount = useCartStore((s) =>
    s.cart.reduce((acc, i) => (i.restaurantId === restaurant.id ? acc + i.quantity : acc), 0),
  );

  const scrollY = useSharedValue(0);
  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      scrollY.value = e.nativeEvent.contentOffset.y;
    },
    [scrollY],
  );

  // Menu jump offsets: the board and dish list report their own y, each section header reports its
  // y inside the list. Summing them at tap time (not in render) keeps them valid after the diet
  // filter relayouts the sections.
  const scrollRef = useRef<ScrollView>(null);
  const boardY = useRef(0);
  const listY = useRef(0);
  const sectionOffsets = useRef<Record<string, number>>({});

  const { menu: dishes, loading: menuLoading } = useRestaurantMenu(restaurant);

  const menu = useMemo(
    () => dishes.filter((d) => dishMatches(dietFilter, d)),
    [dishes, dietFilter],
  );
  // `menu` is already the venue's own dishes (see useRestaurantMenu); only MRP-struck dishes are
  // offers — organic food is never paid and never earns the offers title.
  const offerDishes = useMemo(() => getOfferDishes(menu), [menu]);

  const sections = useMemo(() => getMenuSections(menu), [menu]);

  const openCart = useCallback(() => {
    navigation
      .getParent<NativeStackNavigationProp<RootStackParamList>>()
      ?.navigate('Cart', { restaurantId: restaurant.id, restaurantName: restaurant.name });
  }, [navigation, restaurant.id, restaurant.name]);

  /** Offer-banner tap: open the scoped cart with the live coupon pre-loaded (validated there). */
  const applyCouponInCart = useCallback(() => {
    navigation
      .getParent<NativeStackNavigationProp<RootStackParamList>>()
      ?.navigate('Cart', {
        restaurantId: restaurant.id,
        restaurantName: restaurant.name,
        couponCode: bestCoupon?.code,
      });
  }, [navigation, restaurant.id, restaurant.name, bestCoupon?.code]);

  const openMenuSearch = useCallback(() => {
    navigation.navigate('RestaurantMenu', { restaurant, dietFilter });
  }, [navigation, restaurant, dietFilter]);

  /** Menu disc → section: close the sheet, then scroll so the section title clears the pinned
   *  toolbar. Offsets are captured from onLayout, so a filtered/empty section simply no-ops. */
  const jumpToSection = useCallback(
    (title: string) => {
      setMenuSheetOpen(false);
      const offset = sectionOffsets.current[title];
      if (offset === undefined) return;
      const y = Math.max(0, boardY.current + listY.current + offset - (insets.top + vs(56)));
      scrollRef.current?.scrollTo({ y, animated: true });
    },
    [insets.top],
  );

  const openRateVendor = useCallback(() => {
    navigation
      .getParent<NativeStackNavigationProp<RootStackParamList>>()
      ?.navigate('RateVendor', { vendorId: restaurant.id, vendorName: restaurant.name });
  }, [navigation, restaurant.id, restaurant.name]);

  const handleAdd = useCallback(
    async (dish: SpecialDish) => {
      if (addonLoadingId === dish.id) return;
      setAddonLoadingId(dish.id);
      try {
        const addons = await gateway.getDishAddons(restaurant.id, dish.id);
        if (addons.length === 0) {
          void addToCart(dish.id, dish.dishName, dish.price, 'dining', restaurant.id, undefined, undefined, undefined, {
            app: 'FOOD',
            storeId: restaurant.id,
          });
        } else {
          setPicker({ dish, addons });
        }
      } catch {
        void addToCart(dish.id, dish.dishName, dish.price, 'dining', restaurant.id);
      } finally {
        setAddonLoadingId(null);
      }
    },
    [addToCart, addonLoadingId, restaurant.id],
  );

  const confirmAddons = useCallback(
    (selected: DishAddon[]) => {
      if (!picker) return;
      const addonPrice = selected.reduce((sum, a) => sum + a.price, 0);
      const addonSummary = selected.map((a) => a.name).join(', ');
      void addToCart(
        picker.dish.id,
        picker.dish.dishName,
        picker.dish.price,
        'dining',
        restaurant.id,
        selected.map((a) => a.id),
        addonPrice,
        addonSummary,
        { app: 'FOOD', storeId: restaurant.id },
      );
      setPicker(null);
    },
    [addToCart, picker, restaurant.id],
  );

  const dishQuantity = useCallback((id: string) => {
    const line = useCartStore.getState().cart.find((i) => i.id === id);
    return line?.quantity ?? 0;
  }, []);

  return (
    <View style={styles.container}>
      <ScrollView
        ref={scrollRef}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
        onScroll={onScroll}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
      >
        {/* Status-bar clearance — the header overlay floats above the board. */}
        <View style={{ height: insets.top + vs(52) }} />

        {/* OVERLAPPING WHITE BOARD */}
        <View
          style={[styles.mainBoard, styles.mainBoardFlat]}
          onLayout={(e: LayoutChangeEvent) => {
            boardY.current = e.nativeEvent.layout.y;
          }}
        >
          {/* STORE INFO CARD */}
          <View style={styles.storeInfoRow}>
            <View style={styles.logoContainer}>
              <View style={styles.storeLogo}>
                <UtensilsCrossed size={ms(28)} color={foodTheme.primaryDeep} strokeWidth={1.75} />
              </View>
              <View style={styles.ratingBadge}>
                <AppText style={styles.ratingText}>{restaurant.rating.toFixed(1)}</AppText>
                <Star color="#fff" fill="#fff" size={ms(10)} />
              </View>
            </View>

            <View style={styles.storeDetails}>
              <View style={styles.storeNameRow}>
                <AppText style={styles.storeName}>{localizedName(restaurant, language)}</AppText>
                <CheckCircle2 style={styles.verifiedIcon} color="#3B82F6" size={ms(16)} />
              </View>
              <AppText style={styles.storeSub}>{restaurant.cuisine}</AppText>

              <View style={styles.locationRow}>
                <MapPin color={foodTheme.primary} size={ms(14)} />
                <AppText style={styles.locationText}>
                  {restaurant.neighborhood} • {restaurant.distance.toFixed(1)} km away
                </AppText>
              </View>

              </View>
          </View>

          {/* HIGHLIGHTS ROW */}
          <View style={styles.highlightsContainer}>
            <View style={styles.highlightItem}>
              <View style={styles.iconCircle}>
                <Star color={foodTheme.primary} fill={foodTheme.primary} size={ms(16)} />
              </View>
              <AppText style={styles.highlightTitle}>{restaurant.rating.toFixed(1)} Rating</AppText>
              <AppText style={styles.highlightSub}>
                {restaurant.ratingCount >= 1000
                  ? `${(restaurant.ratingCount / 1000).toFixed(1)}k+ reviews`
                  : restaurant.ratingCount > 0
                    ? `${restaurant.ratingCount} reviews`
                    : 'No reviews yet'}
              </AppText>
            </View>
          </View>

          {bestCoupon ? (
            <TouchableOpacity
              style={styles.offerBanner}
              onPress={applyCouponInCart}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel={`Apply coupon ${bestCoupon.code} in cart`}
            >
              <AppText style={styles.offerBannerText}>
                {bestCoupon.code} ·{' '}
                {bestCoupon.freeDelivery ? 'Free delivery' : `${bestCoupon.valuePercent}% OFF`}
                {bestCoupon.minOrder > 0 ? ` · min ₹${bestCoupon.minOrder}` : ''}
              </AppText>
            </TouchableOpacity>
          ) : restaurant.offerTag ? (
            <View style={styles.offerBanner}>
              <AppText style={styles.offerBannerText}>{restaurant.offerTag}</AppText>
            </View>
          ) : null}

          <VendorReviewsSection
            vendorId={restaurant.id}
            accentColor={foodTheme.primary}
            onRatePress={openRateVendor}
            style={styles.reviewsSection}
          />

          {/* RECOMMENDED & OFFERS — discounted dishes only; hidden when there's nothing on offer */}
          {offerDishes.length > 0 && (
            <>
              <View style={styles.sectionHeader}>
                <AppText style={styles.sectionTitle}>Recommended & Offers</AppText>
                <TouchableOpacity
                  onPress={() => navigation.navigate('RestaurantOffers', { restaurant, offers: offerDishes })}
                  accessibilityRole="button"
                  accessibilityLabel="View all offers"
                  style={styles.seeAllBtn}
                >
                  <AppText style={styles.seeAllText}>View all</AppText>
                  <ChevronRight size={ms(14)} color={foodTheme.primary} strokeWidth={1.75} />
                </TouchableOpacity>
              </View>

              <ScrollView
                contentContainerStyle={styles.discountScroll}
                horizontal
                showsHorizontalScrollIndicator={false}
              >
                {offerDishes.map((item) => (
                  <View key={item.id} style={styles.discountCard}>
                    <View style={styles.discountImageWrap}>
                      <RemoteImage uri={item.image} variant="dish" style={styles.discountImage} />
                    </View>
                    <AppText numberOfLines={3} style={styles.productName}>
                      {localizedDishName(item, language)}
                    </AppText>
                    <View style={styles.priceRowHoriz}>
                      <View style={styles.priceCol}>
                        {item.mrp !== undefined && item.mrp > item.price ? (
                          <AppText style={styles.oldPrice}>₹{item.mrp}</AppText>
                        ) : null}
                        <AppText style={styles.newPrice}>₹{item.price}</AppText>
                      </View>
                    </View>
                  </View>
                ))}
              </ScrollView>
            </>
          )}

          {/* MENU SECTION HEADER */}
          <View style={styles.menuHeaderContainer}>
            <AppText style={styles.sectionTitle}>Menu</AppText>
            <TouchableOpacity
              style={styles.menuSearchBox}
              onPress={openMenuSearch}
              accessibilityRole="button"
              accessibilityLabel={`Search in ${localizedName(restaurant, language)}`}
            >
              <Search color={foodTheme.textSecondary} size={ms(16)} />
              <AppText style={styles.menuSearchPlaceholder}>{`Search in ${localizedName(restaurant, language)}`}</AppText>
            </TouchableOpacity>
          </View>

          {/* MENU — one title per cuisine section, its dishes underneath; the menu disc (bottom
              right) indexes the same sections. */}
          <View
            style={styles.productList}
            onLayout={(e: LayoutChangeEvent) => {
              listY.current = e.nativeEvent.layout.y;
            }}
          >
            {sections.map((section) => (
              <View
                key={section.title}
                style={styles.menuSection}
                onLayout={(e: LayoutChangeEvent) => {
                  sectionOffsets.current[section.title] = e.nativeEvent.layout.y;
                }}
              >
                <View style={styles.menuSectionHeader}>
                  <AppText style={styles.menuSectionTitle}>{section.title}</AppText>
                  <AppText style={styles.menuSectionCount}>{section.dishes.length}</AppText>
                </View>
                {section.dishes.map((item) => (
                  <MenuItemRow
                    key={item.id}
                    dish={item}
                    quantity={dishQuantity(item.id)}
                    onAdd={() => handleAdd(item)}
                    onIncrement={() => updateQuantity(item.id, 1)}
                    onDecrement={() => updateQuantity(item.id, -1)}
                    closed={storeClosed}
                  />
                ))}
              </View>
            ))}
            {sections.length === 0 && (
              menuLoading ? (
                <ActivityIndicator
                  color={foodTheme.primary}
                  style={styles.menuLoading}
                  accessibilityLabel="Loading menu"
                />
              ) : (
                <AppText style={styles.emptyText}>
                  {dietFilter === 'veg'
                    ? 'No veg dishes in this menu.'
                    : dietFilter === 'nonveg'
                      ? 'No non-veg dishes in this menu.'
                      : 'No dishes available.'}
                </AppText>
              )
            )}
          </View>

          {/* Padding for sticky footer */}
          <View style={styles.footerPad} />
        </View>
      </ScrollView>

      {/* PINNED TOP TOOLBAR — overlays hero + scrolled content */}
      <View style={[styles.header, { paddingTop: insets.top + vs(8) }]}>
        <TouchableOpacity
          style={styles.headerIconBg}
          onPress={() => navigation.goBack()}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <ArrowLeft color="#fff" size={ms(20)} />
        </TouchableOpacity>
        <DietToggle value={dietFilter} onChange={setDietFilter} />
        <View style={styles.headerActions}>
          <TouchableOpacity
            style={styles.headerIconBg}
            onPress={openMenuSearch}
            accessibilityRole="button"
            accessibilityLabel={`Search in ${localizedName(restaurant, language)}`}
          >
            <Search color="#fff" size={ms(20)} />
          </TouchableOpacity>
        </View>
      </View>

      {/* MENU DISC — stacks above the cart pill and opens the section index sheet */}
      {sections.length > 0 && (
        <TouchableOpacity
          style={[
            styles.menuDisc,
            {
              bottom:
                insets.bottom +
                vs(14) +
                (restaurantCartCount > 0 ? FLOATING_NAV.BAR_H + vs(10) : 0),
            },
          ]}
          onPress={() => setMenuSheetOpen(true)}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel="Open the menu"
        >
          <NotebookText color={foodTheme.white} size={ms(20)} strokeWidth={1.9} />
          <AppText style={styles.menuDiscLabel}>Menu</AppText>
        </TouchableOpacity>
      )}

      {/* STICKY CART FOOTER — restaurant-scoped Food pill: only this vendor's lines */}
      {restaurantCartCount > 0 && (
        <SectorCartPill count={restaurantCartCount} tone="FOOD" dock="screen" onPress={openCart} />
      )}

      <FoodStatusBarStrip scrollY={scrollY} />

      <MenuJumpSheet
        visible={menuSheetOpen}
        sections={sections}
        onClose={() => setMenuSheetOpen(false)}
        onSelect={jumpToSection}
      />

      <AddonPickerSheet
        visible={picker !== null}
        dishName={picker ? localizedDishName(picker.dish, language) : ''}
        basePrice={picker?.dish.price ?? 0}
        addons={picker?.addons ?? []}
        onClose={() => setPicker(null)}
        onConfirm={confirmAddons}
      />

    </View>
  );
}

export default RestaurantProfileScreen;

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: neutral.surfaceAlt },
  scrollContent: { paddingBottom: SPACE.LIST_BOTTOM },
  header: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: hs(12),
  },
  headerIconBg: { backgroundColor: 'rgba(0,0,0,0.5)', padding: 8, borderRadius: 20 },
  headerActions: { flexDirection: 'row', gap: 12 },
  mainBoard: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 32,
    borderTopRightRadius: 32,
    marginTop: -vs(24),
    paddingTop: SPACE.SECTION,
  },
  mainBoardFlat: {
    borderTopLeftRadius: 0,
    borderTopRightRadius: 0,
    marginTop: 0,
  },
  storeInfoRow: {
    flexDirection: 'row',
    paddingHorizontal: hs(12),
    marginBottom: SPACE.SECTION,
    alignItems: 'flex-start',
  },
  logoContainer: { position: 'relative', marginRight: hs(16) },
  storeLogo: {
    width: hs(72),
    height: hs(72),
    borderRadius: 36,
    borderWidth: 1,
    borderColor: '#eee',
    backgroundColor: foodTheme.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoEmoji: { fontSize: ms(30) },
  ratingBadge: {
    position: 'absolute',
    bottom: -4,
    alignSelf: 'center',
    backgroundColor: GREEN,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 8,
  },
  ratingText: { color: '#fff', fontSize: ms(10), fontWeight: 'bold', marginRight: 2 },
  storeDetails: { flex: 1 },
  storeNameRow: { flexDirection: 'row', alignItems: 'center' },
  storeName: { fontSize: ms(20), fontWeight: 'bold', color: foodTheme.textPrimary },
  verifiedIcon: { marginLeft: 6 },
  storeSub: { fontSize: ms(13), color: foodTheme.textSecondary, marginTop: 4 },
  locationRow: { flexDirection: 'row', alignItems: 'center', marginTop: 8 },
  locationText: { fontSize: ms(12), color: foodTheme.textPrimary, marginLeft: 4 },
  statusRow: { flexDirection: 'row', alignItems: 'center', marginTop: 6 },
  openBadge: { backgroundColor: '#DCFCE7', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 },
  openText: { color: GREEN, fontSize: ms(10), fontWeight: '700' },
  highlightsContainer: {
    flexDirection: 'row',
    marginHorizontal: hs(16),
    borderRadius: 16,
    paddingVertical: 16,
    justifyContent: 'space-evenly',
    borderWidth: 1,
    borderColor: '#F3F4F6',
  },
  highlightItem: { alignItems: 'center', flex: 1 },
  iconCircle: {
    width: hs(32),
    height: hs(32),
    borderRadius: 8,
    backgroundColor: foodTheme.primarySoft,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 6,
  },
  highlightTitle: {
    fontSize: ms(12),
    fontWeight: 'bold',
    color: foodTheme.textPrimary,
    textAlign: 'center',
  },
  highlightSub: { fontSize: ms(10), color: foodTheme.textSecondary, textAlign: 'center', marginTop: 2 },
  offerBanner: {
    marginHorizontal: hs(16),
    marginTop: SPACE.BLOCK,
    backgroundColor: foodTheme.primarySoft,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
  },
  offerBannerText: { color: foodTheme.primaryDark, fontSize: ms(13), fontWeight: '700' },
  reviewsSection: { paddingHorizontal: hs(16), marginTop: SPACE.SECTION },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: hs(12),
    marginBottom: 12,
    marginTop: SPACE.SECTION,
  },
  sectionTitle: { fontSize: ms(16), fontWeight: 'bold', color: foodTheme.textPrimary },
  seeAllBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(2),
    paddingLeft: hs(8),
  },
  seeAllText: { fontSize: ms(13), color: foodTheme.primaryDeep, fontWeight: '600' },
  discountScroll: { paddingLeft: hs(16), paddingRight: hs(8) },
  discountCard: { width: 140, marginRight: 16 },
  discountImageWrap: { position: 'relative', marginBottom: 8 },
  discountImage: { width: '100%', aspectRatio: 1, borderRadius: 16 },
  productName: {
    fontSize: ms(13),
    color: foodTheme.textPrimary,
    fontWeight: '600',
    lineHeight: 18,
  },
  priceRowHoriz: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 2,
    justifyContent: 'space-between',
  },
  priceCol: { flexDirection: 'row', alignItems: 'center' },
  oldPrice: {
    fontSize: ms(12),
    color: foodTheme.textSecondary,
    textDecorationLine: 'line-through',
    marginRight: 4,
  },
  newPrice: { fontSize: ms(14), fontWeight: 'bold', color: RED },
  menuHeaderContainer: {
    paddingHorizontal: hs(12),
    marginTop: SPACE.SECTION,
    marginBottom: 12,
    gap: SPACE.BLOCK,
  },
  menuSearchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F9FAFB',
    borderRadius: ms(12),
    minHeight: vs(44),
    paddingHorizontal: hs(14),
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  menuSearchPlaceholder: {
    flex: 1,
    fontSize: ms(14),
    marginLeft: hs(8),
    color: foodTheme.textSecondary,
  },
  menuSection: { marginBottom: vs(8) },
  menuSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: vs(16),
    paddingBottom: vs(8),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: foodTheme.divider,
    marginBottom: vs(6),
  },
  menuSectionTitle: {
    fontSize: ms(15),
    fontWeight: '800',
    color: foodTheme.textPrimary,
    letterSpacing: 0.2,
  },
  menuSectionCount: {
    fontSize: ms(12),
    fontWeight: '600',
    color: foodTheme.textSecondary,
  },
  menuDisc: {
    position: 'absolute',
    right: FLOATING_NAV.MARGIN,
    width: vs(56),
    height: vs(56),
    borderRadius: vs(28),
    backgroundColor: neutral.ink,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 39,
    gap: 2,
    shadowColor: foodTheme.black,
    shadowOpacity: 0.22,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 7,
  },
  menuDiscLabel: {
    fontSize: ms(9),
    fontWeight: '700',
    color: foodTheme.white,
    letterSpacing: 0.3,
  },
  productList: { paddingHorizontal: hs(16) },
  emptyText: { color: foodTheme.textSecondary, textAlign: 'center', marginVertical: 24 },
  menuLoading: { marginVertical: 24 },
  footerPad: { height: vs(100) },
});
