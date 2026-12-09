import type { NavigationProp } from '@react-navigation/native';
import { gateway } from '@/services/api/GatewayClient';
import type {
  DeliveryPartnerStackParamList,
  FaceGateMode,
  FaceGateOrigin,
} from '@/features/delivery-partner/navigation';
import { resetToTab } from '@/features/delivery-partner/navigationRoutes';

/**
 * The face gate in front of the cockpit.
 *
 * `GET /delivery/face/status` decides which mode the rider sees. A rider with no enrolled
 * embedding must enroll before the cockpit unlocks; an enrolled rider re-verifies on every
 * session and again after accepting an offer.
 *
 * The status read fail-open on a network error: a rider in a lift with two bars must not be locked
 * out of a live shift. A dead token is a different case — GatewayClient clears the session and the
 * navigator returns to phone entry on its own.
 */
export async function resolveFaceGateMode(): Promise<FaceGateMode | null> {
  try {
    const status = await gateway.getDeliveryFaceStatus();
    return status.registered ? 'VERIFY' : 'REGISTER';
  } catch {
    return null;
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
 * Authenticated entry: gate first when the status is readable, otherwise fall through to the
 * cockpit. Called by phone OTP, submission success and session resume.
 */
export async function enterCockpitAfterAuth(
  navigation: NavigationProp<DeliveryPartnerStackParamList>,
): Promise<void> {
  const mode = await resolveFaceGateMode();
  if (mode) {
    openFaceGate(navigation, mode, 'LOGIN');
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
