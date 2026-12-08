import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import AppText from '@/components/AppText';
import {
  DPKeyValueRow,
  DPSectionCard,
  DPSeparator,
  DPStatusPill,
} from '@/components/shared/dp';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import type { RiderPayout } from '@/services/api/GatewayClient';
import { hs, vs } from '@/utils/responsive';
import { formatNumber, headlineRupees, lineRupees } from '../format';

interface Props {
  payout: RiderPayout;
  /** Live base distance from the rate card, so the "Base (first N km)" label never drifts. */
  baseDistanceKm?: number;
  style?: StyleProp<ViewStyle>;
}

/** Amount already disbursed for this job (a PAID row counts in full). */
export function paidAmount(payout: RiderPayout): number {
  return payout.status === 'PAID' ? payout.totalPaisa : payout.paidAmountPaisa ?? 0;
}

/** ISO `paidAt` as a locale date, or null when absent/invalid. */
export function paidOnLabel(paidAt?: string): string | null {
  if (!paidAt) return null;
  const date = new Date(paidAt);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString('en-IN');
}

/**
 * One job's payout breakdown — total, distance, base, extra km, surge and settled balance. Shared by
 * the payouts list (inside the modal), the earnings detail screen and the offer sheet so the same
 * numbers can never be laid out two different ways.
 */
export function PayoutBreakdownCard({ payout, baseDistanceKm, style }: Props) {
  const paidNow = paidAmount(payout);
  const balance = payout.balancePaisa ?? Math.max(0, payout.totalPaisa - paidNow);
  const paidOn = paidOnLabel(payout.paidAt);
  const baseLabel =
    baseDistanceKm && baseDistanceKm > 0
      ? `Base (first ${formatNumber(baseDistanceKm, Number.isInteger(baseDistanceKm) ? 0 : 1)} km)`
      : 'Base';

  return (
    <DPSectionCard style={style}>
      <View style={styles.rowBetween}>
        <AppText style={styles.totalLabel}>Total payout</AppText>
        <DPStatusPill status={payout.status} />
      </View>
      <AppText style={styles.total}>{headlineRupees(payout.totalPaisa)}</AppText>
      <DPSeparator />
      <DPKeyValueRow label="Distance" value={`${formatNumber(payout.distanceKm, 1)} km`} />
      <DPKeyValueRow label={baseLabel} value={lineRupees(payout.baseRatePaisa)} />
      <DPKeyValueRow label="Extra km" value={lineRupees(payout.extraKmChargePaisa)} />
      <DPKeyValueRow
        label={payout.surgeReason ? `Surge · ${payout.surgeReason}` : 'Surge'}
        value={lineRupees(payout.surgePaisa)}
        valueTone={payout.surgePaisa > 0 ? 'warning' : undefined}
      />
      <DPSeparator />
      <DPKeyValueRow label="Paid so far" value={lineRupees(paidNow)} valueTone="success" />
      <DPKeyValueRow
        label="Balance"
        value={lineRupees(balance)}
        valueTone={balance > 0 ? 'warning' : 'success'}
      />
      {paidOn ? <DPKeyValueRow label="Paid on" value={paidOn} /> : null}
    </DPSectionCard>
  );
}

const styles = StyleSheet.create({
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: hs(10),
  },
  totalLabel: { ...DP_TYPE.micro, color: DELIVERY.inkMuted },
  total: {
    ...DP_TYPE.display,
    color: DELIVERY.ink,
    marginTop: vs(4),
    fontVariant: ['tabular-nums'],
  },
});