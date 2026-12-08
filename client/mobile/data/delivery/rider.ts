/**
 * PREVIEW FIXTURE — the verified, active rider used by every dashboard/payout/profile preview.
 * Lalgudi (Tiruchirappalli district) hub, matching the preview GPS fix (10.8765, 78.8185).
 */
import type {
  DeliveryBankAccount,
  DeliveryPartnerDocument,
  DeliveryPartnerRider,
  DeliveryShiftSummary,
  DeliveryVehicleType,
  PayoutSettings,
} from './types';

/** IST calendar day, the format `GET /delivery/shift-summary` returns. */
export function istToday(): string {
  return new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Minutes-ago helper so fixture timestamps never look stale in a demo. */
export function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

/**
 * The bike shown in the profile card. `DeliveryPartnerRider` carries no registration column, so the
 * plate rides here for the rail's scenario copy instead of being invented as a wire field.
 */
export const PREVIEW_VEHICLE = {
  model: 'Honda Activa 6G',
  registration: 'TN-45-BP-4821',
  type: 'TWO_WHEELER' as DeliveryVehicleType,
};

export const PREVIEW_RIDER: DeliveryPartnerRider = {
  riderId: 'preview-rider-arjun',
  phone: '+919000000001',
  email: 'arjun.kumar.preview@example.com',
  fullName: 'Arjun Kumar',
  stateCode: 'TN',
  hubZone: 'Lalgudi',
  address: 'No. 12, Bharathi Street, Lalgudi',
  city: 'Tiruchirappalli',
  pincode: '621601',
  emergencyContact: '+919000000002',
  vehicleType: 'TWO_WHEELER',
  maxCapacity: 12,
  status: 'ACTIVE',
  isAvailable: true,
  currentLoad: 1,
  rating: 4.92,
  completedOrders: 428,
  lastHeartbeatAt: minutesAgo(1),
  createdAt: '2025-11-04T04:30:00.000Z',
};

/** ₹1,480 credited today, 5 h 42 m online — mirrors the spec in the preview brief. */
export const PREVIEW_SHIFT_SUMMARY: DeliveryShiftSummary = {
  shiftDate: istToday(),
  shiftEarningsPaisa: 148_000,
  onlineSecondsToday: 5 * 3600 + 42 * 60,
  deliveriesToday: 6,
};

export const PREVIEW_BANK_ACCOUNT: DeliveryBankAccount = {
  bankAccountId: 'preview-bank-hdfc',
  riderId: PREVIEW_RIDER.riderId,
  accountName: 'Arjun Kumar',
  accountNumberMasked: '••••••4821',
  ifsc: 'HDFC0001234',
  status: 'VERIFIED',
  createdAt: '2025-11-05T06:10:00.000Z',
};

export const PREVIEW_DOCUMENTS: DeliveryPartnerDocument[] = [
  {
    docId: 'preview-doc-aadhaar',
    riderId: PREVIEW_RIDER.riderId,
    docType: 'AADHAAR',
    fileKey: 'preview/kyc/aadhaar-arjun.jpg',
    assetId: 'preview-asset-aadhaar',
    status: 'VERIFIED',
    uploadedAt: '2025-11-05T06:00:00.000Z',
  },
  {
    docId: 'preview-doc-pan',
    riderId: PREVIEW_RIDER.riderId,
    docType: 'PAN',
    fileKey: 'preview/kyc/pan-arjun.jpg',
    assetId: 'preview-asset-pan',
    status: 'VERIFIED',
    uploadedAt: '2025-11-05T06:02:00.000Z',
  },
  {
    docId: 'preview-doc-dl-front',
    riderId: PREVIEW_RIDER.riderId,
    docType: 'DL_FRONT',
    fileKey: 'preview/kyc/dl-front-arjun.jpg',
    assetId: 'preview-asset-dl-front',
    status: 'VERIFIED',
    uploadedAt: '2025-11-05T06:04:00.000Z',
  },
  {
    docId: 'preview-doc-rc-front',
    riderId: PREVIEW_RIDER.riderId,
    docType: 'RC_FRONT',
    fileKey: 'preview/kyc/rc-front-arjun.jpg',
    assetId: 'preview-asset-rc-front',
    status: 'VERIFIED',
    uploadedAt: '2025-11-05T06:06:00.000Z',
  },
  {
    docId: 'preview-doc-selfie',
    riderId: PREVIEW_RIDER.riderId,
    docType: 'SELFIE',
    fileKey: 'preview/kyc/selfie-arjun.jpg',
    assetId: 'preview-asset-selfie',
    status: 'VERIFIED',
    uploadedAt: '2025-11-05T06:08:00.000Z',
  },
];

/** Admin-editable rate card shown on the payouts screen and in the breakdown modal. */
export const PREVIEW_RATE_CARD: PayoutSettings = {
  baseRatePaisa: 3_500,
  baseDistanceKm: 3,
  perExtraKmPaisa: 900,
  nightSurgePaisa: 1_500,
  weatherSurgePaisa: 2_500,
  festivalSurgePaisa: 5_000,
};
