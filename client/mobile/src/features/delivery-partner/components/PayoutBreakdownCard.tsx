import React, { useMemo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import AppText from '@/components/AppText';
import {
  DPKeyValueRow,
  DPSectionCard,
  DPSeparator,
  DPStatusPill,
} from '@/components/shared/dp';
import { DP_TYPE } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useCockpitColors } from '@/delivery/theme/themeStore';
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

const SURGE_REASON_LABELS: Record<string, string> = {
  night: 'Night',
  weather: 'Weather',
  weather_degraded: 'Weather',
  festival: 'Festival',
  zone_surge: 'Zone surge',
};

/** Rider-facing label for the comma-joined backend surge tokens, or null when empty. */
export function surgeReasonLabel(reason?: string): string | null {
  if (!reason) return null;
  const parts = reason
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const labels = parts.map(
    (part) =>
      SURGE_REASON_LABELS[part.toLowerCase()] ??
      part.charAt(0).toUpperCase() + part.slice(1).replace(/_/g, ' '),
  );
  return Array.from(new Set(labels)).join(' + ');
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
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const paidNow = paidAmount(payout);
  const balance = payout.balancePaisa ?? Math.max(0, payout.totalPaisa - paidNow);
  const paidOn = paidOnLabel(payout.paidAt);
  const surgeLabel = surgeReasonLabel(payout.surgeReason);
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
        label={surgeLabel ? `Surge · ${surgeLabel}` : 'Surge'}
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

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    rowBetween: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: hs(10),
    },
    totalLabel: { ...DP_TYPE.micro, color: C.inkMuted },
    total: {
      ...DP_TYPE.display,
      color: C.ink,
      marginTop: vs(4),
      fontVariant: ['tabular-nums'],
    },
  });