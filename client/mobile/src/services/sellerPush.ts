import { AppState, Vibration } from 'react-native';
import {
  getInitialNotification,
  getMessaging,
  getToken,
  onMessage,
  onNotificationOpenedApp,
  onTokenRefresh,
} from '@react-native-firebase/messaging';
import type { RemoteMessage } from '@react-native-firebase/messaging';
import {
  openNotificationSettings,
  readNotificationPermission,
  requestNotificationPermission,
} from './notificationPermission';

let cachedToken: string | null = null;
let initialPushConsumed = false;
let beep: { play: (done?: (success: boolean) => void) => void; release: () => void } | null = null;

/** State exposed to the portal's notification banner inside the seller WebView. */
export type SellerNotificationStatus = 'granted' | 'denied' | 'default';

/** The current FCM token, if permission was granted and the native Firebase app is configured. */
export function getSellerPushToken(): string | null {
  return cachedToken;
}

/** Read the OS notification permission as the portal's 3-state contract (no prompt). */
export async function readSellerNotificationStatus(): Promise<SellerNotificationStatus> {
  const status = await readNotificationPermission();
  if (status === 'granted') return 'granted';
  if (status === 'blocked' || status === 'denied') return 'denied';
  return 'default';
}

/**
 * Ask for POST_NOTIFICATIONS when it can still prompt (Android 13+ first ask / iOS undetermined),
 * or open this app's Settings screen when the OS has already blocked it. Never throws.
 */
export async function requestOrOpenSellerNotificationSettings(): Promise<SellerNotificationStatus> {
  const current = await readNotificationPermission();
  if (current === 'granted') return 'granted';
  if (current === 'undetermined') {
    const result = await requestNotificationPermission();
    if (result === 'granted') return 'granted';
    if (result === 'blocked') {
      // "Don't allow" / denied with never-ask-again: the only way back is the app settings page.
      await openNotificationSettings();
      return 'denied';
    }
    return 'denied';
  }
  if (current === 'blocked' || current === 'denied') {
    await openNotificationSettings();
    return 'denied';
  }
  // `unavailable`: this build has no native Firebase app; leave the portal banner actionable.
  return 'default';
}

/** Read or refresh the FCM token, but only while the OS permission is granted. */
export async function loadSellerPushTokenIfGranted(): Promise<string | null> {
  try {
    if ((await readNotificationPermission()) !== 'granted') return cachedToken;
    const token = await getToken(getMessaging());
    if (token) cachedToken = token;
    return cachedToken;
  } catch {
    return cachedToken;
  }
}

/**
 * Best-effort order alert. Uses the bundled beep asset (react-native-sound) and a short vibration;
 * a denied permission or a missing native module must never break the WebView.
 */
function playOrderBeep(): void {
  try {
    Vibration.vibrate(180);
  } catch {
    // no-op
  }
  try {
    if (!beep) {
      const Sound = require('react-native-sound');
      Sound.setCategory('Playback', false);
      beep = new Sound(require('../assets/orderBeep.wav'), () => undefined);
    }
    beep?.play(() => undefined);
  } catch {
    // Native module unavailable (e.g. unit test) — the notification is still visible in the portal.
  }
}

// The active alarm loop, owned by the WebView bridge contract (`faazio:alarm`). One at a time.
let alarmTimer: ReturnType<typeof setInterval> | null = null;
const ALARM_EVERY_MS = 3_000;

/** Start the repeating order alarm (beep + buzz every 3 s). Idempotent. */
export function startSellerOrderAlarm(): void {
  if (alarmTimer) return;
  playOrderBeep();
  alarmTimer = setInterval(playOrderBeep, ALARM_EVERY_MS);
}

/** Stop the repeating order alarm. Safe to call when nothing is ringing. */
export function stopSellerOrderAlarm(): void {
  if (alarmTimer) clearInterval(alarmTimer);
  alarmTimer = null;
  try {
    Vibration.cancel();
  } catch {
    // no-op
  }
}

/**
 * Ring the order alert from the seller WebView bridge, for a new order the portal detected on its
 * own poll (the WebView cannot ring reliably while backgrounded). Never throws.
 */
export function playSellerOrderAlert(): void {
  playOrderBeep();
}

/** Pull the order id, store id and portal deep link out of an FCM payload. */
interface PushTarget {
  orderId: string | null;
  storeId: string | null;
  url: string | null;
}

function targetFromMessage(message: RemoteMessage | null): PushTarget {
  const data = message?.data as Record<string, unknown> | undefined;
  const first = (...values: unknown[]): string | null => {
    for (const value of values) {
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return null;
  };
  return {
    orderId: first(data?.orderId, data?.order_id),
    storeId: first(data?.storeId, data?.store_id, data?.vendorId),
    url: first(data?.url, data?.deepLink, data?.link, data?.click_action),
  };
}

interface SellerPushHandlers {
  /** Foreground new-order / deep-link message: beep + refresh/navigate the WebView. */
  onOrder: (orderId: string | null, storeId?: string | null, url?: string | null) => void;
  /** FCM token obtained or rotated; injected into the portal so it can register the device. */
  onToken: (token: string) => void;
}

/**
 * Registers seller push handling. The portal registers the token with the gateway through its
 * authenticated `/api/gateway` proxy (native never holds a portal token). Permission is never
 * requested here on mount — the portal's banner asks through `window.FaazioShell`, so a seller is
 * only prompted after a real tap and a blocked OS permission opens Settings instead of looping.
 */
export async function startSellerPush(handlers: SellerPushHandlers): Promise<() => void> {
  try {
    const messaging = getMessaging();

    // Only obtain/announce a token while the OS permission is actually granted. A token obtained
    // earlier from a previous grant stays cached so the portal can still render it during a reload.
    const announceToken = async () => {
      const token = await loadSellerPushTokenIfGranted();
      if (token) handlers.onToken(token);
    };
    void announceToken();

    const unsubToken = onTokenRefresh(messaging, (token) => {
      cachedToken = token;
      handlers.onToken(token);
    });
    const unsubMessage = onMessage(messaging, (message) => {
      const { orderId, storeId, url } = targetFromMessage(message);
      if (!orderId && !url) return;
      playOrderBeep();
      handlers.onOrder(orderId, storeId, url);
    });
    const unsubOpen = onNotificationOpenedApp(messaging, (message) => {
      const { orderId, storeId, url } = targetFromMessage(message);
      if (orderId || url) handlers.onOrder(orderId, storeId, url);
    });

    // Coming back from Android App notification settings: if the seller flipped alerts on, fetch
    // the FCM token and inject it so the portal registers it without a manual reload.
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void announceToken();
    });

    if (!initialPushConsumed) {
      initialPushConsumed = true;
      void getInitialNotification(messaging)
        .then((initial) => {
          const { orderId, storeId, url } = targetFromMessage(initial);
          if (orderId || url) handlers.onOrder(orderId, storeId, url);
        })
        .catch(() => undefined);
    }

    return () => {
      unsubToken();
      unsubMessage();
      unsubOpen();
      appStateSub.remove();
    };
  } catch {
    return () => undefined;
  }
}
