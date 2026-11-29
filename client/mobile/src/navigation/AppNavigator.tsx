import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { SplashFallback } from '@/components/SplashFallback';
import { navigationRef } from './navigationRef';
import type { RootStackParamList } from './types';
import { OnboardingScreen } from '@/features/onboarding/OnboardingScreen';
import { LoginScreen } from '@/features/auth/LoginScreen';
import LanguageSelectionScreen from '@/features/onboarding/LanguageSelectionScreen';
import { LocationScreen } from '@/features/auth/LocationScreen';
import { MainTabs } from './MainTabs';
import { useAuthStore } from '@/state/authStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import { useAuthFunnelStore } from '@/state/authFunnelStore';
import { useLocationStore } from '@/state/locationStore';
import { resetLocalUserState } from '@/services/logout';

export type { RootStackParamList, MainTabParamList } from './types';

const Stack = createNativeStackNavigator<RootStackParamList>();

/** Upper bound on waiting for the persisted location before routing anyway. */
const LOCATION_GATE_TIMEOUT_MS = 3000;

// Non-initial routes are lazy-loaded so only the first-frame screens (Onboarding
// / Login → MainTabs/Home) are evaluated at startup. Each still suspends into the
// SplashFallback boundary below while its module evaluates on first navigation.
//
// First-run auth chain (Login → LanguageSelection → Location) is kept EAGER on
// purpose: <Suspense> wraps the whole Stack.Navigator, so the first lazy push in
// the flow would swap the entire native tree for SplashFallback mid-navigation
// (a stall/white-flash with no recovery) instead of sliding a screen in. Metro
// ships one bundle, so lazy only defers evaluation — no download is saved.
const lazyNamed = <T extends { [K in string]: unknown }>(
  loader: () => Promise<T>,
  name: keyof T & string,
) => lazy(() => loader().then((m) => ({ default: m[name] as React.ComponentType<any> })));

const SubAppScreen = lazyNamed(() => import('@/features/sub-app/SubAppScreen'), 'SubAppScreen');
const FoodStack = lazyNamed(() => import('./FoodStack'), 'FoodStack');
const ProductDetailScreen = lazyNamed(() => import('@/features/product/ProductDetailScreen'), 'ProductDetailScreen');
const SearchRouteScreen = lazyNamed(() => import('@/features/search/SearchRouteScreen'), 'SearchRouteScreen');
const CartScreen = lazyNamed(() => import('@/features/cart/CartScreen'), 'CartScreen');
const PaymentCallbackScreen = lazyNamed(() => import('@/features/cart/payment/PaymentCallbackScreen'), 'default');
const CategoryDrillInScreen = lazyNamed(() => import('@/features/catalog/CategoryDrillInScreen'), 'CategoryDrillInScreen');
const VendorDetailScreen = lazyNamed(() => import('@/features/catalog/VendorDetailScreen'), 'VendorDetailScreen');
const UserDetailsScreen = lazyNamed(() => import('@/features/profile/UserDetailsScreen'), 'UserDetailsScreen');
const LanguageScreen = lazyNamed(() => import('@/features/profile/LanguageScreen'), 'default');
const SavedAddressesScreen = lazyNamed(() => import('@/features/profile/SavedAddressesScreen'), 'SavedAddressesScreen');
const PinLocationScreen = lazyNamed(() => import('@/features/home/PinLocationScreen'), 'PinLocationScreen');
const DeleteAccountScreen = lazyNamed(() => import('@/features/profile/DeleteAccountScreen'), 'DeleteAccountScreen');
const RequestDataDeletionScreen = lazyNamed(() => import('@/features/profile/RequestDataDeletionScreen'), 'RequestDataDeletionScreen');
const MyOrdersScreen = lazyNamed(() => import('@/features/profile/MyOrdersScreen'), 'MyOrdersScreen');
const NotificationsScreen = lazyNamed(() => import('@/features/notifications/NotificationsScreen'), 'NotificationsScreen');
const OrderDetailsScreen = lazyNamed(() => import('@/features/profile/OrderDetailsScreen'), 'OrderDetailsScreen');
const ActiveCallScreen = lazyNamed(() => import('@/features/customer/screens/ActiveCallScreen'), 'ActiveCallScreen');
const RateVendorScreen = lazyNamed(() => import('@/features/profile/RateVendorScreen'), 'RateVendorScreen');
const RateProductScreen = lazyNamed(() => import('@/features/product/RateProductScreen'), 'RateProductScreen');
const OrderFeedbackScreen = lazyNamed(() => import('@/features/profile/OrderFeedbackScreen'), 'OrderFeedbackScreen');
const YouScreen = lazyNamed(() => import('@/features/profile/YouScreen'), 'YouScreen');
const BloodDonorScreen = lazyNamed(() => import('@/features/pharma/blood-donor/BloodDonorScreen'), 'BloodDonorScreen');
const BloodDonorDetailsScreen = lazyNamed(() => import('@/features/pharma/blood-donor/DonorDetailsScreen'), 'DonorDetailsScreen');
const BloodRequestDescriptionScreen = lazyNamed(() => import('@/features/pharma/blood-donor/BloodRequestDescriptionScreen'), 'BloodRequestDescriptionScreen');
const FaazioRewardsScreen = lazyNamed(() => import('@/features/rewards/FaazioRewardsScreen'), 'FaazioRewardsScreen');
const SellWithUsScreen = lazyNamed(() => import('@/features/seller-onboarding/SellerRegistrationScreen'), 'SellerRegistrationScreen');
const SellerRequestsScreen = lazyNamed(() => import('@/features/seller-onboarding/SellerRequestsScreen'), 'SellerRequestsScreen');
const SellerRequestDetailScreen = lazyNamed(() => import('@/features/seller-onboarding/SellerRequestDetailScreen'), 'SellerRequestDetailScreen');
const SellerPlatformFeeRequestScreen = lazyNamed(() => import('@/features/seller-onboarding/SellerPlatformFeeRequestScreen'), 'SellerPlatformFeeRequestScreen');
const FeeChangeRequestsScreen = lazyNamed(() => import('@/features/seller-onboarding/FeeChangeRequestsScreen'), 'FeeChangeRequestsScreen');
const FavouritesScreen = lazyNamed(() => import('@/features/favourites/FavouritesScreen'), 'FavouritesScreen');
const DealsLandingScreen = lazyNamed(() => import('@/features/ecommerce/DealsLandingScreen'), 'DealsLandingScreen');
const PrescriptionFlowScreen = lazyNamed(() => import('@/features/pharma/prescription/PrescriptionFlowScreen'), 'PrescriptionFlowScreen');
const MedicalShopDetailsScreen = lazyNamed(() => import('@/features/pharma/MedicalShopDetailsScreen'), 'MedicalShopDetailsScreen');

export function AppNavigator() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const hydrated = useAuthStore((s) => s.hydrated);
  const hasSeenOnboarding = useOnboardingStore((s) => s.hasSeenOnboarding);
  const locationHydrated = useLocationStore((s) => s.hydrated);
  const locationStatus = useLocationStore((s) => s.status);
  const hydrateLocation = useLocationStore((s) => s.hydrate);
  const wasAuthenticated = useRef(isAuthenticated);
  const [gateExpired, setGateExpired] = useState(false);
  const funnelStage = useAuthFunnelStore((s) => s.stage);
  const funnelHydrated = useAuthFunnelStore((s) => s.hydrated);
  const hydrateFunnel = useAuthFunnelStore((s) => s.hydrate);
  const setFunnelStage = useAuthFunnelStore((s) => s.setStage);

  // The signed-out start route resumes the persisted funnel stage, so that read has to settle
  // before mount too; the same hard timeout covers a hung storage module.
  useEffect(() => {
    if (funnelHydrated) return;
    void hydrateFunnel();
  }, [funnelHydrated, hydrateFunnel]);

  // The authenticated start route depends on the persisted location, so the
  // navigator must not mount before that read settles (otherwise a user with no
  // location lands on a Home tab with nothing to show). A hard timeout keeps a
  // slow/hung storage module from blocking startup.
  useEffect(() => {
    if (locationHydrated) return;
    void hydrateLocation();
    const timer = setTimeout(() => setGateExpired(true), LOCATION_GATE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [locationHydrated, hydrateLocation]);

  // A dead/revoked session is cleared by GatewayClient.recoverSession, which also resets
  // authStore. Follow that transition here so the customer app drops back to guest browsing
  // (MainTabs) instead of forcing a login wall. Local per-user caches are cleared so the next
  // person on the device cannot see the previous account's data; the server cart/favourites are
  // untouched and re-hydrate on the next login.
  useEffect(() => {
    if (!hydrated) return;
    if (wasAuthenticated.current && !isAuthenticated) {
      setFunnelStage('home');
      void resetLocalUserState().catch(() => {});
      if (navigationRef.isReady()) {
        navigationRef.reset({ index: 0, routes: [{ name: 'MainTabs' }] });
      }
      wasAuthenticated.current = false;
    } else {
      wasAuthenticated.current = isAuthenticated;
    }
  }, [hydrated, isAuthenticated, setFunnelStage]);

  // Only an authenticated cold start is gated on location; signed-out users resume wherever the
  // mandatory funnel left them (phone auth or location), and legacy guests still start on MainTabs.
  const locationGateResolved = !isAuthenticated
    ? (locationHydrated || gateExpired) && (funnelHydrated || gateExpired)
    : locationHydrated || gateExpired;

  // Signed-out cold start resumes the persisted funnel stage: carousel (first run) → phone auth
  // (after skipping the welcome) → location (after skipping phone auth) → app. A name typed but
  // not submitted leaves no session, so reopening returns to the phone-auth screen, and a guest
  // who confirmed a location has stage 'home' and lands on the catalogue.
  const initialRouteName = !isAuthenticated
    ? !hasSeenOnboarding
      ? 'Onboarding'
      : !funnelHydrated
        ? 'MainTabs'
        : funnelStage === 'auth'
          ? 'Login'
          : funnelStage === 'location'
            ? 'Location'
            : 'MainTabs'
    : locationStatus === 'idle'
      ? 'Location'
      : 'MainTabs';

  return (
    <ErrorBoundary
      scope="App"
      onReset={() => {
        if (navigationRef.isReady()) {
          navigationRef.reset({ index: 0, routes: [{ name: 'MainTabs' }] });
        }
      }}
    >
      {!locationGateResolved ? (
        <SplashFallback />
      ) : (
        <Suspense fallback={<SplashFallback />}>
          <Stack.Navigator
            screenOptions={{ headerShown: false }}
            initialRouteName={initialRouteName}
          >
            <Stack.Screen name="Onboarding" component={OnboardingScreen} />
            <Stack.Screen name="Login" component={LoginScreen} />
            <Stack.Screen name="LanguageSelection" component={LanguageSelectionScreen} />
            <Stack.Screen name="Location" component={LocationScreen} />
            <Stack.Screen name="MainTabs" component={MainTabs} />
            <Stack.Screen
              name="SubApp"
              component={SubAppScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="CategoryDrillIn"
              component={CategoryDrillInScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="VendorDetails"
              component={VendorDetailScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="FoodApp"
              component={FoodStack}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="ProductDetail"
              component={ProductDetailScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="Search"
              component={SearchRouteScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="Cart"
              component={CartScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="You"
              component={YouScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="PaymentCallback"
              component={PaymentCallbackScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="UserDetails"
              component={UserDetailsScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="Language"
              component={LanguageScreen}
              options={{ animation: 'slide_from_right', animationDuration: 220 }}
            />
            <Stack.Screen
              name="SavedAddresses"
              component={SavedAddressesScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="PinLocation"
              component={PinLocationScreen}
              options={{ animation: 'slide_from_right', animationDuration: 220 }}
            />
            <Stack.Screen
              name="DeleteAccount"
              component={DeleteAccountScreen}
              options={{ animation: 'slide_from_right', animationDuration: 220 }}
            />
            <Stack.Screen
              name="RequestDataDeletion"
              component={RequestDataDeletionScreen}
              options={{ animation: 'slide_from_right', animationDuration: 220 }}
            />
            <Stack.Screen
              name="MyOrders"
              component={MyOrdersScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="Notifications"
              component={NotificationsScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="OrderDetails"
              component={OrderDetailsScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="ActiveCall"
              component={ActiveCallScreen}
              options={{ animation: 'fade', gestureEnabled: false, presentation: 'fullScreenModal' }}
            />
            <Stack.Screen
              name="RateVendor"
              component={RateVendorScreen}
              options={{ animation: 'slide_from_bottom', animationDuration: 220 }}
            />
            <Stack.Screen
              name="RateProduct"
              component={RateProductScreen}
              options={{ animation: 'slide_from_bottom', animationDuration: 220 }}
            />
            <Stack.Screen
              name="OrderFeedback"
              component={OrderFeedbackScreen}
              options={{ animation: 'slide_from_bottom', animationDuration: 220 }}
            />
            <Stack.Screen
              name="BloodDonor"
              component={BloodDonorScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="BloodDonorDetails"
              component={BloodDonorDetailsScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="BloodRequestDescription"
              component={BloodRequestDescriptionScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="FaazioRewards"
              component={FaazioRewardsScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="SellWithUs"
              component={SellWithUsScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="SellerPlatformFeeRequest"
              component={SellerPlatformFeeRequestScreen}
              options={{ animation: 'slide_from_right', animationDuration: 220 }}
            />
            <Stack.Screen
              name="FeeChangeRequests"
              component={FeeChangeRequestsScreen}
              options={{ animation: 'slide_from_right', animationDuration: 220 }}
            />
            <Stack.Screen
              name="SellerRequests"
              component={SellerRequestsScreen}
              options={{ animation: 'slide_from_right', animationDuration: 220 }}
            />
            <Stack.Screen
              name="SellerRequestDetail"
              component={SellerRequestDetailScreen}
              options={{ animation: 'slide_from_right', animationDuration: 220 }}
            />
            <Stack.Screen
              name="Favourites"
              component={FavouritesScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="DealsLanding"
              component={DealsLandingScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="PrescriptionFlow"
              component={PrescriptionFlowScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
            <Stack.Screen
              name="MedicalShopDetails"
              component={MedicalShopDetailsScreen}
              options={{ animation: 'fade', animationDuration: 180 }}
            />
          </Stack.Navigator>
        </Suspense>
      )}
    </ErrorBoundary>
  );
}
