import type { NavigatorScreenParams } from '@react-navigation/native';

/**
 * The three persistent bottom-tab destinations of the rider cockpit. Route names are the tab
 * keys, so the shared cockpit tab bar (`CockpitTabBar`) and the navigator stay in lockstep.
 * Every secondary surface (earnings, inbox, support, profile) is a stack route pushed above them.
 */
export type DeliveryTabParamList = {
  Feed: undefined;
  Pocket: undefined;
  More: undefined;
};

export type DeliveryPartnerStackParamList = {
  PhoneEntry: undefined;
  OtpVerify: { phone: string };
  Register: undefined;
  SubmissionSuccess: undefined;
  AcceptReject: { orderId: string; expiresAt?: string };
  /** The persistent tab navigator (Feed · Pocket · More). */
  Main: NavigatorScreenParams<DeliveryTabParamList> | undefined;
  /** Full-screen trip cockpit for one carried order. */
  OrderDetails: { orderId: string };
  /** The full earnings ledger with the rate card (opened from Pocket). */
  Payouts: undefined;
  /** Every carried order at once (legacy multi-order route surface). */
  Route: undefined;
  /** Dispatch zone map trigger from the header. */
  ZoneMap: undefined;
  /** The rider's collect-at-door UPI QR. */
  PaymentQr: undefined;
  Notifications: undefined;
  /** Full-screen masked call surface (VOIP or PSTN fallback). */
  ActiveCall: undefined;
  EarningsDetail: { orderId: string };
  EditProfile: undefined;
  Settings: undefined;
  Support: undefined;
};
