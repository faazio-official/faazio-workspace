import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StatusBar, StyleSheet, View } from 'react-native';
import { DefaultTheme, NavigationContainer } from '@react-navigation/native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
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
import { CALLING_ENABLED } from './lib/config';
import { installLocalizedAlert } from './lib/i18n';
import { probePlayServicesAvailability } from './services/playServices';
import { GoOnlineGateSheet } from './delivery/components/GoOnlineGateSheet';
import { useCockpitColors, useCockpitTheme } from './delivery/theme/themeStore';
import { gateway } from './services/api/GatewayClient';

// Release crash observability for the delivery partner app (see services/crashReporting.ts).
installGlobalErrorHandlers('delivery');
installLocalizedAlert();

const navigationFonts = {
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
  const hydrateTheme = useCockpitTheme((s) => s.hydrate);
  const cockpitDark = useCockpitTheme((s) => s.dark);
  const C = useCockpitColors();
  const navigationTheme = useMemo(
    () => ({
      ...DefaultTheme,
      dark: cockpitDark,
      colors: {
        ...DefaultTheme.colors,
        background: C.canvas,
        card: C.card,
        text: C.ink,
        border: C.hairline,
        primary: C.brand,
      },
      ...navigationFonts,
    }),
    [C, cockpitDark],
  );

  useEffect(() => {
    let active = true;
    void hydrateTheme()
      .catch(() => undefined)
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, [hydrateTheme]);

  useEffect(() => {
    let active = true;
    void Promise.all([hydrateAuth(), hydrateRiderLanguage()]).finally(() => {
      if (active) setReady(true);
    });
    return () => {
      active = false;
    };
  }, [hydrateAuth, hydrateRiderLanguage]);

  // The server preference is the source of truth across devices once the rider is signed in; a
  // failed read keeps the local AsyncStorage choice.
  useEffect(() => {
    if (!ready || !isAuthenticated) return undefined;
    let active = true;
    void gateway
      .getDeliveryPreferences()
      .then((prefs) => {
        if (active) void hydrateTheme(prefs.darkTheme);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [ready, isAuthenticated, hydrateTheme]);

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
    if (!CALLING_ENABLED) return;
    if (ready && isAuthenticated) void bootstrapCalling();
    else if (wasAuthenticated.current && !isAuthenticated) void shutdownCalling();
    wasAuthenticated.current = isAuthenticated;
  }, [ready, isAuthenticated]);

  if (!ready || !fontsLoaded) {
    return <SplashFallback />;
  }

  return (
    <GestureHandlerRootView style={[styles.container, { backgroundColor: C.canvas }]}>
      <SafeAreaProvider>
        <OverlayHost>
        <Layout>
          <StatusBar barStyle={cockpitDark ? 'light-content' : 'dark-content'} />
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
        <GoOnlineGateSheet />
        {/* Host-level children portal through this `OverlayHost` and read this `SafeAreaProvider`. */}
        {children}
        </OverlayHost>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
});
