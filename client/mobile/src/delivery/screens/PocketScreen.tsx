import React, { useMemo, useState } from 'react';
import { Modal, Pressable, RefreshControl, StyleSheet, TextInput, View } from 'react-native';
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Banknote, Check, ChevronDown, ChevronUp, Gift, TrendingUp, Wallet, X } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { deliveryNavigationRef } from '@/features/delivery-partner/navigationRef';
import type {
  DeliveryPartnerStackParamList,
  DeliveryTabParamList,
} from '@/features/delivery-partner/navigation';
import { headlineRupees } from '@/features/delivery-partner/format';
import { gateway, type PayoutSummary, type RiderPayout } from '@/services/api/GatewayClient';
import { useCockpitStore } from '@/state/deliveryCockpitStore';
import { useCockpitData } from '../useCockpitData';
import { CockpitScreen } from '../Shell';
import { COCKPIT, CT_RADIUS, CT_SHADOW, CT_TYPE, NUMERAL } from '../theme/tokens';
import { hs, ms, vs } from '@/utils/responsive';

type Props = CompositeScreenProps<
  BottomTabScreenProps<DeliveryTabParamList, 'Pocket'>,
  NativeStackScreenProps<DeliveryPartnerStackParamList>
>;

interface DayBucket {
  key: string;
  label: string;
  date: string;
  totalPaisa: number;
  trips: RiderPayout[];
}

function startOfDay(d: Date): number {
  const copy = new Date(d);
  copy.setHours(0, 0, 0, 0);
  return copy.getTime();
}

function buildWeek(payouts: RiderPayout[]): DayBucket[] {
  const now = new Date();
  const buckets: DayBucket[] = [];
  for (let i = 6; i >= 0; i -= 1) {
    const day = new Date(now);
    day.setDate(now.getDate() - i);
    buckets.push({
      key: day.toDateString(),
      label: day.toLocaleDateString('en-IN', { weekday: 'short' }),
      date: day.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }),
      totalPaisa: 0,
      trips: [],
    });
  }
  for (const payout of payouts) {
    const stamp = payout.paidAt ? Date.parse(payout.paidAt) : Date.now();
    const key = new Date(stamp).toDateString();
    const bucket = buckets.find((b) => b.key === key);
    if (bucket) {
      bucket.totalPaisa += payout.totalPaisa;
      bucket.trips.push(payout);
    }
  }
  return buckets;
}

function summaryTips(summary: PayoutSummary): number | null {
  const value = (summary as PayoutSummary & { tipsPaisa?: number }).tipsPaisa;
  return typeof value === 'number' ? value : null;
}

export function PocketScreen(_props: Props) {
  const { loading, refresh } = useCockpitData();
  const payouts = useCockpitStore((s) => s.payouts);
  const summary = useCockpitStore((s) => s.summary);
  const [selected, setSelected] = useState<string>(new Date().toDateString());
  const [expanded, setExpanded] = useState<string | null>(new Date().toDateString());
  const [modal, setModal] = useState(false);
  const [depositOpen, setDepositOpen] = useState(false);
  const [depAmount, setDepAmount] = useState('');
  const [depUtr, setDepUtr] = useState('');
  const [depError, setDepError] = useState<string | null>(null);
  const [depBusy, setDepBusy] = useState(false);

  const submitDeposit = async () => {
    const amountRupees = Number(depAmount);
    const utr = depUtr.trim();
    if (!Number.isFinite(amountRupees) || amountRupees <= 0) {
      setDepError('Enter the amount you deposited.');
      return;
    }
    if (!utr) {
      setDepError('Enter the UPI/UTR reference for the transfer.');
      return;
    }
    setDepBusy(true);
    setDepError(null);
    try {
      await gateway.submitCodDeposit({
        amountPaisa: Math.round(amountRupees * 100),
        method: 'UPI',
        utrRef: utr,
      });
      setDepositOpen(false);
      setDepAmount('');
      setDepUtr('');
      await refresh();
    } catch (err) {
      setDepError(err instanceof Error ? err.message : 'Could not submit the deposit.');
    } finally {
      setDepBusy(false);
    }
  };

  const week = useMemo(() => buildWeek(payouts), [payouts]);
  const weekTotal = useMemo(() => week.reduce((sum, d) => sum + d.totalPaisa, 0), [week]);
  const selectedDay = week.find((d) => d.key === selected) ?? week[week.length - 1];
  const max = Math.max(1, ...week.map((d) => d.totalPaisa));
  const tips = summaryTips(summary);
  const deliveryEarnings = summary.paidPaisa + summary.pendingPaisa;

  const refreshControl = (
    <RefreshControl refreshing={loading} onRefresh={() => void refresh()} tintColor={COCKPIT.brand} />
  );

  return (
    <CockpitScreen title="Pocket" refreshControl={refreshControl}>
      {/* Hero metrics */}
      <View style={styles.section}>
        <View style={styles.heroRow}>
          <View style={styles.heroCell}>
            <AppText style={styles.heroLabel}>7-day earnings</AppText>
            <AppText style={styles.heroValue}>{headlineRupees(weekTotal)}</AppText>
          </View>
          <View style={styles.heroDivider} />
          <View style={styles.heroCell}>
            <AppText style={styles.heroLabel}>Selected day</AppText>
            <AppText style={styles.heroValue}>{headlineRupees(selectedDay?.totalPaisa ?? 0)}</AppText>
          </View>
        </View>
      </View>

      {/* 7-day interactive bar chart */}
      <View style={styles.section}>
        <View style={styles.card}>
          <View style={styles.cardHead}>
            <AppText style={styles.cardTitle}>This week</AppText>
            <AppText style={styles.cardHint}>Tap a day</AppText>
          </View>
          <View style={styles.chart}>
            {week.map((day) => {
              const height = Math.max(4, Math.round((day.totalPaisa / max) * ms(96)));
              const active = day.key === selected;
              return (
                <Pressable
                  key={day.key}
                  style={styles.barColumn}
                  onPress={() => {
                    setSelected(day.key);
                    setExpanded(day.key);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`${day.label}, ${headlineRupees(day.totalPaisa)}`}
                >
                  <AppText style={[styles.barValue, active ? styles.barValueOn : null]} numberOfLines={1}>
                    {day.totalPaisa > 0 ? headlineRupees(day.totalPaisa) : '—'}
                  </AppText>
                  <View style={styles.barTrack}>
                    <View style={[styles.bar, active ? styles.barOn : null, { height }]} />
                  </View>
                  <AppText style={[styles.barLabel, active ? styles.barLabelOn : null]}>{day.label}</AppText>
                </Pressable>
              );
            })}
          </View>
        </View>
      </View>

      {/* Daily trip accordion */}
      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <AppText style={styles.sectionTitle}>Daily trips</AppText>
          <AppText style={styles.sectionHint}>{selectedDay?.date ?? ''}</AppText>
        </View>
        <View style={styles.card}>
          {week
            .slice()
            .reverse()
            .map((day) => {
              const open = expanded === day.key;
              return (
                <View key={day.key} style={styles.accRow}>
                  <Pressable
                    style={styles.accHead}
                    onPress={() => {
                      setExpanded(open ? null : day.key);
                      setSelected(day.key);
                    }}
                    accessibilityRole="button"
                  >
                    <View style={styles.accDay}>
                      <AppText style={styles.accDayLabel}>{day.label}</AppText>
                      <AppText style={styles.accDayDate}>{day.date}</AppText>
                    </View>
                    <View style={styles.accRight}>
                      <AppText style={styles.accAmount}>{headlineRupees(day.totalPaisa)}</AppText>
                      {open ? (
                        <ChevronUp size={ms(16)} color={COCKPIT.inkSubtle} />
                      ) : (
                        <ChevronDown size={ms(16)} color={COCKPIT.inkSubtle} />
                      )}
                    </View>
                  </Pressable>
                  {open ? (
                    day.trips.length > 0 ? (
                      <View style={styles.tripList}>
                        {day.trips.map((trip) => (
                          <Pressable
                            key={trip.payoutId ?? trip.orderId}
                            style={styles.tripRow}
                            onPress={() =>
                              deliveryNavigationRef.isReady() &&
                              deliveryNavigationRef.navigate('EarningsDetail', { orderId: trip.orderId })
                            }
                            accessibilityRole="button"
                          >
                            <View style={styles.tripDot} />
                            <View style={styles.tripBody}>
                              <AppText style={styles.tripTitle} numberOfLines={1}>Order {trip.orderId}</AppText>
                              <AppText style={styles.tripMeta}>
                                {trip.distanceKm.toFixed(1)} km · {trip.status === 'PAID' ? 'Settled' : 'Pending'}
                              </AppText>
                            </View>
                            <AppText style={styles.tripAmount}>{headlineRupees(trip.totalPaisa)}</AppText>
                          </Pressable>
                        ))}
                      </View>
                    ) : (
                      <AppText style={styles.tripEmpty}>No trips on this day.</AppText>
                    )
                  ) : null}
                </View>
              );
            })}
        </View>
      </View>

      {/* Money summary */}
      <View style={styles.section}>
        <View style={styles.card}>
          <View style={styles.moneyRow}>
            <View style={[styles.moneyIcon, { backgroundColor: COCKPIT.warningSoft }]}>
              <Banknote size={ms(16)} color={COCKPIT.warning} strokeWidth={2.2} />
            </View>
            <View style={styles.moneyBody}>
              <AppText style={styles.moneyLabel}>COD cash in hand</AppText>
              <AppText style={styles.moneyHint}>
                {summary.codLimitPaisa != null
                  ? `Limit ${headlineRupees(summary.codLimitPaisa)} · hand back to the hub`
                  : 'Collect and hand back to the hub'}
              </AppText>
            </View>
            <AppText style={styles.moneyValue}>
              {headlineRupees(summary.codHeldPaisa ?? summary.codCollectedPaisa)}
            </AppText>
          </View>
          <View style={styles.moneyDivider} />
          <View style={styles.moneyRow}>
            <View style={[styles.moneyIcon, { backgroundColor: COCKPIT.successSoft }]}>
              <Gift size={ms(16)} color={COCKPIT.success} strokeWidth={2.2} />
            </View>
            <View style={styles.moneyBody}>
              <AppText style={styles.moneyLabel}>Customer Tips</AppText>
              <AppText style={styles.moneyHint}>Paid in full to you</AppText>
            </View>
            <AppText style={styles.moneyValue}>{tips === null ? '—' : headlineRupees(tips)}</AppText>
          </View>
          <View style={styles.moneyDivider} />
          <View style={styles.moneyRow}>
            <View style={[styles.moneyIcon, { backgroundColor: COCKPIT.brandSoft }]}>
              <TrendingUp size={ms(16)} color={COCKPIT.brand} strokeWidth={2.2} />
            </View>
            <View style={styles.moneyBody}>
              <AppText style={styles.moneyLabel}>Delivery earnings</AppText>
              <AppText style={styles.moneyHint}>Base + distance + surge</AppText>
            </View>
            <AppText style={styles.moneyValue}>{headlineRupees(deliveryEarnings)}</AppText>
          </View>
          <Pressable style={styles.summaryBtn} onPress={() => setModal(true)} accessibilityRole="button">
            <Wallet size={ms(16)} color={COCKPIT.brand} strokeWidth={2.2} />
            <AppText style={styles.summaryBtnText}>Payout summary</AppText>
          </Pressable>
          <Pressable
            style={styles.summaryBtn}
            onPress={() => {
              setDepError(null);
              setDepositOpen(true);
            }}
            accessibilityRole="button"
          >
            <Banknote size={ms(16)} color={COCKPIT.brand} strokeWidth={2.2} />
            <AppText style={styles.summaryBtnText}>Declare COD deposit</AppText>
          </Pressable>
        </View>
      </View>

      <Modal visible={modal} transparent animationType="fade" onRequestClose={() => setModal(false)}>
        <View style={styles.modalScrim}>
          <View style={styles.modalCard}>
            <View style={styles.modalHead}>
              <AppText style={styles.modalTitle}>Payout summary</AppText>
              <Pressable onPress={() => setModal(false)} hitSlop={12} accessibilityLabel="Close">
                <X size={ms(20)} color={COCKPIT.inkMuted} />
              </Pressable>
            </View>
            {[
              { label: 'Paid', value: summary.paidPaisa },
              { label: 'Pending', value: summary.pendingPaisa },
              { label: 'COD cash in hand', value: summary.codCollectedPaisa },
              { label: 'Tips', value: tips ?? 0 },
            ].map((row) => (
              <View key={row.label} style={styles.modalRow}>
                <AppText style={styles.modalLabel}>{row.label}</AppText>
                <AppText style={styles.modalValue}>{headlineRupees(row.value)}</AppText>
              </View>
            ))}
            <View style={styles.modalTotalRow}>
              <AppText style={styles.modalTotalLabel}>Delivery earnings</AppText>
              <AppText style={styles.modalTotalValue}>{headlineRupees(deliveryEarnings)}</AppText>
            </View>
            <View style={styles.modalNote}>
              <Check size={ms(13)} color={COCKPIT.success} strokeWidth={2.4} />
              <AppText style={styles.modalNoteText}>Cash collected is customer payment, not extra income.</AppText>
            </View>
            <Pressable style={styles.modalDone} onPress={() => setModal(false)} accessibilityRole="button">
              <AppText style={styles.modalDoneText}>Done</AppText>
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal visible={depositOpen} transparent animationType="fade" onRequestClose={() => setDepositOpen(false)}>
        <View style={styles.modalScrim}>
          <View style={styles.modalCard}>
            <View style={styles.modalHead}>
              <AppText style={styles.modalTitle}>Declare COD deposit</AppText>
              <Pressable onPress={() => setDepositOpen(false)} hitSlop={12} accessibilityLabel="Close">
                <X size={ms(20)} color={COCKPIT.inkMuted} />
              </Pressable>
            </View>
            <AppText style={styles.modalNoteText}>
              Transfer the cash to the Faazio hub UPI or zone cash head, then record the amount and UTR.
              An admin approves it before your limit is restored.
            </AppText>
            <TextInput
              style={styles.depositInput}
              placeholder="Amount (₹)"
              placeholderTextColor={COCKPIT.inkSubtle}
              keyboardType="numeric"
              value={depAmount}
              onChangeText={setDepAmount}
              accessibilityLabel="Deposit amount in rupees"
            />
            <TextInput
              style={styles.depositInput}
              placeholder="UPI / UTR reference"
              placeholderTextColor={COCKPIT.inkSubtle}
              autoCapitalize="characters"
              value={depUtr}
              onChangeText={setDepUtr}
              accessibilityLabel="UPI or UTR reference"
            />
            {depError ? <AppText style={styles.depositError}>{depError}</AppText> : null}
            <Pressable
              style={[styles.modalDone, depBusy ? styles.depositDisabled : null]}
              onPress={() => void submitDeposit()}
              disabled={depBusy}
              accessibilityRole="button"
            >
              <AppText style={styles.modalDoneText}>{depBusy ? 'Submitting…' : 'Submit deposit'}</AppText>
            </Pressable>
          </View>
        </View>
      </Modal>
    </CockpitScreen>
  );
}

const styles = StyleSheet.create({
  section: { paddingHorizontal: hs(16), marginTop: vs(16) },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: vs(10) },
  sectionTitle: { ...CT_TYPE.strong, color: COCKPIT.ink },
  sectionHint: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle },

  heroRow: { flexDirection: 'row', backgroundColor: COCKPIT.card, borderRadius: CT_RADIUS.lg, borderWidth: 1, borderColor: COCKPIT.border, paddingVertical: vs(16), ...CT_SHADOW.card },
  heroCell: { flex: 1, paddingHorizontal: hs(14) },
  heroDivider: { width: 1, backgroundColor: COCKPIT.border },
  heroLabel: { ...CT_TYPE.micro, color: COCKPIT.inkMuted },
  heroValue: { ...CT_TYPE.hero, color: COCKPIT.ink, marginTop: vs(4) },

  card: { backgroundColor: COCKPIT.card, borderRadius: CT_RADIUS.lg, borderWidth: 1, borderColor: COCKPIT.border, ...CT_SHADOW.card },
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: hs(14) },
  cardTitle: { ...CT_TYPE.strong, color: COCKPIT.ink },
  cardHint: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle },

  chart: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', paddingHorizontal: hs(10), paddingBottom: vs(12) },
  barColumn: { flex: 1, alignItems: 'center', gap: vs(4) },
  barValue: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle, ...NUMERAL },
  barValueOn: { color: COCKPIT.brand },
  barTrack: { height: ms(96), justifyContent: 'flex-end', width: '60%' },
  bar: { width: '100%', borderRadius: ms(5), backgroundColor: COCKPIT.brandSoft },
  barOn: { backgroundColor: COCKPIT.brand },
  barLabel: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle },
  barLabelOn: { color: COCKPIT.ink, fontFamily: CT_TYPE.strong.fontFamily },

  accRow: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COCKPIT.border },
  accHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: hs(14), paddingVertical: vs(12) },
  accDay: { flex: 1 },
  accDayLabel: { ...CT_TYPE.strong, color: COCKPIT.ink },
  accDayDate: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle, marginTop: vs(2) },
  accRight: { flexDirection: 'row', alignItems: 'center', gap: hs(8) },
  accAmount: { ...CT_TYPE.strong, color: COCKPIT.ink },
  tripList: { paddingHorizontal: hs(14), paddingBottom: vs(10) },
  tripRow: { flexDirection: 'row', alignItems: 'center', gap: hs(10), paddingVertical: vs(8) },
  tripDot: { width: ms(6), height: ms(6), borderRadius: ms(3), backgroundColor: COCKPIT.success },
  tripBody: { flex: 1 },
  tripTitle: { ...CT_TYPE.label, color: COCKPIT.ink },
  tripMeta: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle, marginTop: vs(2) },
  tripAmount: { ...CT_TYPE.strong, color: COCKPIT.ink },
  tripEmpty: { ...CT_TYPE.caption, color: COCKPIT.inkSubtle, paddingHorizontal: hs(14), paddingBottom: vs(12) },

  moneyRow: { flexDirection: 'row', alignItems: 'center', gap: hs(10), paddingHorizontal: hs(14), paddingVertical: vs(12) },
  moneyIcon: { width: ms(34), height: ms(34), borderRadius: ms(17), alignItems: 'center', justifyContent: 'center' },
  moneyBody: { flex: 1 },
  moneyLabel: { ...CT_TYPE.label, color: COCKPIT.ink },
  moneyHint: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle, marginTop: vs(2) },
  moneyValue: { ...CT_TYPE.strong, color: COCKPIT.ink },
  moneyDivider: { height: StyleSheet.hairlineWidth, backgroundColor: COCKPIT.border, marginLeft: hs(58) },
  summaryBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: hs(6), margin: hs(12), height: ms(44), borderRadius: CT_RADIUS.md, backgroundColor: COCKPIT.brandSoft },
  summaryBtnText: { ...CT_TYPE.strong, color: COCKPIT.brand },

  modalScrim: { flex: 1, backgroundColor: 'rgba(15,23,42,0.5)', justifyContent: 'center', paddingHorizontal: hs(24) },
  modalCard: { backgroundColor: COCKPIT.card, borderRadius: CT_RADIUS.xl, padding: hs(20) },
  modalHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: vs(12) },
  modalTitle: { ...CT_TYPE.title, color: COCKPIT.ink },
  modalRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: vs(8) },
  modalLabel: { ...CT_TYPE.body, color: COCKPIT.inkMuted },
  modalValue: { ...CT_TYPE.strong, color: COCKPIT.ink },
  modalTotalRow: { flexDirection: 'row', justifyContent: 'space-between', paddingTop: vs(10), marginTop: vs(4), borderTopWidth: 1, borderTopColor: COCKPIT.border },
  modalTotalLabel: { ...CT_TYPE.strong, color: COCKPIT.ink },
  modalTotalValue: { ...CT_TYPE.title, color: COCKPIT.successStrong },
  modalNote: { flexDirection: 'row', alignItems: 'center', gap: hs(6), marginTop: vs(14), backgroundColor: COCKPIT.successSoft, borderRadius: CT_RADIUS.md, padding: hs(10) },
  modalNoteText: { ...CT_TYPE.micro, color: COCKPIT.successStrong, flex: 1 },
  modalDone: { marginTop: vs(14), height: ms(46), borderRadius: CT_RADIUS.md, backgroundColor: COCKPIT.brand, alignItems: 'center', justifyContent: 'center' },
  modalDoneText: { ...CT_TYPE.strong, color: COCKPIT.onBrand },
  depositInput: {
    marginTop: vs(10),
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: CT_RADIUS.md,
    paddingHorizontal: hs(12),
    paddingVertical: vs(10),
    color: COCKPIT.ink,
  },
  depositError: { ...CT_TYPE.micro, color: COCKPIT.danger, marginTop: vs(8) },
  depositDisabled: { opacity: 0.6 },
});
