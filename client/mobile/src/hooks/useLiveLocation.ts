import { useEffect, useMemo } from 'react';
import { AppState, Platform } from 'react-native';
import {
  distanceMeters,
  getCoarsePosition,
  getHighAccuracyPosition,
  getLocationAccuracyAuthorization,
  getLocationAuthorizationStatus,
  isLocationServicesEnabled,
  requestEnableLocation,
  requestLocationAccess,
  reverseGeocode,
  type Coordinates,
} from '@/services/location';
import {
  formatPlace,
  useLocationStore,
  type LocationState,
} from '@/state/locationStore';
import { useAddressesStore } from '@/state/addressesStore';
import { findNearbySavedAddress } from '@/utils/addressProximity';

/** Foreground poll interval; background tracking is intentionally not used. */
const POLL_MS = 10_000;
const MOVE_THRESHOLD_M = 50;

function sameOrigin(a: Coordinates | null, b: Coordinates): boolean {
  return Boolean(a && distanceMeters(a, b) < MOVE_THRESHOLD_M);
}

function currentDevice(store: LocationState): Coordinates | null {
  const fix = store.deviceFix;
  if (!fix) return null;
  if (fix.latitude === 0 && fix.longitude === 0) return null;
  return { latitude: fix.latitude, longitude: fix.longitude };
}

/** Match a fix against the cached saved list (empty when it has not loaded — a safe no-match). */
function nearbyFor(coordinates: Coordinates) {
  return findNearbySavedAddress(
    coordinates,
    useAddressesStore.getState().addresses,
  );
}

/**
 * Reconcile the origin with a freshly read device position. When the user has not overridden the
 * origin, this adopts a saved address they are standing in (proximity auto-select) or follows the
 * device position. When they HAVE overridden, only `deviceFix` moves — the origin they chose stays.
 */
function applyDevicePosition(coordinates: Coordinates): void {
  useLocationStore.getState().syncActiveToDevice(nearbyFor(coordinates));
}

/**
 * Refresh the live fix. `prompt` = explicit user action (may show the OS dialog).
 *
 * Silent refreshes only run when permission was already granted AND Location
 * Services is on, so the app never prompts on launch and never pretends the last
 * stored coordinate is live while the OS master switch is off.
 */
export async function refreshLiveLocation(
  prompt = false,
): Promise<LocationRequestResult> {
  const store = useLocationStore.getState();
  if (!prompt && !store.permissionGranted) return 'denied';
  if (!prompt && !(await isLocationServicesEnabled())) {
    // Master switch off: no fix is possible. Surface it without wiping a chosen origin.
    store.setPermissionStatus('blocked', false, false);
    return 'blocked';
  }
  let approximate = false;
  if (prompt) {
    // Runtime permission first: the OS permission dialog is what a user expects to see, and a
    // settled grant keeps the later Play Services settings check unambiguous.
    const access = await requestLocationAccess();
    if (access !== 'granted' && access !== 'approximate') {
      store.setPermissionStatus(
        access === 'blocked' ? 'blocked' : 'denied',
        false,
        await isLocationServicesEnabled(),
      );
      store.setAccuracy('unavailable');
      return access === 'blocked' ? 'blocked' : 'denied';
    }
    // "Approximate" is still a usable coarse fix — keep it and let the caller offer the upgrade
    // sheet. Anything less would turn a legitimate grant into a dead end.
    approximate = access === 'approximate';
    store.setAccuracy(approximate ? 'reduced' : 'full');
    // Then the device Location master switch. Android shows its own "Turn on location" dialog.
    if (!(await isLocationServicesEnabled())) {
      const enableStatus = await requestEnableLocation();
      if (enableStatus !== 'enabled') {
        store.setPermissionStatus('idle', true, false);
        return 'services-off';
      }
    }
  }
  store.setLoading();
  try {
    // An explicit "use my location" prefers a GPS fix, but a timed-out high-accuracy provider
    // (indoors, flaky OEM GPS, Android 9 while switching providers) must not fail the whole action
    // when a network fix is available.
    const coordinates = prompt
      ? await getHighAccuracyPosition().catch(() => getCoarsePosition())
      : await getCoarsePosition();
    const previous = currentDevice(store);
    if (sameOrigin(previous, coordinates) && store.deviceFix?.address) {
      store.setDeviceFix({ coordinates });
      applyDevicePosition(coordinates);
      return approximate ? 'approximate' : 'ready';
    }
    const place = await reverseGeocode(
      coordinates.latitude,
      coordinates.longitude,
    );
    store.setDeviceFix({
      coordinates,
      place,
      address:
        formatPlace(place) ||
        `${coordinates.latitude.toFixed(4)}, ${coordinates.longitude.toFixed(4)}`,
    });
    applyDevicePosition(coordinates);
    return approximate ? 'approximate' : 'ready';
  } catch {
    if (prompt) store.setDenied();
    return 'failed';
  }
}

/**
 * Outcome of an explicit "use my location" request. `blocked` means the OS will
 * not show the permission dialog again (iOS denial / Android "don't ask again");
 * the caller must send the user to Settings instead of retrying the prompt.
 * `approximate` means the user kept the OS "Approximate" option: a coarse fix
 * was taken and stored, but doorstep-grade precision is missing until they
 * accept the precise-location upgrade.
 * `services-off` means the device Location master switch is off, so no fix is
 * possible until the user turns it on.
 */
export type LocationRequestResult =
  | 'ready'
  | 'approximate'
  | 'denied'
  | 'blocked'
  | 'services-off'
  | 'failed';

/**
 * Explicit consent + fix for onboarding/manual location. Requests the OS
 * permission and, when granted, resolves a high-accuracy fix and address.
 *
 * Strict order: runtime permission first, then the device Location master
 * switch. On Android an off switch shows the system "Turn on location" dialog
 * and, if accepted, the fix runs without another tap. On iOS the master switch
 * cannot be prompted, so it returns `services-off` for the screen's instructional
 * modal.
 *
 * This is also the "follow me again" action: it clears any saved/pinned override so the origin
 * tracks the device from here on.
 */
export async function requestAndRefreshLocation(): Promise<LocationRequestResult> {
  const store = useLocationStore.getState();
  store.setLoading();

  // iOS's global Location Services switch has no in-app prompt; send the user to the modal that
  // explains Settings. (Android is handled after the permission grant below.)
  if (Platform.OS === 'ios' && !(await isLocationServicesEnabled())) {
    return 'services-off';
  }

  // Step A — runtime permission first. A coarse-only "Approximate" grant is accepted: the fix
  // proceeds and the result tells the caller to offer the precise upgrade.
  const access = await requestLocationAccess();
  if (access !== 'granted' && access !== 'approximate') {
    store.setPermissionStatus(
      access === 'blocked' ? 'blocked' : 'denied',
      false,
      await isLocationServicesEnabled(),
    );
    return access === 'blocked' ? 'blocked' : 'denied';
  }
  store.setAccuracy(access === 'approximate' ? 'reduced' : 'full');

  // Step B — device Location master switch.
  if (!(await isLocationServicesEnabled())) {
    const enableStatus = await requestEnableLocation();
    if (enableStatus !== 'enabled') {
      store.setPermissionStatus('idle', true, false);
      return 'services-off';
    }
  }

  try {
    const coordinates = await getHighAccuracyPosition().catch(() =>
      getCoarsePosition(),
    );
    const place = await reverseGeocode(
      coordinates.latitude,
      coordinates.longitude,
    );
    store.setDeviceFix({
      coordinates,
      place,
      address:
        formatPlace(place) ||
        `${coordinates.latitude.toFixed(4)}, ${coordinates.longitude.toFixed(4)}`,
    });
    // An explicit "use my location" is the user asking to follow the device again.
    const latest = useLocationStore.getState();
    latest.adoptDeviceAsActive();
    latest.syncActiveToDevice(nearbyFor(coordinates));
    return access === 'approximate' ? 'approximate' : 'ready';
  } catch {
    store.setDenied();
    return 'failed';
  }
}

/**
 * Resume-time permission re-check. The user can grant/revoke location in the OS
 * Settings app while Faazio is backgrounded; on the next foreground the native
 * status is the truth, not the last persisted JS flag.
 *
 * - flip to granted → silent coarse fix (feeds re-sort from the new origin);
 * - flip to denied/blocked → nudge state for the Home banner (chosen origin kept);
 * - `undetermined`/`unavailable` → no state change (never invent a denial).
 */
async function reconcilePermissionOnResume(): Promise<void> {
  const store = useLocationStore.getState();
  try {
    const [access, servicesEnabled] = await Promise.all([
      getLocationAuthorizationStatus(),
      isLocationServicesEnabled(),
    ]);

    if (!servicesEnabled) {
      store.setPermissionStatus('blocked', false, false);
      return;
    }

    if (access === 'granted') {
      // The Precise/Approximate choice can be flipped in OS Settings while backgrounded, so the
      // accuracy view is refreshed here on every resume — not just at request time.
      store.setAccuracy(await getLocationAccuracyAuthorization());
      if (!store.permissionGranted) {
        // Newly granted outside the app: adopt it, then fetch silently.
        store.setPermissionStatus('idle', true, true);
        await refreshLiveLocation(false);
      } else {
        // Already granted: a cheap drift check keeps a moving user's origin fresh.
        await refreshLiveLocation(false);
      }
      return;
    }

    if (access === 'blocked') {
      store.setPermissionStatus('blocked', false, true);
      store.setAccuracy('unavailable');
      return;
    }

    if (access === 'denied') {
      store.setPermissionStatus('denied', false, true);
      store.setAccuracy('unavailable');
    }
  } finally {
    // The coverage gate holds the cold-start splash until the session's first fix attempt has
    // settled, so a persisted origin from a previous run cannot decide coverage by itself.
    // Idempotent: only the first attempt of the session is recorded.
    store.markFixAttempt();
  }
}

/**
 * Mount once at the app root. Hydrates the persisted fix, re-checks permission on
 * every foreground, then polls while the app is in the foreground. Unmount/
 * background clears the interval.
 */
export function useLiveLocation(enabled = true): void {
  const hydrate = useLocationStore((s) => s.hydrate);
  const status = useLocationStore((s) => s.status);
  const permissionGranted = useLocationStore((s) => s.permissionGranted);
  const servicesEnabled = useLocationStore((s) => s.servicesEnabled);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  // Resume re-check runs regardless of the current grant, so a user who fixed
  // permission in Settings is detected without a restart. It also covers the
  // first mount, which catches a grant made while the app was killed.
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const check = () => {
      if (cancelled || AppState.currentState !== 'active') return;
      void reconcilePermissionOnResume();
    };
    check();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') check();
    });
    return () => {
      cancelled = true;
      sub.remove();
    };
  }, [enabled]);

  // Silent foreground poll. This runs even when the user picked a saved address elsewhere: the
  // device position must stay current so the checkout distance guardrail can compare the two.
  const shouldPoll =
    enabled &&
    permissionGranted &&
    servicesEnabled &&
    (status === 'ready' || status === 'loading' || status === 'idle');

  useEffect(() => {
    if (!shouldPoll) return;
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;

    const tick = () => {
      if (cancelled || AppState.currentState !== 'active') return;
      void refreshLiveLocation(false);
    };

    tick();
    timer = setInterval(tick, POLL_MS);

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [shouldPoll]);
}

/** Stable active origin (null until one exists); safe to use in useMemo deps. */
export function useLiveOrigin(): Coordinates | null {
  const status = useLocationStore((s) => s.status);
  const latitude = useLocationStore((s) => s.activeLocation?.latitude);
  const longitude = useLocationStore((s) => s.activeLocation?.longitude);
  return useMemo(
    () =>
      status === 'ready' &&
      typeof latitude === 'number' &&
      typeof longitude === 'number' &&
      !(latitude === 0 && longitude === 0)
        ? { latitude, longitude }
        : null,
    [status, latitude, longitude],
  );
}

/** Stable hardware position (null until a fix exists) — for the distance guardrail only. */
export function useDeviceFix(): Coordinates | null {
  const latitude = useLocationStore((s) => s.deviceFix?.latitude);
  const longitude = useLocationStore((s) => s.deviceFix?.longitude);
  return useMemo(
    () =>
      typeof latitude === 'number' &&
      typeof longitude === 'number' &&
      !(latitude === 0 && longitude === 0)
        ? { latitude, longitude }
        : null,
    [latitude, longitude],
  );
}
