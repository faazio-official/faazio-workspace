import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AppText from '@/components/AppText';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Linking,
  PermissionsAndroid,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { WebView as NativeWebView } from 'react-native-webview';
import type { WebViewNavigation, WebViewProps } from 'react-native-webview';
import { WEB_PORTAL_URL } from '@/lib/config';
import { FaazioLogo } from '@/components/FaazioLogo';
import { OfflinePage } from '@/components/shared/OfflinePage';
import { getSellerPushToken, loadSellerPushTokenIfGranted, readSellerNotificationStatus, requestOrOpenSellerNotificationSettings, startSellerOrderAlarm, startSellerPush, stopSellerOrderAlarm } from '@/services/sellerPush';
import { sellerAlertNative } from '@/services/sellerAlarmNative';
import { buildDeviceMeta, deviceContextScript, loadDeviceId, type DeviceMeta } from '@/features/seller-partner/deviceMeta';
import { SELLER_LAST_VENDOR_KEY } from '@/features/seller-onboarding/sellerDraft';
import { ms, vs } from '@/utils/responsive';
import { parentRamp } from '@/theme/brandTokens';

type WebViewHandle = {
  injectJavaScript: (script: string) => void;
  goBack: () => void;
  clearCache: (includeDiskFiles: boolean) => void;
};

// react-native-webview's class default generic (`P = undefined`) collapses its props to `never`
// under the repo's TS config; this wrapper keeps the real props/ref surface.
const WebView = NativeWebView as unknown as React.ComponentType<
  WebViewProps & React.RefAttributes<WebViewHandle>
>;

const portalBase = WEB_PORTAL_URL.replace(/\/+$/, '');

/** Permission kinds the portal may request through the bridge (`window.__faazioRequestPermission`). */
type PermissionKind = 'camera' | 'location' | 'notifications' | 'storage' | 'media';

interface PermissionResult {
  requestId: string;
  kind: PermissionKind;
  granted: boolean;
  status: 'granted' | 'denied' | 'blocked' | 'handled-by-webview';
}

type AndroidPermission =
  (typeof PermissionsAndroid.PERMISSIONS)[keyof typeof PermissionsAndroid.PERMISSIONS];

const CAMERA_PERMISSION = PermissionsAndroid.PERMISSIONS.CAMERA;

/**
 * react-native-webview only offers "Camera" in its file chooser while CAMERA is granted, so a
 * photo pick asks for it together with storage. API 33+ picks through SAF/PhotoPicker and needs
 * no storage grant at all; older releases still need READ_EXTERNAL_STORAGE for the gallery.
 */
function mediaPermissions(): AndroidPermission[] {
  return Number(Platform.Version) >= 33
    ? [CAMERA_PERMISSION]
    : [CAMERA_PERMISSION, PermissionsAndroid.PERMISSIONS.READ_EXTERNAL_STORAGE];
}

const ANDROID_PERMISSIONS: Record<PermissionKind, AndroidPermission[]> = {
  camera: [CAMERA_PERMISSION],
  location: [
    PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
    PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION,
  ],
  notifications: [PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS],
  storage: mediaPermissions(),
  media: mediaPermissions(),
};

function isPermissionKind(value: unknown): value is PermissionKind {
  return (
    value === 'camera' ||
    value === 'location' ||
    value === 'notifications' ||
    value === 'storage' ||
    value === 'media'
  );
}

/**
 * Ask the OS for a permission the portal needs. iOS WKWebView owns camera/mic/location prompts via
 * its own Info.plist strings, so native only reports "handled-by-webview" and lets the prompt show.
 */
async function requestNativePermission(
  requestId: string,
  kind: PermissionKind,
): Promise<PermissionResult> {
  if (Platform.OS !== 'android') {
    return { requestId, kind, granted: true, status: 'handled-by-webview' };
  }
  const permissions = ANDROID_PERMISSIONS[kind];
  if (permissions.length === 0) {
    return { requestId, kind, granted: true, status: 'granted' };
  }
  let granted = true;
  for (const permission of permissions) {
    if (await PermissionsAndroid.check(permission)) continue;
    const result = await PermissionsAndroid.request(permission);
    if (result !== PermissionsAndroid.RESULTS.GRANTED) {
      granted = false;
      break;
    }
  }
  return {
    requestId,
    kind,
    granted,
    status: granted ? 'granted' : 'denied',
  };
}

// Last vendor the seller shell was on (persisted natively) so a cold start can re-open the portal
// scoped to the same shop via window.__faazio.vendorId before the console hydrates. The key lives
// with the rest of the seller cache so a `GET /sellers/me` 404 can clear it too.
const LAST_VENDOR_KEY = SELLER_LAST_VENDOR_KEY;

// Portal → native announcement when the seller switches the active shop inside the console. We
// mirror it into LAST_VENDOR_KEY so a cold start re-opens the portal on the newly chosen shop.
const VENDOR_CHANGE_EVENT = 'faazio:vendor-change';
const NEW_ORDER_EVENT = 'faazio:new-order';

// Portal → native announcement once the portal's session restore has settled (signed in or out).
// It is the real auth boundary: the first painted page is `/login` even for a signed-in seller,
// and the redirect to `/seller/*` happens client-side afterwards.
const AUTH_RESOLVED_EVENT = 'faazio:auth-resolved';

// The portal owns the seller session, so its first painted page is usually `/login` while the
// client-side JS checks the HttpOnly cookie and redirects to `/seller/*`. Announcing readiness on
// that first paint flashes the login page; instead we wait for the seller route and fall back after
// this bound so a genuinely signed-out seller is not pinned on the splash.
const PORTAL_AUTH_RESOLVE_TIMEOUT_MS = 5000;

// The portal's notification manager detects this shell first and delegates every permission
// check / ask / token read here instead of touching the WebView's unsupported `window.Notification`.
// Requests are request/response over the existing postMessage bridge: the native side answers with
// a `faazio-shell-response` CustomEvent carrying the same requestId.
const SHELL_BRIDGE_SCRIPT = `(function(){
  var pending={},seq=0;
  function call(type,payload){
    return new Promise(function(resolve){
      var requestId='shell-'+(++seq)+'-'+Date.now();
      pending[requestId]=resolve;
      try{
        window.ReactNativeWebView.postMessage(JSON.stringify(Object.assign({type:type,requestId:requestId},payload||{})));
      }catch(e){ delete pending[requestId]; resolve(null); return; }
      setTimeout(function(){ if(pending[requestId]){ delete pending[requestId]; resolve(null); } },10000);
    });
  }
  window.addEventListener('faazio-shell-response',function(event){
    var detail=event&&event.detail; if(!detail||!detail.requestId) return;
    var resolve=pending[detail.requestId]; if(!resolve) return;
    delete pending[detail.requestId]; resolve(detail.value);
  });
  window.FaazioShell={
    isSellerShell:function(){ return true; },
    getNotificationStatus:function(){ return call('faazio:shell-notification-status',{}); },
    requestOrOpenNotificationSettings:function(){ return call('faazio:shell-notification-request',{}); },
    getFcmToken:function(){
      if(window.__faazioPushToken) return Promise.resolve(window.__faazioPushToken);
      return call('faazio:shell-fcm-token',{});
    },
    getAlertHealth:function(){ return call('faazio:shell-alert-health',{}); },
    ringTestAlarm:function(){ return call('faazio:shell-alert-ring',{}); },
    openFullScreenIntentSettings:function(){ return call('faazio:shell-alert-open',{target:'fsi'}); },
    openSoundSettings:function(){ return call('faazio:shell-alert-open',{target:'sound'}); },
    openAppNotificationSettings:function(){ return call('faazio:shell-alert-open',{target:'notifications'}); },
    openBatteryOptimizationSettings:function(){ return call('faazio:shell-alert-open',{target:'battery'}); },
    openDndSettings:function(){ return call('faazio:shell-alert-open',{target:'dnd'}); }
  };
})();`;

function portalOrigin(): { protocol: string; host: string } | null {
  if (!portalBase) return null;
  try {
    const url = new URL(portalBase);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return { protocol: url.protocol, host: url.host };
  } catch {
    return null;
  }
}

function isPortalUrl(raw: string): boolean {
  const origin = portalOrigin();
  if (!origin || raw === 'about:blank') return raw === 'about:blank';
  try {
    const url = new URL(raw);
    return url.protocol === origin.protocol && url.host === origin.host;
  } catch {
    return false;
  }
}

function isAdminPath(raw: string): boolean {
  if (!isPortalUrl(raw)) return false;
  try {
    return new URL(raw).pathname.startsWith('/admin');
  } catch {
    return false;
  }
}

function isSellerPath(raw: string): boolean {
  if (!isPortalUrl(raw)) return false;
  try {
    return new URL(raw).pathname.startsWith('/seller');
  } catch {
    return false;
  }
}

function openExternal(raw: string): void {
  if (!/^(https?:|mailto:|tel:|upi:|intent:)/i.test(raw)) return;
  void Linking.openURL(raw).catch(() => undefined);
}

/**
 * Seller Partner shell: the web partner portal owns the entire seller UI and session (HttpOnly
 * cookies). Native only supplies safe-area/status-bar chrome, external-link handling, hardware
 * back, push-token injection and notification deep links. No native auth token is stored.
 */
interface SellerWebViewScreenProps {
  /**
   * Fired once the portal's auth has resolved — it navigated to a `/seller/*` route (session
   * confirmed) or the bounded fallback elapsed / the portal failed. The root drops the branded
   * layer-2 splash then. Only the first outcome counts, so a later retry never re-shows the splash.
   */
  onPortalReady?: () => void;
}

export function SellerWebViewScreen({ onPortalReady }: SellerWebViewScreenProps = {}) {
  const webviewRef = useRef<WebViewHandle>(null);
  const canGoBack = useRef(false);
  const loaded = useRef(false);
  const wasInPortal = useRef(false);
  const portalAuthResolved = useRef(false);
  const pendingOrder = useRef<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [vendorId, setVendorId] = useState<string | null>(null);
  // Persistent install device id + shell telemetry (0237). The portal's login/refresh calls read
  // it (window global + localStorage mirror) so the gateway can stamp every session row with the
  // real device instead of guessing from the WebView User-Agent.
  const [deviceMeta, setDeviceMeta] = useState<DeviceMeta | null>(null);
  const origin = useMemo(portalOrigin, []);
  const announceReady = useCallback(() => {
    onPortalReady?.();
  }, [onPortalReady]);

  // The order alarm must never keep ringing after the seller console is gone.
  useEffect(() => () => stopSellerOrderAlarm(), []);

  // The portal is "ready" for splash purposes only once the seller session has resolved. A signed-in
  // seller lands on `/seller/*` after the portal's client-side redirect; a signed-out seller stays on
  // `/login`, so the timeout releases the splash instead of pinning it.
  const announceAuthResolved = useCallback(() => {
    if (portalAuthResolved.current) return;
    portalAuthResolved.current = true;
    announceReady();
  }, [announceReady]);

  // Restore the last active vendor so every portal (re)load opens scoped to the same shop.
  useEffect(() => {
    let alive = true;
    AsyncStorage.getItem(LAST_VENDOR_KEY)
      .then((stored) => {
        if (alive && stored) setVendorId(stored);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // Go straight to the seller sign-in. The portal middleware bounces unauthenticated
  // /seller/* → /login itself, so loading /login avoids ever painting the dashboard shell.
  const portalUrl = `${portalBase}/login`;
  const originWhitelist = useMemo(
    () =>
      origin
        ? [`${origin.protocol}//${origin.host}`, `${origin.protocol}//${origin.host}/*`]
        : [],
    [origin],
  );

  // Read or mint the persistent install device id once; the Keychain survives app updates, so the
  // same UUID labels this install on every portal sign-in for its lifetime.
  useEffect(() => {
    let alive = true;
    loadDeviceId()
      .then((deviceId) => {
        if (alive) setDeviceMeta(buildDeviceMeta(deviceId));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // Before the portal hydrates: app/platform/webview native-shell identity plus the last active
  // vendor (window.__faazio.vendorId) so the console opens on the right shop after a reload, and
  // the structured device telemetry (window.__faazioDevice + localStorage mirror, 0237) once the
  // Keychain round-trip has answered. Until it has, the pre-load script carries the identity only.
  const appContextScript = useMemo(() => {
    const vendor = vendorId ? `,vendorId:${JSON.stringify(vendorId)}` : '';
    const identity =
      `window.__faazio=Object.assign({},window.__faazio,{app:'seller',platform:${
        Platform.OS === 'ios' ? "'ios'" : "'android'"
      },webview:true${vendor}});true;`;
    return SHELL_BRIDGE_SCRIPT + identity + (deviceMeta ? deviceContextScript(deviceMeta) : '');
  }, [vendorId, deviceMeta]);

  const inject = useCallback((script: string) => {
    webviewRef.current?.injectJavaScript(`${script};true;`);
  }, []);

  // If the device id resolved after the first page load already started, inject it right away so a
  // sign-in typed immediately still carries the telemetry (the beforeContentLoaded script covers
  // every later navigation).
  useEffect(() => {
    if (!deviceMeta || !loaded.current) return;
    inject(deviceContextScript(deviceMeta));
  }, [deviceMeta, inject]);

  const injectToken = useCallback(
    (token: string | null) => {
      if (!token) return;
      inject(
        `window.__faazioPushToken=${JSON.stringify(token)};` +
          `window.__faazioPushPlatform=${JSON.stringify(Platform.OS === 'ios' ? 'ios' : 'android_shell')};` +
          "window.dispatchEvent(new Event('faazio-push-token'));",
      );
    },
    [inject],
  );

  const injectShellResponse = useCallback(
    (requestId: string, value: unknown) => {
      if (!requestId) return;
      inject(
        `window.dispatchEvent(new CustomEvent('faazio-shell-response',{detail:{requestId:${JSON.stringify(
          requestId,
        )},value:${JSON.stringify(value ?? null)}}}));`,
      );
    },
    [inject],
  );

  // Bridge: the portal posts `{type, ...}` messages and native answers with CustomEvents on window.
  //  - `faazio:auth-resolved` → the portal's session restore settled; drop the layer-2 splash.
  //  - `faazio:permission` → asks the OS for camera/location/notifications/storage; the portal never
  //    sees a fake grant.
  //  - `faazio:vendor-change` → the seller switched the active shop in the console; persist the new
  //    vendor natively so a cold start reopens on it.
  //  - `faazio:new-order` → the console's own poll saw a new order; ring the native alert.
  const onMessage = useCallback(
    (event: { nativeEvent: { data: string } }) => {
      let payload: unknown;
      try {
        payload = JSON.parse(event.nativeEvent.data);
      } catch {
        return;
      }
      if (!payload || typeof payload !== 'object') return;
      const message = payload as Record<string, unknown>;
      if (message['type'] === AUTH_RESOLVED_EVENT) {
        announceAuthResolved();
        return;
      }
      if (message['type'] === VENDOR_CHANGE_EVENT) {
        const storeId = typeof message['storeId'] === 'string' ? message['storeId'] : '';
        if (storeId) {
          setVendorId(storeId);
          AsyncStorage.setItem(LAST_VENDOR_KEY, storeId).catch(() => undefined);
        }
        return;
      }
      if (message['type'] === NEW_ORDER_EVENT) {
        // The portal saw a new order on its own poll. `state` is the alarm contract: "start"
        // rings for a bounded burst, "stop" (or leaving the console) ends it.
        if (message['state'] === 'stop') stopSellerOrderAlarm();
        else {
          const burstMs = typeof message['burstMs'] === 'number' ? message['burstMs'] : undefined;
          startSellerOrderAlarm(burstMs);
        }
        return;
      }
      const requestId = typeof message['requestId'] === 'string' ? message['requestId'] : '';
      if (message['type'] === 'faazio:shell-notification-status') {
        void readSellerNotificationStatus().then((status) => injectShellResponse(requestId, status));
        return;
      }
      if (message['type'] === 'faazio:shell-notification-request') {
        void requestOrOpenSellerNotificationSettings().then((status) => {
          injectShellResponse(requestId, status);
          if (status === 'granted') {
            void loadSellerPushTokenIfGranted().then((token) => {
              if (token) injectToken(token);
            });
          }
        });
        return;
      }
      if (message['type'] === 'faazio:shell-fcm-token') {
        void loadSellerPushTokenIfGranted().then((token) => injectShellResponse(requestId, token));
        return;
      }
      if (message['type'] === 'faazio:shell-alert-health') {
        void sellerAlertNative.getAlertHealth().then((health) => injectShellResponse(requestId, health));
        return;
      }
      if (message['type'] === 'faazio:shell-alert-ring') {
        void sellerAlertNative.ringTest().then((ok) => injectShellResponse(requestId, ok));
        return;
      }
      if (message['type'] === 'faazio:shell-alert-open') {
        const target = String(message['target'] ?? '');
        if (target === 'fsi') sellerAlertNative.openFullScreenIntentSettings();
        else if (target === 'sound') sellerAlertNative.openSoundSettings();
        else if (target === 'notifications') sellerAlertNative.openNotificationSettings();
        else if (target === 'battery') sellerAlertNative.openBatteryOptimizationSettings();
        else if (target === 'dnd') sellerAlertNative.openDndSettings();
        injectShellResponse(requestId, true);
        return;
      }
      if (message['type'] !== 'faazio:permission') return;
      const kind = message['kind'];
      if (!requestId || !isPermissionKind(kind)) return;
      void requestNativePermission(requestId, kind)
        .then((result) => {
          inject(
            `window.dispatchEvent(new CustomEvent('faazio-permission-result',{detail:${JSON.stringify(
              result,
            )}}));`,
          );
        })
        .catch(() => {
          const denied: PermissionResult = {
            requestId,
            kind,
            granted: false,
            status: 'denied',
          };
          inject(
            `window.dispatchEvent(new CustomEvent('faazio-permission-result',{detail:${JSON.stringify(
              denied,
            )}}));`,
          );
        });
    },
    [announceAuthResolved, inject, injectShellResponse, injectToken],
  );

  const openOrder = useCallback(
    (orderId: string | null, storeId?: string | null, url?: string | null) => {
      // When the push carries the order's vendor, remember it natively AND set the portal's vendor
      // context before landing (window.__faazio.vendorId) so the console opens scoped to the shop.
      if (storeId) {
        setVendorId(storeId);
        AsyncStorage.setItem(LAST_VENDOR_KEY, storeId).catch(() => undefined);
        inject(`window.__faazio=Object.assign({},window.__faazio,{vendorId:${JSON.stringify(storeId)}});true;`);
      }
      // The gateway notification payload may carry a direct portal deep link (data.url/deepLink).
      // Only same-portal URLs route in the WebView; a foreign link opens externally.
      let target = '';
      const raw = (url ?? '').trim();
      if (raw) {
        if (raw.startsWith('/')) {
          target = `${portalBase}${raw}`;
        } else if (/^https?:\/\//i.test(raw)) {
          if (isPortalUrl(raw)) target = raw;
          else {
            openExternal(raw);
            return;
          }
        } else {
          target = `${portalBase}/${raw.replace(/^\/+/, '')}`;
        }
      }
      if (!target) {
        if (!orderId) return;
        target = `${portalBase}/seller/orders/${encodeURIComponent(orderId)}`;
      }
      if (webviewRef.current && loaded.current) {
        inject(`window.location.assign(${JSON.stringify(target)});`);
      } else {
        pendingOrder.current = target;
      }
    },
    [inject],
  );

  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let active = true;
    void startSellerPush({
      onOrder: openOrder,
      onToken: (token) => injectToken(token),
    }).then((dispose) => {
      if (active) cleanup = dispose;
      else dispose();
    });
    return () => {
      active = false;
      cleanup?.();
    };
  }, [injectToken, openOrder]);

  // Native FCM events forwarded by SellerAlertMessagingService (the sender of the alarm service):
  // a new order opens the order page, a handled stop clears the JS alarm for that order only.
  useEffect(() => {
    return sellerAlertNative.subscribe((event) => {
      if (event.kind === 'handled') {
        stopSellerOrderAlarm(event.orderId);
        return;
      }
      if (event.orderId) openOrder(event.orderId, null, null);
    });
  }, [openOrder]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (canGoBack.current) {
        webviewRef.current?.goBack();
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, []);

  // Loading is progress-driven, not start/end-driven. A main-frame load that never reaches
  // `onLoadEnd` (a superseded redirect, a response the WebView hands to the download manager, a
  // client-side handoff) used to pin this spinner over the portal header forever. Any of: progress
  // 1, a settled navigation state, or the watchdog clears it, and a load that finishes inside
  // 250 ms never shows it at all.
  const loadTimers = useRef<{ show?: ReturnType<typeof setTimeout>; watchdog?: ReturnType<typeof setTimeout> }>({});
  const clearLoadTimers = useCallback(() => {
    if (loadTimers.current.show) clearTimeout(loadTimers.current.show);
    if (loadTimers.current.watchdog) clearTimeout(loadTimers.current.watchdog);
    loadTimers.current = {};
  }, []);
  const finishLoading = useCallback(() => {
    clearLoadTimers();
    setLoading(false);
  }, [clearLoadTimers]);
  const startLoading = useCallback(() => {
    clearLoadTimers();
    loadTimers.current.show = setTimeout(() => setLoading(true), 250);
    loadTimers.current.watchdog = setTimeout(() => setLoading(false), 15000);
  }, [clearLoadTimers]);
  useEffect(() => clearLoadTimers, [clearLoadTimers]);

  // A React Native WebView often never fires `visibilitychange` when the phone app is backgrounded,
  // so the portal would keep serving data from before the phone slept. Nudge its freshness bus on
  // every return to the foreground (the portal exposes `window.__faazioResume` in Providers).
  // Returning from Android App notification settings: re-check the permission and, when it is now
  // granted, inject the FCM token so the portal registers this device without a reload. The
  // `faazio-shell-resume` event tells the portal's alert manager to re-read its 3-state UI.
  const resyncShellNotificationState = useCallback(() => {
    inject("window.dispatchEvent(new Event('faazio-shell-resume'));");
    void readSellerNotificationStatus().then((status) => {
      if (status === 'granted') {
        void loadSellerPushTokenIfGranted().then((token) => {
          if (token) injectToken(token);
        });
      }
    });
  }, [inject, injectToken]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        inject('window.__faazioResume && window.__faazioResume();');
        resyncShellNotificationState();
      }
    });
    return () => subscription.remove();
  }, [inject, resyncShellNotificationState]);

  const onNavigationChange = useCallback(
    (nav: WebViewNavigation) => {
      canGoBack.current = nav.canGoBack;
      // The settled navigation state is the reliable "this load is over" signal on Android, where
      // `onLoadEnd` can be skipped for a superseded or downloaded main-frame load.
      if (!nav.loading) finishLoading();
      let path = '';
      try {
        path = new URL(nav.url).pathname;
      } catch {
        path = nav.url;
      }
      // Defense-in-depth: even if a client-side redirect slips past the portal guard, never leave the
      // seller shell sitting on an admin route.
      if (path.startsWith('/admin')) {
        setBlocked(true);
      }
      if (path.startsWith('/seller')) {
        wasInPortal.current = true;
        // The portal has navigated past the sign-in page: the seller session is resolved, so the
        // branded splash can hand over to the dashboard without flashing the login page.
        announceAuthResolved();
      } else if (path === '/login' && wasInPortal.current) {
        wasInPortal.current = false;
        webviewRef.current?.clearCache(true);
      }
    },
    [announceAuthResolved, finishLoading],
  );

  // Fallback: a signed-out seller stays on `/login`, so release the splash after a bound instead of
  // pinning it forever. No-op when auth already resolved.
  useEffect(() => {
    const timeout = setTimeout(announceAuthResolved, PORTAL_AUTH_RESOLVE_TIMEOUT_MS);
    return () => clearTimeout(timeout);
  }, [announceAuthResolved]);

  const retry = useCallback(() => {
    setError(null);
    setBlocked(false);
    setLoading(true);
    setReloadKey((key) => key + 1);
  }, []);

  // A missing portal origin paints its own state — never hold the branded splash over it.
  useEffect(() => {
    if (!origin) announceReady();
  }, [origin, announceReady]);

  if (!origin) {
    return (
      <SafeAreaView style={styles.container} edges={['top']}>
        <View style={styles.state}>
          <FaazioLogo size={30} />
          <AppText style={styles.title}>Portal not configured</AppText>
          <AppText style={styles.body}>
            This build is missing WEB_PORTAL_URL. Set it before building the seller app.
          </AppText>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <WebView
        key={reloadKey}
        ref={webviewRef}
        source={{ uri: portalUrl }}
        injectedJavaScriptBeforeContentLoaded={appContextScript}
        // Names the native shell in every HTTP User-Agent the WebView sends ("…FaazioSellerShell/1.0"),
        // so the gateway's device classifier sees ANDROID_SHELL/IOS_SHELL even when the injected
        // window global has not landed yet (a redirect racing the first script).
        applicationNameForUserAgent="FaazioSellerShell/1.0"
        originWhitelist={originWhitelist}
        javaScriptEnabled
        domStorageEnabled
        // The file chooser hands Chromium content:// URIs (photo picker, camera); both flags must be
        // on or the picked image cannot be read back into the page.
        allowFileAccess={true}
        allowContentAccess={true}
        thirdPartyCookiesEnabled
        sharedCookiesEnabled
        cacheEnabled
        javaScriptCanOpenWindowsAutomatically={false}
        setSupportMultipleWindows={false}
        geolocationEnabled
        allowsBackForwardNavigationGestures
        onLoadStart={() => {
          loaded.current = false;
          startLoading();
        }}
        onLoadProgress={(event: { nativeEvent: { progress: number } }) => {
          if (event.nativeEvent.progress >= 1) finishLoading();
        }}
        onLoadEnd={(event: { nativeEvent: { url?: string } }) => {
          loaded.current = true;
          finishLoading();
          // `onLoadEnd` fires for the first painted page, which for a returning seller is `/login`
          // (the portal redirects client-side afterwards). Only a `/seller/*` load means the session
          // already resolved — otherwise leave the splash up until the navigation change or timeout.
          if (isSellerPath(event.nativeEvent.url ?? '')) announceAuthResolved();
          injectToken(getSellerPushToken());
          if (pendingOrder.current) {
            const target = pendingOrder.current;
            pendingOrder.current = null;
            inject(`window.location.assign(${JSON.stringify(target)});`);
          }
        }}
        onError={(event: { nativeEvent: { description?: string } }) => {
          loaded.current = false;
          finishLoading();
          setError(event.nativeEvent.description || 'The portal could not be loaded.');
          announceAuthResolved();
        }}
        onHttpError={(event: { nativeEvent: { statusCode: number } }) => {
          finishLoading();
          if (event.nativeEvent.statusCode >= 500) {
            setError(`The portal returned ${event.nativeEvent.statusCode}.`);
            announceAuthResolved();
          }
        }}
        onMessage={onMessage}
        onNavigationStateChange={onNavigationChange}
        onShouldStartLoadWithRequest={(request: { url: string }) => {
          if (isPortalUrl(request.url)) {
            if (isAdminPath(request.url)) {
              setBlocked(true);
              return false;
            }
            return true;
          }
          openExternal(request.url);
          return false;
        }}
        style={styles.webview}
      />
      {loading && !blocked ? (
        <View style={styles.loading} pointerEvents="none">
          <ActivityIndicator size="small" color={parentRamp.base} />
        </View>
      ) : null}
      {blocked ? (
        <View style={styles.state}>
          <FaazioLogo size={30} />
          <AppText style={styles.title}>Not available in the Faazio Seller app</AppText>
          <AppText style={styles.body}>This section is limited to seller tools.</AppText>
          <Pressable onPress={retry} style={styles.button} accessibilityRole="button">
            <AppText style={styles.buttonText}>Back to sign in</AppText>
          </Pressable>
        </View>
      ) : null}
      {error && !blocked ? (
        <View style={styles.offlineOverlay}>
          <OfflinePage onRetry={retry} />
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8fafc' },
  webview: { flex: 1, backgroundColor: '#f8fafc' },
  loading: {
    position: 'absolute',
    top: vs(14),
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  state: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: ms(28),
    gap: vs(10),
    backgroundColor: '#f8fafc',
  },
  offlineOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: '#ffffff',
  },
  title: { fontSize: ms(18), fontWeight: '900', color: '#0f172a', textAlign: 'center' },
  body: { fontSize: ms(13), lineHeight: ms(19), color: '#64748b', textAlign: 'center' },
  button: {
    marginTop: vs(8),
    paddingHorizontal: ms(20),
    paddingVertical: vs(10),
    borderRadius: ms(10),
    backgroundColor: parentRamp.base,
  },
  buttonText: { fontSize: ms(13), fontWeight: '800', color: '#fff' },
});
