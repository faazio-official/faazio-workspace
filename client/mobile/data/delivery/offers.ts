/**
 * PREVIEW FIXTURE — incoming offers for AcceptRejectScreen / the Dashboard offer list.
 *
 * Timings are computed at call time so the 45 s countdown is live on every reset:
 *   - offer-single  : one mart + hot-food pickup, 3.1 km, ₹65 payout
 *   - offer-stacked : 2 pickups + 2 drops batched, 8.6 km, ₹125 payout
 */
import type { DeliveryOrder, DeliveryStop } from './types';
import { PREVIEW_RIDER } from './rider';

/** Offer window the server grants before an offer is reassigned. */
export const OFFER_WINDOW_SECONDS = 45;

function expiresIn(): string {
  return new Date(Date.now() + OFFER_WINDOW_SECONDS * 1000).toISOString();
}

function stop(
  orderId: string,
  sequence: number,
  partial: Omit<DeliveryStop, 'stopId' | 'deliveryOrderId' | 'sequence'>,
): DeliveryStop {
  return {
    stopId: `${orderId}-stop-${sequence}`,
    deliveryOrderId: orderId,
    sequence,
    ...partial,
  };
}

/**
 * Encoded polyline for the Lalgudi → Trichy corridor used by both offers. RouteScreen renders the
 * markers it has coordinates for; the field is kept for parity with the server payload.
 */
const LALGUDI_TRICHY_POLYLINE = 'y|xaAcccsMa@`@a@b@cBvB_@^o@j@{@n@kAjAy@t@uCxC';

export function buildSingleOffer(): DeliveryOrder {
  const orderId = 'preview-offer-single';
  return {
    orderId,
    customerOrderId: 'FZ-2608-118427',
    storeId: 'preview-store-annapoorna',
    riderId: PREVIEW_RIDER.riderId,
    status: 'ASSIGNED',
    routeSequence: [0, 1],
    totalDistanceMeters: 3_100,
    estimatedDurationSeconds: 1_080,
    payoutAmountPaisa: 6_500,
    requireOtp: true,
    assignedAt: new Date().toISOString(),
    expiresAt: expiresIn(),
    createdAt: new Date(Date.now() - 4 * 60_000).toISOString(),
    paymentMethod: 'UPI',
    paymentStatus: 'PAID',
    paymentRequired: false,
    stops: [
      stop(orderId, 0, {
        stopType: 'PICKUP',
        status: 'PENDING',
        label: 'Annapoorna Hotel · Lalgudi Bazaar',
        address: 'Shop 4, Lalgudi Bazaar Road, Lalgudi 621601',
        latitude: 10.8716,
        longitude: 78.8201,
        requiresOtp: false,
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
    polyline: LALGUDI_TRICHY_POLYLINE,
  };
}

export function buildStackedOffer(): DeliveryOrder {
  const orderId = 'preview-offer-stacked';
  return {
    orderId,
    customerOrderId: 'FZ-2608-118902',
    storeId: 'preview-store-srirangam-mart',
    riderId: PREVIEW_RIDER.riderId,
    status: 'ASSIGNED',
    routeSequence: [0, 1, 2, 3],
    totalDistanceMeters: 8_600,
    estimatedDurationSeconds: 2_640,
    payoutAmountPaisa: 12_500,
    requireOtp: true,
    assignedAt: new Date().toISOString(),
    expiresAt: expiresIn(),
    createdAt: new Date(Date.now() - 3 * 60_000).toISOString(),
    paymentMethod: 'COD',
    paymentStatus: 'PENDING',
    paymentRequired: true,
    stops: [
      stop(orderId, 0, {
        stopType: 'PICKUP',
        status: 'PENDING',
        label: 'Srivaari Mart · Srirangam',
        address: '142, Gandhi Road, Srirangam 620006',
        latitude: 10.8631,
        longitude: 78.6921,
        requiresOtp: false,
      }),
      stop(orderId, 1, {
        stopType: 'PICKUP',
        status: 'PENDING',
        label: 'Vasan Pharmacy · Thiruvanaikoil',
        address: '9, East Street, Thiruvanaikoil 620005',
        latitude: 10.8531,
        longitude: 78.7036,
        requiresOtp: false,
      }),
      stop(orderId, 2, {
        stopType: 'DROP',
        status: 'PENDING',
        label: 'Raman Flat 3B · Melur Road',
        address: 'Flat 3B, Raman Apartments, Melur Road, Srirangam 620006',
        latitude: 10.8627,
        longitude: 78.6884,
        customerName: 'Suresh Raman',
        requiresOtp: true,
      }),
      stop(orderId, 3, {
        stopType: 'DROP',
        status: 'PENDING',
        label: 'Kavitha General Stores · Lalgudi',
        address: 'Door 8, Kovil Street, Lalgudi 621601',
        latitude: 10.8728,
        longitude: 78.8194,
        customerName: 'Kavitha Selvam',
        requiresOtp: true,
      }),
    ],
    items: [
      { name: 'Sunflower Oil', variant: '1 L', qty: 2 },
      { name: 'Ponni Rice', variant: '5 kg', qty: 1 },
      { name: 'Paracetamol 500 mg', variant: 'Strip of 10', qty: 2 },
    ],
    polyline: LALGUDI_TRICHY_POLYLINE,
  };
}

/** ₹485 cash-on-delivery due for the `route-cod` drop (the wire type carries no amount). */
export const COD_DUE_PAISA = 48_500;

/** The UPI handle rendered inside the preview QR. */
export const PREVIEW_UPI_ID = 'faazio.lalgudi@okhdfcbank';
