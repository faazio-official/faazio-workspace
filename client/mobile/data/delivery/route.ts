/**
 * PREVIEW FIXTURE — the four active-route states RouteScreen must be reviewable in.
 *
 *   route-pickup-otp : arrived at the store, seller pickup code 4829 still required
 *   route-cod        : picked up, en route to a ₹485 cash-on-delivery drop
 *   route-pod-photo  : prepaid drop at the door, customer OTP 6241 (the app's POD is OTP-based)
 *   rto-failed       : drop failed, failureReason banner + "Submit failure" (Return to Origin)
 */
import type { DeliveryOrder, DeliveryStop } from './types';
import { minutesAgo, PREVIEW_RIDER } from './rider';

/** Seller pickup code that advances a pickup stop. Any other code returns a server error. */
export const PREVIEW_PICKUP_OTP = '4829';

/** Customer drop code that completes a delivery. */
export const PREVIEW_DROP_OTP = '6241';

/** The ₹485 cash the rider must confirm before the COD drop can be marked delivered. */
export const PREVIEW_COD_DUE_PAISA = 48_500;

const POLYLINE = 'y|xaAcccsMa@`@a@b@cBvB_@^o@j@{@n@kAjAy@t@uCxC';

function stop(
  orderId: string,
  sequence: number,
  partial: Omit<DeliveryStop, 'stopId' | 'deliveryOrderId' | 'sequence'>,
): DeliveryStop {
  return { stopId: `${orderId}-stop-${sequence}`, deliveryOrderId: orderId, sequence, ...partial };
}

function base(orderId: string, overrides: Partial<DeliveryOrder>): DeliveryOrder {
  return {
    orderId,
    customerOrderId: `FZ-2608-${orderId.slice(-4).toUpperCase()}`,
    storeId: 'preview-store-annapoorna',
    riderId: PREVIEW_RIDER.riderId,
    status: 'ACCEPTED',
    routeSequence: [0, 1],
    totalDistanceMeters: 4_200,
    estimatedDurationSeconds: 1_260,
    payoutAmountPaisa: 7_200,
    requireOtp: true,
    assignedAt: minutesAgo(18),
    acceptedAt: minutesAgo(17),
    createdAt: minutesAgo(22),
    paymentMethod: 'UPI',
    paymentStatus: 'PAID',
    paymentRequired: false,
    stops: [],
    polyline: POLYLINE,
    ...overrides,
  };
}

/** Arrived at the restaurant; the seller's 4-digit pickup code is still outstanding. */
export function buildPickupOtpRoute(): DeliveryOrder {
  const orderId = 'preview-route-pickup';
  return base(orderId, {
    customerOrderId: 'FZ-2608-PU42',
    totalDistanceMeters: 3_100,
    payoutAmountPaisa: 6_500,
    stops: [
      stop(orderId, 0, {
        stopType: 'PICKUP',
        status: 'AT_PICKUP',
        label: 'Annapoorna Hotel · Lalgudi Bazaar',
        address: 'Shop 4, Lalgudi Bazaar Road, Lalgudi 621601',
        latitude: 10.8716,
        longitude: 78.8201,
        requiresOtp: true,
        arrivedAt: minutesAgo(3),
      }),
      stop(orderId, 1, {
        stopType: 'DROP',
        status: 'PENDING',
        label: 'Perumaal silai salai · Saathi Nagar',
        address: 'No. 21, Saathi Nagar, Lalgudi 621601',
        latitude: 10.8798,
        longitude: 78.8142,
        customerName: 'Divya Raman',
        requiresOtp: true,
      }),
    ],
    items: [
      { name: 'Mutton Biryani', variant: 'Full plate', qty: 1 },
      { name: 'Chicken 65', variant: '250 g', qty: 1 },
    ],
  });
}

/** Picked up, cash-on-delivery ₹485 due — the "Confirm Payment received" gate must block delivery. */
export function buildCodRoute(): DeliveryOrder {
  const orderId = 'preview-route-cod';
  return base(orderId, {
    customerOrderId: 'FZ-2608-CD17',
    totalDistanceMeters: 5_400,
    estimatedDurationSeconds: 1_620,
    payoutAmountPaisa: 8_400,
    paymentMethod: 'COD',
    paymentStatus: 'PENDING',
    paymentRequired: true,
    paymentReceived: false,
    stops: [
      stop(orderId, 0, {
        stopType: 'PICKUP',
        status: 'PICKED_UP',
        label: 'Srivaari Mart · Srirangam',
        address: '142, Gandhi Road, Srirangam 620006',
        latitude: 10.8631,
        longitude: 78.6921,
        requiresOtp: false,
        pickupVerifiedAt: minutesAgo(11),
        completedAt: minutesAgo(11),
      }),
      stop(orderId, 1, {
        stopType: 'DROP',
        status: 'PENDING',
        label: 'Raman Flat 3B · Melur Road',
        address: 'Flat 3B, Raman Apartments, Melur Road, Srirangam 620006',
        latitude: 10.8627,
        longitude: 78.6884,
        customerName: 'Suresh Raman',
        requiresOtp: true,
      }),
    ],
    items: [
      { name: 'Sunflower Oil', variant: '1 L', qty: 2 },
      { name: 'Ponni Rice', variant: '5 kg', qty: 1 },
    ],
  });
}

/** Prepaid drop at the door: OTP is the proof of delivery the app records. */
export function buildPodRoute(): DeliveryOrder {
  const orderId = 'preview-route-pod';
  return base(orderId, {
    customerOrderId: 'FZ-2608-PD08',
    totalDistanceMeters: 4_800,
    estimatedDurationSeconds: 1_440,
    payoutAmountPaisa: 7_800,
    stops: [
      stop(orderId, 0, {
        stopType: 'PICKUP',
        status: 'PICKED_UP',
        label: 'Vasan Pharmacy · Thiruvanaikoil',
        address: '9, East Street, Thiruvanaikoil 620005',
        latitude: 10.8531,
        longitude: 78.7036,
        requiresOtp: false,
        pickupVerifiedAt: minutesAgo(9),
        completedAt: minutesAgo(9),
      }),
      stop(orderId, 1, {
        stopType: 'DROP',
        status: 'AT_CUSTOMER',
        label: 'Kavitha General Stores · Lalgudi',
        address: 'Door 8, Kovil Street, Lalgudi 621601',
        latitude: 10.8728,
        longitude: 78.8194,
        customerName: 'Kavitha Selvam',
        requiresOtp: true,
        arrivedAt: minutesAgo(2),
      }),
    ],
    items: [{ name: 'Paracetamol 500 mg', variant: 'Strip of 10', qty: 2 }],
  });
}

/**
 * Drop failed: customer unreachable and the address could not be found — RTO path. `status: 'RTO'`
 * is the leg after dispatch has marked the job return-to-origin (the rider still holds the parcel
 * until it is back at the store).
 */
export function buildRtoRoute(status: DeliveryOrder['status'] = 'ACCEPTED'): DeliveryOrder {
  const orderId = 'preview-route-rto';
  return base(orderId, {
    status,
    rtoAt: status === 'RTO' ? minutesAgo(10) : undefined,
    rtoReason: status === 'RTO' ? 'Drop failed — customer unreachable. Return the parcel to Annapoorna Hotel.' : undefined,
    customerOrderId: 'FZ-2608-RT33',
    totalDistanceMeters: 6_700,
    estimatedDurationSeconds: 2_040,
    payoutAmountPaisa: 0,
    paymentMethod: 'COD',
    paymentStatus: 'PENDING',
    paymentRequired: true,
    stops: [
      stop(orderId, 0, {
        stopType: 'PICKUP',
        status: 'PICKED_UP',
        label: 'Annapoorna Hotel · Lalgudi Bazaar',
        address: 'Shop 4, Lalgudi Bazaar Road, Lalgudi 621601',
        latitude: 10.8716,
        longitude: 78.8201,
        requiresOtp: false,
        pickupVerifiedAt: minutesAgo(24),
        completedAt: minutesAgo(24),
      }),
      stop(orderId, 1, {
        stopType: 'DROP',
        status: 'FAILED',
        label: 'Thirumalai Nagar · Block C',
        address: 'Block C, Thirumalai Nagar, Lalgudi 621601',
        latitude: 10.8765,
        longitude: 78.8185,
        customerName: 'R. Muthu',
        requiresOtp: true,
        arrivedAt: minutesAgo(16),
        completedAt: minutesAgo(12),
        failureReason: 'Customer unreachable after 3 calls — gate locked, address not traceable.',
      }),
    ],
    items: [{ name: 'Veg Meals', variant: 'Full', qty: 3 }],
  });
}
