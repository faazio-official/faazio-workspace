import type { NavigatorScreenParams } from '@react-navigation/native';

/** `REGISTER` enrolls the rider's face; `VERIFY` re-checks it. */
export type FaceGateMode = 'REGISTER' | 'VERIFY';

/** Which authenticated entry raised the gate. */
export type FaceGateOrigin = 'LOGIN' | 'ORDER_ACCEPT';

/**
 * The three persistent bottom-tab destinations of the rider cockpit. Route names are the tab
 * keys, so the shared cockpit tab bar (`CockpitTabBar`) and the navigator stay in lockstep.
 * Every secondary surface (earnings, inbox, support, profile & settings) is a stack route pushed
 * above them; `More` stays as the profile/account stack route reached from the header avatar.
 */
export type DeliveryTabParamList = {
  Feed: undefined;
  Pocket: undefined;
  Gigs: undefined;
};

export type DeliveryPartnerStackParamList = {
  PhoneEntry: undefined;
  OtpVerify: { phone: string };
  Register: undefined;
  SubmissionSuccess: undefined;
  AcceptReject: { orderId: string; expiresAt?: string };
  /** The persistent tab navigator (Feed · Pocket · Gigs). */
  Main: NavigatorScreenParams<DeliveryTabParamList> | undefined;
  /** Unified partner profile (identity, store, benefits, settings) — header avatar. */
  More: undefined;
  /** Gigs calendar day — slot picker for one IST date. */
  GigsDate: { date: string };
  /** Confirmation after booking a day's gigs. */
  BookingStatus: {
    date: string;
    gigs: number;
    hours: number;
    estMinPaisa: number;
    estMaxPaisa: number;
    breakMinutes: number;
    activeNow: boolean;
    tier?: string;
  };
  /** Day / Week / Month earnings analytics (`GET /delivery/earnings`). */
  Earnings: undefined;
  /** Pocket statement ledger. */
  PocketStatement: undefined;
  /** Deduction statement ledger. */
  DeductionStatement: undefined;
  /** Customer tips statement ledger. */
  TipsStatement: undefined;
  /** Past gigs bookings. */
  GigsHistory: undefined;
  /** Past carried trips. */
  TripsHistory: undefined;
  /** Support tickets (rider-scoped). */
  SupportTickets: undefined;
  /** Legacy payout list shortcut (redirects to Payout alias). */
  Payout: undefined;
  /** Full-screen trip cockpit for one carried order. */
  OrderDetails: { orderId: string };
  /** The full earnings ledger with the rate card (opened from Pocket). */
  Payouts: undefined;
  /**
   * The face gate. `REGISTER` enrolls the first reference embedding and blocks the cockpit until it
   * succeeds; `VERIFY` re-checks the enrolled rider on every session and after accepting an offer.
   */
  FaceGate: {
    mode: FaceGateMode;
    /** Set when the gate was raised by accepting this offer: verifying opens its trip. */
    orderId?: string;
    /** LOGIN resets the stack into the cockpit; ORDER_ACCEPT opens the accepted trip. */
    origin: FaceGateOrigin;
  };
  /** Two-day hourly slot booking (`GET/POST /delivery/slots`). */
  ShiftSlots: undefined;
  /** Every carried order at once (legacy multi-order route surface). */
  Route: undefined;
  /** Dispatch zone map trigger from the header. */
  ZoneMap: undefined;
  /** The rider's collect-at-door UPI QR. */
  PaymentQr: undefined;
  /** Active incentive offers, progress and earned history (`GET /delivery/me/incentives`). */
  Incentives: undefined;
  Notifications: undefined;
  /** Full-screen masked call surface (VOIP or PSTN fallback). */
  ActiveCall: undefined;
  EarningsDetail: { orderId: string };
  EditProfile: undefined;
  Settings: undefined;
  Support: undefined;
};
