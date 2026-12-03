import React, { useCallback } from 'react';
import { StyleSheet, View, TouchableOpacity } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import SubAppWrapper from '@/components/SubAppWrapper';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { useCartStore } from '@/state/cartStore';
import type { RootStackParamList } from '@/navigation/types';
import { parentRamp, neutral } from '@/theme/brandTokens';
import { useAfterInteractions } from '@/hooks/useAfterInteractions';
import { useRoutePrefetchReady } from '@/hooks/useRoutePrefetchReady';
import { RouteTransitionGate } from '@/components/shared/WhitePageLoader';
import MartHomeSkeleton from '@/features/ecommerce/components/skeletons/MartHomeSkeleton';
import PharmaHomeSkeleton from '@/features/pharma/components/skeletons/PharmaHomeSkeleton';
import { ROUTE_PREFETCH_KEYS } from '@/services/routePrefetch';
import AppText from '@/components/AppText';
import { FaazioLogo } from '@/components/FaazioLogo';
import { useVerticalGate } from '@/hooks/useVerticalGate';
import { VerticalUnavailablePage } from '@/components/shared/VerticalUnavailablePage';
import type { VerticalKey } from '@data/districts';

type Props = NativeStackScreenProps<RootStackParamList, 'SubApp'>;

export function SubAppScreen({ navigation, route }: Props) {
  const subAppId = route.params?.subAppId;
  const initialVendorStoreId = route.params?.initialVendorStoreId;
  // Actions only — subscribing to `s.cart` here used to re-render the whole sub-app feed on every
  // add. Action refs are stable in zustand, so this screen no longer re-renders on cart writes.
  const addToCart = useCartStore((s) => s.addToCart);
  const storeUpdateQuantity = useCartStore((s) => s.updateQuantity);

  const updateCartQuantity = useCallback(
    (id: string, delta: number) => storeUpdateQuantity(id, delta),
    [storeUpdateQuantity]
  );

  const goBack = useCallback(() => navigation.goBack(), [navigation]);
  const settled = useAfterInteractions();
  // The sector tap warmed this feed at t = 0ms; the loader lifts the moment that read settles.
  const feedReady = useRoutePrefetchReady(
    subAppId === 'FA_MART'
      ? ROUTE_PREFETCH_KEYS.martFeed
      : subAppId === 'PHARMA'
        ? ROUTE_PREFETCH_KEYS.pharmaFeed
        : undefined,
  );

  const vertical: VerticalKey = subAppId === 'PHARMA' ? 'pharma' : 'mart';
  // District switch (0178): a sub-app whose vertical is off for the customer's district shows the
  // notice instead of its feed, and the mount is counted for the super admin.
  const verticalGate = useVerticalGate(vertical);

  // A launcher passing an unknown/absent id must not blank the whole app.
  if (!subAppId) {
    return (
      <View style={styles.fallback}>
        <View accessible accessibilityRole="image" accessibilityLabel="Faazio">
          <FaazioLogo size={32} variant="welcome" />
        </View>
        <AppText style={styles.fallbackTitle}>Sub-app unavailable</AppText>
        <AppText style={styles.fallbackSub}>This section couldn&apos;t be opened.</AppText>
        <TouchableOpacity
          style={styles.fallbackBtn}
          onPress={goBack}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <AppText style={styles.fallbackBtnText}>Go back</AppText>
        </TouchableOpacity>
      </View>
    );
  }

  if (verticalGate.blocked) {
    return <VerticalUnavailablePage vertical={vertical} onBack={goBack} />;
  }

  return (
    <View style={styles.container}>
      <RouteTransitionGate
        isReady={settled && feedReady}
        variant={subAppId === 'PHARMA' ? 'pharma' : 'mart'}
        skeleton={
          subAppId === 'PHARMA' ? <PharmaHomeSkeleton /> : <MartHomeSkeleton />
        }
      >
        {settled ? (
          <ErrorBoundary
            scope="SubApp"
            onReset={() => navigation.reset({ index: 0, routes: [{ name: 'MainTabs' }] })}
          >
            <SubAppWrapper
              subAppId={subAppId}
              initialVendorStoreId={initialVendorStoreId}
              onExit={goBack}
              addToCart={addToCart}
              updateCartQuantity={updateCartQuantity}
              onProductClick={(product) => navigation.navigate('ProductDetail', { product })}
              onSearchPress={(query) => navigation.navigate('Search', { subApp: subAppId, initialQuery: query })}
              onCartPress={() =>
                navigation.navigate('Cart', subAppId === 'FA_MART' ? { app: 'MART' } : { app: 'PHARMA' })
              }
            />
          </ErrorBoundary>
        ) : null}
      </RouteTransitionGate>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: neutral.card },
  fallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor: '#ffffff',
  },
  fallbackTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: '#1e293b',
    marginBottom: 8,
  },
  fallbackSub: {
    fontSize: 13,
    color: '#64748b',
    textAlign: 'center',
    marginBottom: 20,
  },
  fallbackBtn: {
    height: 44,
    borderRadius: 12,
    backgroundColor: parentRamp.base,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  fallbackBtnText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '600',
  },
});
