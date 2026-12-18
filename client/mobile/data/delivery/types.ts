/**
 * PREVIEW-ONLY types for the Delivery Partner preview APK (`deliveryPreview` flavor).
 *
 * Every fixture in this folder is a labelled mock for the preview build. Nothing here is an online
 * origin: production code (`index.delivery.js`, the `delivery` flavor, `src/features/delivery-partner`
 * apart from `preview/`) never imports this folder, and `.dependency-cruiser.cjs` fails the build if
 * it tries. The gateway types are re-exported so fixtures are checked against the real wire contract
 * instead of a hand-copied duplicate.
 */
import type { DeliveryCall, DeliveryOrder, DeliveryPartnerDetail } from '../../src/services/api/GatewayClient';

export type {
  DeliveryApplicationInput,
  DeliveryBankAccount,
  DeliveryCall,
  DeliveryCallMode,
  DeliveryCallStatus,
  DeliveryDocType,
  DeliveryOrder,
  DeliveryPartnerDetail,
  DeliveryPartnerDocument,
  DeliveryPartnerRider,
  DeliveryPartnerStatus,
  DeliveryProfileInput,
  DeliveryShiftSummary,
  DeliveryStop,
  DeliveryStopStatus,
  DeliveryVehicleType,
  NotificationRecord,
  PayoutSettings,
  PayoutSummary,
  RiderPayout,
} from '../../src/services/api/GatewayClient';

/** Every previewable lifecycle moment. Selected from the floating Preview rail. */
export type PreviewScenarioId =
  | 'offer-single'
  | 'offer-stacked'
  | 'route-pickup-otp'
  | 'route-cod'
  | 'route-pod-photo'
  | 'rto-failed'
  | 'rto-return'
  | 'kyc-applied'
  | 'kyc-pending'
  | 'kyc-verified'
  | 'kyc-active'
  | 'kyc-suspended'
  | 'kyc-blacklisted'
  | 'kyc-rejected'
  | 'kyc-changes'
  | 'kyc-states'
  | 'earnings-day'
  | 'notifications'
  | 'shift-offline';

/**
 * One scenario: the in-flight jobs (and the tab payloads they imply). Builders are functions so
 * timestamps — offer expiry, payout dates — are fresh on every reset instead of frozen at import.
 */
export interface PreviewScenarioDefinition {
  id: PreviewScenarioId;
  /** Shown in the Preview sheet. */
  label: string;
  /** One line telling the reviewer what to look at once the scenario is applied. */
  hint: string;
  orders: () => DeliveryOrder[];
}

/** The KYC set rendered by RegistrationFormScreen / SubmissionSuccessScreen. */
export interface PreviewKycProfile {
  detail: DeliveryPartnerDetail;
}

/** A call fixture plus the call-store phase it drives on ActiveCallScreen. */
export interface PreviewCallFixture {
  call: DeliveryCall;
  phase: 'connecting' | 'ringing' | 'active' | 'ending' | 'ended' | 'failed' | 'idle';
  label: string;
}
