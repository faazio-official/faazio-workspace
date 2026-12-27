import type { NavigationProp } from '@react-navigation/native';
import { gateway } from '@/services/api/GatewayClient';
import type {
  DeliveryPartnerStackParamList,
  FaceGateMode,
  FaceGateOrigin,
} from '@/features/delivery-partner/navigation';
import { resetToTab } from '@/features/delivery-partner/navigationRoutes';

/** Outcome of reading the server-owned gate state before entering the cockpit. */
export type FaceGateResolution =
  | { kind: 'gate'; mode: FaceGateMode }
  | { kind: 'clear' }
  | { kind: 'unreachable' }
  | { kind: 'error' };

/**
 * The face gate in front of the cockpit.
 *
 * `GET /delivery/face/status` decides which mode the rider sees: a rider with no enrolled
 * embedding must enroll before the cockpit unlocks, and an enrolled rider verifies whenever the
 * server arms a check (`face_check_required`, e.g. shift start or a between-order check). A
 * registered rider with no armed check goes straight into the cockpit.
 *
 * The status read is NOT fail-open any more (0241). A network error used to let the app fall
 * straight into the cockpit, so a rider behind a captive portal skipped the gate entirely. The
 * caller now gets `unreachable` back and decides: an already-active trip keeps running, while a
 * fresh shift asks for a connection instead of skipping verification.
 */
export async function resolveFaceGateMode(): Promise<FaceGateResolution> {
  try {
    const status = await gateway.getDeliveryFaceStatus();
    if (!status.registered) {
      return { kind: 'gate', mode: 'REGISTER' };
    }
    if (status.faceCheckRequired) {
      return { kind: 'gate', mode: 'VERIFY' };
    }
    return { kind: 'clear' };
  } catch {
    return { kind: 'unreachable' };
  }
}

/** Reset onto the gate so no authenticated screen is reachable behind it. */
export function openFaceGate(
  navigation: NavigationProp<DeliveryPartnerStackParamList>,
  mode: FaceGateMode,
  origin: FaceGateOrigin,
  orderId?: string,
): void {
  navigation.reset({
    index: 0,
    routes: [{ name: 'FaceGate', params: { mode, origin, orderId } }],
  });
}

/**
 * Authenticated entry: gate first when the status is readable. When the status is unreachable,
 * an active trip keeps running (food in hand is never stranded) but a fresh shift shows why it
 * is waiting instead of silently skipping verification.
 */
export async function enterCockpitAfterAuth(
  navigation: NavigationProp<DeliveryPartnerStackParamList>,
): Promise<void> {
  const resolved = await resolveFaceGateMode();
  if (resolved.kind === 'gate') {
    openFaceGate(navigation, resolved.mode, 'LOGIN');
    return;
  }
  if (resolved.kind === 'unreachable' || resolved.kind === 'error') {
    // Fail closed: an unreadable status never falls through to the cockpit. The gate itself has
    // Back / Support escapes, so the rider is not trapped, but no offers or tabs unlock.
    openFaceGate(navigation, 'VERIFY', 'LOGIN');
    return;
  }
  resetToTab(navigation, 'Feed');
}

/** Post-verify destination: the cockpit, or the trip the rider just accepted. */
export function leaveFaceGate(
  navigation: NavigationProp<DeliveryPartnerStackParamList>,
  origin: FaceGateOrigin,
  orderId?: string,
): void {
  if (origin === 'ORDER_ACCEPT' && orderId) {
    navigation.reset({
      index: 1,
      routes: [
        { name: 'Main', params: { screen: 'Feed' } },
        { name: 'OrderDetails', params: { orderId } },
      ],
    });
    return;
  }
  resetToTab(navigation, 'Feed');
}

/**
 * Whether the app may accept a NEW offer right now. A gate that is up (or whose state could not
 * be read) blocks new offers: the rider can still finish an active drop, but never take on a
 * fresh job unverified.
 */
export function allowsNewOffers(
  status: { registered: boolean; faceCheckRequired?: boolean } | null,
): boolean {
  if (!status) return false;
  if (status.faceCheckRequired) return false;
  return status.registered;
}
