import { useEffect } from 'react';
import { Alert, AppState, Platform } from 'react-native';
import { gateway } from '@/services/api/GatewayClient';
import { getCoarsePosition, requestLocationPermission } from '@/services/location';
import {
  loadIOSBackgroundConsent,
  saveIOSBackgroundConsent,
  startIOSBackgroundLocation,
  stopIOSBackgroundLocation,
} from '@/services/deliveryBackgroundLocation';
import {
  setDeliveryTrackingActiveOrder,
  startDeliveryTracking,
  stopDeliveryTracking,
} from '@/services/deliveryTracking';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { useGoOnlineGateStore } from '@/delivery/goOnlineGateStore';

/** Active-leg cadence: 5–10 s (7 s balanced) while carrying an order. */
export const ACTIVE_HEARTBEAT_MS = 7_000;
/** Online & idle cadence: 2 minutes. */
export const IDLE_HEARTBEAT_MS = 120_000;

/** Dynamic GPS interval: 7 s while an order is active, 2 minutes online & idle (0258). */
export function heartbeatIntervalMs(hasActiveOrder: boolean): number {
  return hasActiveOrder ? ACTIVE_HEARTBEAT_MS : IDLE_HEARTBEAT_MS;
}

let heartbeat: ReturnType<typeof setTimeout> | null = null;
let heartbeatRunning = false;

function stopHeartbeat() {
  heartbeatRunning = false;
  if (heartbeat) {
    clearTimeout(heartbeat);
    heartbeat = null;
  }
}

/** Minimum gap between presence reconciliations triggered by successful heartbeats. */
export const PRESENCE_SYNC_MS = 30_000;

let lastPresenceCheck = 0;
let presenceCheckInFlight = false;
let forcedOfflineAlertKey: string | null = null;

function stopTrackingForForcedOffline() {
  stopHeartbeat();
  stopIOSBackgroundLocation();
  void stopDeliveryTracking();
}

/**
 * Reconcile local presence with the server (admin suspend, ghost sweep, inactivity). Safe to call
 * anywhere; throttle by default and pass `force` on foreground or a failed heartbeat.
 */
export async function syncDeliveryPresence(force = false): Promise<void> {
  if (presenceCheckInFlight) return;
  if (!force && Date.now() - lastPresenceCheck < PRESENCE_SYNC_MS) return;
  presenceCheckInFlight = true;
  try {
    const me = await gateway.getDeliveryPartnerMe();
    lastPresenceCheck = Date.now();
    const store = useDeliveryPartnerStore.getState();
    if (me.status !== 'ACTIVE') {
      const key = `status:${me.status}`;
      store.setOnline(false);
      stopTrackingForForcedOffline();
      if (forcedOfflineAlertKey !== key) {
        forcedOfflineAlertKey = key;
        const suspended = me.status === 'SUSPENDED';
        Alert.alert(
          suspended ? 'Account suspended' : 'Account unavailable',
          me.rejectionReason ??
            (suspended
              ? 'Your account has been suspended. Contact support for help.'
              : 'Your account is not active right now. Contact support for help.'),
        );
      }
      return;
    }
    if (store.online && !me.isAvailable) {
      store.setOnline(false);
      stopTrackingForForcedOffline();
      if (forcedOfflineAlertKey !== 'inactivity') {
        forcedOfflineAlertKey = 'inactivity';
        Alert.alert(
          'Set offline due to inactivity',
          'Your shift was ended because no location update reached the server. Go online again when you are ready.',
        );
      }
      return;
    }
    if (me.isAvailable) forcedOfflineAlertKey = null;
  } catch {
    // Best-effort: the next beat or foreground event retries.
  } finally {
    presenceCheckInFlight = false;
  }
}

async function sendHeartbeat() {
  if (AppState.currentState !== 'active') return;
  try {
    const fix = await getCoarsePosition();
    await gateway.sendDeliveryHeartbeat(fix.latitude, fix.longitude);
    void syncDeliveryPresence();
  } catch {
    // A missed heartbeat is non-fatal: the Valkey key expires and dispatch skips this rider.
    // Reconcile right away so a server-side suspension or sweep surfaces instead of lingering.
    void syncDeliveryPresence(true);
  }
}

function scheduleHeartbeat() {
  if (!heartbeatRunning) return;
  const active = Boolean(useDeliveryPartnerStore.getState().activeOrder);
  heartbeat = setTimeout(() => {
    void sendHeartbeat().finally(() => scheduleHeartbeat());
  }, heartbeatIntervalMs(active));
}

function startHeartbeat() {
  stopHeartbeat();
  heartbeatRunning = true;
  void sendHeartbeat();
  scheduleHeartbeat();
}

function confirmIOSBackground(): Promise<boolean> {
  if (Platform.OS !== 'ios') return Promise.resolve(false);
  return new Promise((resolve) => {
    Alert.alert(
      'Keep offers coming',
      'Faazio needs background location while you are online so dispatch can still find you when the app is not open. You can choose “Allow While Using” to stay foreground-only.',
      [
        { text: 'Not now', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Continue', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

/**
 * Toggle the rider's shift presence from anywhere in the app. The top bar on every page calls
 * this; the shared `useDeliveryShiftLifecycle` hook starts/stops the heartbeat and tracking.
 */
export async function toggleDeliveryOnline(next: boolean): Promise<void> {
  if (next) {
    const granted = await requestLocationPermission();
    if (!granted) {
      throw new Error('Location permission is required to go online.');
    }
    if (Platform.OS === 'ios') {
      const allowBackground = await confirmIOSBackground();
      useDeliveryPartnerStore.getState().setIosBackgroundAllowed(allowBackground);
      await saveIOSBackgroundConsent(allowBackground);
      if (allowBackground) startIOSBackgroundLocation({ prompt: true });
    }
    // Going online runs the ordered server gate; only READY flips presence. Every other outcome
    // is surfaced as the matching white bottom-sheet pop-up instead of a silent failure.
    let coords: { latitude?: number; longitude?: number } = {};
    try {
      coords = await getCoarsePosition();
    } catch {
      coords = {};
    }
    const result = await gateway.goDeliveryOnline({
      latitude: coords.latitude,
      longitude: coords.longitude,
    });
    if (result.status !== 'READY') {
      useGoOnlineGateStore.getState().setGate(result);
      return;
    }
    forcedOfflineAlertKey = null;
    useDeliveryPartnerStore.getState().setOnline(true);
    return;
  }
  const store = useDeliveryPartnerStore.getState();
  const hasActiveOrder = Boolean(store.activeOrder);
  if (hasActiveOrder) {
    const confirmed = await confirmOfflineWithActiveOrder();
    if (!confirmed) return;
  }
  if (!hasActiveOrder) {
    store.setIosBackgroundAllowed(false);
    stopIOSBackgroundLocation();
  }
  await gateway.setDeliveryAvailability(false);
  useDeliveryPartnerStore.getState().setOnline(false);
}

function confirmOfflineWithActiveOrder(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      'Go offline during an active delivery?',
      'You will stop receiving new offers, but location and trip tracking stay on until you finish or return this order.',
      [
        { text: 'Stay online', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Go offline', style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

/**
 * Beat once with the current fix and await the gateway write. The geofenced arrival/completion calls
 * (`AT_PICKUP`, `DELIVERED`, pickup OTP, handover OTP) refuse a rider whose stored fix is older than
 * the 2-minute cadence, so a rider tapping at the door beats first instead of being refused.
 * Best-effort, like the interval: a failed beat leaves the previous fix in place.
 */
export async function refreshDeliveryHeartbeat(): Promise<void> {
  await sendHeartbeat();
}

/**
 * Single owner of the online heartbeat + location tracking lifecycle. Mounted once at the app
 * root (`DeliveryPartnerApp`) so presence toggled from any page keeps dispatch updates running.
 */
export function useDeliveryShiftLifecycle() {
  const online = useDeliveryPartnerStore((s) => s.online);
  const activeOrder = useDeliveryPartnerStore((s) => s.activeOrder);
  const iosBackgroundAllowed = useDeliveryPartnerStore((s) => s.iosBackgroundAllowed);

  // Push the active-order cadence to the Android foreground service (7 s active, 120 s idle).
  useEffect(() => {
    void setDeliveryTrackingActiveOrder(online && Boolean(activeOrder));
  }, [activeOrder, online]);

  // Resume a previously-granted background consent after a cold start (no OS prompt).
  useEffect(() => {
    let active = true;
    void loadIOSBackgroundConsent().then((allowed) => {
      if (active) useDeliveryPartnerStore.getState().setIosBackgroundAllowed(allowed);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    // Going offline with an active order stops new offers (dispatch reads is_available) but keeps
    // the heartbeat and trip tracking alive until the delivery or return finishes.
    const shouldTrack = online || Boolean(activeOrder);
    if (!shouldTrack) {
      stopHeartbeat();
      stopIOSBackgroundLocation();
      void stopDeliveryTracking();
      return;
    }
    startHeartbeat();
    // Android owns background wakes natively; iOS uses the CoreLocation watch below.
    // The JS interval intentionally bails when the app is not active so the two never duplicate.
    void startDeliveryTracking();
    // Resume without prompting: the OS dialog is only raised by the explicit online toggle.
    if (iosBackgroundAllowed) startIOSBackgroundLocation({ prompt: false });
    return () => {
      stopHeartbeat();
      stopIOSBackgroundLocation();
      void stopDeliveryTracking();
    };
  }, [activeOrder, iosBackgroundAllowed, online]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void syncDeliveryPresence(true);
        if (online) void sendHeartbeat();
      }
    });
    return () => sub.remove();
  }, [online]);
}