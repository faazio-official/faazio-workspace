import React, { useEffect, useRef, useState } from 'react';
import { StatusBar, StyleSheet, View } from 'react-native';
import { DefaultTheme, NavigationContainer } from '@react-navigation/native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import OverlayHost from '@/components/shared/OverlayHost';
import { DeliveryPartnerNavigator } from './features/delivery-partner/DeliveryPartnerNavigator';
import { deliveryNavigationRef } from './features/delivery-partner/navigationRef';
import { flushPendingDeliveryOffer } from './services/deliveryLinks';
import { useDeliveryShiftLifecycle } from './features/delivery-partner/availability';
import {
  bootstrapCalling,
  flushPendingActiveCall,
  shutdownCalling,
} from './features/delivery-partner/calling/callController';
import { SplashFallback } from './components/SplashFallback';
import { useAuthStore } from './state/authStore';
import { useRiderLanguageStore } from './state/riderLanguageStore';
import { useAppFonts, resolveFontFamily } from './theme/fonts';
import { useBottomInset } from './utils/responsive';
import { installGlobalErrorHandlers } from './services/crashReporting';
import { installLocalizedAlert } from './lib/i18n';
import { probePlayServicesAvailability } from './services/playServices';
import { DELIVERY } from './theme/deliveryTokens';

// Release crash observability for the delivery partner app (see services/crashReporting.ts).
installGlobalErrorHandlers('delivery');
installLocalizedAlert();

const navigationTheme = {
  ...DefaultTheme,
  colors: { ...DefaultTheme.colors, background: DELIVERY.surface },
  fonts: {
    regular: { fontFamily: resolveFontFamily('400'), fontWeight: '400' as const },
    medium: { fontFamily: resolveFontFamily('500'), fontWeight: '500' as const },
    bold: { fontFamily: resolveFontFamily('600'), fontWeight: '600' as const },
    heavy: { fontFamily: resolveFontFamily('600'), fontWeight: '600' as const },
    heading: { fontFamily: resolveFontFamily('600'), fontWeight: '600' as const },
  },
};

function Layout({ children }: { children: React.ReactNode }) {
  const bottomInset = useBottomInset();
  return <View style={[styles.container, { paddingBottom: bottomInset }]}>{children}</View>;
}

interface Props {
  /**
   * App-level overlays that must live inside this root's `SafeAreaProvider` + `OverlayHost` (the
   * deliveryPreview rail). Always undefined for the production entry.
   */
  children?: React.ReactNode;
}

/**
 * Dedicated Delivery Partner root. Built as its own JS entry (`APP_VARIANT=delivery`) so the
 * customer navigator, stores and screens are never mounted in the partner experience.
 */
export default function DeliveryPartnerApp({ children }: Props) {
  const [fontsLoaded] = useAppFonts();
  // Online presence: one owner for the heartbeat + tracking, so dispatch can find this rider from
  // any page (the offer screen is not always mounted).
  useDeliveryShiftLifecycle();
  const [ready, setReady] = useState(false);
  const hydrateAuth = useAuthStore((s) => s.hydrate);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  // The rider's own language (`faazio:riderLanguage`), hydrated with auth so the cockpit's first
  // frame is already in the rider's language instead of flashing English. It is read from its own
  // AsyncStorage key, so a rider who also shops never shares the shopper's choice.
  const hydrateRiderLanguage = useRiderLanguageStore((s) => s.hydrate);

  useEffect(() => {
    let active = true;
    void Promise.all([hydrateAuth(), hydrateRiderLanguage()]).finally(() => {
      if (active) setReady(true);
    });
    return () => {
      active = false;
    };
  }, [hydrateAuth, hydrateRiderLanguage]);

  // Warm the Play Services verdict under the layer-2 splash, in parallel with auth hydration.
  // Auto-retrieval is optional; a missing Play Services falls back to manual OTP silently.
  useEffect(() => {
    void probePlayServicesAvailability();
  }, []);

  // Attach call listeners + adopt a notification action / open call as early as possible (a cold
  // start from an Answer tap or a call push would otherwise miss it). Prompt-free: no phone account
  // is registered, so the rider never sees the "Phone account required" dialog just for logging in.
  // Sign-out tears the native session + server row down so the next account never inherits this
  // rider's call.
  const wasAuthenticated = useRef(isAuthenticated);
  useEffect(() => {
    if (ready && isAuthenticated) void bootstrapCalling();
    else if (wasAuthenticated.current && !isAuthenticated) void shutdownCalling();
    wasAuthenticated.current = isAuthenticated;
  }, [ready, isAuthenticated]);

  if (!ready || !fontsLoaded) {
    return <SplashFallback />;
  }

  return (
    <SafeAreaProvider>
      <OverlayHost>
        <Layout>
          <StatusBar barStyle="dark-content" />
          <NavigationContainer
            ref={deliveryNavigationRef}
            theme={navigationTheme}
            onReady={() => {
              flushPendingDeliveryOffer();
              flushPendingActiveCall();
            }}
          >
            <DeliveryPartnerNavigator />
          </NavigationContainer>
        </Layout>
        {/* Host-level children portal through this `OverlayHost` and read this `SafeAreaProvider`. */}
        {children}
      </OverlayHost>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: DELIVERY.surface },
});
