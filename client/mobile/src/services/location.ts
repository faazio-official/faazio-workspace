/**
 * Location access. Position comes from
 * `@react-native-community/geolocation`; reverse geocoding is served by the
 * thin native `FaazioGeocoder` module (Android `Geocoder`, iOS `CLGeocoder`),
 * so coordinates never leave the device. Consent is requested by the caller
 * before any of these functions run.
 */
import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import Geolocation from '@react-native-community/geolocation';
import { previewBridge } from '@/lib/previewBridge';

// Permission is requested explicitly (never implicitly by a background/silent
// refresh), so a poll can never surface an OS dialog the user did not trigger.
// On Android, prefer Play Services FusedLocationProviderClient (GPS + Wi-Fi +
// cell fusion) over the raw platform LocationManager for more reliable fixes.
Geolocation.setRNConfiguration({
  skipPermissionRequests: true,
  authorizationLevel: 'whenInUse',
  ...(Platform.OS === 'android' ? { locationProvider: 'playServices' as const } : {}),
});

export interface Coordinates {
  latitude: number;
  longitude: number;
}

export interface ReverseGeocodeResult {
  city?: string | null;
  district?: string | null;
  /**
   * The revenue/administrative district (`subAdminArea` on Android, `subAdministrativeArea` on
   * iOS). Distinct from `district`, which is the sub-locality: for a taluk town such as Lalgudi,
   * `district` is "Lalgudi" while this is "Tiruchirappalli" — the value coverage is keyed on.
   */
  adminDistrict?: string | null;
  region?: string | null;
  postalCode?: string | null;
  street?: string | null;
  name?: string | null;
}

/**
 * Foreground location grant state.
 * - `granted` — the app may read position at full precision.
 * - `approximate` — the OS granted coarse location only (Android 12+ "Approximate", iOS 14+
 *   "Precise" switched off). Position reads work, but at neighbourhood accuracy; the app offers an
 *   in-app upgrade instead of treating this as a denial.
 * - `denied` — refused, but the OS may still show the dialog on a later request (Android).
 * - `blocked` — refused permanently (iOS denied/restricted, or Android "don't ask again");
 *   the OS will not prompt again and the only recovery is the Settings app.
 * - `undetermined` — not asked yet.
 * - `unavailable` — the native permission layer could not answer (e.g. timeout).
 */
export type LocationAccess =
  | 'granted'
  | 'approximate'
  | 'denied'
  | 'blocked'
  | 'undetermined'
  | 'unavailable';

/**
 * Precision of a granted fix. Neither OS lets an app remove the Precise/Approximate choice:
 * - Android 12+ shows it whenever fine location is requested; picking Approximate grants coarse
 *   only and drops fine, so the app declares both and detects the coarse-only grant.
 * - iOS 14+ keeps its own "Precise" switch inside the system dialog; `reduced` means the user
 *   turned it off and the fix is kilometre-scale until the temporary full-accuracy sheet is
 *   accepted.
 * `unavailable` means there is no grant to measure.
 */
export type AccuracyAuthorization = 'full' | 'reduced' | 'unavailable';

interface NativeGeocoder {
  reverseGeocode(
    latitude: number,
    longitude: number,
  ): Promise<ReverseGeocodeResult | null>;
  getLocationAuthorizationStatus?: () => Promise<LocationAccess>;
  /** iOS 14+: "full" | "reduced", or "unavailable" without a grant. */
  getLocationAccuracyAuthorization?: () => Promise<AccuracyAuthorization>;
  /** iOS 14+: system "Allow precise location?" sheet when the grant is reduced accuracy. */
  requestFullAccuracy?: () => Promise<AccuracyAuthorization>;
  isLocationServicesEnabled?: () => Promise<boolean>;
  /** Android: show the OS "Turn on location" dialog. iOS: resolves the current switch only. */
  requestEnableLocation?: () => Promise<EnableLocationResult>;
  geocodeAddress?: (address: string) => Promise<Coordinates | null>;
}

const nativeGeocoder = (NativeModules as { FaazioGeocoder?: NativeGeocoder })
  .FaazioGeocoder;

export function isReverseGeocodingAvailable(): boolean {
  return Boolean(nativeGeocoder?.reverseGeocode);
}

/**
 * Current authorization — never prompts. On Android either grant (fine or coarse) counts as
 * "granted"; call `getLocationAccuracyAuthorization` to tell a coarse-only grant apart.
 */
export async function getLocationAuthorizationStatus(): Promise<LocationAccess> {
  if (Platform.OS === 'android') {
    const [fine, coarse] = await Promise.all([
      PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION),
      PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION),
    ]);
    return fine || coarse ? 'granted' : 'undetermined';
  }

  if (!nativeGeocoder?.getLocationAuthorizationStatus) return 'unavailable';
  try {
    return await nativeGeocoder.getLocationAuthorizationStatus();
  } catch {
    return 'unavailable';
  }
}

/**
 * Precision of the current grant — never prompts. Android: coarse granted without fine is the
 * "Approximate" choice from the Android 12+ dialog. iOS: CoreLocation's accuracy authorization.
 */
export async function getLocationAccuracyAuthorization(): Promise<AccuracyAuthorization> {
  if (Platform.OS === 'android') {
    try {
      const [fine, coarse] = await Promise.all([
        PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION),
        PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION),
      ]);
      if (fine) return 'full';
      return coarse ? 'reduced' : 'unavailable';
    } catch {
      return 'unavailable';
    }
  }

  if (!nativeGeocoder?.getLocationAccuracyAuthorization) return 'unavailable';
  try {
    return await nativeGeocoder.getLocationAccuracyAuthorization();
  } catch {
    return 'unavailable';
  }
}

/**
 * OS "Location Services" master switch — separate from this app's runtime grant. With it off no
 * fix is possible at all, so callers must fall back to manual entry instead of trusting the last
 * stored coordinate. A missing native method (older shell) is reported as `true` because the app
 * grant check alone is still meaningful.
 */
export async function isLocationServicesEnabled(): Promise<boolean> {
  // Preview builds report "enabled" so no OS permission surface is involved on a demo phone.
  if (previewBridge()) return true;
  if (!nativeGeocoder?.isLocationServicesEnabled) {
    // Android always has the permission API available; the master switch is unknown without it.
    if (Platform.OS === 'android') {
      return (await getLocationAuthorizationStatus()) !== 'undetermined';
    }
    return true;
  }
  try {
    return await nativeGeocoder.isLocationServicesEnabled();
  } catch {
    return false;
  }
}

/** How long a first-time iOS authorization prompt may stay unanswered before we stop waiting. */
const IOS_AUTHORIZATION_TIMEOUT_MS = 60_000;

/**
 * Ask the OS to turn Location Services on. On Android this opens the system "Turn on location"
 * dialog (Play Services resolution); on iOS the OS exposes no programmatic toggle, so it resolves
 * the current switch and the caller must direct the user to Settings.
 *
 * - `enabled` — location is on afterwards;
 * - `cancelled` — the user dismissed the Android system dialog and it is still off;
 * - `unavailable` — no dialog could be shown (iOS, or no foreground Activity).
 */
export type EnableLocationResult = 'enabled' | 'cancelled' | 'unavailable';

export async function requestEnableLocation(): Promise<EnableLocationResult> {
  if (!nativeGeocoder?.requestEnableLocation) {
    return (await isLocationServicesEnabled()) ? 'enabled' : 'unavailable';
  }
  try {
    const status = await nativeGeocoder.requestEnableLocation();
    if (status === 'enabled' || status === 'cancelled') return status;
    return 'unavailable';
  } catch {
    return (await isLocationServicesEnabled()) ? 'enabled' : 'unavailable';
  }
}

/**
 * Try to upgrade a coarse ("Approximate") grant to precise location.
 *
 * - iOS 14+: the "Precise" switch lives inside the system dialog and cannot be removed, so when
 *   it is off CoreLocation answers with reduced accuracy. Asking for temporary full accuracy shows
 *   the second system sheet configured by `NSLocationTemporaryUsageDescriptionDictionary` (purpose
 *   key `FaazioPreciseLocation`).
 * - Android 12+: the OS re-shows the Precise/Approximate dialog when fine location is requested
 *   again; after the user has declined fine twice the system stops prompting, and only the
 *   Settings app can upgrade it — the caller's sheet offers that path.
 *
 * Never throws: a reduced fix still works, so the grant must not fail over the upgrade sheet.
 */
export async function requestPreciseAccuracy(): Promise<AccuracyAuthorization> {
  if (Platform.OS === 'android') {
    try {
      const current = await getLocationAccuracyAuthorization();
      if (current !== 'reduced') return current;
      const result = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
      );
      if (result === PermissionsAndroid.RESULTS.GRANTED) return 'full';
      return await getLocationAccuracyAuthorization();
    } catch {
      return 'unavailable';
    }
  }

  if (!nativeGeocoder?.requestFullAccuracy) return 'unavailable';
  try {
    const current =
      (await nativeGeocoder.getLocationAccuracyAuthorization?.()) ?? 'full';
    if (current !== 'reduced') return current;
    return await nativeGeocoder.requestFullAccuracy();
  } catch {
    return 'unavailable';
  }
}

/**
 * Ask the OS for foreground location access and report why it could not be granted.
 * The caller must show its own consent copy before invoking this.
 *
 * iOS only exposes the system dialog while the status is `notDetermined`. Once the user has
 * picked "Don't Allow", re-calling `requestAuthorization` is a no-op (and the geolocation
 * library's callback never fires), so check the status first and return `blocked` instead of
 * hanging the caller.
 */
export async function requestLocationAccess(): Promise<LocationAccess> {
  if (Platform.OS === 'android') {
    const current = await getLocationAuthorizationStatus();
    if (current === 'granted') {
      return (await getLocationAccuracyAuthorization()) === 'reduced'
        ? 'approximate'
        : 'granted';
    }

    // Both permissions in one dialog, matching the manifest. Android 12+ shows its own
    // Precise/Approximate choice here — no app can remove it. Approximate grants coarse and
    // denies fine, so the coarse grant is what keeps the user's position readable.
    const results = await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
      PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION,
    ]);
    const fine = results[PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION];
    const coarse = results[PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION];
    if (fine === PermissionsAndroid.RESULTS.GRANTED) return 'granted';
    if (coarse === PermissionsAndroid.RESULTS.GRANTED) return 'approximate';
    if (
      fine === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN &&
      coarse === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN
    ) {
      return 'blocked';
    }
    return 'denied';
  }

  const current = await getLocationAuthorizationStatus();
  if (current === 'blocked') return current;
  if (current === 'granted') {
    return (await requestPreciseAccuracy()) === 'reduced'
      ? 'approximate'
      : 'granted';
  }

  const access = await new Promise<LocationAccess>((resolve) => {
    let settled = false;
    const finish = (result: LocationAccess) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const timer = setTimeout(
      () => finish('unavailable'),
      IOS_AUTHORIZATION_TIMEOUT_MS,
    );

    Geolocation.requestAuthorization(
      () => {
        clearTimeout(timer);
        finish('granted');
      },
      () => {
        clearTimeout(timer);
        // A denied/restricted status now means the dialog will never appear again.
        void getLocationAuthorizationStatus().then((status) =>
          finish(status === 'granted' ? 'blocked' : status),
        );
      },
    );
  });

  if (access !== 'granted') return access;
  return (await requestPreciseAccuracy()) === 'reduced' ? 'approximate' : 'granted';
}

/**
 * Ask the OS for foreground location access. Returns true when the user granted either precision
 * (a coarse-only "Approximate" grant still allows position reads; use
 * `getLocationAccuracyAuthorization` to tell it apart).
 * The caller must show its own consent copy before invoking this.
 */
export async function requestLocationPermission(): Promise<boolean> {
  // Preview builds never raise an OS permission dialog.
  if (previewBridge()) return true;
  const access = await requestLocationAccess();
  return access === 'granted' || access === 'approximate';
}

export interface PositionOptions {
  highAccuracy?: boolean;
  /** Accept a cached fix up to this age (ms). Coarse foreground polls use 10s. */
  maximumAge?: number;
  timeout?: number;
}

/**
 * The native Play Services manager keeps one mutable `mSingleLocationCallback` and removes it by
 * that field after a fix. Two overlapping one-shot requests therefore let the older callback null
 * the newer one, and the next result throws `Listener must not be null` (SIGABRT on Android).
 * Share one in-flight fix so only a single native request is registered at a time.
 */
let inFlightPosition: Promise<Coordinates> | null = null;

/** One-shot fix. Triggers the OS permission prompt when not yet granted. */
export function getCurrentPosition(
  options: PositionOptions = {},
): Promise<Coordinates> {
  // Preview build: fixed Lalgudi fix, no GPS provider, no permission path.
  const preview = previewBridge();
  if (preview) {
    return Promise.resolve({ latitude: preview.latitude, longitude: preview.longitude });
  }
  if (inFlightPosition) return inFlightPosition;
  const {
    highAccuracy = false,
    maximumAge = 60000,
    timeout = 15000,
  } = options;
  const request = new Promise<Coordinates>((resolve, reject) => {
    Geolocation.getCurrentPosition(
      (position) =>
        resolve({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
        }),
      (error) => reject(error),
      { enableHighAccuracy: highAccuracy, timeout, maximumAge },
    );
  });
  inFlightPosition = request.finally(() => {
    inFlightPosition = null;
  });
  return inFlightPosition;
}

/**
 * Best-effort current fix for explicit "use my location" actions.
 * 1) High-accuracy (GPS/fused), accepting a recent warm fix.
 * 2) On timeout/provider error, balanced/network accuracy fallback.
 */
export async function getBestEffortCurrentPosition(): Promise<Coordinates> {
  try {
    return await getCurrentPosition({
      highAccuracy: true,
      timeout: 10000,
      maximumAge: 15000,
    });
  } catch {
    return await getCurrentPosition({
      highAccuracy: false,
      timeout: 10000,
      maximumAge: 60000,
    });
  }
}

/** Accurate fix for an explicit "use my location" action (splash/onboarding/pin picker). */
export function getHighAccuracyPosition(): Promise<Coordinates> {
  return getBestEffortCurrentPosition();
}

/** Cheap foreground poll: network-assisted, tolerates a 10s-old cached fix. */
export function getCoarsePosition(): Promise<Coordinates> {
  return getCurrentPosition({
    highAccuracy: false,
    maximumAge: 10000,
    timeout: 10000,
  });
}

// Reverse-geocode cache, shared by every screen that geocodes. Results are bucketed into ~500 m
// cells so two fixes a few hundred metres apart reuse one lookup instead of burning two calls.
// A positive hit lives for a day (a building does not move); a failure is retried after a minute.
const GEOCODE_CELL_DEGREES = 0.0045;
const GEOCODE_HIT_TTL_MS = 24 * 60 * 60 * 1000;
const GEOCODE_MISS_TTL_MS = 60 * 1000;
const GEOCODE_CACHE_MAX = 300;

type GeocodeCacheEntry = { place: ReverseGeocodeResult | null; at: number };
const geocodeCache = new Map<string, GeocodeCacheEntry>();

function geocodeCell(latitude: number, longitude: number): string {
  return `${Math.round(latitude / GEOCODE_CELL_DEGREES)}:${Math.round(longitude / GEOCODE_CELL_DEGREES)}`;
}

function readGeocodeCache(key: string): ReverseGeocodeResult | null | undefined {
  const hit = geocodeCache.get(key);
  if (!hit) return undefined;
  const ttl = hit.place ? GEOCODE_HIT_TTL_MS : GEOCODE_MISS_TTL_MS;
  if (Date.now() - hit.at > ttl) {
    geocodeCache.delete(key);
    return undefined;
  }
  // Re-insert to mark it most recently used.
  geocodeCache.delete(key);
  geocodeCache.set(key, hit);
  return hit.place;
}

function writeGeocodeCache(key: string, place: ReverseGeocodeResult | null): void {
  geocodeCache.set(key, { place, at: Date.now() });
  if (geocodeCache.size > GEOCODE_CACHE_MAX) {
    const oldest = geocodeCache.keys().next().value;
    if (oldest) geocodeCache.delete(oldest);
  }
}

/** Best-effort reverse geocode; resolves `null` when unavailable. Cached per ~500 m cell. */
export async function reverseGeocode(
  latitude: number,
  longitude: number,
): Promise<ReverseGeocodeResult | null> {
  // Preview build only: the native module may be missing on a demo phone, so the preview bridge
  // answers the place its fixed fix belongs to. In production nothing sets it.
  const previewPlace = previewBridge()?.place;
  if (previewPlace) return previewPlace;
  if (!nativeGeocoder?.reverseGeocode) return null;
  const key = geocodeCell(latitude, longitude);
  const cached = readGeocodeCache(key);
  if (cached !== undefined) return cached;
  try {
    const place = await nativeGeocoder.reverseGeocode(latitude, longitude);
    writeGeocodeCache(key, place);
    return place;
  } catch {
    writeGeocodeCache(key, null);
    return null;
  }
}

/**
 * Best-effort forward geocode of an address string. Saved addresses are stored as text, so this is
 * how a selected saved address becomes the live nearby-feed origin. Resolves `null` when the
 * address cannot be resolved — callers must never invent coordinates.
 */
export async function geocodeAddress(
  address: string,
): Promise<Coordinates | null> {
  if (!nativeGeocoder?.geocodeAddress) return null;
  const trimmed = address.trim();
  if (!trimmed) return null;
  try {
    return await nativeGeocoder.geocodeAddress(trimmed);
  } catch {
    return null;
  }
}

/** Convenience: permission + fix + geocode in one call. */
export async function getCurrentAddress(): Promise<{
  coordinates: Coordinates;
  place: ReverseGeocodeResult | null;
} | null> {
  const granted = await requestLocationPermission();
  if (!granted) return null;

  const coordinates = await getCurrentPosition();
  const place = await reverseGeocode(coordinates.latitude, coordinates.longitude);
  return { coordinates, place };
}

/** Great-circle distance in metres (local helper; no dependency on the UI utils). */
export function distanceMeters(a: Coordinates, b: Coordinates): number {
  const toRad = (v: number) => (v * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.latitude)) *
      Math.cos(toRad(b.latitude)) *
      Math.sin(dLng / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}
