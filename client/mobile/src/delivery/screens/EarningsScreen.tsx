import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, Share, StyleSheet, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { ChevronDown, ChevronLeft, ChevronRight, Share2 } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { gateway, type DeliveryEarnings } from '@/services/api/GatewayClient';
import type { DeliveryPartnerStackParamList } from '@/features/delivery-partner/navigation';
import { CockpitHeader } from '../Shell';
import { CT_RADIUS, CT_TYPE } from '../theme/tokens';
import { useCockpitColors } from '../theme/themeStore';
import { formatINR, formatINRShort, formatLoginHours, tabular } from '../format';
import { hs, ms, vs } from '@/utils/responsive';
import { earningsShareSummary } from '@/utils/sharePayloads';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'Earnings'>;
type Period = 'day' | 'week' | 'month';

function AccordionCard({ title, amount, lines, defaultOpen = false }: {
  title: string;
  amount: number;
  lines: { label: string; value: string }[];
  defaultOpen?: boolean;
}) {
  const C = useCockpitColors();
  const [open, setOpen] = useState(defaultOpen);
  return (
    <View style={styles.accCard}>
      <Pressable onPress={() => setOpen((v) => !v)} style={styles.accHead} accessibilityRole="button">
        <AppText style={[CT_TYPE.label, { color: C.ink }]}>{title}</AppText>
        <View style={styles.accRight}>
          <AppText style={[CT_TYPE.strong, tabular, { color: C.ink }]}>{formatINR(amount)}</AppText>
          <ChevronDown size={ms(16)} color={C.inkMuted} style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }} />
        </View>
      </Pressable>
      {open ? (
        <View style={{ paddingVertical: vs(6) }}>
          {lines.length === 0 ? (
            <AppText style={[CT_TYPE.caption, { color: C.inkMuted, paddingVertical: vs(6) }]}>No entries in this period.</AppText>
          ) : (
            lines.map((l, i) => (
              <View key={i} style={styles.accLine}>
                <AppText style={[CT_TYPE.caption, { color: C.inkMuted, flex: 1 }]}>{l.label}</AppText>
                <AppText style={[CT_TYPE.caption, tabular, { color: C.ink }]}>{l.value}</AppText>
              </View>
            ))
          )}
        </View>
      ) : null}
    </View>
  );
}

export function EarningsScreen({ navigation }: Props) {
  const C = useCockpitColors();
  const [period, setPeriod] = useState<Period>('day');
  const [anchor, setAnchor] = useState<string | undefined>(undefined);
  const [data, setData] = useState<DeliveryEarnings | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeBucket, setActiveBucket] = useState<number | null>(null);

  const load = useCallback(async (p: Period, a?: string) => {
    setError(null);
    try {
      const res = await gateway.getDeliveryEarnings(p, a);
      setData(res);
      setActiveBucket(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load earnings.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    void load(period, anchor);
  }, [period, anchor, load]);

  const maxBucket = useMemo(
    () => Math.max(1, ...(data?.buckets ?? []).map((b) => b.totalPaisa)),
    [data],
  );

  const share = useCallback(() => {
    if (!data) return;
    void Share.share({ message: earningsShareSummary(data) });
  }, [data]);

  const shift = (delta: number) => {
    if (!data) return;
    setAnchor(delta < 0 ? data.prevAnchor : data.nextAnchor);
  };

  return (
    <View style={[styles.screen, { backgroundColor: C.canvas }]}>
      <CockpitHeader
        title="Earnings"
        onBack={() => navigation.goBack()}
        showActions={false}
        right={
          <Pressable
            onPress={share}
            style={styles.shareBtn}
            accessibilityRole="button"
            accessibilityLabel="Share earnings summary"
            hitSlop={8}
          >
            <Share2 size={ms(16)} color={C.ink} />
            <AppText style={[CT_TYPE.label, { color: C.ink }]}>Share</AppText>
          </Pressable>
        }
      />
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(period, anchor); }} tintColor={C.brand} />}
      >
        <View style={styles.segmentTrack}>
          {(['day', 'week', 'month'] as const).map((p) => {
            const active = period === p;
            return (
              <Pressable
                key={p}
                onPress={() => { setAnchor(undefined); setPeriod(p); }}
                style={[styles.togglePill, { backgroundColor: active ? C.ink : 'transparent' }]}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <AppText style={[CT_TYPE.label, { color: active ? C.onInk : C.inkMuted }]}>
                  {p === 'day' ? 'Day' : p === 'week' ? 'Week' : 'Month'}
                </AppText>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.totalBlock}>
          <View style={styles.periodRow}>
            <Pressable onPress={() => shift(-1)} disabled={!data?.prevAnchor} accessibilityLabel="Previous period" style={styles.arrowBtn}>
              <ChevronLeft size={ms(18)} color={data?.prevAnchor ? C.ink : C.border} />
            </Pressable>
            <AppText style={[CT_TYPE.label, { color: C.ink, flex: 1, textAlign: 'center' }]} numberOfLines={1}>
              {data?.label ?? 'Loading…'}
            </AppText>
            <Pressable onPress={() => shift(1)} disabled={!data?.nextAnchor} accessibilityLabel="Next period" style={styles.arrowBtn}>
              <ChevronRight size={ms(18)} color={data?.nextAnchor ? C.ink : C.border} />
            </Pressable>
          </View>
          {loading ? (
            <ActivityIndicator color={C.brand} style={{ marginVertical: vs(12) }} />
          ) : error ? (
            <AppText style={[CT_TYPE.label, { color: C.danger, textAlign: 'center' }]}>{error}</AppText>
          ) : data ? (
            <AppText style={[styles.netValue, { color: C.ink }]}>{formatINR(data.totalNetPaisa)}</AppText>
          ) : null}
        </View>

        {data ? (
          <>
            <View style={styles.chartCard}>
              {period !== 'day' ? (
                <>
                  <AppText style={[CT_TYPE.caption, { color: C.inkMuted, marginBottom: vs(8) }]}>
                    {period === 'week' ? 'Daily earnings' : 'Weekly buckets'}
                  </AppText>
                  <View style={styles.chartRow}>
                    {data.buckets.map((b, i) => {
                      const heightPct = Math.max(4, Math.round((b.totalPaisa / maxBucket) * 100));
                      const active = activeBucket === i;
                      return (
                        <Pressable key={b.key} onPress={() => setActiveBucket(active ? null : i)} style={styles.barCol}>
                          <AppText style={[styles.barLabel, { color: active ? C.ink : C.inkMuted }]} numberOfLines={1}>
                            {formatINRShort(active ? b.totalPaisa : b.totalPaisa).replace('₹', '₹')}
                          </AppText>
                          <View style={styles.barTrack}>
                            <View
                              style={[
                                styles.bar,
                                { height: `${heightPct}%`, backgroundColor: active ? C.brand : C.ink },
                              ]}
                            />
                          </View>
                          <AppText style={[styles.barAxis, { color: C.inkMuted }]} numberOfLines={1}>{b.label}</AppText>
                        </Pressable>
                      );
                    })}
                  </View>
                </>
              ) : null}
              <View style={[styles.kpiRow, period !== 'day' ? { marginTop: vs(16), paddingTop: vs(12) } : null]}>
                <View style={styles.kpi}>
                  <AppText style={[styles.kpiValue, { color: C.ink }]}>{formatINRShort(data.kpis.earningsPerHourPaisa)}</AppText>
                  <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>Earnings/hour</AppText>
                </View>
                <View style={styles.kpi}>
                  <AppText style={[styles.kpiValue, { color: C.ink }]}>{data.kpis.orders}</AppText>
                  <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>Orders</AppText>
                </View>
                <View style={styles.kpi}>
                  <AppText style={[styles.kpiValue, { color: C.ink }]}>{formatLoginHours(data.kpis.loginHours)}</AppText>
                  <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>Login hours</AppText>
                </View>
              </View>
            </View>

            <AccordionCard title="Order earning" amount={data.orderEarningPaisa} lines={[{ label: 'Delivered order payouts', value: formatINR(data.orderEarningPaisa) }]} />
            <AccordionCard title="Incentive" amount={data.incentivePaisa} lines={[{ label: 'Gig & order incentives', value: formatINR(data.incentivePaisa) }]} />
            <AccordionCard title="Other earnings" amount={data.otherEarningsPaisa} lines={[{ label: 'Tips & other credits', value: formatINR(data.otherEarningsPaisa) }]} />
            <AccordionCard title="Deductions / Adjustments" amount={data.deductionsPaisa} lines={[{ label: 'Penalties & adjustments', value: formatINR(data.deductionsPaisa) }]} />
            <AppText style={[CT_TYPE.caption, { color: C.inkMuted, textAlign: 'center', marginTop: vs(10) }]}>
              {formatINR(data.orderEarningPaisa)} + {formatINR(data.incentivePaisa)} + {formatINR(data.otherEarningsPaisa)} − {formatINR(data.deductionsPaisa)} = {formatINR(data.totalNetPaisa)}
            </AppText>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  scroll: { paddingBottom: vs(32), paddingTop: vs(8) },
  shareBtn: { flexDirection: 'row', alignItems: 'center', gap: hs(6), minHeight: 48, paddingHorizontal: hs(8) },
  segmentTrack: {
    flexDirection: 'row',
    marginHorizontal: hs(20),
    borderRadius: CT_RADIUS.pill,
    padding: hs(4),
    gap: hs(4),
  },
  togglePill: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 40, borderRadius: CT_RADIUS.pill },
  totalBlock: { marginHorizontal: hs(20), paddingVertical: vs(20), marginBottom: vs(12) },
  periodRow: { flexDirection: 'row', alignItems: 'center', marginBottom: vs(4) },
  arrowBtn: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  netValue: { fontFamily: CT_TYPE.hero.fontFamily, fontSize: ms(34), lineHeight: ms(40), textAlign: 'center', ...tabular },
  chartCard: { marginHorizontal: hs(20), paddingVertical: hs(12), marginBottom: vs(16) },
  chartRow: { flexDirection: 'row', alignItems: 'flex-end', gap: hs(6), height: vs(170) },
  barCol: { flex: 1, alignItems: 'center', height: '100%', justifyContent: 'flex-end' },
  barLabel: { ...CT_TYPE.micro, fontSize: ms(8), marginBottom: vs(2) },
  barTrack: { width: '55%', flex: 1, justifyContent: 'flex-end' },
  bar: { width: '100%', borderTopLeftRadius: ms(4), borderTopRightRadius: ms(4), minHeight: vs(3) },
  barAxis: { ...CT_TYPE.micro, fontSize: ms(9), marginTop: vs(4) },
  kpiRow: { flexDirection: 'row' },
  kpi: { flex: 1, alignItems: 'center', gap: vs(2) },
  kpiValue: { ...CT_TYPE.strong, fontSize: ms(15), ...tabular },
  accCard: { marginHorizontal: hs(20), marginBottom: vs(4) },
  accHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 48, paddingVertical: vs(12) },
  accRight: { flexDirection: 'row', alignItems: 'center', gap: hs(6) },
  accLine: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: vs(4) },
});
