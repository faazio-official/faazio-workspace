/**
 * PREVIEW CONTROLLER — the in-memory "server" behind the preview APK.
 *
 * Holds one mutable shift snapshot (orders, payouts, notifications, profile, call) and exposes the
 * transitions a reviewer taps through: accepting an offer moves it into the active route, the seller
 * code 4829 advances a pickup to PICKED_UP, marking a drop delivered credits that order's payout to
 * the shift total. Nothing here talks to the network and nothing outside `src/features/delivery-partner/
 * preview/` may import it.
 */
import type {
  DeliveryCall,
  DeliveryCallStatus,
  DeliveryOrder,
  DeliveryPartnerDetail,
  DeliveryPartnerStatus,
  DeliveryShiftSummary,
  DeliveryStop,
  DeliveryStopStatus,
  NotificationRecord,
  PayoutSettings,
  PayoutSummary,
  RiderPayout,
} from './types';
import type { PreviewScenarioDefinition, PreviewScenarioId } from './types';
import {
  buildCodRoute,
  buildPickupOtpRoute,
  buildPodRoute,
  buildRtoRoute,
  PREVIEW_DROP_OTP,
  PREVIEW_PICKUP_OTP,
} from './route';
import { buildSingleOffer, buildStackedOffer, OFFER_WINDOW_SECONDS } from './offers';
import { KYC_STATUS_COPY, previewKycProfile } from './kyc';
import { PREVIEW_EARNINGS_WEEK, PREVIEW_PAYOUTS, previewPayoutSummary } from './earnings';
import { PREVIEW_NOTIFICATIONS, previewUnreadCount } from './notifications';
import { previewCallFixture, PREVIEW_CALLS } from './calls';
import { istToday, minutesAgo, PREVIEW_RATE_CARD, PREVIEW_RIDER, PREVIEW_VEHICLE } from './rider';

type KycKey =
  | 'applied'
  | 'pending'
  | 'verified'
  | 'active'
  | 'suspended'
  | 'blacklisted'
  | 'rejected'
  | 'changes';

export interface PreviewState {
  scenario: PreviewScenarioId;
  kycKey: KycKey;
  /** When true every preview read rejects, so every error state is reachable. */
  networkError: boolean;
  online: boolean;
  orders: DeliveryOrder[];
  payouts: RiderPayout[];
  notifications: NotificationRecord[];
  profile: DeliveryPartnerDetail;
  shiftSummary: DeliveryShiftSummary;
  rateCard: PayoutSettings;
  call: DeliveryCall;
  callStatus: DeliveryCallStatus;
  /** Wrong-code counters, so the OTP sheet can show the locked/expired copy. */
  otpAttempts: Record<string, number>;
}

/** A missed/ended call the ActiveCall screen opens with when the rail selects a call state. */
export const PREVIEW_CALL_STATES = PREVIEW_CALLS.map((fixture) => fixture.call.status);

export const SCENARIOS: PreviewScenarioDefinition[] = [
  {
    id: 'offer-single',
    label: 'Single offer',
    hint: 'Dashboard offer card + AcceptReject: 45 s countdown, ₹65 payout, 3.1 km.',
    orders: () => [buildSingleOffer()],
  },
  {
    id: 'offer-stacked',
    label: 'Stacked offer',
    hint: '2 pickups + 2 drops batched at ₹125 — the offer sheet lists every stop.',
    orders: () => [buildStackedOffer()],
  },
  {
    id: 'route-pickup-otp',
    label: 'Pickup OTP',
    hint: 'Route: arrived at Annapoorna Hotel. Seller code 4829 advances; 0000 locks, 1111 expires.',
    orders: () => [buildPickupOtpRoute()],
  },
  {
    id: 'route-cod',
    label: 'COD drop',
    hint: 'Route: ₹485 cash due. "Confirm Payment received" must be tapped before the drop completes.',
    orders: () => [buildCodRoute()],
  },
  {
    id: 'route-pod-photo',
    label: 'POD (door step)',
    hint: 'Route: prepaid drop at the door. Proof of delivery is the customer OTP 6241 (the app records no photo).',
    orders: () => [buildPodRoute()],
  },
  {
    id: 'rto-failed',
    label: 'RTO failed drop',
    hint: 'Route: customer unreachable — failureReason banner plus the "Submit failure" RTO flow.',
    orders: () => [buildRtoRoute()],
  },
  {
    id: 'rto-return',
    label: 'RTO return to hub',
    hint: 'Dashboard + Route: failed drop already returned to origin — tap "Returned to store" to close the job.',
    orders: () => [buildRtoRoute('RTO')],
  },
  {
    id: 'kyc-applied',
    label: 'KYC · applied',
    hint: 'SubmissionSuccess: APPLICATION RECEIVED with half-uploaded documents.',
    orders: () => [],
  },
  {
    id: 'kyc-pending',
    label: 'KYC · pending review',
    hint: 'SubmissionSuccess: documents with the Lalgudi hub, rider cannot go online yet.',
    orders: () => [],
  },
  {
    id: 'kyc-verified',
    label: 'KYC · verified',
    hint: 'SubmissionSuccess: verified, waiting on super-admin activation.',
    orders: () => [],
  },
  {
    id: 'kyc-active',
    label: 'KYC · active',
    hint: 'SubmissionSuccess: active — the rider can go online.',
    orders: () => [],
  },
  {
    id: 'kyc-suspended',
    label: 'KYC · suspended',
    hint: 'SubmissionSuccess: suspension banner with the reviewer note.',
    orders: () => [],
  },
  {
    id: 'kyc-blacklisted',
    label: 'KYC · blacklisted',
    hint: 'SubmissionSuccess: blocked account, escalation copy only.',
    orders: () => [],
  },
  {
    id: 'kyc-rejected',
    label: 'KYC · rejected / re-upload',
    hint: 'Registration + SubmissionSuccess: DL re-upload requested, RC rejected with reviewer notes.',
    orders: () => [],
  },
  {
    id: 'kyc-changes',
    label: 'KYC · changes requested',
    hint: 'Registration prefilled from the returned application: only the Aadhaar back is flagged.',
    orders: () => [],
  },
  {
    id: 'kyc-states',
    label: 'All KYC states',
    hint: 'Registration + status: draft pills (required / uploaded / verified), rider in PENDING_REVIEW.',
    orders: () => [],
  },
  {
    id: 'earnings-day',
    label: 'Earnings day',
    hint: 'Payouts, breakdown modal and earnings history with settled + pending rows.',
    orders: () => [delivered(buildCodRoute()), delivered(buildPodRoute())],
  },
  {
    id: 'notifications',
    label: 'Notifications',
    hint: 'Six inbox rows, three unread — the tab badge shows 3.',
    orders: () => [],
  },
  {
    id: 'shift-offline',
    label: 'Shift offline',
    hint: 'Dashboard with the rider off duty and no offers in the inbox.',
    orders: () => [],
  },
];

const KYC_BY_SCENARIO: Partial<Record<PreviewScenarioId, KycKey>> = {
  'kyc-applied': 'applied',
  'kyc-pending': 'pending',
  'kyc-verified': 'verified',
  'kyc-active': 'active',
  'kyc-suspended': 'suspended',
  'kyc-blacklisted': 'blacklisted',
  'kyc-rejected': 'rejected',
  'kyc-changes': 'changes',
  // The form draft and the review state in one scenario: captured documents stay PENDING.
  'kyc-states': 'pending',
};

/** Marks a route order as fully delivered (used by the earnings scenario). */
function delivered(order: DeliveryOrder): DeliveryOrder {
  return {
    ...order,
    status: 'COMPLETED',
    completedAt: minutesAgo(30),
    paymentReceived: true,
    paymentStatus: 'PAID',
    stops: order.stops.map((stop) => ({
      ...stop,
      status: 'DELIVERED' as DeliveryStopStatus,
      completedAt: stop.completedAt ?? minutesAgo(31),
    })),
  };
}

export function scenarioDefinition(id: PreviewScenarioId) {
  return SCENARIOS.find((scenario) => scenario.id === id) ?? SCENARIOS[0];
}

function seedKyc(key: KycKey): DeliveryPartnerDetail {
  return previewKycProfile(key).detail;
}

function initialState(id: PreviewScenarioId): PreviewState {
  const kycKey = KYC_BY_SCENARIO[id] ?? 'active';
  const profile = seedKyc(kycKey);
  return {
    scenario: id,
    kycKey,
    networkError: false,
    online: id !== 'shift-offline' && profile.status === 'ACTIVE',
    orders: scenarioDefinition(id).orders(),
    payouts: PREVIEW_PAYOUTS.map((row) => ({ ...row })),
    notifications: PREVIEW_NOTIFICATIONS.map((row) => ({ ...row })),
    profile,
    shiftSummary: {
      shiftDate: istToday(),
      shiftEarningsPaisa: id === 'earnings-day' ? 148_000 : 148_000,
      onlineSecondsToday: 5 * 3600 + 42 * 60,
      deliveriesToday: id === 'earnings-day' ? 11 : 6,
    },
    rateCard: { ...PREVIEW_RATE_CARD },
    call: previewCallFixture('RINGING').call,
    callStatus: 'RINGING',
    otpAttempts: {},
  };
}

let state: PreviewState = initialState('offer-single');
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function commit(patch: Partial<PreviewState>) {
  state = { ...state, ...patch };
  emit();
}

export function getPreviewState(): PreviewState {
  return state;
}

/** Unread count derived from the live inbox. */
export function unreadCount(): number {
  return previewUnreadCount(state.notifications);
}

export function payoutSummary(): PayoutSummary {
  return previewPayoutSummary(state.payouts);
}

export function getScenario(): PreviewScenarioId {
  return state.scenario;
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setScenario(id: PreviewScenarioId) {
  state = initialState(id);
  emit();
}

export function setKycStatus(status: DeliveryPartnerStatus) {
  // The form-draft scenario also seeds PENDING_REVIEW; it must not hijack a status switch made from
  // the rail, so the review scenarios are preferred.
  const key = (Object.keys(KYC_BY_SCENARIO) as PreviewScenarioId[])
    .filter((scenarioId) => scenarioId !== 'kyc-states')
    .find((scenarioId) => KYC_BY_SCENARIO[scenarioId] === kycKeyForStatus(status));
  const profile = seedKyc(kycKeyForStatus(status));
  commit({ kycKey: kycKeyForStatus(status), profile, scenario: key ?? state.scenario });
}

function kycKeyForStatus(status: DeliveryPartnerStatus): KycKey {
  switch (status) {
    case 'APPLIED':
      return 'applied';
    case 'PENDING_REVIEW':
      return 'pending';
    case 'VERIFIED':
      return 'verified';
    case 'SUSPENDED':
      return 'suspended';
    case 'BLACKLISTED':
      return 'blacklisted';
    case 'REJECTED':
      return 'rejected';
    case 'CHANGES_REQUESTED':
      return 'changes';
    default:
      return 'active';
  }
}

/** The copy SubmissionSuccessScreen shows for the current KYC set. */
export function kycStatusCopy(): string {
  return KYC_STATUS_COPY[state.profile.status];
}

export function injectNetworkError(on: boolean) {
  commit({ networkError: on });
}

/** Guard used by every preview gateway read. */
export function assertPreviewOnline() {
  if (state.networkError) {
    throw new Error('Preview: the gateway is unreachable. Switch the network-error toggle off to resume.');
  }
}

export function setOnline(online: boolean) {
  commit({
    online,
    profile: { ...state.profile, isAvailable: online, lastHeartbeatAt: minutesAgo(0) },
    shiftSummary: {
      ...state.shiftSummary,
      // Going off duty freezes the worked seconds; going on duty restarts the clock on the next beat.
      onlineSecondsToday: online ? state.shiftSummary.onlineSecondsToday : state.shiftSummary.onlineSecondsToday,
    },
  });
}

export function heartbeat() {
  if (!state.online) return;
  commit({
    profile: { ...state.profile, lastHeartbeatAt: minutesAgo(0) },
    shiftSummary: { ...state.shiftSummary, onlineSecondsToday: state.shiftSummary.onlineSecondsToday + 120 },
  });
}

/** Accept → the offer becomes the active route (Dashboard CTA + Route screen). */
export function acceptOffer(orderId: string): DeliveryOrder {
  const order = state.orders.find((row) => row.orderId === orderId);
  if (!order) throw new Error('Preview: that offer is no longer available.');
  const accepted: DeliveryOrder = {
    ...order,
    status: 'ACCEPTED',
    acceptedAt: new Date().toISOString(),
    expiresAt: undefined,
  };
  commit({ orders: state.orders.map((row) => (row.orderId === orderId ? accepted : row)) });
  return accepted;
}

export function rejectOffer(orderId: string) {
  commit({ orders: state.orders.filter((row) => row.orderId !== orderId) });
}

/** A fresh offer for the dashboard poll (the offer scenario keeps its single job). */
export function nextOffer(): DeliveryOrder | null {
  if (state.scenario === 'shift-offline' || state.networkError) return null;
  const existing = state.orders.find((row) => row.status === 'ASSIGNED');
  if (existing) return existing;
  if (state.scenario === 'offer-single' || state.scenario === 'offer-stacked') {
    const rebuilt = scenarioDefinition(state.scenario).orders();
    commit({ orders: [...state.orders.filter((row) => row.status !== 'ASSIGNED'), ...rebuilt] });
    return rebuilt[0];
  }
  return null;
}

export function activeOrders(): DeliveryOrder[] {
  return state.orders.filter((row) => row.status !== 'ASSIGNED');
}

function stopAndOrder(stopId: string): { order: DeliveryOrder; stop: DeliveryStop } {
  for (const order of state.orders) {
    const stop = order.stops.find((row) => row.stopId === stopId);
    if (stop) return { order, stop };
  }
  throw new Error('Preview: that stop is no longer on your route.');
}

/** Records a wrong code attempt and throws the matching server copy. */
function wrongCode(stopId: string, kind: 'pickup' | 'drop'): never {
  const attempts = (state.otpAttempts[stopId] ?? 0) + 1;
  commit({ otpAttempts: { ...state.otpAttempts, [stopId]: attempts } });
  if (attempts >= 5) {
    throw new Error(
      kind === 'pickup'
        ? 'This pickup code is locked after 5 wrong attempts. Ask the store to regenerate it.'
        : 'This delivery code is locked after 5 wrong attempts. Call the customer to confirm it.',
    );
  }
  throw new Error(
    kind === 'pickup' ? 'That pickup code is not correct.' : 'That delivery code is not correct.',
  );
}

function setStopStatus(stopId: string, status: DeliveryStopStatus, failureReason?: string): DeliveryOrder {
  const { order } = stopAndOrder(stopId);
  const updated: DeliveryOrder = {
    ...order,
    stops: order.stops.map((row) =>
      row.stopId === stopId
        ? {
            ...row,
            status,
            failureReason,
            completedAt:
              status === 'DELIVERED' || status === 'FAILED' ? new Date().toISOString() : row.completedAt,
            arrivedAt: status === 'AT_PICKUP' || status === 'AT_CUSTOMER' ? new Date().toISOString() : row.arrivedAt,
          }
        : row,
    ),
  };
  const settled = status === 'DELIVERED' || status === 'FAILED';
  commit({ orders: state.orders.map((row) => (row.orderId === order.orderId ? updated : row)) });
  if (status === 'DELIVERED') creditDelivery(updated, stopId);
  if (settled) return getPreviewState().orders.find((row) => row.orderId === order.orderId) ?? updated;
  return updated;
}

/** Delivered drop → the payout lands in today's shift total and the ledger. */
function creditDelivery(order: DeliveryOrder, stopId: string) {
  const alreadyPaid = state.payouts.some((row) => row.orderId === order.orderId);
  const amountPaisa = order.payoutAmountPaisa;
  const nextPayouts = alreadyPaid
    ? state.payouts
    : [
        {
          payoutId: `preview-payout-${order.orderId}`,
          orderId: order.orderId,
          riderId: state.profile.riderId,
          distanceKm: Number((order.totalDistanceMeters / 1000).toFixed(1)),
          baseRatePaisa: state.rateCard.baseRatePaisa,
          extraKmChargePaisa: Math.max(0, amountPaisa - state.rateCard.baseRatePaisa),
          surgePaisa: 0,
          totalPaisa: amountPaisa,
          status: 'PENDING',
          balancePaisa: amountPaisa,
          paidAmountPaisa: 0,
        } satisfies RiderPayout,
        ...state.payouts,
      ];
  const deliveredStop = getPreviewState().orders
    .find((row) => row.orderId === order.orderId)
    ?.stops.find((row) => row.stopId === stopId);
  commit({
    payouts: nextPayouts,
    orders: getPreviewState().orders.map((row) =>
      row.orderId === order.orderId
        ? {
            ...row,
            status: 'COMPLETED',
            completedAt: new Date().toISOString(),
            stops: row.stops.map((stop) =>
              stop.stopId === stopId ? { ...stop, status: 'DELIVERED' as DeliveryStopStatus } : stop,
            ),
          }
        : row,
    ),
    shiftSummary: {
      ...state.shiftSummary,
      shiftEarningsPaisa: state.shiftSummary.shiftEarningsPaisa + (deliveredStop ? amountPaisa : 0),
    },
    profile: { ...state.profile, completedOrders: state.profile.completedOrders + 1, currentLoad: 0 },
  });
}

/** Seller pickup code: 4829 succeeds, 0000 locks, 1111 reports expiry, anything else is wrong. */
export function verifyPickup(stopId: string, code: string): DeliveryOrder {
  if (code === PREVIEW_PICKUP_OTP) {
    return setStopStatus(stopId, 'PICKED_UP');
  }
  if (code === '1111') {
    throw new Error('This pickup code has expired — ask the store to regenerate the QR.');
  }
  return wrongCode(stopId, 'pickup');
}

/** Customer drop code: 6241 succeeds. */
export function verifyDrop(stopId: string, code: string): DeliveryOrder {
  if (code === PREVIEW_DROP_OTP) {
    return setStopStatus(stopId, 'DELIVERED');
  }
  if (code === '1111') {
    throw new Error('This delivery code has expired. Call the customer to confirm it.');
  }
  return wrongCode(stopId, 'drop');
}

export function markPaymentReceived(orderId: string): DeliveryOrder {
  const order = state.orders.find((row) => row.orderId === orderId);
  if (!order) throw new Error('Preview: that order is no longer on your route.');
  const updated: DeliveryOrder = {
    ...order,
    paymentReceived: true,
    paymentStatus: 'PAID',
    paymentReceivedAt: new Date().toISOString(),
  };
  commit({ orders: state.orders.map((row) => (row.orderId === orderId ? updated : row)) });
  return updated;
}

export function updateStop(stopId: string, status: DeliveryStopStatus, failureReason?: string): DeliveryOrder {
  return setStopStatus(stopId, status, failureReason);
}

/**
 * "I didn't get the code" — the preview has no SMS channel, so the re-issue keeps the same fixture
 * code and reports `notified: false`, which is the copy the real gateway falls back to when the
 * customer has no push token either.
 */
export function resendOtp(stopId: string): { expiresAt: string; notified: boolean } {
  const order = state.orders.find((row) => row.stops.some((stop) => stop.stopId === stopId));
  const stop = order?.stops.find((row) => row.stopId === stopId);
  if (!order || !stop) throw new Error('Preview: that stop is no longer on your route.');
  if (stop.status !== 'AT_CUSTOMER') throw new Error('You are not at the customer address yet.');
  return { expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(), notified: false };
}

/**
 * RTO: the customer could not be reached at the door. Mirrors `POST /delivery/{orderId}/rto/initiate`
 * — the job stays on the rider's route as a return leg, the open drop closes as FAILED, and no COD is
 * credited to cash-in-hand (the cash was never collected).
 */
export function initiateRto(orderId: string, reason: string): DeliveryOrder {
  const order = state.orders.find((row) => row.orderId === orderId);
  if (!order) throw new Error('Preview: that order is no longer on your route.');
  if (order.status === 'RTO') return order;
  if (order.status !== 'ACCEPTED') throw new Error('Preview: only an accepted trip can be returned.');
  const pickedUp = order.stops.some((stop) => stop.stopType === 'PICKUP' && stop.status === 'PICKED_UP');
  if (!pickedUp) throw new Error('Preview: the package has not been picked up yet.');
  if (order.stops.some((stop) => stop.stopType === 'DROP' && stop.status === 'DELIVERED')) {
    throw new Error('Preview: the drop was already delivered.');
  }
  const now = new Date().toISOString();
  const updated: DeliveryOrder = {
    ...order,
    status: 'RTO',
    rtoAt: now,
    rtoReason: reason.trim() || 'customer unreachable',
    stops: order.stops.map((stop) =>
      stop.stopType === 'DROP' && stop.status !== 'DELIVERED' && stop.status !== 'FAILED'
        ? { ...stop, status: 'FAILED', failureReason: reason.trim() || 'customer unreachable', completedAt: now }
        : stop,
    ),
  };
  commit({ orders: state.orders.map((row) => (row.orderId === orderId ? updated : row)) });
  return updated;
}

/**
 * RTO: the parcel is back at the store. Mirrors `POST /delivery/{orderId}/rto/returned` — the job
 * leaves the active list and the rider's capacity frees up.
 */
export function completeRto(orderId: string): DeliveryOrder {
  const order = state.orders.find((row) => row.orderId === orderId);
  if (!order) throw new Error('Preview: that order is no longer on your route.');
  if (order.status !== 'RTO') throw new Error('Preview: this job is not a return-to-origin.');
  const updated: DeliveryOrder = {
    ...order,
    status: 'ROUTE_COMPLETE',
    completedAt: new Date().toISOString(),
  };
  commit({
    orders: state.orders.filter((row) => row.orderId !== orderId),
    profile: {
      ...state.profile,
      currentLoad: 0,
      // The journey still earned its distance; only the delivery itself failed.
      completedOrders: state.profile.completedOrders + 1,
    },
  });
  return updated;
}

export function markNotificationRead(id: string) {
  commit({
    notifications: state.notifications.map((row) => (row.id === id ? { ...row, readAt: new Date().toISOString() } : row)),
  });
}

export function setCallStatus(status: DeliveryCallStatus) {
  commit({ callStatus: status, call: previewCallFixture(status).call });
}

export function updateProfile(patch: Partial<DeliveryPartnerDetail>): DeliveryPartnerDetail {
  const profile = { ...state.profile, ...patch, riderId: state.profile.riderId };
  commit({ profile });
  return profile;
}

/** Scenario resets used by the rail; keeps the network-error toggle as the reviewer left it. */
export function resetScenario() {
  const keepError = state.networkError;
  state = { ...initialState(state.scenario), networkError: keepError };
  emit();
}

export const PREVIEW_FACTS = {
  offerWindowSeconds: OFFER_WINDOW_SECONDS,
  pickupOtp: PREVIEW_PICKUP_OTP,
  dropOtp: PREVIEW_DROP_OTP,
  vehicle: PREVIEW_VEHICLE,
  riderName: PREVIEW_RIDER.fullName,
  weekly: PREVIEW_EARNINGS_WEEK,
};
