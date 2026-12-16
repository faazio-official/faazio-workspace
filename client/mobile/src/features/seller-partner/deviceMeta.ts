/**
 * Persistent install device id + structured shell telemetry (0237).
 *
 * The seller WebView shell is the only surface that can name the exact device a portal session
 * runs on, so it builds a small, privacy-safe payload and injects it into the portal before its
 * first byte loads: `window.__faazioDevice` plus a `localStorage` mirror the console's login and
 * refresh callers read on every request. The gateway stamps it onto the session row, so the
 * Super Admin devices board shows "Samsung SM-S918B · Android 15 · Faazio Seller App (App)"
 * instead of a bare WebView User-Agent guess.
 *
 * No new native dependency: `Platform.constants` (RN 0.86) carries Brand/Model/Release on Android
 * and `deviceModel` on iOS, and the id lives in `react-native-keychain` (already installed) so it
 * survives reinstalls-with-data, app updates and backups. Nothing here is hardware-derived or
 * reversible — the id is a random per-install UUID, exactly what the column comment promises.
 */
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Keychain from 'react-native-keychain';
import { APP_VERSION } from '@/lib/config';

export type ClientKind = 'ANDROID_SHELL' | 'IOS_SHELL';

/** The payload shape the gateway's X-Faazio-Device parser expects (`devicePayload`). */
export interface DeviceMeta {
  clientKind: ClientKind;
  deviceModel: string;
  osInfo: string;
  browserOrApp: string;
  deviceId: string;
}

const SERVICE = 'faazio_seller_device_id';
const FALLBACK_KEY = 'faazio_seller_device_id';

/** RN types `Platform.constants` as a loose union; the Android fields we need are optional. */
interface AndroidConstants {
  Brand?: string;
  Manufacturer?: string;
  Model?: string;
  Release?: string;
}

interface IOSConstants {
  deviceModel?: string;
}

/**
 * A random 16-byte UUID v4. Hermes ships no Web Crypto, so this is rejection-free Math.random —
 * acceptable for a device identifier (it is not a secret, cannot be predicted for any other
 * install before first read, and never leaves the shell except in this header).
 */
function newDeviceId(): string {
  let hex = '';
  for (let i = 0; i < 32; i += 1) {
    hex += Math.floor(Math.random() * 16).toString(16);
  }
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

/**
 * Read or mint the persistent install id: Keychain first (Keystore-backed on Android, device
 * Keychain on iOS), falling back to AsyncStorage when the secure store refuses (work profiles,
 * simulators with Keychain quirks). A device that already has an id keeps it forever.
 */
export async function loadDeviceId(): Promise<string> {
  try {
    const stored = await Keychain.getGenericPassword({ service: SERVICE });
    if (stored && stored.password && stored.password.length >= 16) {
      return stored.password;
    }
  } catch {
    // Fall through to the unencrypted mirror.
  }
  try {
    const mirrored = await AsyncStorage.getItem(FALLBACK_KEY);
    if (mirrored && mirrored.length >= 16) {
      // Heal the Keychain back up when the unencrypted mirror is the only survivor.
      void Keychain.setGenericPassword('device', mirrored, { service: SERVICE }).catch(
        () => undefined,
      );
      return mirrored;
    }
  } catch {
    // Both stores unavailable: mint a per-process id below.
  }
  const id = newDeviceId();
  void Keychain.setGenericPassword('device', id, { service: SERVICE }).catch(() => undefined);
  void AsyncStorage.setItem(FALLBACK_KEY, id).catch(() => undefined);
  return id;
}

/** Build the telemetry payload the shell sends with every portal sign-in. */
export function buildDeviceMeta(deviceId: string): DeviceMeta {
  const isAndroid = Platform.OS === 'android';
  const clientKind: ClientKind = isAndroid ? 'ANDROID_SHELL' : 'IOS_SHELL';
  let deviceModel = '';
  if (isAndroid) {
    const constants = Platform.constants as unknown as AndroidConstants;
    deviceModel = [constants.Brand, constants.Model].filter(Boolean).join(' ').trim();
  } else {
    const constants = Platform.constants as unknown as IOSConstants;
    deviceModel = (constants.deviceModel ?? '').trim();
  }
  const osInfo = isAndroid
    ? `Android ${(Platform.constants as unknown as AndroidConstants).Release ?? String(Platform.Version)}`
    : `iOS ${String(Platform.Version)}`;
  return {
    clientKind,
    deviceModel,
    osInfo,
    // The gateway's devices board renders this as the app identity; APP_VERSION mirrors
    // app-versions.json for this flavor ("1.0.8" for the seller app).
    browserOrApp: `Faazio Seller App v${APP_VERSION}`,
    deviceId,
  };
}

/**
 * The JavaScript the WebView injects before the portal's first byte: the window global the
 * console's collectors read, mirrored into localStorage so a page reload re-attaches the payload
 * even before native injects again. `true;` keeps the WebView's return-value contract quiet.
 */
export function deviceContextScript(meta: DeviceMeta): string {
  const json = JSON.stringify(meta);
  return (
    `window.__faazioDevice=${json};` +
    `try{localStorage.setItem('faazio_device_meta',${JSON.stringify(json)})}catch(e){}` +
    `true;`
  );
}
