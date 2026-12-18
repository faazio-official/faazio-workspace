/**
 * The only place production code learns that a preview build is running.
 *
 * `index.delivery.preview.js` calls `installPreviewBridge()` before the app mounts; the preview
 * gateway reads it and the three hardware seams (GPS, iOS background watch, document camera) check
 * it before touching a real sensor. In production nothing sets it, so every branch below is inert
 * and the delivery APK behaves exactly as before. This module deliberately imports nothing from
 * `data/delivery/` or `features/delivery-partner/preview/`.
 */
export interface PreviewGigSlot {
  id: string;
  label: string;
  time: string;
  bonusPaisa: number;
  demand: 'HIGH' | 'AVAILABLE';
}

export interface PreviewGigDay {
  dayOffset: number;
  label: string;
  date: string;
  slots: PreviewGigSlot[];
}

export interface PreviewIncentive {
  title: string;
  maximumPaisa: number;
  gigsRequired: number;
  tiers: { trips: number; rewardPaisa: number }[];
  loginWindows: string[];
}

export interface PreviewBridgeState {
  /** Fixed fix used instead of a real GPS read (Lalgudi, Tiruchirappalli). */
  latitude: number;
  longitude: number;
  /** Bundled placeholder returned by the document camera instead of a live capture. */
  documentSampleUri: string;
  /** Bundled UPI QR returned by `getDeliveryUpipQr()`. */
  qrImageUri: string;
  /** Preview-only shift booking slots (the production gateway has no shift endpoint yet). */
  gigDays?: PreviewGigDay[];
  /** Preview-only incentive milestone matrix. */
  incentive?: PreviewIncentive;
  /**
   * The place the preview fix belongs to (address / city / pincode), answered by
   * `reverseGeocode` when the demo phone has no native geocoder. Never set in production.
   */
  place?: {
    city?: string | null;
    adminDistrict?: string | null;
    postalCode?: string | null;
    street?: string | null;
    name?: string | null;
  };
}

const BRIDGE_KEY = '__FAZIO_DELIVERY_PREVIEW__';

interface PreviewGlobal {
  __FAZIO_DELIVERY_PREVIEW__?: PreviewBridgeState;
}

export function installPreviewBridge(state: PreviewBridgeState): void {
  (globalThis as PreviewGlobal)[BRIDGE_KEY] = state;
}

export function previewBridge(): PreviewBridgeState | null {
  return (globalThis as PreviewGlobal)[BRIDGE_KEY] ?? null;
}
