import { Linking, PermissionsAndroid, Platform } from 'react-native';
import {
  AuthorizationStatus,
  getMessaging,
  getToken,
  hasPermission,
  requestPermission,
} from '@react-native-firebase/messaging';
import { gateway } from './api/GatewayClient';

export type NotificationPermissionState =
  | 'granted'
  | 'undetermined'
  | 'denied'
  | 'blocked'
  | 'unavailable';

const platform: 'android' | 'ios' = Platform.OS === 'ios' ? 'ios' : 'android';
const ANDROID_NOTIFICATION_PERMISSION_API = 33;

function isGranted(status: number): boolean {
  return (
    status === AuthorizationStatus.AUTHORIZED ||
    status === AuthorizationStatus.PROVISIONAL ||
    status === AuthorizationStatus.EPHEMERAL
  );
}

function hasAndroidRuntimePermission(): boolean {
  return Platform.OS === 'android' && Number(Platform.Version) >= ANDROID_NOTIFICATION_PERMISSION_API;
}

/**
 * Current OS answer. `unavailable` means this build has no native Firebase app, so there is nothing
 * to ask for — that must never be treated as a denial and must never open the settings route.
 */
export async function readNotificationPermission(): Promise<NotificationPermissionState> {
  try {
    if (hasAndroidRuntimePermission()) {
      return (await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS))
        ? 'granted'
        : 'undetermined';
    }
    const status = await hasPermission(getMessaging());
    if (isGranted(status)) return 'granted';
    if (status === AuthorizationStatus.NOT_DETERMINED) return 'undetermined';
    return 'blocked';
  } catch {
    return 'unavailable';
  }
}

export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  try {
    if (hasAndroidRuntimePermission()) {
      const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
      if (result === PermissionsAndroid.RESULTS.GRANTED) return 'granted';
      if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) return 'blocked';
      return 'denied';
    }
    const status = await requestPermission(getMessaging());
    if (isGranted(status)) return 'granted';
    return status === AuthorizationStatus.NOT_DETERMINED ? 'undetermined' : 'blocked';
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
