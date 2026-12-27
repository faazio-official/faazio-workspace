import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, CheckCircle2, Clock, Gift, Lock } from 'lucide-react-native';
import AppText from '@/components/AppText';
import {
  gateway,
  type DeliveryIncentiveAward,
  type DeliveryIncentiveProgress,
  type DeliveryIncentiveStatus,
} from '@/services/api/GatewayClient';
import type { DeliveryPartnerStackParamList } from '@/features/delivery-partner/navigation';
import { type CockpitPalette, CT_RADIUS, CT_TYPE } from '../theme/tokens';
import { useCockpitColors } from '../theme/themeStore';
import { ms, vs } from '@/utils/responsive';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'Incentives'>;

const METRIC_LABEL: Record<DeliveryIncentiveProgress['metric'], string> = {
  DAILY_ORDERS: 'orders today',
  WEEKLY_ORDERS: 'orders this week',
  REFERRALS: 'successful referrals',
};

function rupees(paisa: number): string {
  return `₹${Math.round(paisa / 100).toLocaleString('en-IN')}`;
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

function statusLabel(status: string): string {
  switch (status) {
    case 'ACCRUED':
      return 'Credited to payout';
    case 'PAID':
      return 'Paid out';
    case 'VOID':
      return 'Void';
    default:
      return status.charAt(0) + status.slice(1).toLowerCase();
  }
}

export function IncentivesScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const [status, setStatus] = useState<DeliveryIncentiveStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setStatus(await gateway.getDeliveryIncentives());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your incentives.');
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    void load().finally(() => setLoading(false));
  }, [load]);

  const rules = status?.rules ?? [];
  const history: DeliveryIncentiveAward[] = status?.history ?? [];

  return (
    <View style={[styles.root, { paddingTop: insets.top + vs(8) }]}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Go back"
          style={styles.iconButton}
          onPress={() => navigation.goBack()}
        >
          <ArrowLeft size={ms(20)} color={C.ink} />
        </Pressable>
        <AppText style={styles.headerTitle}>Your incentives</AppText>
        <View style={styles.iconButtonGhost} />
      </View>

      <ScrollView
        testID="incentives-scroll"
        contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + vs(28) }]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void load().finally(() => setRefreshing(false));
            }}
            tintColor={C.brand}
          />
        }
      >
        {loading ? (
          <View style={styles.center} testID="incentives-loading">
            <ActivityIndicator color={C.brand} />
          </View>
        ) : error ? (
          <View style={styles.card}>
            <AppText style={styles.error}>{error}</AppText>
            <Pressable
              accessibilityRole="button"
              style={styles.retry}
              onPress={() => {
                setLoading(true);
                void load().finally(() => setLoading(false));
              }}
            >
              <AppText style={styles.retryText}>Retry</AppText>
            </Pressable>
          </View>
        ) : (
          <>
            {status?.restricted ? (
              <View style={[styles.card, styles.warnCard]}>
                <Lock size={ms(18)} color={C.warning} />
                <View style={styles.flex}>
                  <AppText style={styles.cardTitle}>Incentives paused for your account</AppText>
                  <AppText style={styles.muted}>
                    {status.restrictedUntil
                      ? `Available again from ${shortDate(status.restrictedUntil)}.`
                      : 'Contact support if you think this is a mistake.'}
                  </AppText>
                </View>
              </View>
            ) : null}

            <View style={[styles.card, styles.summary]}>
              <View style={styles.summaryIcon}>
                <Gift size={ms(20)} color={C.brand} />
              </View>
              <View style={styles.flex}>
                <AppText style={styles.muted}>Total incentives earned</AppText>
                <AppText style={styles.total}>{rupees(status?.accruedPaisa ?? 0)}</AppText>
              </View>
            </View>

            <AppText style={styles.section}>Active offers</AppText>
            {rules.length === 0 ? (
              <View style={styles.card}>
                <AppText style={styles.muted}>
                  No active incentive offers right now. New targets appear here as soon as the hub
                  publishes them.
                </AppText>
              </View>
            ) : (
              rules.map((rule) => {
                const pct = Math.min(100, Math.round((rule.current / Math.max(1, rule.threshold)) * 100));
                return (
                  <View key={rule.ruleId} style={styles.card}>
                    <View style={styles.row}>
                      <AppText style={styles.cardTitle} numberOfLines={2}>
                        {rule.title}
                      </AppText>
                      <AppText style={styles.bonus}>{rupees(rule.bonusPaisa)}</AppText>
                    </View>
                    <AppText style={styles.muted}>
                      Complete {rule.threshold} {METRIC_LABEL[rule.metric] ?? 'orders'}
                    </AppText>
                    <View style={styles.progressTrack}>
                      <View style={[styles.progressFill, { width: `${pct}%` }]} />
                    </View>
                    <View style={styles.row}>
                      <AppText style={styles.progressText}>
                        {Math.min(rule.current, rule.threshold)} / {rule.threshold}
                      </AppText>
                      {rule.accrued ? (
                        <View style={styles.pillRow}>
                          <CheckCircle2 size={ms(14)} color={C.success} />
                          <AppText style={[styles.pillText, { color: C.success }]}>Earned</AppText>
                        </View>
                      ) : rule.achieved ? (
                        <AppText style={[styles.pillText, { color: C.brand }]}>Crediting soon</AppText>
                      ) : rule.validTo ? (
                        <View style={styles.pillRow}>
                          <Clock size={ms(13)} color={C.inkMuted} />
                          <AppText style={styles.muted}>Ends {shortDate(rule.validTo)}</AppText>
                        </View>
                      ) : null}
                    </View>
                  </View>
                );
              })
            )}

            <AppText style={styles.section}>Earned history</AppText>
            {history.length === 0 ? (
              <View style={styles.card}>
                <AppText style={styles.muted}>Completed incentives will appear here.</AppText>
              </View>
            ) : (
              history.map((award) => (
                <View key={award.incentiveId} style={[styles.card, styles.row]}>
                  <View style={styles.flex}>
                    <AppText style={styles.cardTitle} numberOfLines={1}>
                      {award.title}
                    </AppText>
                    <AppText style={styles.muted}>
                      {statusLabel(award.status)} · {shortDate(award.createdAt)}
                    </AppText>
                  </View>
                  <AppText style={styles.bonus}>{rupees(award.amountPaisa)}</AppText>
                </View>
              ))
            )}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const makeStyles = (C: CockpitPalette) => StyleSheet.create({
  root: { flex: 1, backgroundColor: C.canvas },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: ms(16),
    paddingBottom: vs(10),
  },
  headerTitle: { ...CT_TYPE.title, color: C.ink },
  iconButton: {
    width: ms(44),
    height: ms(44),
    borderRadius: CT_RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: C.card,
  },
  iconButtonGhost: { width: ms(44), height: ms(44) },
  body: { padding: ms(16), gap: vs(10) },
  center: { paddingVertical: vs(40), alignItems: 'center' },
  card: {
    gap: vs(8),
    padding: ms(16),
    borderRadius: CT_RADIUS.lg,
    backgroundColor: C.card,
  },
  warnCard: { flexDirection: 'row', alignItems: 'flex-start', gap: ms(10) },
  summary: { flexDirection: 'row', alignItems: 'center', gap: ms(12) },
  summaryIcon: {
    width: ms(44),
    height: ms(44),
    borderRadius: CT_RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: C.brandSoft,
  },
  total: { ...CT_TYPE.title, color: C.ink },
  section: { ...CT_TYPE.label, color: C.inkMuted, marginTop: vs(6) },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: ms(8) },
  flex: { flex: 1, gap: vs(2) },
  cardTitle: { ...CT_TYPE.label, color: C.ink, flex: 1 },
  bonus: { ...CT_TYPE.label, color: C.brand },
  muted: { ...CT_TYPE.caption, color: C.inkMuted },
  progressTrack: {
    height: ms(8),
    borderRadius: CT_RADIUS.pill,
    backgroundColor: C.inset,
    overflow: 'hidden',
  },
  progressFill: { height: '100%', borderRadius: CT_RADIUS.pill, backgroundColor: C.brand },
  progressText: { ...CT_TYPE.caption, color: C.ink, fontVariant: ['tabular-nums'] },
  pillRow: { flexDirection: 'row', alignItems: 'center', gap: ms(4) },
  pillText: { ...CT_TYPE.caption },
  error: { ...CT_TYPE.body, color: C.danger },
  retry: {
    alignSelf: 'flex-start',
    paddingHorizontal: ms(14),
    paddingVertical: vs(8),
    borderRadius: CT_RADIUS.sm,
    backgroundColor: C.brandSoft,
  },
  retryText: { ...CT_TYPE.label, color: C.brand },
});
