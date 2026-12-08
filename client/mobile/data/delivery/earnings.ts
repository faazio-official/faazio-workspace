/**
 * PREVIEW FIXTURE — payout ledger, per-order breakdown lines and daily earnings history.
 * Feeds PayoutScreen (KPI strip + rows), PayoutBreakdownModal (itemised lines) and EarningsDetailScreen.
 */
import type { PayoutSettings, PayoutSummary, RiderPayout } from './types';
import { minutesAgo, PREVIEW_RATE_CARD, PREVIEW_RIDER } from './rider';

export const PREVIEW_RATE_CARD_VALUE: PayoutSettings = PREVIEW_RATE_CARD;

function payout(
  orderId: string,
  distanceKm: number,
  surge: { paisa: number; reason?: string },
  status: string,
  paidAt?: string,
): RiderPayout {
  const baseRatePaisa = PREVIEW_RATE_CARD.baseRatePaisa;
  const extraKm = Math.max(0, distanceKm - PREVIEW_RATE_CARD.baseDistanceKm);
  const extraKmChargePaisa = Math.round(extraKm * PREVIEW_RATE_CARD.perExtraKmPaisa);
  const totalPaisa = baseRatePaisa + extraKmChargePaisa + surge.paisa;
  return {
    payoutId: `preview-payout-${orderId}`,
    orderId,
    riderId: PREVIEW_RIDER.riderId,
    distanceKm,
    baseRatePaisa,
    extraKmChargePaisa,
    surgePaisa: surge.paisa,
    surgeReason: surge.reason,
    totalPaisa,
    status,
    paidAt,
    paidAmountPaisa: paidAt ? totalPaisa : 0,
    balancePaisa: paidAt ? 0 : totalPaisa,
  };
}

/** Settled without surge. */
export const PREVIEW_PAYOUTS: RiderPayout[] = [
  payout('FZ-2608-118102', 2.8, { paisa: 0 }, 'PAID', minutesAgo(320)),
  payout('FZ-2608-118214', 4.1, { paisa: 0 }, 'PAID', minutesAgo(268)),
  payout('FZ-2608-118330', 6.2, { paisa: PREVIEW_RATE_CARD.nightSurgePaisa, reason: 'Night surge · 21:00–23:00' }, 'PAID', minutesAgo(196)),
  payout('FZ-2608-118427', 3.1, { paisa: 0 }, 'PAID', minutesAgo(140)),
  payout('FZ-2608-118523', 5.4, { paisa: PREVIEW_RATE_CARD.festivalSurgePaisa, reason: 'Festival surge · Karthigai Deepam' }, 'PAID', minutesAgo(96)),
  payout('FZ-2608-118690', 4.6, { paisa: PREVIEW_RATE_CARD.weatherSurgePaisa, reason: 'Weather surge · heavy rain' }, 'PAID', minutesAgo(42)),
  // Not yet settled — the "pending" half of the KPI strip.
  payout('FZ-2608-118902', 8.6, { paisa: 2_000, reason: 'Peak surge · 13:00–14:00' }, 'PENDING'),
  payout('FZ-2608-118944', 3.4, { paisa: 0 }, 'PENDING'),
];

/**
 * COD cash the rider took at the door today and still holds for the hub — tracked beside the earnings
 * totals so collected cash is never read as payout.
 */
export const PREVIEW_COD_COLLECTED_PAISA = 79_500;

/** `GET /delivery/payouts/summary` — derived from the ledger so the numbers can never disagree. */
export function previewPayoutSummary(payouts: RiderPayout[] = PREVIEW_PAYOUTS): PayoutSummary {
  return payouts.reduce<PayoutSummary>(
    (acc, row) => {
      if (row.status === 'PAID') {
        acc.paidPaisa += row.paidAmountPaisa ?? row.totalPaisa;
      } else {
        acc.pendingPaisa += row.totalPaisa;
      }
      return acc;
    },
    { pendingPaisa: 0, paidPaisa: 0, codCollectedPaisa: PREVIEW_COD_COLLECTED_PAISA },
  );
}

/** Itemised lines for PayoutBreakdownModal, keyed by order id. */
export interface PayoutBreakdownLine {
  label: string;
  detail?: string;
  amountPaisa: number;
  /** Rebate/penalty rows render negative. */
  negative?: boolean;
}

export function previewPayoutBreakdown(payout: RiderPayout): PayoutBreakdownLine[] {
  const lines: PayoutBreakdownLine[] = [
    { label: 'Base pay', detail: `First ${PREVIEW_RATE_CARD.baseDistanceKm} km`, amountPaisa: payout.baseRatePaisa },
  ];
  if (payout.extraKmChargePaisa > 0) {
    lines.push({
      label: 'Distance bonus',
      detail: `${(payout.distanceKm - PREVIEW_RATE_CARD.baseDistanceKm).toFixed(1)} km beyond base`,
      amountPaisa: payout.extraKmChargePaisa,
    });
  }
  if (payout.surgePaisa > 0) {
    lines.push({ label: 'Surge', detail: payout.surgeReason, amountPaisa: payout.surgePaisa });
  }
  if (payout.orderId === 'FZ-2608-118690') {
    lines.push({ label: 'Customer tip', detail: 'Tips are paid in full to the rider', amountPaisa: 1_000 });
  }
  lines.push({ label: 'Total', amountPaisa: payout.totalPaisa });
  return lines;
}

/** Daily earnings history rows for EarningsDetailScreen. */
export interface EarningHistoryRow {
  payoutId: string;
  orderId: string;
  label: string;
  earnedAt: string;
  amountPaisa: number;
  status: string;
}

export const PREVIEW_EARNING_HISTORY: EarningHistoryRow[] = PREVIEW_PAYOUTS.map((row, index) => ({
  payoutId: row.payoutId ?? `preview-payout-${index}`,
  orderId: row.orderId,
  label: index % 2 === 0 ? 'Food delivery · Lalgudi' : 'Mart delivery · Srirangam',
  earnedAt: row.paidAt ?? minutesAgo(12 + index * 6),
  amountPaisa: row.totalPaisa,
  status: row.status,
}));

/** Weekly strip for the earnings screen: last seven IST days. */
export const PREVIEW_EARNINGS_WEEK = [
  { day: 'Mon', amountPaisa: 118_400 },
  { day: 'Tue', amountPaisa: 132_000 },
  { day: 'Wed', amountPaisa: 96_500 },
  { day: 'Thu', amountPaisa: 141_200 },
  { day: 'Fri', amountPaisa: 168_900 },
  { day: 'Sat', amountPaisa: 152_300 },
  { day: 'Sun', amountPaisa: 148_000 },
];
