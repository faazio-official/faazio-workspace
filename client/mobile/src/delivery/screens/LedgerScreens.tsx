import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, RefreshControl, StyleSheet, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import AppText from '@/components/AppText';
import { gateway } from '@/services/api/GatewayClient';
import type { DeliveryPartnerStackParamList } from '@/features/delivery-partner/navigation';
import { CockpitScreen } from '../Shell';
import { CT_RADIUS, CT_TYPE } from '../theme/tokens';
import { useCockpitColors } from '../theme/themeStore';
import { formatISTDateNumeric, formatISTClock, formatINR, formatMinutes, tabular } from '../format';
import { hs, vs } from '@/utils/responsive';

type Rows = { key: string; title: string; sub?: string; amount?: string; amountTone?: 'pos' | 'neg' | 'muted' }[];

function useLedger(loader: () => Promise<Rows>, deps: unknown[] = []) {
  const [rows, setRows] = useState<Rows | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async () => {
    setError(null);
    try {
      setRows(await loader());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load this statement.');
    } finally {
      setRefreshing(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    void load();
  }, [load]);
  return { rows, error, refreshing, setRefreshing, load };
}

function LedgerView({ title, rows, error, refreshing, setRefreshing, load, emptyTitle }: {
  title: string;
  rows: Rows | null;
  error: string | null;
  refreshing: boolean;
  setRefreshing: (v: boolean) => void;
  load: () => Promise<void>;
  emptyTitle: string;
}) {
  const C = useCockpitColors();
  return (
    <CockpitScreen
      title={title}
      showActions={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={C.brand} />}
    >
      {error ? (
        <AppText style={[CT_TYPE.label, { color: C.danger, marginTop: vs(12) }]}>{error}</AppText>
      ) : rows === null ? (
        <ActivityIndicator color={C.brand} style={{ marginTop: vs(40) }} />
      ) : rows.length === 0 ? (
        <View style={styles.empty}>
          <AppText style={[CT_TYPE.label, { color: C.ink }]}>{emptyTitle}</AppText>
          <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>New entries will appear here automatically.</AppText>
        </View>
      ) : (
        <View style={styles.card}>
          {rows.map((row, idx) => (
            <View
              key={row.key}
              style={[styles.row, idx > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.hairline } : null]}
            >
              <View style={styles.rowBody}>
                <AppText style={[CT_TYPE.label, { color: C.ink }]} numberOfLines={1}>{row.title}</AppText>
                {row.sub ? <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]} numberOfLines={1}>{row.sub}</AppText> : null}
              </View>
              {row.amount ? (
                <AppText
                  style={[
                    CT_TYPE.strong,
                    tabular,
                    {
                      color:
                        row.amountTone === 'neg' ? C.danger : row.amountTone === 'muted' ? C.inkMuted : C.ink,
                    },
                  ]}
                >
                  {row.amount}
                </AppText>
              ) : null}
            </View>
          ))}
        </View>
      )}
    </CockpitScreen>
  );
}

export function PocketStatementScreen(_: NativeStackScreenProps<DeliveryPartnerStackParamList, 'PocketStatement'>) {
  const ledger = useLedger(async () => {
    const res = await gateway.getDeliveryPocketStatement();
    return res.entries.map((e) => ({
      key: e.id,
      title: e.label || e.type,
      sub: `${formatISTClock(e.at)} · ${formatISTDateNumeric(e.at.slice(0, 10))}${e.status ? ` · ${e.status}` : ''}`,
      amount: `${e.amountPaisa >= 0 ? '+' : ''}${formatINR(e.amountPaisa)}`,
      amountTone: (e.amountPaisa >= 0 ? 'pos' : 'neg') as 'pos' | 'neg',
    }));
  });
  return <LedgerView title="Pocket statement" emptyTitle="No pocket entries yet" {...ledger} />;
}

export function DeductionStatementScreen(_: NativeStackScreenProps<DeliveryPartnerStackParamList, 'DeductionStatement'>) {
  const ledger = useLedger(async () => {
    const res = await gateway.getDeliveryDeductionStatement();
    return res.entries.map((e) => ({
      key: e.id,
      title: e.reason,
      sub: `${formatISTDateNumeric(e.createdAt.slice(0, 10))}${e.orderId ? ` · Order ${e.orderId}` : ''} · ${e.status}`,
      amount: `-${formatINR(e.paisa)}`,
      amountTone: 'neg' as const,
    }));
  });
  return <LedgerView title="Deduction statement" emptyTitle="No deductions" {...ledger} />;
}

export function TipsStatementScreen(_: NativeStackScreenProps<DeliveryPartnerStackParamList, 'TipsStatement'>) {
  const ledger = useLedger(async () => {
    const res = await gateway.getDeliveryTipsStatement();
    return res.entries.map((e) => ({
      key: e.orderId,
      title: `Tip · Order ${e.orderId}`,
      sub: e.deliveredAt ? `${formatISTClock(e.deliveredAt)} · ${formatISTDateNumeric(e.deliveredAt.slice(0, 10))}` : undefined,
      amount: `+${formatINR(e.paisa)}`,
      amountTone: 'pos' as const,
    }));
  });
  return <LedgerView title="Customer tips statement" emptyTitle="No tips yet" {...ledger} />;
}

export function GigsHistoryScreen(_: NativeStackScreenProps<DeliveryPartnerStackParamList, 'GigsHistory'>) {
  const ledger = useLedger(async () => {
    const res = await gateway.getDeliveryGigsHistory();
    return res.entries.map((e) => ({
      key: e.bookingId,
      title: `${formatISTDateNumeric(e.date)} · ${String(e.hour).padStart(2, '0')}:00`,
      sub: `${e.status} · ${e.tier}${e.breakMinutes ? ` · ${e.breakMinutes} min break` : ''}${e.noMinLoginHours ? ' · Free Gig' : ''}`,
    }));
  });
  return <LedgerView title="Gigs history" emptyTitle="No gigs booked yet" {...ledger} />;
}

export function TripsHistoryScreen(_: NativeStackScreenProps<DeliveryPartnerStackParamList, 'TripsHistory'>) {
  const ledger = useLedger(async () => {
    const res = await gateway.getDeliveryTripsHistory();
    return res.entries.map((e) => ({
      key: e.orderId,
      title: `Order ${e.orderId}`,
      sub: `${e.status} · ${(e.distanceMeters / 1000).toFixed(1)} km${e.completedAt ? ` · ${formatISTDateNumeric(e.completedAt.slice(0, 10))}` : ''}`,
      amount: formatINR(e.payoutPaisa + e.tipPaisa),
      amountTone: 'pos' as const,
    }));
  });
  return <LedgerView title="Trips history" emptyTitle="No trips yet" {...ledger} />;
}

export function formatLedgerDuration(minutes: number): string {
  return formatMinutes(minutes);
}

const styles = StyleSheet.create({
  empty: { alignItems: 'center', gap: vs(6), padding: hs(22), marginTop: vs(16) },
  card: { marginTop: vs(12), paddingHorizontal: hs(14) },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: hs(12), paddingVertical: vs(12), minHeight: vs(52) },
  rowBody: { flex: 1, gap: vs(2) },
});
