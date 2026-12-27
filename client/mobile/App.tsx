import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StatusBar, View, StyleSheet, AppState } from 'react-native';
import { NavigationContainer, type Theme } from '@react-navigation/native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppNavigator } from './src/navigation/AppNavigator';
import { navigationRef } from './src/navigation/navigationRef';
import {
  handleNavigationStateChange,
  replayPendingNavigation,
} from './src/navigation/offlineNavigationGuard';
import { SplashFallback } from './src/components/SplashFallback';
import { OfflinePage } from './src/components/shared/OfflinePage';
import { OfflineToast } from './src/components/shared/OfflineToast';
import OverlayHost from './src/components/shared/OverlayHost';
import { ServiceAreaBlockedPage } from './src/components/shared/ServiceAreaBlockedPage';
import { useConnectivityStore } from './src/state/connectivityStore';
import { useAuthStore } from './src/state/authStore';
import { useLocationStore } from './src/state/locationStore';
import { useAddressesStore } from './src/state/addressesStore';
import { useRemoteConfigStore } from './src/state/remoteConfigStore';
import {
  useServiceabilityStore,
  isServiceabilityPending,
  originKeyFor,
} from './src/state/serviceabilityStore';
import { refreshLiveLocation, useLiveLocation } from './src/hooks/useLiveLocation';
import { useCustomerLocationSync } from './src/hooks/useCustomerLocationSync';
import { useServiceability } from './src/hooks/useServiceability';
import { useLiveOriginRefresh } from './src/hooks/useLiveOriginRefresh';
import { useLanguageStore } from './src/state/languageStore';
import { useOnboardingStore } from './src/state/onboardingStore';
import { useAuthFunnelStore } from './src/state/authFunnelStore';
import { hydrateUserStores } from './src/services/sessionStores';
import { startCustomerPush } from './src/services/customerPush';
import { startStoreHoursTick, stopStoreHoursTick } from './src/state/storeHoursStore';
import { useNotificationPermissionStore } from './src/state/notificationPermissionStore';
import NotificationPermissionSheet from './src/components/shared/NotificationPermissionSheet';
import QuickAddOverlay from './src/features/quickadd/QuickAddOverlay';
import {
  bootstrapCalling,
  flushPendingActiveCall,
  shutdownCalling,
} from './src/features/customer/calling/callController';
import { useAppFonts, createNavigationFonts } from './src/theme/fonts';
import { useThemeMode } from './src/hooks/useThemeMode';
import { createNavigationTheme } from './src/theme/theme';
import { installGlobalErrorHandlers } from './src/services/crashReporting';
import { CALLING_ENABLED } from './src/lib/config';
import { installLocalizedAlert } from './src/lib/i18n';
import { probePlayServicesAvailability } from './src/services/playServices';
import { warmSplashReads } from './src/services/startupWarmup';
import { flushPendingPaymentCallback, startPaymentCallbackLinks } from './src/services/paymentLinks';
import { reconcilePendingUpiOrder } from './src/services/paymentReconciliation';
import { enableFreeze } from 'react-native-screens';

// Off-screen screens must not keep rendering or running effects: this is the global switch that
// makes `freezeOnBlur` (set on the stacks and tabs) actually stop JS work for a blurred screen.
enableFreeze(true);

// Branded splash stays visible for at least this long on cold start. The native
// launch theme (Android splash theme / iOS LaunchScreen) hands off to this JS
// splash, which is the single owner of the branded cold-start experience.
const SPLASH_MIN_DISPLAY_MS = 3000;

// Extra bound on holding the splash for the first coverage decision. The silent fix it waits on has
// its own 10 s native timeout, so this sits above that: the splash covers the real fix, and only a
// hung storage/native call can reach this ceiling. Showing the gate late is far better than flashing
// a catalogue that cannot deliver here.
const COVERAGE_HOLD_TIMEOUT_MS = 12000;

// Routes unhandled JS/render errors to the gateway /errors sink (release observability). Runs at
// module scope so it is installed before any screen mounts.
installGlobalErrorHandlers('app');
installLocalizedAlert();

/** Resolves `promise` unless it doesn't settle within `ms` (rejects instead). */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${ms}ms`)),
      ms,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * The app is fully edge-to-edge (transparent Android nav bar): the root no longer reserves a
 * bottom strip, so every screen's own background reaches the very bottom edge instead of a fixed
 * white safe-area band showing under pages whose canvas is not pure white. Each bottom-docked
 * surface (floating navs, pay/cart bars, modals) adds the real `insets.bottom` to its own offset,
 * so nothing slips under the gesture pill / 3-button bar while no white strip is painted.
 */
function AppLayout({
  children,
  backgroundColor,
}: {
  children: React.ReactNode;
  backgroundColor: string;
}) {
  return (
    <View style={[styles.container, { backgroundColor }]}>
      {children}
    </View>
  );
}

export default function App() {
  const [fontsLoaded] = useAppFonts();
  const [ready, setReady] = useState(false);
  const [minSplashDone, setMinSplashDone] = useState(false);
  const mountedAt = useRef(Date.now());
  const hydrateAuth = useAuthStore((s) => s.hydrate);
  const hydrateLanguage = useLanguageStore((s) => s.hydrate);
  const hydrateOnboarding = useOnboardingStore((s) => s.hydrate);
  const hydrateFunnel = useAuthFunnelStore((s) => s.hydrate);
  const funnelHydrated = useAuthFunnelStore((s) => s.hydrated);
  const hydrateLocation = useLocationStore((s) => s.hydrate);
  const locationHydrated = useLocationStore((s) => s.hydrated);
  const { palette, barStyle } = useThemeMode();
  const language = useLanguageStore((s) => s.language);
  const navigationTheme = useMemo(
    () => createNavigationTheme(createNavigationFonts(language === 'ta') as Theme['fonts']),
    [language],
  );
  const fetchRemoteConfig = useRemoteConfigStore((s) => s.fetchConfig);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const locationStatus = useLocationStore((s) => s.status);
  const activeLocation = useLocationStore((s) => s.activeLocation);
  const fixAttemptedAt = useLocationStore((s) => s.fixAttemptedAt);
  const serviceabilityStatus = useServiceabilityStore((s) => s.status);
  const serviceabilityChecking = useServiceabilityStore((s) => s.checking);
  const serviceabilityLocationKey = useServiceabilityStore((s) => s.locationKey);
  const serviceabilityReason = useServiceabilityStore((s) => s.reason);
  const isOnline = useConnectivityStore((s) => s.isOnline);
  const hasConnected = useConnectivityStore((s) => s.hasConnected);
  const navigationBlocked = useConnectivityStore((s) => s.navigationBlocked);
  const startMonitoring = useConnectivityStore((s) => s.startMonitoring);
  // Hydrate the last fix and poll only while foregrounded (never prompts on launch).
  useLiveLocation();
  // Cache the saved addresses so proximity auto-select can match a fix against them without a
  // network round-trip on every poll. Server-only: an offline read keeps the last known list.
  useEffect(() => {
    if (!isAuthenticated) return;
    void useAddressesStore.getState().refresh();
  }, [isAuthenticated]);
  // Match the live origin against the superadmin-enabled district coverage. Runs under the splash
  // on a cold start, so the hard gate is already decided by the time the navigator is visible.
  useServiceability();
  // A usable fix (or a move past the threshold) re-reads every item surface, so the 25 km radius
  // applies right away instead of waiting for the next mount or a pull-to-refresh.
  useLiveOriginRefresh();
  // Report the covered origin's state/district/pincode so the admin directory gets a real location
  // and the stable customer id. Quiet until the origin is serviceable with a pincode.
  useCustomerLocationSync();

  // The layer-2 splash is the first JS surface, so the Android Play Services probe starts here in
  // parallel with session hydration and is never awaited: it only warms the verdict the OTP flow
  // reads later. A missing Play Services (HMS Huawei, de-bloated ROM) fails silently to manual OTP.
  useEffect(() => {
    void probePlayServicesAvailability();
  }, []);

  // Fire the first-frame Home reads while the splash is still up (feed, category rail, hero layout
  // + poster), so Home mounts on real rows instead of a skeleton. Never awaited: a failed warm only
  // costs the head start, and the reading hooks re-read on their own. JS is not running during
  // native splash layer 1, so layer 2 is the earliest a request can leave the device.
  useEffect(() => {
    warmSplashReads();
  }, []);

  // Probe `/health` on mount, then poll while foregrounded so a connectivity drop is noticed
  // without a NetInfo dependency (see connectivityStore).
  useEffect(() => {
    startMonitoring();
    return () => useConnectivityStore.getState().stopMonitoring();
  }, [startMonitoring]);

  // One shared 60s tick recomputes every card's open/closed flag, so the cards themselves never
  // parse store hours. Paused while backgrounded: nothing reads the flag off-screen.
  useEffect(() => {
    startStoreHoursTick();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') startStoreHoursTick();
      else stopStoreHoursTick();
    });
    return () => {
      sub.remove();
      stopStoreHoursTick();
    };
  }, []);

  // When connectivity returns with a navigation blocked, replay the destination the user intended —
  // its screens mount fresh and run their normal HTTP reads.
  useEffect(() => {
    if (isOnline === true && navigationBlocked) {
      replayPendingNavigation();
    }
  }, [isOnline, navigationBlocked]);

  // UPI return leg: listen for `faazio://payment/callback` (warm + cold start). The callback page
  // re-verifies against the server, so a spoofed URL can never mark an order paid.
  useEffect(() => startPaymentCallbackLinks(), []);

  // Flush a callback queued while the navigator/session was not ready (e.g. cold start → login).
  useEffect(() => {
    if (isAuthenticated) flushPendingPaymentCallback();
  }, [isAuthenticated]);

  // Cold-start reconciliation: if the app was killed mid-UPI payment, the Razorpay webhook still
  // settles the order server-side. On login and on every foreground, re-check the persisted order
  // and route to the authoritative result (once per foreground).
  useEffect(() => {
    if (!isAuthenticated) return;
    let active = true;
    const check = async () => {
      const outcome = await reconcilePendingUpiOrder();
      if (!active || outcome.kind === 'none') return;
      if (!navigationRef.isReady()) return;
      if (navigationRef.getCurrentRoute()?.name === 'PaymentCallback') return;
      navigationRef.navigate('PaymentCallback', { orderId: outcome.orderId });
    };
    void check();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void check();
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, [isAuthenticated]);

  useEffect(() => {
    let active = true;
    // Best-effort central remote config (superadmin-managed app settings). Fetched in parallel with
    // the session/language hydrations but never awaited, so startup is never blocked: the branded
    // splash's minimum 3 s window covers the fetch, and a failure keeps the bake-time defaults. The
    // 4 s timeout mirrors the hydration bound so a black-holed connection can't strand the fetch.
    void withTimeout(fetchRemoteConfig(), 4000, 'remoteConfig').catch(() => {});
    (async () => {
      try {
        await Promise.all([
          withTimeout(hydrateAuth(), 4000, 'hydrateAuth'),
          withTimeout(hydrateLanguage(), 4000, 'hydrateLanguage'),
          withTimeout(hydrateOnboarding(), 4000, 'hydrateOnboarding'),
          // Hydrated here, under the branded splash, so the navigator never mounts before its
          // start route (funnel stage / saved location) is known — that used to make AppNavigator
          // paint a second "Fa" splash right before the welcome screen.
          withTimeout(hydrateFunnel(), 4000, 'hydrateFunnel'),
          withTimeout(hydrateLocation(), 4000, 'hydrateLocation'),
        ]);
      } catch (error) {
        // A hanging/failing storage module must not block startup or become a
        // silent unhandled rejection — proceed with default (unauthenticated).
        if (__DEV__) {
          console.warn('[Faazio:hydrate]', error);
        }
      } finally {
        if (active) setReady(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [hydrateAuth, hydrateLanguage, hydrateOnboarding, fetchRemoteConfig]);

  useEffect(() => {
    if (fontsLoaded && ready) {
      const remaining = SPLASH_MIN_DISPLAY_MS - (Date.now() - mountedAt.current);
      if (remaining <= 0) {
        setMinSplashDone(true);
        return;
      }
      // Keep the branded splash up for the minimum display window.
      const timer = setTimeout(() => setMinSplashDone(true), remaining);
      return () => clearTimeout(timer);
    }
  }, [fontsLoaded, ready]);

  // A customer who turns notifications on in OS Settings comes back to the app: re-read the status
  // so the token registers and the blocked sheet closes without another login.
  useEffect(() => {
    if (!isAuthenticated) return;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void useNotificationPermissionStore.getState().resync();
    });
    return () => sub.remove();
  }, [isAuthenticated]);

  // Session-scoped server state: pull the user's cart/favourites/orders/rewards after login or a
  // restored session, and register this device for push. Both are best-effort and independent.
  useEffect(() => {
    if (!isAuthenticated) return;
    void hydrateUserStores().catch(() => {});
    let active = true;
    let stopPush: (() => void) | undefined;
    void startCustomerPush()
      .then((cleanup) => {
        if (active) stopPush = cleanup;
        else cleanup();
      })
      .catch(() => undefined);
    // Notification permission is asked from the Home screen (every app open, skipped when already
    // granted) rather than here, so signing in never pops the sheet over the language/location step.
    return () => {
      active = false;
      stopPush?.();
    };
  }, [isAuthenticated]);

  // Attach the shared call controller after login and tear it down on sign-out, so a signed-out
  // device cannot ring for the previous account's calls. `bootstrapCalling` is prompt-free: it
  // registers no phone account, so no system dialog appears after OTP login. The native ring surface
  // itself is set up lazily on the first call/incoming push.
  const wasAuthenticated = useRef(isAuthenticated);
  const [serviceabilityGateExpired, setServiceabilityGateExpired] = useState(false);
  const [navigatorEverMounted, setNavigatorEverMounted] = useState(false);
  // Bounded fallback for the funnel/location hydration gate below: a hung storage module must not
  // strand the splash forever.
  const [hydrateGateExpired, setHydrateGateExpired] = useState(false);
  const hydrateGateResolved = locationHydrated && funnelHydrated;

  // A cold start must not flash the home page before the session's own position is known. The
  // coverage gate therefore waits for two things to settle: the first silent fix attempt of this
  // session (`fixAttemptedAt`, so a persisted origin can never decide coverage for a user who has
  // since moved) and a coverage result that belongs to the *current* origin. Both are bounded, so a
  // dead fix or a dead fetch cannot strand the branded splash.
  const currentOriginKey = originKeyFor({ status: locationStatus, activeLocation });
  const serviceabilityPendingNow =
    isAuthenticated &&
    isServiceabilityPending(
      {
        status: serviceabilityStatus,
        checking: serviceabilityChecking,
        locationKey: serviceabilityLocationKey,
      },
      currentOriginKey,
    );
  const firstFixSettled = !isAuthenticated || fixAttemptedAt !== null;
  // A coverage read that failed because the device was offline is not a verdict. Once connectivity
  // returns, hold the branded splash (only until the first navigator mount) until the forced
  // re-check `useServiceability` fires on reconnect settles, so an out-of-area device that booted
  // offline can never reach the catalogue in between.
  const coverageNeedsRecheck =
    isAuthenticated &&
    isOnline === true &&
    serviceabilityStatus === 'failed' &&
    serviceabilityReason === 'network';
  const holdForServiceability =
    !navigatorEverMounted &&
    (!firstFixSettled || serviceabilityPendingNow || coverageNeedsRecheck) &&
    !serviceabilityGateExpired;

  const coldStartOffline = isOnline === false && !hasConnected;
  const coverageBlocked =
    isAuthenticated &&
    locationStatus === 'ready' &&
    serviceabilityStatus === 'unserviceable';
  // The navigator is the fall-through surface, so this mirrors the render order below.
  // Android and iOS can grant "allow once", which is revoked when the app leaves the foreground.
  // This runs while the branded splash is still up and only *silently* refreshes an already-granted
  // fix — it never spends the OS permission dialog. The first prompt belongs to the location
  // primer (LocationScreen's "Allow location access"), so signing in never pops the OS dialog on the
  // language screen before the user reaches that page.
  const permissionAsk = useRef<'idle' | 'asking' | 'settled'>('idle');
  const [permissionSettled, setPermissionSettled] = useState(false);
  useEffect(() => {
    if (!ready || !isAuthenticated) return;
    if (locationStatus === 'ready' || permissionAsk.current !== 'idle') {
      setPermissionSettled(true);
      return;
    }
    permissionAsk.current = 'asking';
    void refreshLiveLocation(false)
      .catch(() => undefined)
      .finally(() => {
        permissionAsk.current = 'settled';
        setPermissionSettled(true);
      });
  }, [ready, isAuthenticated, locationStatus]);

  const navigatorVisible =
    ready &&
    minSplashDone &&
    permissionSettled &&
    (hydrateGateResolved || hydrateGateExpired) &&
    !coldStartOffline &&
    !holdForServiceability &&
    !coverageBlocked;

  useEffect(() => {
    if (hydrateGateResolved || hydrateGateExpired) return;
    const timer = setTimeout(() => setHydrateGateExpired(true), 3000);
    return () => clearTimeout(timer);
  }, [hydrateGateResolved, hydrateGateExpired]);

  useEffect(() => {
    if (!holdForServiceability) return;
    const timer = setTimeout(
      () => setServiceabilityGateExpired(true),
      COVERAGE_HOLD_TIMEOUT_MS,
    );
    return () => clearTimeout(timer);
  }, [holdForServiceability]);

  // Only mark the navigator as ever-mounted when it is actually rendered. A cold start stuck on the
  // offline page must keep this false, so the reconnect coverage re-check still holds the splash
  // instead of flashing the catalogue before the verdict arrives.
  useEffect(() => {
    if (navigatorVisible) setNavigatorEverMounted(true);
  }, [navigatorVisible]);
  useEffect(() => {
    if (!CALLING_ENABLED) return;
    if (isAuthenticated) void bootstrapCalling();
    else if (wasAuthenticated.current) void shutdownCalling();
    wasAuthenticated.current = isAuthenticated;
  }, [isAuthenticated]);

  if (!ready) {
    return (
      <>
        <StatusBar barStyle="light-content" />
        <SplashFallback />
      </>
    );
  }

  if (!minSplashDone) {
    return (
      <>
        <StatusBar barStyle="light-content" />
        <SplashFallback />
      </>
    );
  }

  // Cold start while already offline: the branded layer-2 splash must finish its minimum display
  // before the offline page may replace it — a fast-failing `/health` probe used to cut the splash
  // short. `hasConnected` false means we have never been online this session, so this is a cold
  // start; a mid-session drop keeps the mounted navigator and only surfaces the toast/blocker.
  if (coldStartOffline) {
    return (
      <SafeAreaProvider>
        <StatusBar barStyle={barStyle} />
        <OfflinePage />
      </SafeAreaProvider>
    );
  }

  if (holdForServiceability) {
    return (
      <>
        <StatusBar barStyle="light-content" />
        <SplashFallback />
      </>
    );
  }

  // Hard coverage gate: the superadmin district master is the authority. No shopping navigator is
  // mounted outside coverage, so a Chennai catalogue can never appear behind a Trichy address.
  // A settled `unserviceable` deliberately keeps the gate closed even while a re-check for a moved
  // origin is in flight (`holdForServiceability` shows the splash instead), so the fail-safe
  // direction is always "no catalogue" rather than a brief leak of an out-of-area feed.
  if (coverageBlocked) {
    return (
      <SafeAreaProvider>
        <StatusBar barStyle={barStyle} />
        <ServiceAreaBlockedPage />
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <OverlayHost>
        <AppLayout backgroundColor={palette.background}>
          <StatusBar barStyle={barStyle} />
          <NavigationContainer
            ref={navigationRef}
            theme={navigationTheme}
            onReady={() => {
              flushPendingPaymentCallback();
              flushPendingActiveCall();
            }}
            onStateChange={handleNavigationStateChange}
          >
            <AppNavigator />
          </NavigationContainer>
          {isOnline === false ? <OfflineToast /> : null}
          {navigationBlocked && isOnline === false ? (
            <View style={[styles.blocker, { backgroundColor: palette.background }]}>
              <OfflinePage />
            </View>
          ) : null}
        </AppLayout>
        <NotificationPermissionSheet />
        <QuickAddOverlay />
      </OverlayHost>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  blocker: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
});
