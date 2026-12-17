import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  CalendarClock,
  ChevronRight,
  MapPin,
  Navigation,
  Route as RouteIcon,
  Sparkles,
  Star,
  Store,
  TrendingUp,
} from 'lucide-react-native';
import AppText from '@/components/AppText';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { deliveryNavigationRef } from '@/features/delivery-partner/navigationRef';
import type {
  DeliveryPartnerStackParamList,
  DeliveryTabParamList,
} from '@/features/delivery-partner/navigation';
import { formatKm, formatEta } from '@/features/delivery-partner/routeGeometry';
import { formatOnlineTime, headlineRupees } from '@/features/delivery-partner/format';
import type { RiderPayout } from '@/services/api/GatewayClient';
import { gateway } from '@/services/api/GatewayClient';
import { useCockpitStore } from '@/state/deliveryCockpitStore';
import { useCockpitData } from '../useCockpitData';
import { CockpitScreen } from '../Shell';
import {
  dropOf,
  isActiveOrder,
  orderStage,
  pickupOf,
  STAGE_STEPS,
  stageIndex,
} from '../stage';
import { COCKPIT, CT_RADIUS, CT_SHADOW, CT_TYPE } from '../theme/tokens';
import { hs, ms, vs } from '@/utils/responsive';

type Props = CompositeScreenProps<
  BottomTabScreenProps<DeliveryTabParamList, 'Feed'>,
  NativeStackScreenProps<DeliveryPartnerStackParamList>
>;

const DAILY_DELIVERY_TARGET = 10;

/** One gateway-configured DAILY_ORDERS incentive rule (threshold in deliveries, bonus in paisa). */
export interface DailyBonusRule {
  threshold: number;
  bonusPaisa: number;
}

export interface DeliveryProgress {
  /** One entry per delivery in the target; `true` once that delivery is done. */
  blocks: boolean[];
  completed: number;
  target: number;
  /** Deliveries still needed for the next bonus slab (0 once every slab is earned). */
  remaining: number;
  /** Paisa unlocked by that next slab (0 when none is left). */
  bonusPaisa: number;
}

/**
 * Delivery-count progress for the active gig: segmented milestone blocks plus the next bonus
 * unlock. Slabs come from the gateway-configured DAILY_ORDERS incentive rules — never hardcoded.
 */
export function deliveryProgress(completed: number, rules: DailyBonusRule[] = []): DeliveryProgress {
  const done = Math.max(0, Math.floor(completed));
  const daily = rules
    .filter((r) => r.threshold > 0)
    .sort((a, b) => a.threshold - b.threshold);
  const target = daily.length > 0 ? Math.max(...daily.map((r) => r.threshold)) : DAILY_DELIVERY_TARGET;
  const next = daily.find((r) => r.threshold > done) ?? null;
  return {
    blocks: Array.from({ length: target }, (_, i) => i < done),
    completed: done,
    target,
    remaining: next ? next.threshold - done : 0,
    bonusPaisa: next ? next.bonusPaisa : 0,
  };
}

function dayKey(iso: string | undefined): string {
  if (!iso) return '';
  return new Date(iso).toDateString();
}

function KpiCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <View style={styles.kpi}>
      <AppText style={styles.kpiValue} numberOfLines={1}>{value}</AppText>
      <AppText style={styles.kpiLabel}>{label}</AppText>
      {hint ? <AppText style={styles.kpiHint}>{hint}</AppText> : null}
    </View>
  );
}

function ActiveOrderCard({ orderId }: { orderId: string }) {
  const order = useCockpitStore((s) => s.orders.find((o) => o.orderId === orderId));
  if (!order) return null;
  const stage = orderStage(order);
  const info = STAGE_STEPS[Math.max(0, stageIndex(stage))];
  const store = pickupOf(order);
  const drop = dropOf(order);
  const toStore = stage === 'assigned' || stage === 'at_store';
  const target = toStore ? store : drop;
  const tipPaisa = order.tipPaisa ?? 0;
  return (
    <Pressable
      style={styles.orderCard}
      onPress={() =>
        deliveryNavigationRef.isReady() &&
        deliveryNavigationRef.navigate('OrderDetails', { orderId: order.orderId })
      }
      accessibilityRole="button"
    >
      <View style={styles.orderTop}>
        <View style={styles.orderStageChip}>
          <RouteIcon size={ms(12)} color={COCKPIT.brand} strokeWidth={2.2} />
          <AppText style={styles.orderStageText}>{info?.label ?? 'Assigned'}</AppText>
        </View>
        <AppText style={styles.orderPayout}>{headlineRupees(order.payoutAmountPaisa)}</AppText>
      </View>
      <View style={styles.orderStop}>
        <Store size={ms(15)} color={COCKPIT.warning} strokeWidth={2} />
        <AppText style={styles.orderStopText} numberOfLines={1}>{store?.label || 'Store'}</AppText>
      </View>
      <View style={styles.orderStop}>
        <MapPin size={ms(15)} color={COCKPIT.brand} strokeWidth={2} />
        <AppText style={styles.orderStopText} numberOfLines={1}>{drop?.customerName || drop?.label || 'Customer'}</AppText>
      </View>
      <View style={styles.orderFoot}>
        <AppText style={styles.orderMeta}>
          {formatKm(order.totalDistanceMeters)} · {formatEta(order.estimatedDurationSeconds)} · Order {order.customerOrderId}
        </AppText>
        {tipPaisa > 0 ? (
          <AppText style={styles.orderTip}>Includes {headlineRupees(tipPaisa)} tip</AppText>
        ) : null}
        <View style={styles.openCta}>
          <AppText style={styles.openCtaText}>{toStore ? 'Pick up' : 'Deliver'}</AppText>
          <ChevronRight size={ms(14)} color={COCKPIT.brand} strokeWidth={2.4} />
        </View>
      </View>
      {target?.address ? <AppText style={styles.orderAddress} numberOfLines={1}>{target.address}</AppText> : null}
    </Pressable>
  );
}

function HistoryRow({ payout, tipPaisa }: { payout: RiderPayout; tipPaisa: number }) {
  return (
    <Pressable
      style={styles.historyRow}
      onPress={() =>
        deliveryNavigationRef.isReady() &&
        deliveryNavigationRef.navigate('EarningsDetail', { orderId: payout.orderId })
      }
      accessibilityRole="button"
    >
      <View style={styles.historyIcon}>
        <TrendingUp size={ms(15)} color={COCKPIT.success} strokeWidth={2.2} />
      </View>
      <View style={styles.historyBody}>
        <AppText style={styles.historyTitle} numberOfLines={1}>Order {payout.orderId}</AppText>
        <AppText style={styles.historyMeta}>
          {payout.distanceKm.toFixed(1)} km · {payout.status === 'PAID' ? 'Settled' : 'Pending'}
        </AppText>
        {tipPaisa > 0 ? (
          <AppText style={styles.historyTip}>Includes {headlineRupees(tipPaisa)} tip</AppText>
        ) : null}
      </View>
      <AppText style={styles.historyAmount}>{headlineRupees(payout.totalPaisa)}</AppText>
    </Pressable>
  );
}

export function FeedScreen(_props: Props) {
  const { loading, refresh } = useCockpitData();
  const rider = useDeliveryPartnerStore((s) => s.rider);
  const online = useDeliveryPartnerStore((s) => s.online);
  const orders = useCockpitStore((s) => s.orders);
  const payouts = useCockpitStore((s) => s.payouts);
  const shift = useCockpitStore((s) => s.shift);
  const [period, setPeriod] = useState<'day' | 'week'>('day');
  const [list, setList] = useState<'active' | 'history'>('active');
  const [rules, setRules] = useState<DailyBonusRule[]>([]);

  const active = orders.filter(isActiveOrder);
  const offers = orders.filter((o) => o.status === 'ASSIGNED');
  const live = active.length > 0 || offers.length > 0;

  const kpis = useMemo(() => {
    const earnings = shift?.shiftEarningsPaisa ?? 0;
    const deliveries = shift?.deliveriesToday ?? 0;
    const onlineSeconds = shift?.onlineSecondsToday ?? 0;
    return { earnings, deliveries, onlineSeconds };
  }, [shift]);

  const windowPayouts = useMemo(() => {
    const today = new Date().toDateString();
    const source = payouts.filter((p) => p.paidAt || p.status === 'PENDING');
    if (period === 'day') return source.filter((p) => p.paidAt && dayKey(p.paidAt) === today || p.status === 'PENDING');
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    return source.filter((p) => !p.paidAt || Date.parse(p.paidAt) >= cutoff);
  }, [payouts, period]);

  const perf = useMemo(() => {
    const total = windowPayouts.reduce((sum, p) => sum + p.totalPaisa, 0);
    const count = windowPayouts.length;
    return {
      trips: String(count),
      earnings: headlineRupees(total),
      avg: count > 0 ? headlineRupees(Math.round(total / count)) : '—',
      rating: rider ? rider.rating.toFixed(1) : '—',
    };
  }, [windowPayouts, rider]);

  const progress = useMemo(() => deliveryProgress(kpis.deliveries, rules), [kpis.deliveries, rules]);

  useEffect(() => {
    let cancelled = false;
    void gateway
      .getDeliveryIncentives()
      .then((status) => {
        if (cancelled || status.restricted) return;
        setRules(
          status.rules
            .filter((r) => r.metric === 'DAILY_ORDERS')
            .map((r) => ({ threshold: r.threshold, bonusPaisa: r.bonusPaisa })),
        );
      })
      .catch(() => {
        /* offline shell keeps the plain delivery count without bonus copy */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const zone = rider ? [rider.hubZone, rider.city].filter(Boolean).join(' · ') : 'Your assigned zone';

  const refreshControl = (
    <RefreshControl refreshing={loading} onRefresh={() => void refresh()} tintColor={COCKPIT.brand} />
  );

  return (
    <CockpitScreen
      title="Feed"
      onZonePress={() =>
        deliveryNavigationRef.isReady() && deliveryNavigationRef.navigate('ZoneMap')
      }
      refreshControl={refreshControl}
    >
      {/* Active gig — delivery-count progress, not duty time */}
      <View style={styles.section}>
        <View style={styles.gigCard}>
          <View style={styles.gigHead}>
            <AppText style={styles.gigTitle}>Active gig · today</AppText>
            <View style={styles.livePill}>
              <View style={[styles.liveDot, { backgroundColor: online ? COCKPIT.success : COCKPIT.inkSubtle }]} />
              <AppText style={styles.liveText}>{online ? 'IN PROGRESS' : 'PAUSED'}</AppText>
            </View>
          </View>

          <View style={styles.gigCountRow}>
            <AppText style={styles.gigCount}>{progress.completed}</AppText>
            <AppText style={styles.gigCountTarget}>/ {progress.target} Deliveries</AppText>
          </View>

          <View style={styles.gigBlocks}>
            {progress.blocks.map((done, index) => (
              <View
                key={index}
                style={[
                  styles.gigBlock,
                  done ? styles.gigBlockDone : null,
                  index > 0 && !done ? null : null,
                ]}
              />
            ))}
          </View>

          <View style={styles.gigBonus}>
            <Sparkles size={ms(14)} color={COCKPIT.success} strokeWidth={2.2} />
            <AppText style={styles.gigBonusText}>
              {progress.remaining > 0
                ? `Complete ${progress.remaining} more ${progress.remaining === 1 ? 'delivery' : 'deliveries'} for +${headlineRupees(progress.bonusPaisa)} bonus`
                : 'Today’s bonus milestones are complete'}
            </AppText>
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Book hourly slots"
            onPress={() =>
              deliveryNavigationRef.isReady() && deliveryNavigationRef.navigate('ShiftSlots')
            }
            style={styles.gigBookCta}
          >
            <CalendarClock size={ms(15)} color={COCKPIT.onBrand} strokeWidth={2.2} />
            <AppText style={styles.gigBookCtaText}>Book Hourly Slots</AppText>
          </Pressable>
        </View>
      </View>

      {/* Today's progress KPIs */}
      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <AppText style={styles.sectionTitle}>Today’s progress</AppText>
          <AppText style={styles.sectionHint}>{online ? 'Live shift' : 'Offline'}</AppText>
        </View>
        <View style={styles.kpiGrid}>
          <KpiCard label="Earnings" value={headlineRupees(kpis.earnings)} />
          <KpiCard label="Deliveries" value={String(kpis.deliveries)} />
          <KpiCard label="Online time" value={formatOnlineTime(kpis.onlineSeconds)} />
          <KpiCard
            label="Rating"
            value={rider ? rider.rating.toFixed(1) : '—'}
            hint={rider ? `${rider.completedOrders} lifetime` : undefined}
          />
        </View>
      </View>

      {/* Performance scorecard */}
      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <AppText style={styles.sectionTitle}>Performance</AppText>
          <View style={styles.segment}>
            {(['day', 'week'] as const).map((value) => (
              <Pressable
                key={value}
                onPress={() => setPeriod(value)}
                style={[styles.segmentBtn, period === value ? styles.segmentBtnOn : null]}
                accessibilityRole="button"
              >
                <AppText style={[styles.segmentText, period === value ? styles.segmentTextOn : null]}>
                  {value === 'day' ? 'Day' : 'Week'}
                </AppText>
              </Pressable>
            ))}
          </View>
        </View>
        <View style={styles.perfGrid}>
          <View style={styles.perfCell}>
            <AppText style={styles.perfValue}>{perf.trips}</AppText>
            <AppText style={styles.perfLabel}>Deliveries</AppText>
          </View>
          <View style={styles.perfCell}>
            <AppText style={styles.perfValue}>{perf.earnings}</AppText>
            <AppText style={styles.perfLabel}>Earnings</AppText>
          </View>
          <View style={styles.perfCell}>
            <AppText style={styles.perfValue}>{perf.avg}</AppText>
            <AppText style={styles.perfLabel}>Avg / trip</AppText>
          </View>
          <View style={styles.perfCell}>
            <View style={styles.ratingRow}>
              <Star size={ms(14)} color={COCKPIT.warning} strokeWidth={2.2} />
              <AppText style={styles.perfValue}>{perf.rating}</AppText>
            </View>
            <AppText style={styles.perfLabel}>Rating</AppText>
          </View>
        </View>
      </View>

      {/* Assigned zone */}
      <View style={styles.section}>
        <Pressable
          style={styles.zoneCard}
          onPress={() => deliveryNavigationRef.isReady() && deliveryNavigationRef.navigate('ZoneMap')}
          accessibilityRole="button"
        >
          <View style={styles.zoneIcon}>
            <Navigation size={ms(18)} color={COCKPIT.brand} strokeWidth={2.2} />
          </View>
          <View style={styles.zoneBody}>
            <AppText style={styles.zoneKicker}>ASSIGNED ZONE</AppText>
            <AppText style={styles.zoneName} numberOfLines={1}>{zone}</AppText>
          </View>
          <ChevronRight size={ms(18)} color={COCKPIT.inkSubtle} />
        </Pressable>
      </View>

      {/* Orders: Active / History */}
      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <View style={styles.listTabs}>
            <Pressable onPress={() => setList('active')} style={styles.listTab} accessibilityRole="tab">
              <AppText style={[styles.listTabText, list === 'active' ? styles.listTabTextOn : null]}>
                Active ({active.length})
              </AppText>
              {list === 'active' ? <View style={styles.tabUnderline} /> : null}
            </Pressable>
            <Pressable onPress={() => setList('history')} style={styles.listTab} accessibilityRole="tab">
              <AppText style={[styles.listTabText, list === 'history' ? styles.listTabTextOn : null]}>
                History ({payouts.length})
              </AppText>
              {list === 'history' ? <View style={styles.tabUnderline} /> : null}
            </Pressable>
          </View>
        </View>

        {list === 'active' ? (
          active.length > 0 ? (
            <View style={styles.listGap}>
              {active.map((o) => (
                <ActiveOrderCard key={o.orderId} orderId={o.orderId} />
              ))}
            </View>
          ) : (
            <View style={styles.empty}>
              <View style={!online ? styles.emptyIconOff : styles.emptyIcon}>
                <RouteIcon size={ms(20)} color={online ? COCKPIT.brand : COCKPIT.inkSubtle} strokeWidth={2} />
              </View>
              <AppText style={styles.emptyTitle}>{online ? 'Looking for orders' : 'You are offline'}</AppText>
              <AppText style={styles.emptyBody}>
                {online
                  ? 'Stay online — the next delivery near you will appear here automatically.'
                  : 'Go online from the header to start receiving delivery offers.'}
              </AppText>
            </View>
          )
        ) : payouts.length > 0 ? (
          <View style={styles.historyCard}>
            {payouts.slice(0, 12).map((p) => (
              <HistoryRow
                key={p.payoutId ?? p.orderId}
                payout={p}
                tipPaisa={orders.find((o) => o.orderId === p.orderId)?.tipPaisa ?? 0}
              />
            ))}
          </View>
        ) : (
          <View style={styles.empty}>
            <View style={styles.emptyIconOff}>
              <TrendingUp size={ms(20)} color={COCKPIT.inkSubtle} strokeWidth={2} />
            </View>
            <AppText style={styles.emptyTitle}>No completed deliveries yet</AppText>
            <AppText style={styles.emptyBody}>Finished trips appear here once they settle into your ledger.</AppText>
          </View>
        )}
      </View>

      {live && !active.length && offers.length ? (
        <AppText style={styles.waiting}>
          {offers.length} new offer{offers.length > 1 ? 's' : ''} waiting — accept before the timer runs out.
        </AppText>
      ) : null}
    </CockpitScreen>
  );
}

const styles = StyleSheet.create({
  section: { paddingHorizontal: hs(16), marginTop: vs(16) },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: vs(10) },
  sectionTitle: { ...CT_TYPE.strong, color: COCKPIT.ink },
  sectionHint: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle },

  gigCard: { backgroundColor: COCKPIT.card, borderRadius: CT_RADIUS.lg, borderWidth: 1, borderColor: COCKPIT.border, padding: hs(14), ...CT_SHADOW.card },
  gigHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  gigTitle: { ...CT_TYPE.strong, color: COCKPIT.ink },
  livePill: { flexDirection: 'row', alignItems: 'center', gap: hs(5) },
  liveDot: { width: ms(6), height: ms(6), borderRadius: ms(3) },
  liveText: { ...CT_TYPE.micro, fontSize: ms(9), color: COCKPIT.inkMuted },
  gigCountRow: { flexDirection: 'row', alignItems: 'baseline', gap: hs(6), marginTop: vs(12) },
  gigCount: { ...CT_TYPE.hero, fontSize: ms(28), color: COCKPIT.ink },
  gigCountTarget: { ...CT_TYPE.strong, color: COCKPIT.inkMuted },
  gigBlocks: { flexDirection: 'row', gap: hs(4), marginTop: vs(10) },
  gigBlock: { flex: 1, height: ms(8), borderRadius: ms(3), backgroundColor: COCKPIT.canvas },
  gigBlockDone: { backgroundColor: COCKPIT.success },
  gigBonus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(6),
    backgroundColor: COCKPIT.successSoft,
    borderRadius: CT_RADIUS.md,
    paddingHorizontal: hs(10),
    paddingVertical: vs(8),
    marginTop: vs(10),
  },
  gigBonusText: { ...CT_TYPE.micro, color: COCKPIT.successStrong, flex: 1, lineHeight: ms(15) },
  gigBookCta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: hs(6),
    backgroundColor: COCKPIT.brand,
    borderRadius: CT_RADIUS.md,
    paddingVertical: vs(11),
    marginTop: vs(10),
  },
  gigBookCtaText: { ...CT_TYPE.label, color: COCKPIT.onBrand },

  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: hs(10) },
  kpi: {
    width: '48.4%',
    backgroundColor: COCKPIT.card,
    borderRadius: CT_RADIUS.lg,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    padding: hs(14),
    ...CT_SHADOW.card,
  },
  kpiValue: { ...CT_TYPE.hero, fontSize: ms(22), color: COCKPIT.ink },
  kpiLabel: { ...CT_TYPE.micro, color: COCKPIT.inkMuted, marginTop: vs(4) },
  kpiHint: { ...CT_TYPE.micro, fontSize: ms(9), color: COCKPIT.inkSubtle, marginTop: vs(1) },

  segment: { flexDirection: 'row', backgroundColor: COCKPIT.canvas, borderRadius: CT_RADIUS.pill, padding: ms(3) },
  segmentBtn: { paddingHorizontal: hs(14), paddingVertical: vs(5), borderRadius: CT_RADIUS.pill },
  segmentBtnOn: { backgroundColor: COCKPIT.card, ...CT_SHADOW.card },
  segmentText: { ...CT_TYPE.micro, color: COCKPIT.inkMuted },
  segmentTextOn: { color: COCKPIT.brand },

  perfGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: hs(10) },
  perfCell: {
    width: '48.4%',
    backgroundColor: COCKPIT.card,
    borderRadius: CT_RADIUS.lg,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    padding: hs(12),
  },
  perfValue: { ...CT_TYPE.title, color: COCKPIT.ink },
  perfLabel: { ...CT_TYPE.micro, color: COCKPIT.inkMuted, marginTop: vs(3) },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: hs(4) },

  zoneCard: { flexDirection: 'row', alignItems: 'center', gap: hs(12), backgroundColor: COCKPIT.card, borderRadius: CT_RADIUS.lg, borderWidth: 1, borderColor: COCKPIT.border, padding: hs(14), ...CT_SHADOW.card },
  zoneIcon: { width: ms(38), height: ms(38), borderRadius: ms(19), backgroundColor: COCKPIT.brandSoft, alignItems: 'center', justifyContent: 'center' },
  zoneBody: { flex: 1 },
  zoneKicker: { ...CT_TYPE.micro, fontSize: ms(9), color: COCKPIT.inkSubtle },
  zoneName: { ...CT_TYPE.strong, color: COCKPIT.ink, marginTop: vs(2) },

  listTabs: { flexDirection: 'row', gap: hs(18) },
  listTab: { paddingBottom: vs(6) },
  listTabText: { ...CT_TYPE.label, color: COCKPIT.inkSubtle },
  listTabTextOn: { color: COCKPIT.ink, fontFamily: CT_TYPE.strong.fontFamily },
  tabUnderline: { height: ms(2), borderRadius: ms(1), backgroundColor: COCKPIT.brand, marginTop: vs(4) },
  listGap: { gap: vs(10) },

  orderCard: { backgroundColor: COCKPIT.card, borderRadius: CT_RADIUS.lg, borderWidth: 1, borderColor: COCKPIT.border, padding: hs(14), gap: vs(8), ...CT_SHADOW.card },
  orderTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  orderStageChip: { flexDirection: 'row', alignItems: 'center', gap: hs(5), backgroundColor: COCKPIT.brandSoft, paddingHorizontal: hs(8), paddingVertical: vs(3), borderRadius: CT_RADIUS.sm },
  orderStageText: { ...CT_TYPE.micro, color: COCKPIT.brand },
  orderPayout: { ...CT_TYPE.title, color: COCKPIT.successStrong },
  orderStop: { flexDirection: 'row', alignItems: 'center', gap: hs(8) },
  orderStopText: { ...CT_TYPE.label, color: COCKPIT.ink, flex: 1 },
  orderFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: vs(2) },
  orderMeta: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle, flex: 1 },
  openCta: { flexDirection: 'row', alignItems: 'center', gap: hs(1) },
  openCtaText: { ...CT_TYPE.micro, color: COCKPIT.brand },
  orderAddress: { ...CT_TYPE.caption, color: COCKPIT.inkMuted },

  historyCard: { backgroundColor: COCKPIT.card, borderRadius: CT_RADIUS.lg, borderWidth: 1, borderColor: COCKPIT.border, overflow: 'hidden', ...CT_SHADOW.card },
  historyRow: { flexDirection: 'row', alignItems: 'center', gap: hs(10), paddingHorizontal: hs(14), paddingVertical: vs(12), borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COCKPIT.border },
  historyIcon: { width: ms(32), height: ms(32), borderRadius: ms(16), backgroundColor: COCKPIT.successSoft, alignItems: 'center', justifyContent: 'center' },
  historyBody: { flex: 1, minWidth: 0 },
  historyTitle: { ...CT_TYPE.label, color: COCKPIT.ink },
  historyMeta: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle, marginTop: vs(2) },
  // Customer tips are shown wherever money is shown: offer, active trip, history, Pocket.
  orderTip: { ...CT_TYPE.micro, color: COCKPIT.successStrong, fontWeight: '700', marginTop: vs(2) },
  historyTip: { ...CT_TYPE.micro, color: COCKPIT.successStrong, fontWeight: '600', marginTop: vs(1) },
  historyAmount: { ...CT_TYPE.strong, color: COCKPIT.ink },

  empty: { alignItems: 'center', backgroundColor: COCKPIT.card, borderRadius: CT_RADIUS.lg, borderWidth: 1, borderColor: COCKPIT.border, paddingVertical: vs(26), paddingHorizontal: hs(20) },
  emptyIcon: { width: ms(46), height: ms(46), borderRadius: ms(23), backgroundColor: COCKPIT.brandSoft, alignItems: 'center', justifyContent: 'center', marginBottom: vs(10) },
  emptyIconOff: { width: ms(46), height: ms(46), borderRadius: ms(23), backgroundColor: COCKPIT.canvas, alignItems: 'center', justifyContent: 'center', marginBottom: vs(10) },
  emptyTitle: { ...CT_TYPE.strong, color: COCKPIT.ink },
  emptyBody: { ...CT_TYPE.caption, color: COCKPIT.inkMuted, textAlign: 'center', marginTop: vs(4) },
  waiting: { ...CT_TYPE.caption, color: COCKPIT.inkMuted, textAlign: 'center', marginTop: vs(12) },
});
