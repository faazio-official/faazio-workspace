import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Linking,
  StyleSheet,
  TouchableOpacity,
  View,
  type ListRenderItemInfo,
  type TextInput,
} from 'react-native';
import { ArrowLeft, Clock, MapPin, Phone, Search, Star, X } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import AppText from '@/components/AppText';
import { localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import AppTextInput from '@/components/AppTextInput';
import { VendorReviewsSection } from '@/components/shared';
import { gateway } from '@/services/api/GatewayClient';
import { hs, ms, vs } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { SEARCH_FIELD } from '@/theme/tokens';
import type { Product, StoreProfile } from '@data/types';
import { matchesQuery } from '@/services/categoryVendors';
import { useVendorProducts } from '@/features/catalog/hooks/useVendorProducts';
import { usePharmaStores } from './hooks/usePharmaStores';
import type { RootStackParamList } from '@/navigation/types';
import { runAuthGate } from '@/services/authGate';
import SearchPharmaProductCard from './components/SearchPharmaProductCard';
import PharmaImage from './components/pharma-home/PharmaImage';
import UploadPrescriptionFAB from './components/pharma-home/UploadPrescriptionFAB';
import { brandRamp, neutral, semantic, semanticTint } from '@/theme/brandTokens';
import SectorCartPill from '@/components/shared/SectorCartPill';
import { useCartStore } from '@/state/cartStore';
import { scopeCount, type CartScope } from '@/utils/cartScope';
import { getStoreOpenStatus } from '@/utils/storeHours';
import { useStoreClosed } from '@/state/storeHoursStore';
import { formatRating } from '@/components/shared/format';

type Props = NativeStackScreenProps<RootStackParamList, 'MedicalShopDetails'>;

const PHARMA_TEAL = brandRamp.PHARMA.base;
const PHARMA_TEAL_DEEP = brandRamp.PHARMA.deep;
const PHARMA_INK = neutral.ink;

const StoreInfo = memo(function StoreInfo({ store }: { store: StoreProfile }) {
  const language = useLanguageStore((s) => s.language);
  const storeName = localizedName(store, language);
  // The server's own answer first (0213): a pause, its auto-resume and a temporary hours override
  // all travel on the store row, so the pill cannot say "closed" for a pharmacy the gateway opened
  // early, nor "open" for one its seller just paused. The free-text hours stay the fallback for a
  // row that carries no structured window.
  const gatewayClosed = useStoreClosed(store.id);
  const [openStatus, setOpenStatus] = useState(() => getStoreOpenStatus(store.hours));
  const closed = gatewayClosed || openStatus === 'closed';

  // Re-evaluate once a minute so the pill crosses the open/close boundary without a remount.
  useEffect(() => {
    setOpenStatus(getStoreOpenStatus(store.hours));
    const timer = setInterval(() => setOpenStatus(getStoreOpenStatus(store.hours)), 60_000);
    return () => clearInterval(timer);
  }, [store.hours]);

  return (
    <View style={styles.infoSection}>
      <PharmaImage uri={store.coverImage} style={styles.cover} contentFit="cover" />
      <View style={styles.identityRow}>
        <View style={styles.logoWrap}>
          <PharmaImage uri={store.coverImage} style={styles.logo} contentFit="cover" />
          <View style={styles.ratingBadge}>
            <Star size={ms(10)} color={neutral.card} fill={neutral.card} strokeWidth={1.5} />
            <AppText style={styles.ratingText}>{formatRating(store.rating)}</AppText>
          </View>
        </View>
        <View style={styles.identityBody}>
          <AppText style={styles.storeName} numberOfLines={1}>{storeName}</AppText>
          <View style={styles.metaRow}>
            <MapPin size={ms(13)} color={neutral.inkMuted} strokeWidth={1.75} />
            <AppText style={styles.metaText}>{store.distance} away</AppText>
          </View>
          <View style={styles.metaRow}>
            <Clock size={ms(13)} color={neutral.inkMuted} strokeWidth={1.75} />
            <AppText style={styles.metaText}>{store.deliveryTime} delivery</AppText>
          </View>
        </View>
      </View>

      {store.offerTag ? (
        <View style={styles.offerRow}>
          <AppText style={styles.offerText}>{store.offerTag}</AppText>
        </View>
      ) : null}

      <View style={styles.contactCard}>
        {store.address ? (
          <TouchableOpacity
            style={styles.contactRow}
            onPress={() =>
              void Linking.openURL(
                `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(store.address ?? '')}`,
              )
            }
            accessibilityRole="link"
            accessibilityLabel={`Open directions to ${storeName}`}
          >
            <MapPin size={ms(15)} color={PHARMA_TEAL} strokeWidth={1.75} />
            <AppText style={styles.contactText}>{store.address}</AppText>
          </TouchableOpacity>
        ) : null}
        {store.phone ? (
          <TouchableOpacity
            style={styles.contactRow}
            onPress={() => void Linking.openURL(`tel:${store.phone?.replace(/[^+\d]/g, '')}`)}
            accessibilityRole="link"
            accessibilityLabel={`Call ${storeName}`}
          >
            <Phone size={ms(15)} color={PHARMA_TEAL} strokeWidth={1.75} />
            <AppText style={styles.contactText}>{store.phone}</AppText>
          </TouchableOpacity>
        ) : null}
        {store.hours ? (
          <View style={styles.contactRow}>
            <Clock size={ms(15)} color={PHARMA_TEAL} strokeWidth={1.75} />
            <View style={styles.hoursBody}>
              <AppText style={styles.contactText}>Hours: {store.hours}</AppText>
              {closed || openStatus !== 'unknown' ? (
                <View
                  style={[
                    styles.openPill,
                    !closed ? styles.openPillOpen : styles.openPillClosed,
                  ]}
                  accessibilityLabel={!closed ? 'Open now' : 'Closed now'}
                >
                  <View
                    style={[
                      styles.openDot,
                      !closed ? styles.openDotOpen : styles.openDotClosed,
                    ]}
                  />
                  <AppText
                    style={[
                      styles.openPillText,
                      !closed ? styles.openTextOpen : styles.openTextClosed,
                    ]}
                  >
                    {!closed ? 'Open now' : 'Closed now'}
                  </AppText>
                </View>
              ) : null}
            </View>
          </View>
        ) : null}
      </View>
    </View>
  );
});

export function MedicalShopDetailsScreen({ navigation, route }: Props) {
  const language = useLanguageStore((s) => s.language);
  const insets = useSafeAreaInsets();
  const inputRef = useRef<TextInput | null>(null);
  const [query, setQuery] = useState(() => route.params.initialQuery ?? '');
  const { stores } = usePharmaStores();
  const localStore = useMemo(
    () => stores.find((candidate) => candidate.id === route.params.storeId),
    [stores, route.params.storeId],
  );
  // Deep-link fallback (Mart W43 pattern): the directory list is paginated / may not carry a
  // recently-added or renamed pharmacy, so resolve the single store row directly before giving up.
  const [fetchedStore, setFetchedStore] = useState<StoreProfile | undefined>(undefined);
  const [lookupDone, setLookupDone] = useState(false);
  useEffect(() => {
    if (localStore) return;
    let active = true;
    gateway
      .getStore(route.params.storeId)
      .then((row) => {
        if (active && row) setFetchedStore(row as unknown as StoreProfile);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setLookupDone(true);
      });
    return () => {
      active = false;
    };
  }, [localStore, route.params.storeId]);
  const store = localStore ?? fetchedStore;
  // Seller identity for the footer: the list projection omits the pickup address (PII), so this
  // single-store read fills it in (and the licence when the list row lacks it) — same pattern as
  // RestaurantProfileScreen. A missing record simply renders the footer's identity lines blank.
  const [sellerRecord, setSellerRecord] = useState<{ address?: string; drugLicenseNumber?: string }>({});
  useEffect(() => {
    if (!localStore) return;
    let alive = true;
    void gateway
      .getStore(localStore.id)
      .then((row) => {
        if (!alive || !row) return;
        setSellerRecord({ address: row.address, drugLicenseNumber: row.drugLicenseNumber });
      })
      .catch(() => {
        /* offline / not a seller store — keep the footer without the extra lines */
      });
    return () => {
      alive = false;
    };
  }, [localStore]);
  const storeAddress = sellerRecord.address || store?.address;
  const drugLicenseNumber = sellerRecord.drugLicenseNumber || store?.drugLicenseNumber;
  // Canonical store inventory: server `GET /stores/{id}/products` with approved festival discounts
  // overlaid (same hook the Mart vendor drill-in uses) — the local `@data` pool is the offline fallback.
  const { products, loading: productsLoading } = useVendorProducts(route.params.storeId);
  const filtered = useMemo(
    () => query.trim() ? products.filter((product) => matchesQuery(product, query)) : products,
    [products, query],
  );

  const handleProductPress = useCallback(
    (product: Product) => navigation.navigate('ProductDetail', { product }),
    [navigation],
  );

  // Pharma pill on a medical's page: this medical's lines only, teal like the pharma home pill.
  const storeScope = useMemo<CartScope>(
    () => ({ app: 'PHARMA', storeId: route.params.storeId }),
    [route.params.storeId],
  );
  const scopedCartCount = useCartStore((s) => scopeCount(s.cart, storeScope));
  const openScopedCart = useCallback(() => {
    navigation.navigate('Cart', { app: 'PHARMA', storeId: route.params.storeId });
  }, [navigation, route.params.storeId]);
  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<Product>) => (
      <SearchPharmaProductCard product={item} onPress={handleProductPress} showStoreHeader={false} />
    ),
    [handleProductPress],
  );

  if (!store) {
    if (!lookupDone) {
      return (
        <View style={[styles.container, styles.center]}>
          <ActivityIndicator color={PHARMA_TEAL} />
        </View>
      );
    }
    return (
      <View style={[styles.container, styles.center]}>
        <AppText style={styles.emptyTitle}>Medical not found</AppText>
        <AppText style={styles.emptySub}>This pharmacy is no longer available.</AppText>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={[styles.topBar, { paddingTop: insets.top + vs(4) }]}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={styles.backBtn}
          activeOpacity={0.7}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <ArrowLeft size={ms(20)} color={PHARMA_INK} strokeWidth={1.75} />
        </TouchableOpacity>
        <View style={styles.searchWrap}>
          <Search size={ms(16)} color={neutral.inkSubtle} strokeWidth={1.75} />
          <AppTextInput
            ref={inputRef}
            style={styles.searchInput}
            value={query}
            onChangeText={setQuery}
            placeholder={`Search in ${localizedName(store, language)}`}
            placeholderTextColor={neutral.inkSubtle}
            returnKeyType="search"
            accessibilityLabel={`Search in ${localizedName(store, language)}`}
            autoCorrect={false}
          />
          {query.length > 0 ? (
            <TouchableOpacity
              onPress={() => setQuery('')}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityRole="button"
              accessibilityLabel="Clear search"
            >
              <X size={ms(16)} color={neutral.inkSubtle} strokeWidth={1.75} />
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        ListHeaderComponent={
          <>
            <StoreInfo store={store} />
            <VendorReviewsSection
              vendorId={store.id}
              accentColor={PHARMA_TEAL}
              onRatePress={() => navigation.navigate('RateVendor', { vendorId: store.id, vendorName: localizedName(store, language) })}
              style={styles.reviewsSection}
            />
            <View style={styles.productsHeader}>
              <AppText style={styles.productsTitle}>Medicines & Essentials</AppText>
              <AppText style={styles.productsCount}>{filtered.length} items</AppText>
            </View>
          </>
        }
        ListEmptyComponent={
          <View style={styles.emptyProducts}>
            {productsLoading ? (
              <ActivityIndicator color={PHARMA_TEAL} />
            ) : (
              <>
                <AppText style={styles.emptyTitle}>No matches found</AppText>
                <AppText style={styles.emptySub}>Try a different search for this medical.</AppText>
              </>
            )}
          </View>
        }
        ListFooterComponent={
          <View style={styles.disclaimerBlock}>
            <AppText style={styles.disclaimerTitle}>Disclaimer</AppText>
            <AppText style={styles.disclaimerLine}>
              1. Medical store decides medicine availability and pricing.
            </AppText>
            <AppText style={styles.disclaimerLine}>
              2. Prescription medicines are dispensed only against a valid prescription.
            </AppText>
            <AppText style={styles.disclaimerLine}>
              3. Medicine information here is not a substitute for professional medical advice.
            </AppText>
            {drugLicenseNumber ? (
              <View style={styles.licenseRow}>
                <AppText style={styles.licenseText}>{`Drug License No: ${drugLicenseNumber}`}</AppText>
              </View>
            ) : null}
            <AppText style={styles.disclaimerStoreName}>{localizedName(store, language)}</AppText>
            {storeAddress ? (
              <AppText style={styles.disclaimerAddress}>{storeAddress}</AppText>
            ) : null}
          </View>
        }
        contentContainerStyle={[styles.listContent, { paddingBottom: vs(96) }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      />

      <SectorCartPill count={scopedCartCount} tone="PHARMA" dock="screen" onPress={openScopedCart} />

      <UploadPrescriptionFAB
        onPress={() =>
          runAuthGate(() =>
            navigation.navigate('PrescriptionFlow', { presetVendorId: store.id }),
          )
        }
      />
    </View>
  );
}

export default MedicalShopDetailsScreen;

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: neutral.card },
  center: { alignItems: 'center', justifyContent: 'center', padding: hs(24) },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    paddingHorizontal: hs(12),
    paddingBottom: SPACE.BLOCK,
    backgroundColor: neutral.card,
    borderBottomWidth: 1,
    borderBottomColor: neutral.border,
  },
  backBtn: {
    width: 44, height: 44, borderRadius: 22,
    alignItems: 'center', justifyContent: 'center', backgroundColor: brandRamp.PHARMA.tint,
  },
  searchWrap: {
    flex: 1, height: 44, borderRadius: 22, backgroundColor: brandRamp.PHARMA.tint,
    flexDirection: 'row', alignItems: 'center', gap: hs(8), paddingHorizontal: hs(14),
  },
  searchInput: { ...SEARCH_FIELD, flex: 1, fontSize: ms(12), color: PHARMA_INK },
  infoSection: { paddingHorizontal: hs(16), paddingTop: SPACE.BLOCK },
  cover: { width: '100%', height: vs(130), borderRadius: ms(16) },
  identityRow: { flexDirection: 'row', alignItems: 'center', gap: hs(12), marginTop: SPACE.BLOCK },
  logoWrap: { position: 'relative' },
  logo: { width: ms(60), height: ms(60), borderRadius: ms(15) },
  ratingBadge: {
    position: 'absolute', bottom: -ms(6), alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: hs(2),
    paddingHorizontal: hs(6), paddingVertical: vs(2), borderRadius: ms(7), backgroundColor: PHARMA_TEAL_DEEP,
  },
  ratingText: { fontSize: ms(11), fontWeight: '600', color: neutral.card },
  identityBody: { flex: 1, gap: vs(5) },
  storeName: { fontSize: ms(17), fontWeight: '600', color: PHARMA_INK },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: hs(5) },
  metaText: { fontSize: ms(12), fontWeight: '500', color: neutral.inkMuted },
  offerRow: { alignSelf: 'flex-start', marginTop: SPACE.SECTION, paddingHorizontal: hs(9), paddingVertical: vs(5), borderRadius: ms(7), backgroundColor: brandRamp.PHARMA.tint },
  offerText: { fontSize: ms(11), fontWeight: '600', color: PHARMA_TEAL_DEEP },
  contactCard: { marginTop: SPACE.SECTION, padding: hs(12), gap: SPACE.ITEM, borderRadius: ms(12), backgroundColor: neutral.surface, borderWidth: 1, borderColor: neutral.border },
  contactRow: { flexDirection: 'row', alignItems: 'flex-start', gap: hs(9) },
  contactText: { flex: 1, fontSize: ms(12), lineHeight: vs(18), fontWeight: '500', color: neutral.inkMuted },
  hoursBody: { flex: 1, gap: vs(4) },
  openPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(5),
    paddingHorizontal: hs(8),
    paddingVertical: vs(2),
    borderRadius: ms(10),
  },
  openPillOpen: { backgroundColor: semanticTint.success },
  openPillClosed: { backgroundColor: semanticTint.danger },
  openDot: { width: ms(6), height: ms(6), borderRadius: ms(3) },
  openDotOpen: { backgroundColor: semantic.success },
  openDotClosed: { backgroundColor: semantic.danger },
  openPillText: { fontSize: ms(11), fontWeight: '600' },
  openTextOpen: { color: semantic.success },
  openTextClosed: { color: semantic.danger },
  reviewsSection: { paddingHorizontal: hs(16), paddingTop: SPACE.SECTION },
  productsHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: hs(16), paddingTop: SPACE.SECTION, paddingBottom: SPACE.BLOCK },
  productsTitle: { fontSize: ms(14), fontWeight: '600', color: PHARMA_INK },
  productsCount: { fontSize: ms(12), fontWeight: '500', color: neutral.inkMuted },
  listContent: { paddingTop: vs(2) },
  disclaimerBlock: {
    paddingHorizontal: hs(16),
    paddingTop: SPACE.SECTION,
    paddingBottom: vs(24),
    backgroundColor: neutral.card,
  },
  disclaimerTitle: {
    fontSize: ms(15),
    fontWeight: '600',
    color: PHARMA_INK,
    marginBottom: 6,
  },
  disclaimerLine: { fontSize: ms(13), color: neutral.inkMuted, lineHeight: ms(19) },
  licenseRow: { flexDirection: 'row', alignItems: 'center', gap: hs(8), marginTop: vs(18) },
  licenseText: { flex: 1, fontSize: ms(13), color: neutral.inkMuted },
  disclaimerStoreName: {
    marginTop: vs(16),
    fontSize: ms(14),
    fontWeight: '600',
    color: PHARMA_INK,
  },
  disclaimerAddress: {
    marginTop: 4,
    fontSize: ms(13),
    color: neutral.inkMuted,
    lineHeight: ms(19),
  },
  emptyProducts: { alignItems: 'center', paddingVertical: SPACE.LIST_BOTTOM, paddingHorizontal: hs(24) },
  emptyTitle: { fontSize: ms(14), fontWeight: '600', color: PHARMA_INK },
  emptySub: { marginTop: vs(5), fontSize: ms(12), fontWeight: '500', textAlign: 'center', color: neutral.inkMuted },
});
