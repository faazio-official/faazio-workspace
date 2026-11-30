/**
 * Notification permission — the single owner of the OS-level ask.
 *
 * Android 13+ and iOS only present the system dialog while the answer is still undetermined. Once
 * the customer denies, the dialog never appears again and only the OS settings can re-grant. So
 * every surface reads the real status first (`readNotificationPermission`) and then either asks or
 * sends the customer to Settings — never a blind `requestPermission()` that silently does nothing.
 */
import { Linking, Platform } from 'react-native';
import {
  AuthorizationStatus,
  getMessaging,
  getToken,
  hasPermission,
  requestPermission,
} from '@react-native-firebase/messaging';
import { gateway } from './api/GatewayClient';

export type NotificationPermissionState = 'granted' | 'undetermined' | 'denied' | 'unavailable';

const platform: 'android' | 'ios' = Platform.OS === 'ios' ? 'ios' : 'android';

function isGranted(status: number): boolean {
  return (
    status === AuthorizationStatus.AUTHORIZED ||
    status === AuthorizationStatus.PROVISIONAL ||
    status === AuthorizationStatus.EPHEMERAL
  );
}

/**
 * Current OS answer. `unavailable` means this build has no native Firebase app, so there is nothing
 * to ask for — that must never be treated as a denial and must never open the settings route.
 */
export async function readNotificationPermission(): Promise<NotificationPermissionState> {
  try {
    const status = await hasPermission(getMessaging());
    if (isGranted(status)) return 'granted';
    if (status === AuthorizationStatus.NOT_DETERMINED) return 'undetermined';
    return 'denied';
  } catch {
    return 'unavailable';
  }
}

/**
 * Show the system dialog when the OS will still show it. Returns the answer afterwards so the
 * caller can offer the Settings route instead of promising something the OS will not do.
 */
export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  const current = await readNotificationPermission();
  if (current !== 'undetermined') return current;
  try {
    return isGranted(await requestPermission(getMessaging())) ? 'granted' : 'denied';
  } catch {
    return 'unavailable';
  }
}

/** This app's OS notification settings — the only way back from a denial. */
export async function openNotificationSettings(): Promise<void> {
  try {
    await Linking.openSettings();
  } catch {
    // No settings surface on this device; the in-app inbox still carries every alert.
  }
}

/** Register the FCM token, but only while permission is actually held. Safe to call repeatedly. */
export async function syncPushTokenIfGranted(): Promise<void> {
  if (!gateway.remoteEnabled) return;
  if ((await readNotificationPermission()) !== 'granted') return;
  try {
    const token = await getToken(getMessaging());
    if (token) await gateway.registerPushToken(token, platform);
  } catch {
    // Token fetch or the upstream call failed; the next sign-in/foreground retries it.
  }
}
