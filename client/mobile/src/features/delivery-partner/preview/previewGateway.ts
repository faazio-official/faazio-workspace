/**
 * PREVIEW GATEWAY — replaces the delivery methods of the `gateway` singleton with the in-memory
 * `previewController`. Installed only by `index.delivery.preview.js`; the production entry never
 * imports this file, so none of these fixtures reach the production bundle.
 *
 * Every patched method keeps the real signature and return type, so screens cannot tell the
 * difference. Mutations are delegated to the controller, which is what makes the preview
 * interactive: accepting an offer really moves it into the active route, 4829 really advances the
 * pickup, and a delivered drop really credits the shift total.
 */
import { Image } from 'react-native';
import { gateway } from '@/services/api/GatewayClient';
import type { DeliveryCall, DeliveryPartnerRider, DeliveryStopStatus } from '@/services/api/GatewayClient';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { useAuthStore } from '@/state/authStore';
import { useCallStore } from '@/state/callStore';
import { installPreviewBridge } from '@/lib/previewBridge';
import {
  acceptOffer,
  activeOrders,
  assertPreviewOnline,
  completeRto,
  getPreviewState,
  heartbeat,
  initiateRto,
  markNotificationRead,
  markPaymentReceived,
  payoutSummary,
  rejectOffer,
  resendOtp,
  resetScenario,
  setCallStatus,
  setOnline,
  setScenario,
  unreadCount,
  updateProfile,
  updateStop,
  verifyDrop,
  verifyPickup,
  type PreviewState,
} from '../../../../data/delivery/previewController';
import { PREVIEW_PICKUP_OTP } from '../../../../data/delivery/route';
import { PREVIEW_UPI_ID } from '../../../../data/delivery/offers';

/** The fixed fix the preview GPS reports: Lalgudi, Tiruchirappalli. */
export const PREVIEW_COORDINATES = { latitude: 10.8765, longitude: 78.8185 } as const;

const KYC_SAMPLE = require('../../../../data/delivery/assets/kyc-sample.png');
const UPI_QR = require('../../../../data/delivery/assets/upi-qr.png');

const installedKey = '__FAZIO_DELIVERY_PREVIEW_INSTALLED__';

interface InstallGlobal {
  __FAZIO_DELIVERY_PREVIEW_INSTALLED__?: boolean;
}

function assetUri(asset: number | { uri: string }): string {
  return Image.resolveAssetSource(asset as number).uri;
}

function emptyAuthUser() {
  return {
    id: 'preview-rider-arjun',
    name: 'Arjun Kumar',
    email: 'arjun.kumar.preview@example.com',
  };
}

/**
 * Keeps the preview signed in: the navigator's keychain guard drops back to PhoneEntry as soon as
 * `isAuthenticated` flips false, and a sideloaded APK has no Keychain session at all. Patching the
 * auth actions (not the navigator) keeps `DeliveryPartnerNavigator.tsx` free of preview imports.
 */
function installPreviewSession() {
  const auth = useAuthStore as unknown as {
    getState: () => Record<string, unknown>;
    setState: (partial: Record<string, unknown>) => void;
  };
  auth.setState({
    isAuthenticated: true,
    hydrated: true,
    accessToken: 'preview-access-token',
    user: emptyAuthUser(),
    hydrate: async () => true,
    logout: async () => {},
    expireSession: () => {},
    deleteFirebaseIdentity: async () => {},
  });
  void auth.getState();
}

function seedStores(state: PreviewState) {
  const order = state.orders.find((row) => row.status !== 'ASSIGNED');
  useDeliveryPartnerStore.setState({
    phone: state.profile.phone,
    rider: state.profile,
    online: state.online,
    unread: unreadCount(),
    activeOrder: order ? { orderId: order.orderId, label: order.stops[0]?.label ?? 'Active delivery' } : null,
  });
  useCallStore.setState({
    phase: state.callStatus === 'ACTIVE' ? 'active' : state.callStatus === 'RINGING' ? 'ringing' : 'idle',
    call: state.call,
    orderId: state.call.orderId,
    peerLabel: 'Customer · masked line',
    connectedAt: state.callStatus === 'ACTIVE' ? Date.now() : null,
  });
}

/** Re-seeds the shared stores after every scenario jump so the header and tab badges follow along. */
function syncStores() {
  seedStores(getPreviewState());
}

function currentCall(): DeliveryCall {
  return getPreviewState().call;
}

/**
 * Patches the singleton. Safe to call twice — the second call is a no-op.
 */
export function installPreviewGateway(): void {
  const scope = globalThis as InstallGlobal;
  if (scope[installedKey]) return;
  scope[installedKey] = true;

  installPreviewBridge({
    latitude: PREVIEW_COORDINATES.latitude,
    longitude: PREVIEW_COORDINATES.longitude,
    documentSampleUri: assetUri(KYC_SAMPLE),
    qrImageUri: assetUri(UPI_QR),
  });
  installPreviewSession();

  const impls = {
    // ---------------------------------------------------------------- session / profile
    async registerDeliveryPartner(): Promise<DeliveryPartnerRider> {
      assertPreviewOnline();
      return getPreviewState().profile;
    },
    async getDeliveryPartnerMe(): Promise<DeliveryPartnerRider> {
      assertPreviewOnline();
      return getPreviewState().profile;
    },
    async updateDeliveryPartnerProfile(input: {
      email: string;
      vehicleType: DeliveryPartnerRider['vehicleType'];
      maxCapacity: number;
      hubZone: string;
    }): Promise<DeliveryPartnerRider> {
      assertPreviewOnline();
      return updateProfile(input);
    },
    async getDeliveryApplication(): Promise<unknown> {
      assertPreviewOnline();
      return getPreviewState().profile;
    },

    // ---------------------------------------------------------------- shift
    async getDeliveryShiftSummary() {
      assertPreviewOnline();
      return getPreviewState().shiftSummary;
    },
    async setDeliveryAvailability(available: boolean): Promise<{ available: boolean }> {
      assertPreviewOnline();
      setOnline(available);
      useDeliveryPartnerStore.setState({ online: available, rider: getPreviewState().profile });
      return { available };
    },
    async sendDeliveryHeartbeat(): Promise<void> {
      heartbeat();
    },

    // ---------------------------------------------------------------- offers / route
    async getActiveDeliveryOrders() {
      assertPreviewOnline();
      syncStores();
      return getPreviewState().orders;
    },
    async getDeliveryRoute(deliveryId: string) {
      assertPreviewOnline();
      const order = getPreviewState().orders.find((row) => row.orderId === deliveryId);
      if (!order) throw new Error('Preview: that delivery is no longer on your route.');
      return order;
    },
    async acceptDeliveryOrder(orderId: string) {
      assertPreviewOnline();
      const order = acceptOffer(orderId);
      syncStores();
      return order;
    },
    async rejectDeliveryOrder(): Promise<{ reassigned: boolean }> {
      assertPreviewOnline();
      const pending = getPreviewState().orders.find((row) => row.status === 'ASSIGNED');
      if (pending) rejectOffer(pending.orderId);
      syncStores();
      return { reassigned: true };
    },
    async updateDeliveryStop(stopId: string, status: DeliveryStopStatus, failureReason = '') {
      assertPreviewOnline();
      const order = updateStop(stopId, status, failureReason);
      syncStores();
      return order;
    },
    async verifyDeliveryOtp(stopId: string, otp: string) {
      assertPreviewOnline();
      const order = verifyDrop(stopId, otp);
      syncStores();
      return order;
    },
    async verifyDeliveryPickup(stopId: string, otp: string) {
      assertPreviewOnline();
      const order = verifyPickup(stopId, otp);
      syncStores();
      return order;
    },
    async markDeliveryPaymentReceived(orderId: string) {
      assertPreviewOnline();
      const order = markPaymentReceived(orderId);
      syncStores();
      return order;
    },
    async resendDeliveryOtp(orderId: string, stopId: string) {
      assertPreviewOnline();
      const reissued = resendOtp(stopId);
      return { orderId, stopId, expiresAt: reissued.expiresAt, notified: reissued.notified };
    },
    async initiateDeliveryRTO(orderId: string, reason: string) {
      assertPreviewOnline();
      const order = initiateRto(orderId, reason);
      syncStores();
      return order;
    },
    async completeDeliveryRTO(orderId: string) {
      assertPreviewOnline();
      const order = completeRto(orderId);
      syncStores();
      return order;
    },
    async getDeliveryUpipQr(): Promise<{ qrUrl: string; assetId?: string }> {
      assertPreviewOnline();
      const bridge = (globalThis as { __FAZIO_DELIVERY_PREVIEW__?: { qrImageUri: string } }).__FAZIO_DELIVERY_PREVIEW__;
      return { qrUrl: bridge?.qrImageUri ?? assetUri(UPI_QR), assetId: PREVIEW_UPI_ID };
    },

    // ---------------------------------------------------------------- money
    async getDeliveryPayouts(limit = 30) {
      assertPreviewOnline();
      return getPreviewState().payouts.slice(0, limit);
    },
    async getDeliveryPayoutsSummary() {
      assertPreviewOnline();
      return payoutSummary();
    },
    async getDeliveryPayoutSettings() {
      assertPreviewOnline();
      return getPreviewState().rateCard;
    },

    // ---------------------------------------------------------------- notifications
    async getNotifications() {
      assertPreviewOnline();
      return getPreviewState().notifications;
    },
    async getUnreadNotificationCount(): Promise<number> {
      assertPreviewOnline();
      return unreadCount();
    },
    async markNotificationRead(id: string): Promise<void> {
      markNotificationRead(id);
      useDeliveryPartnerStore.setState({ unread: unreadCount() });
    },

    // ---------------------------------------------------------------- calls
    async getActiveDeliveryCall(): Promise<DeliveryCall | null> {
      return currentCall();
    },
    async getDeliveryCall(): Promise<DeliveryCall> {
      return currentCall();
    },
    async ackDeliveryCallRinging(): Promise<DeliveryCall> {
      setCallStatus('ACTIVE');
      syncStores();
      return currentCall();
    },
    async joinDeliveryCall(): Promise<DeliveryCall> {
      setCallStatus('ACTIVE');
      syncStores();
      return currentCall();
    },
    async rejectDeliveryCall(): Promise<DeliveryCall> {
      setCallStatus('REJECTED');
      syncStores();
      return currentCall();
    },
    async endDeliveryCall(): Promise<DeliveryCall> {
      setCallStatus('ENDED');
      syncStores();
      return currentCall();
    },
    async fallbackDeliveryCall(): Promise<DeliveryCall> {
      assertPreviewOnline();
      return currentCall();
    },

    // ---------------------------------------------------------------- documents / telemetry
    async uploadSellerDocument(uri: string, ownerId: string): Promise<{ key: string; assetId: string }> {
      assertPreviewOnline();
      return {
        key: `preview/kyc/${ownerId}/${uri.split('/').pop() ?? 'sample.jpg'}`,
        assetId: `preview-asset-${ownerId}`,
      };
    },
    async reportError(): Promise<void> {
      // Preview errors stay in the console; the gateway sink is not reachable from a mock build.
    },
  };

  Object.assign(gateway as unknown as Record<string, unknown>, impls);

  seedStores(getPreviewState());
  // The offer rail and every screen read this; it also drives the "back to phone entry" reset.
  useDeliveryPartnerStore.setState({ unread: unreadCount() });
}

/** Scenario helpers the rail calls; exported here so the rail imports one module. */
export const previewControls = {
  getState: getPreviewState,
  setScenario,
  reset: resetScenario,
  setOnline,
  setCallStatus,
  unreadCount,
  payoutSummary,
  /** Right answer for a sheet the reviewer is driving by hand. */
  pickupOtp: PREVIEW_PICKUP_OTP,
  activeOrders,
};
