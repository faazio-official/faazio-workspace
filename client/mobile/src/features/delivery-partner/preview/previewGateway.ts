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
import { gateway, GatewayHttpError } from '@/services/api/GatewayClient';
import type {
  DeliveryCall,
  DeliveryFaceStatus,
  DeliveryFaceVerification,
  DeliveryPartnerRider,
  DeliverySlotBooking,
  DeliverySlotRef,
  DeliverySlotView,
  DeliveryStopStatus,
  DeliveryZoneResolution,
} from '@/services/api/GatewayClient';
import { readSimulationEmbedding } from '@/delivery/face/simulation';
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

/**
 * The preview's zone ring: a real-looking boundary around the preview fix, so the embedded zone
 * map draws a polygon in the preview APK. The production ring comes from the gateway's H3 cells.
 */
const PREVIEW_ZONE_POLYGON = Array.from({ length: 12 }, (_, index) => {
  const angle = (index / 12) * Math.PI * 2;
  return {
    latitude: PREVIEW_COORDINATES.latitude + Math.sin(angle) * 0.035,
    longitude: PREVIEW_COORDINATES.longitude + Math.cos(angle) * 0.035,
  };
});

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
 * On-device face gate, preview edition (0203). The enrolled vector really is stored and compared,
 * so a register → match flow behaves like the server; only the threshold's verdict is local.
 */
const FACE_MATCH_THRESHOLD = 0.72; // mirrors `FaceMatchThreshold` in server/gateway/internal/delivery/face.go
const previewFace: { vector: readonly number[] | null; lastVerifiedAt?: string } = {
  vector: null,
  lastVerifiedAt: undefined,
};

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < n; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / Math.sqrt(normA * normB);
}

/** Shift slots, preview edition (0204): three IST days, peak demand at lunch and dinner. */
const PREVIEW_SLOT_HOURS = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22];
const PREVIEW_FULL_SLOTS = new Set(['0:13', '1:20']);
const previewBookedHours = new Set<string>();

function previewIstDate(daysAhead: number): string {
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000 + daysAhead * 24 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

function previewSlotGrid(): DeliverySlotView[] {
  const slots: DeliverySlotView[] = [];
  for (let day = 0; day < 3; day += 1) {
    const date = previewIstDate(day);
    for (const hour of PREVIEW_SLOT_HOURS) {
      const key = `${date}:${hour}`;
      // Mirrors the `slot_peak_hours` default in 0204 ({11,12,13,18,19,20,21}).
      const peak = hour >= 11 && hour <= 13 ? true : hour >= 18 && hour <= 21;
      const status: DeliverySlotView['status'] = PREVIEW_FULL_SLOTS.has(`${day}:${hour}`)
        ? 'FULL'
        : previewBookedHours.has(key)
          ? 'BOOKED'
          : 'AVAILABLE';
      slots.push({
        date,
        hour,
        label: `${String(hour).padStart(2, '0')}:00–${String(hour + 1).padStart(2, '0')}:00`,
        demand: peak ? 'PEAK' : 'STANDARD',
        status,
        payoutMinPaisa: peak ? 11000 : 8500,
        payoutMaxPaisa: peak ? 16500 : 12500,
      });
    }
  }
  return slots;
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
    // The preview place belongs to the preview fix, so the locked address fields fill in a build
    // whose demo phone has no native geocoder.
    place: {
      name: 'Bharathi Street',
      street: 'Bharathi Street',
      city: 'Lalgudi',
      adminDistrict: 'Tiruchirappalli',
      postalCode: '621601',
    },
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
    async resolveDeliveryZone(): Promise<DeliveryZoneResolution> {
      assertPreviewOnline();
      return {
        matched: true,
        stateCode: 'TN',
        stateName: 'Tamil Nadu',
        districtCode: 'TTC',
        zoneCode: 'TTC',
        zoneName: 'Tiruchirappalli',
        city: 'Tiruchirappalli',
        polygon: PREVIEW_ZONE_POLYGON,
        nearestZones: [],
      };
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

    // ---------------------------------------------------------------- face gate / shift slots
    // 0241: the challenge nonce is required by the real gateway on register and verify, so the
    // preview answers one too (a single-use nonce, no server round trip).
    async getDeliveryFaceChallenge(): Promise<{
      nonce: string;
      challengeType: 'BLINK' | 'TURN_LEFT' | 'TURN_RIGHT';
      prompt: string;
      expiresAt: string;
    }> {
      assertPreviewOnline();
      const nonce = `preview-${Date.now()}`;
      return {
        nonce,
        challengeType: 'BLINK',
        prompt: 'Blink once',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
    },

    async getDeliveryFaceStatus(): Promise<DeliveryFaceStatus> {
      assertPreviewOnline();
      return { registered: previewFace.vector !== null, lastVerifiedAt: previewFace.lastVerifiedAt };
    },
    async registerDeliveryFace(embedding: readonly number[]) {
      assertPreviewOnline();
      if (previewFace.vector) {
        throw new GatewayHttpError(409, 'FACE_ALREADY_REGISTERED', 'A face is already enrolled on this account.');
      }
      previewFace.vector = embedding.slice();
      return { registered: true, registeredAt: new Date().toISOString() };
    },
    async verifyDeliveryFace(
      embedding: readonly number[],
      extra?: { livenessScore?: number; nonce?: string; pose?: 'FRONT' | 'LEFT' | 'RIGHT' },
    ): Promise<DeliveryFaceVerification> {
      assertPreviewOnline();
      if (!previewFace.vector) {
        throw new GatewayHttpError(409, 'FACE_NOT_REGISTERED', 'Enrol your face before checking in.');
      }
      const similarity = cosineSimilarity(embedding, previewFace.vector);
      // A sentinel carries no camera data; the preview reports the verdict it was asked for.
      const simulated = readSimulationEmbedding(embedding) ?? readSimulationEmbedding(previewFace.vector);
      const verified = simulated ? simulated === 'match' : similarity >= FACE_MATCH_THRESHOLD;
      if (!verified) {
        // 0241: the server answers 403 with the verdict body instead of throwing with the
        // raw score, so the gate renders the retry/penalty copy.
        return {
          ok: false,
          code: extra?.pose && extra.pose !== 'FRONT' ? 'RETRY_SOFT_FAIL' : 'HARD_FAIL_PENALTY',
          verified: false,
          retriesRemaining: 0,
        };
      }
      previewFace.lastVerifiedAt = new Date().toISOString();
      return {
        ok: true,
        verified: true,
        retriesRemaining: 0,
        similarity: Number((simulated ? 0.94 : similarity).toFixed(4)),
        verifiedAt: previewFace.lastVerifiedAt,
      };
    },
    async getDeliverySlotGrid() {
      assertPreviewOnline();
      return { slots: previewSlotGrid() };
    },
    async bookDeliverySlots(refs: DeliverySlotRef[]): Promise<DeliverySlotBooking> {
      assertPreviewOnline();
      const grid = previewSlotGrid();
      const wanted = refs.map((ref) => ({ ref, slot: grid.find((s) => s.date === ref.date && s.hour === ref.hour) }));
      if (wanted.some(({ slot }) => !slot || slot.status !== 'AVAILABLE')) {
        throw new GatewayHttpError(409, 'SLOT_UNAVAILABLE', 'Some of those hours were taken while you were choosing.');
      }
      for (const ref of refs) previewBookedHours.add(`${ref.date}:${ref.hour}`);
      for (const ref of refs) {
        const index = grid.findIndex((s) => s.date === ref.date && s.hour === ref.hour);
        if (index >= 0) grid[index] = { ...grid[index], status: 'BOOKED' };
      }
      return { booked: refs.length, slots: grid };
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
