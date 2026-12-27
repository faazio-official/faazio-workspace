import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import AppText from '@/components/AppText';
import {
  DPPage,
  DPPageHeader,
  DPSectionCard,
  DPSectionHeader,
  DPKpiStrip,
  DPKpiCard,
  DPStatusPill,
  DPEmptyState,
  DPErrorState,
  DPSkeleton,
} from '@/components/shared/dp';
import { ChevronRight } from 'lucide-react-native';
import { DP_TYPE } from '@/theme/deliveryTokens';
import { useCockpitColors, type DeliveryTheme } from '@/delivery/theme/themeStore';
import { useDpStyles } from '@/delivery/theme/useDpStyles';
import { ms } from '@/utils/responsive';
import {
  gateway,
  type DeliveryIncentiveStatus,
  type PayoutBatch,
  type PayoutSettings,
  type PayoutSummary,
  type RiderPayout,
} from '@/services/api/GatewayClient';
import { hs, vs } from '@/utils/responsive';
import { formatNumber, headlineRupees, lineRupees } from '../format';
import type { DeliveryPartnerStackParamList, DeliveryTabParamList } from '../navigation';
import { DeliveryHeader } from '../components/DeliveryHeader';
import { PayoutBreakdownModal } from './PayoutBreakdownModal';

function paidAmount(payout: RiderPayout): number {
  return payout.status === 'PAID' ? payout.totalPaisa : payout.paidAmountPaisa ?? 0;
}

/** A stable, collision-safe short reference for each order in the list (IDs share suffixes rarely
 * but the last-6 slice alone is not guaranteed unique). Extends the suffix until unique. */
function buildOrderRefs(orderIds: string[]): Map<string, string> {
  const refs = new Map<string, string>();
  const groups = new Map<string, string[]>();
  for (const id of orderIds) {
    const suffix = id.slice(-6);
    const group = groups.get(suffix) ?? [];
    group.push(id);
    groups.set(suffix, group);
  }
  for (const [suffix, ids] of groups) {
    if (ids.length === 1) {
      refs.set(ids[0], suffix);
      continue;
    }
    for (const id of ids) {
      let length = Math.min(7, id.length);
      let ref = id.slice(-length);
      while (length < id.length && ids.some((other) => other !== id && other.slice(-length) === ref)) {
        length += 1;
        ref = id.slice(-length);
      }
      refs.set(id, ref);
    }
  }
  return refs;
}

function rateCardRupees(paisa: number): string {
  // Keep whole-rupee rates clean; show paise when the admin set a non-round value.
  return paisa % 100 === 0 ? headlineRupees(paisa) : lineRupees(paisa);
}

function rateCardNote(card: PayoutSettings | null): string {
  const settlement = 'Faazio settles the total; bank credit timing depends on the payout run.';
  if (!card) {
    return `Payout follows Faazio's per-job distance and surge rate card. ${settlement}`;
  }
  const baseKm = formatNumber(card.baseDistanceKm, Number.isInteger(card.baseDistanceKm) ? 0 : 1);
  return (
    `Payout = ${rateCardRupees(card.baseRatePaisa)} base for the first ${baseKm} km + ` +
    `${rateCardRupees(card.perExtraKmPaisa)}/km after, plus night (11 PM–3 AM), weather and ` +
    `festival surge. ${settlement}`
  );
}

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'Payouts'>;

export function PayoutScreen(_props: Props) {
  const C = useCockpitColors();
  const styles = useDpStyles(makeStyles);
  const [payouts, setPayouts] = useState<RiderPayout[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedPayout, setSelectedPayout] = useState<RiderPayout | null>(null);
  const [summary, setSummary] = useState<PayoutSummary | null>(null);
  const [rateCard, setRateCard] = useState<PayoutSettings | null>(null);
  const [batches, setBatches] = useState<PayoutBatch[]>([]);
  const [incentives, setIncentives] = useState<DeliveryIncentiveStatus | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [rows, totals, card, batchRes, incentiveRes] = await Promise.all([
        gateway.getDeliveryPayouts(50),
        gateway.getDeliveryPayoutsSummary().catch(() => null),
        gateway.getDeliveryPayoutSettings().catch(() => null),
        gateway.getPayoutBatches(10).catch(() => ({ items: [] as PayoutBatch[] })),
        gateway.getDeliveryIncentives().catch(() => null),
      ]);
      setPayouts(Array.isArray(rows) ? rows : []);
      setSummary(totals);
      setRateCard(card);
      setBatches(Array.isArray(batchRes?.items) ? batchRes.items : []);
      setIncentives(incentiveRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your payouts.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const { pending, paid } = useMemo(() => {
    if (summary) {
      return { pending: summary.pendingPaisa, paid: summary.paidPaisa };
    }
    let pendingTotal = 0;
    let paidTotal = 0;
    for (const p of payouts) {
      const paidNow = paidAmount(p);
      paidTotal += paidNow;
      pendingTotal += Math.max(0, p.totalPaisa - paidNow);
    }
    return { pending: pendingTotal, paid: paidTotal };
  }, [payouts, summary]);

  const orderRefs = useMemo(() => buildOrderRefs(payouts.map((p) => p.orderId)), [payouts]);

  return (
    <>
      <DPPage
        header={<DeliveryHeader />}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
      >
        <DPPageHeader title="Payouts" description="Per-job payout, distance and settlement status." />

        {loading && payouts.length === 0 ? (
          <DPSkeleton lines={6} />
        ) : error && payouts.length === 0 ? (
          <DPErrorState description={error} onRetry={() => void load()} />
        ) : (
          <>
            <DPKpiStrip style={styles.summaryRow}>
              <DPKpiCard label="Pending" value={headlineRupees(pending)} size="lead" />
              <DPKpiCard label="Paid out" value={headlineRupees(paid)} />
            </DPKpiStrip>

            {summary && summary.codCollectedPaisa > 0 ? (
              <View style={styles.codRow}>
                <View style={styles.flex}>
                  <AppText style={styles.codLabel}>COD cash in hand</AppText>
                  <AppText style={styles.codNote}>
                    {summary.codLimitPaisa != null
                      ? `Held ${headlineRupees(summary.codHeldPaisa ?? summary.codCollectedPaisa)} of ${headlineRupees(summary.codLimitPaisa)} limit — netted against your payout.`
                      : 'Held for the hub at settlement — not part of your payout.'}
                  </AppText>
                </View>
                <AppText style={styles.codValue}>
                  {headlineRupees(summary.codHeldPaisa ?? summary.codCollectedPaisa)}
                </AppText>
              </View>
            ) : null}

            {summary && ((summary.incentivesAccruedPaisa ?? 0) > 0 || (summary.incentivesPaidPaisa ?? 0) > 0) ? (
              <View style={styles.codRow}>
                <View style={styles.flex}>
                  <AppText style={styles.codLabel}>Bonuses</AppText>
                  <AppText style={styles.codNote}>Accrued and paid incentives are added to your payout batch.</AppText>
                </View>
                <AppText style={styles.codValue}>
                  {headlineRupees((summary.incentivesAccruedPaisa ?? 0) + (summary.incentivesPaidPaisa ?? 0))}
                </AppText>
              </View>
            ) : null}

            <AppText style={styles.note}>{rateCardNote(rateCard)}</AppText>

            {batches.length > 0 ? (
              <>
                <DPSectionHeader title="Weekly payout batches" style={styles.section} />
                {batches.map((batch) => (
                  <DPSectionCard key={batch.batchId} style={styles.row}>
                    <View style={styles.rowTop}>
                      <AppText style={styles.rowTitle}>
                        {batch.periodStart} – {batch.periodEnd}
                      </AppText>
                      <DPStatusPill status={batch.status} />
                    </View>
                    <View style={styles.rowAmount}>
                      <AppText style={styles.rowTotalLabel}>Net payable</AppText>
                      <AppText style={styles.rowTotal}>{headlineRupees(batch.netPayablePaisa)}</AppText>
                    </View>
                    <AppText style={styles.codNote}>
                      Delivery {headlineRupees(batch.grossEarningsPaisa)} + bonuses{' '}
                      {headlineRupees(batch.bonusPaisa)} − COD held{' '}
                      {headlineRupees(batch.heldCodDeductedPaisa)}
                      {batch.carryForwardDebtPaisa > 0
                        ? ` · ${headlineRupees(batch.carryForwardDebtPaisa)} carries forward`
                        : ''}
                      {batch.utrRef ? ` · UTR ${batch.utrRef}` : ''}
                    </AppText>
                  </DPSectionCard>
                ))}
              </>
            ) : null}

            {incentives && !incentives.restricted && incentives.rules.length > 0 ? (
              <>
                <DPSectionHeader title="Incentive progress" style={styles.section} />
                <DPSectionCard>
                  {incentives.rules.map((r) => (
                    <View key={r.ruleId} style={styles.rowTop}>
                      <AppText style={styles.rowTitle}>{r.title}</AppText>
                      <AppText style={[styles.rowTotal, { fontVariant: ['tabular-nums'] }]}>
                        {`${r.current} / ${r.threshold} · ${headlineRupees(r.bonusPaisa)} target`}
                      </AppText>
                    </View>
                  ))}
                </DPSectionCard>
              </>
            ) : null}

            {error ? <AppText style={styles.error}>{error}</AppText> : null}

            <DPSectionHeader title="Recent jobs" style={styles.section} />
            {payouts.length === 0 ? (
              <DPSectionCard>
                <DPEmptyState
                  compact
                  title="No payouts yet"
                  description="Completed deliveries appear here with their distance and surge breakdown."
                  tone="brand"
                />
              </DPSectionCard>
            ) : (
              payouts.map((p) => {
                const orderRef = orderRefs.get(p.orderId) ?? p.orderId.slice(-6);
                return (
                  <Pressable
                    key={p.payoutId ?? p.orderId}
                    onPress={() => setSelectedPayout(p)}
                    style={({ pressed }) => (pressed ? styles.rowPressed : undefined)}
                    accessibilityRole="button"
                    accessibilityLabel={`Order ${orderRef}, ${headlineRupees(p.totalPaisa)}, ${p.status}. Opens the full payout breakdown.`}
                  >
                    <DPSectionCard style={styles.row}>
                      <View style={styles.rowTop}>
                        <AppText style={styles.rowTitle}>Order {orderRef}</AppText>
                        <DPStatusPill status={p.status} />
                      </View>
                      <View style={styles.rowAmount}>
                        <AppText style={styles.rowTotalLabel}>Total payout</AppText>
                        <AppText style={styles.rowTotal}>{headlineRupees(p.totalPaisa)}</AppText>
                      </View>
                      <View style={styles.rowFooter}>
                        <AppText style={styles.rowAction}>View breakdown</AppText>
                        <ChevronRight size={ms(16)} color={C.brand} strokeWidth={1.5} />
                      </View>
                    </DPSectionCard>
                  </Pressable>
                );
              })
            )}
          </>
        )}
      </DPPage>

      <PayoutBreakdownModal
        visible={selectedPayout !== null}
        payout={selectedPayout}
        orderRef={
          selectedPayout ? orderRefs.get(selectedPayout.orderId) ?? selectedPayout.orderId.slice(-6) : undefined
        }
        baseDistanceKm={rateCard?.baseDistanceKm}
        onClose={() => setSelectedPayout(null)}
      />
    </>
  );
}

const makeStyles = (C: DeliveryTheme) => StyleSheet.create({
  flex: { flex: 1 },
  summaryRow: { marginBottom: vs(10) },
  codRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    padding: hs(14),
    borderRadius: C.radius.lg,
    backgroundColor: C.warningTint,
  },
  codLabel: { ...DP_TYPE.label, color: C.ink, fontWeight: '600' },
  codNote: { ...DP_TYPE.caption, color: C.inkMuted, marginTop: vs(2) },
  codValue: { ...DP_TYPE.title, color: C.ink, fontVariant: ['tabular-nums'] },
  note: { ...DP_TYPE.caption, color: C.inkMuted, marginTop: vs(10) },
  error: { ...DP_TYPE.caption, color: C.danger, marginTop: vs(10) },
  section: { marginTop: C.space.SECTION },
  row: { marginBottom: vs(10) },
  rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: hs(10) },
  rowTitle: { ...DP_TYPE.label, color: C.ink, fontWeight: '600' },
  rowAmount: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: hs(10),
    marginTop: vs(10),
  },
  rowTotalLabel: { ...DP_TYPE.caption, color: C.inkMuted },
  rowTotal: { ...DP_TYPE.title, color: C.ink, fontVariant: ['tabular-nums'] },
  rowPressed: { opacity: 0.85 },
  rowFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: hs(2),
    marginTop: vs(10),
  },
  rowAction: { ...DP_TYPE.caption, color: C.brand, fontWeight: '600' },
});