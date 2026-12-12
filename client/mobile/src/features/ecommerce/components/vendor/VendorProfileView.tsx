import React, { useMemo, useState } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  FlatList,
  TouchableOpacity,
  ActivityIndicator,
  type ListRenderItemInfo,
  type ViewToken,
  type ViewabilityConfig,
} from 'react-native';
import { ArrowLeft, MapPin, ShieldCheck, Search, ChevronRight } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AppText from '@/components/AppText';
import { localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import { VendorReviewsSection } from '@/components/shared';
import MartImage from '../mart-home/MartImage';
import MartProductCard from '@/features/ecommerce/cards/MartProductCard';
import { hs, ms, vs } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { SEARCH_FIELD } from '@/theme/tokens';
import { useCartStore } from '@/state/cartStore';
import { useStoreClosed } from '@/state/storeHoursStore';
import { useStoreStatus } from '@/hooks/useStoreStatus';
import { useGridMetrics, useRailCardWidth } from '@/theme/cards';
import type { CartItem } from '@/state/cartStore';
import type { Product, StoreProfile } from '@data/types';
import VendorHighlights from './VendorHighlights';
import VendorCategoryChips from './VendorCategoryChips';
import { VENDOR_YELLOW, GREEN, TEXT_DARK, TEXT_LIGHT } from './theme';
import { neutral, semantic, semanticTint } from '@/theme/brandTokens';
import { formatRating } from '@/components/shared/format';

interface VendorProfileViewProps {
  vendor: StoreProfile;
  products: Product[];
  discountedProducts: Product[];
  onBack: () => void;
  onProductClick?: (product: Product) => void;
  onAddToCart: (product: Product) => void;
  onUpdateQuantity: (id: string, delta: number) => void;
  /** Opens the dedicated store search page (autofocused), mirroring the restaurant menu search. */
  onSearchPress?: () => void;
  /** Opens the Deals landing page (discounts mode) for this vendor. */
  onViewAllDiscounts?: () => void;
  /** Opens the vendor rating form (verified buyers only). */
  onRateVendor?: (vendor: StoreProfile) => void;
  /** Viewability wiring for the "All Products" grid (passive `view` impressions). */
  onViewableItemsChanged?: (info: { viewableItems: ViewToken[]; changed: ViewToken[] }) => void;
  viewabilityConfig?: ViewabilityConfig;
  /** True while the vendor inventory is still loading — suppresses the empty state. */
  loading?: boolean;
}

const ALL = 'All';

export function VendorProfileView({  vendor,
  products,
  discountedProducts,
  onBack,
  onProductClick,
  onAddToCart,
  onUpdateQuantity,
  onSearchPress,
  onViewAllDiscounts,
  onRateVendor,
  onViewableItemsChanged,
  viewabilityConfig,
  loading = false,
}: VendorProfileViewProps) {
  const insets = useSafeAreaInsets();
  const language = useLanguageStore((s) => s.language);
  const grid = useGridMetrics(3);
  const railCardWidth = useRailCardWidth();
  const cardWidth = grid.itemWidth;
  const vendorName = localizedName(vendor, language);
  // The vendor view owns its cart subscription (small tree, and the cart bar needs it reactively);
  // the parent screen stays free of it so a tap never re-renders the mart grid.
  const cartItems = useCartStore((s) => s.cart);
  const [activeCategory, setActiveCategory] = useState<string>(ALL);
  // Keep this vendor's pause state live while its page is open (focus + foreground + 20s), so a
  // seller who stops mid-browse greys the grid and its Add controls without a reload.
  useStoreStatus([vendor.id]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    products.forEach((p) => {
      if (p.category) set.add(p.category);
    });
    return [ALL, ...Array.from(set)];
  }, [products]);

  const filteredProducts = useMemo(
    () =>
      activeCategory === ALL
        ? products
        : products.filter((p) => p.category === activeCategory),
    [products, activeCategory],
  );

  const qtyOf = (id: string) => cartItems.find((c) => c.id === id)?.quantity ?? 0;

  const renderGridItem = ({ item: p }: ListRenderItemInfo<Product>) => {
    const qty = qtyOf(p.id);
    return (
      <MartProductCard
        product={p}
        width={cardWidth}
        quantity={qty}
        isAdded={qty > 0}
        onPress={() => onProductClick?.(p)}
        onAdd={() => onAddToCart(p)}
        onIncrement={() => onUpdateQuantity(p.id, 1)}
        onDecrement={() => onUpdateQuantity(p.id, -1)}
      />
    );
  };

  return (
    <View style={styles.container}>
      <View style={[styles.topBar, { paddingTop: insets.top + vs(4) }]}>
        <TouchableOpacity
          onPress={onBack}
          style={styles.topBarBtn}
          activeOpacity={0.8}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <ArrowLeft size={ms(20)} color="#1E2022" strokeWidth={2.6} />
        </TouchableOpacity>
        <TouchableOpacity
          onPress={onSearchPress}
          style={styles.topBarBtn}
          activeOpacity={0.8}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={`Search in ${vendorName}`}
        >
          <Search size={ms(20)} color="#1E2022" strokeWidth={2.4} />
        </TouchableOpacity>
      </View>

      <FlatList
        data={filteredProducts}
        keyExtractor={(item) => item.id}
        numColumns={3}
        columnWrapperStyle={[
          styles.productRow,
          { paddingHorizontal: grid.gutter, gap: grid.gap },
        ]}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={viewabilityConfig}
        ListHeaderComponent={
        <View style={styles.board}>
          <View style={styles.storeInfoRow}>
            <View style={styles.logoContainer}>
              <MartImage uri={vendor.coverImage} style={styles.storeLogo} />
              <View style={styles.ratingBadge}>
                <AppText style={styles.ratingText}>{formatRating(vendor.rating)}</AppText>
              </View>
            </View>
            <View style={styles.storeDetails}>
              <View style={styles.storeNameRow}>
                <AppText style={styles.storeName} numberOfLines={1}>
                  {vendorName}
                </AppText>
                <ShieldCheck size={ms(16)} color={semantic.info} fill={semanticTint.info} />
              </View>
              <AppText style={styles.storeSub}>Your Local Store</AppText>
              <View style={styles.locationRow}>
                <MapPin size={ms(14)} color={TEXT_LIGHT} />
                <AppText style={styles.locationText} numberOfLines={1}>
                  {vendor.address ? vendor.address : `${vendor.distance} away`}
                </AppText>
              </View>
              <View style={styles.timeRow}>
                {vendor.hours ? (
                  <AppText style={styles.closeText} numberOfLines={1}>Hours: {vendor.hours}</AppText>
                ) : null}
              </View>
            </View>
          </View>

          <VendorHighlights vendor={vendor} />

          <VendorReviewsSection
            vendorId={vendor.id}
            accentColor={GREEN}
            onRatePress={onRateVendor ? () => onRateVendor(vendor) : undefined}
            style={styles.reviewsSection}
          />

          <View style={styles.sectionHeader}>
            <AppText style={styles.sectionTitle}>Discounted Products</AppText>
            {onViewAllDiscounts && discountedProducts.length > 0 ? (
              <TouchableOpacity
                onPress={onViewAllDiscounts}
                activeOpacity={0.7}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel="View all discounted products"
                style={styles.seeAllBtn}
              >
                <AppText style={styles.seeAllText}>View all</AppText>
                <ChevronRight size={ms(14)} color={GREEN} strokeWidth={2} />
              </TouchableOpacity>
            ) : null}
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.discountScroll}
          >
            {discountedProducts.map((p) => {
              const qty = qtyOf(p.id);
              return (
                <MartProductCard
                  key={p.id}
                  product={p}
                  originalPrice={p.originalPrice}
                  variant="rail"
                  width={railCardWidth}
                  imageAspect={1}
                  showDescription
                  quantity={qty}
                  isAdded={qty > 0}
                  onPress={() => onProductClick?.(p)}
                  onAdd={() => onAddToCart(p)}
                  onIncrement={() => onUpdateQuantity(p.id, 1)}
                  onDecrement={() => onUpdateQuantity(p.id, -1)}
                />
              );
            })}
          </ScrollView>

          <View style={[styles.sectionHeader, styles.allProductsHeader]}>
            <AppText style={styles.sectionTitle}>All Products</AppText>
            <AppText style={styles.seeAllText}>{filteredProducts.length} items</AppText>
          </View>

          <TouchableOpacity
            style={styles.searchBox}
            onPress={onSearchPress}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={`Search in ${vendorName}`}
          >
            <Search size={ms(16)} color={TEXT_LIGHT} strokeWidth={2} />
            <AppText style={styles.searchPlaceholder}>{`Search in ${vendorName}`}</AppText>
          </TouchableOpacity>

          <View style={styles.chipsWrap}>
            <VendorCategoryChips categories={categories} active={activeCategory} onSelect={setActiveCategory} />
          </View>
        </View>
        }
        renderItem={renderGridItem}
        ListEmptyComponent={
          <View style={styles.emptyWrap}>
            {loading ? (
              <ActivityIndicator color={GREEN} />
            ) : (
              <AppText style={styles.emptyText}>No products in this category.</AppText>
            )}
          </View>
        }
      />
    </View>
  );
}

export default VendorProfileView;

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: neutral.card,
  },
  topBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: hs(12),
    paddingBottom: vs(8),
    backgroundColor: neutral.card,
  },
  topBarBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: neutral.surfaceAlt,
    position: 'relative',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(8),
    marginHorizontal: hs(12),
    marginBottom: SPACE.BLOCK,
    paddingHorizontal: hs(14),
    minHeight: 44,
    borderRadius: ms(22),
    backgroundColor: neutral.surfaceAlt,
  },
  searchPlaceholder: {
    ...SEARCH_FIELD,
    fontSize: ms(13),
    color: TEXT_LIGHT,
    fontWeight: '500',
  },
  scrollContent: {
    paddingBottom: SPACE.SECTION,
  },
  productRow: {
    paddingHorizontal: hs(12),
    gap: hs(8),
  },
  board: {
    backgroundColor: neutral.card,
    borderTopLeftRadius: ms(24),
    borderTopRightRadius: ms(24),
    paddingTop: vs(12),
  },
  storeInfoRow: {
    flexDirection: 'row',
    paddingHorizontal: hs(12),
    marginBottom: SPACE.SECTION,
    alignItems: 'flex-start',
  },
  logoContainer: {
    position: 'relative',
    marginRight: hs(12),
  },
  storeLogo: {
    width: ms(64),
    height: ms(64),
    borderRadius: ms(12),
    borderWidth: 1,
    borderColor: '#eee',
  },
  ratingBadge: {
    position: 'absolute',
    bottom: vs(-8),
    alignSelf: 'center',
    backgroundColor: GREEN,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: hs(6),
    paddingVertical: vs(2),
    borderRadius: ms(8),
  },
  ratingText: {
    color: neutral.card,
    fontSize: ms(10),
    fontWeight: '800',
  },
  storeDetails: {
    flex: 1,
  },
  storeNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(4),
  },
  storeName: {
    fontSize: ms(18),
    fontWeight: '700',
    color: TEXT_DARK,
    flexShrink: 1,
  },
  storeSub: {
    fontSize: ms(12),
    color: TEXT_LIGHT,
    marginTop: vs(2),
  },
  locationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: vs(6),
  },
  locationText: {
    fontSize: ms(12),
    color: TEXT_DARK,
    marginLeft: hs(4),
    flexShrink: 1,
  },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: vs(4),
  },
  openBadge: {
    backgroundColor: '#DCFCE7',
    paddingHorizontal: hs(6),
    paddingVertical: vs(2),
    borderRadius: ms(4),
  },
  openText: {
    color: GREEN,
    fontSize: ms(10),
    fontWeight: '600',
  },
  closeText: {
    fontSize: ms(12),
    color: TEXT_LIGHT,
  },
  reviewsSection: {
    paddingHorizontal: hs(12),
    marginBottom: SPACE.SECTION,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: hs(12),
    marginBottom: SPACE.BLOCK,
  },
  allProductsHeader: {
    marginTop: SPACE.SECTION,
  },
  sectionTitle: {
    fontSize: ms(16),
    fontWeight: '700',
    color: TEXT_DARK,
  },
  seeAllBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  seeAllText: {
    fontSize: ms(12),
    color: semantic.warning,
    fontWeight: '600',
  },
  discountScroll: {
    paddingLeft: hs(12),
    paddingRight: hs(8),
    paddingBottom: vs(4),
    gap: hs(8),
  },
  chipsWrap: {
    marginBottom: vs(16),
  },
  emptyWrap: {
    paddingVertical: SPACE.LIST_BOTTOM,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: ms(13),
    color: TEXT_LIGHT,
  },
});
