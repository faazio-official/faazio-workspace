import React, { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import CategoryDrillInPanel from './components/CategoryDrillInPanel';
import type { Product } from '@data/types';
import type { RootStackParamList } from '@/navigation/types';
import { hs, ms, vs } from '@/utils/responsive';
import { GUTTER } from '@/theme/spacing';
import SkeletonBlock from '@/components/shared/Skeleton';
import { RouteTransitionGate } from '@/components/shared/WhitePageLoader';
import { useRoutePrefetchReady } from '@/hooks/useRoutePrefetchReady';
import { ROUTE_PREFETCH_KEYS } from '@/services/routePrefetch';
import { warmVendor } from '@/services/routePrefetch';

type Props = NativeStackScreenProps<RootStackParamList, 'CategoryDrillIn'>;

/**
 * Category drill-in screen (opened from the Home/Mart header rail). Renders every
 * sub-category title as a flat text rail, then a store-grouped body of product
 * rails + contextual 16:9 store ads for the selected title, with an inline
 * searchbar that filters the store list. Tapping a store opens its details page
 * with that title's search pre-applied; tapping a product opens product detail.
 *
 * The rail's tap warms the taxonomy at t = 0ms; this screen holds the white route loader until that
 * read settles, then hands off to the panel (which reads the same cache entry, never a duplicate).
 */
export function CategoryDrillInScreen({ navigation, route }: Props) {
  const { tabId, title, app, treeApp } = route.params;
  const treeBrand = treeApp ?? (app === 'PHARMA' ? 'PHARMA' : 'MART');
  const prefetchReady = useRoutePrefetchReady(ROUTE_PREFETCH_KEYS.categories(treeBrand));

  const handleBack = useCallback(() => navigation.goBack(), [navigation]);

  const handleVendorPress = useCallback(
    (storeId: string, initialQuery: string) => {
      // Pharma stores have one canonical profile (reviews + Rx FAB). Routing a Pharma
      // tap through the generic Mart vendor page would drop the prescription CTA, so
      // Pharma drill-in resolves to `MedicalShopDetails`.
      if (app === 'PHARMA') {
        navigation.navigate('MedicalShopDetails', { storeId });
        return;
      }
      warmVendor(storeId);
      navigation.navigate('VendorDetails', { storeId, app, initialQuery });
    },
    [navigation, app],
  );

  const handleProductPress = useCallback(
    (product: Product) => {
      navigation.navigate('ProductDetail', { product });
    },
    [navigation],
  );

  return (
    <View style={styles.container}>
      <RouteTransitionGate
        isReady={prefetchReady}
        variant={app === 'PHARMA' ? 'pharma' : 'mart'}
        status="Loading categories..."
        skeleton={<CategoryDrillInSkeleton />}
      >
        <CategoryDrillInPanel
          tabId={tabId}
          title={title}
          app={app}
          treeApp={treeApp}
          onBack={handleBack}
          onVendorPress={handleVendorPress}
          onProductPress={handleProductPress}
        />
      </RouteTransitionGate>
    </View>
  );
}

/** Layout-matched skeleton: header row, sub-category chip rail, then store sections. */
function CategoryDrillInSkeleton() {
  return (
    <View style={styles.skeleton}>
      <View style={styles.skHeader}>
        <SkeletonBlock width={ms(32)} height={ms(32)} radius={ms(16)} />
        <SkeletonBlock width={ms(148)} height={ms(20)} radius={ms(6)} />
      </View>
      <View style={styles.skChips}>
        {[0, 1, 2, 3].map((i) => (
          <SkeletonBlock key={i} width={ms(78)} height={ms(32)} radius={ms(16)} />
        ))}
      </View>
      <SkeletonBlock height={ms(18)} width={ms(120)} radius={ms(6)} />
      <SkeletonBlock height={ms(172)} radius={ms(16)} />
      <SkeletonBlock height={ms(18)} width={ms(96)} radius={ms(6)} />
      <SkeletonBlock height={ms(172)} radius={ms(16)} />
    </View>
  );
}

export default CategoryDrillInScreen;

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FFFFFF' },
  skeleton: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: GUTTER,
    paddingTop: vs(12),
    gap: vs(14),
  },
  skHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(12),
    marginBottom: vs(4),
  },
  skChips: {
    flexDirection: 'row',
    gap: hs(8),
    marginBottom: vs(6),
  },
});
