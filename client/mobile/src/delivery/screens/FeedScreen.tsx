import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import type { CompositeScreenProps } from '@react-navigation/native';
import { useFocusEffect } from '@react-navigation/native';
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { ChevronRight, Gift, Sparkles, Zap } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { deliveryNavigationRef } from '@/features/delivery-partner/navigationRef';
import type {
  DeliveryPartnerStackParamList,
  DeliveryTabParamList,
} from '@/features/delivery-partner/navigation';
import { toggleDeliveryOnline } from '@/features/delivery-partner/availability';
import { headlineRupees } from '@/features/delivery-partner/format';
import { getCoarsePosition } from '@/services/location';
import {
  gateway,
  type DeliveryOrder,
  type DeliveryStop,
  type DeliveryZoneBoundary,
  type PartnerContent,
} from '@/services/api/GatewayClient';
import { useCockpitStore } from '@/state/deliveryCockpitStore';
import { useCockpitData } from '../useCockpitData';
import { CockpitHeader } from '../Shell';
import { isActiveOrder } from '../stage';
import { TripMap } from '../components/TripMap';
import { useCockpitColors } from '../theme/themeStore';
import { CT_FLOAT_SHADOW, CT_GRID, CT_RADIUS, CT_TOUCH, CT_TYPE, NUMERAL } from '../theme/tokens';
import { Hairline, KpiStat, SectionLabel, Tappable } from '../theme/primitives';
import { hs, ms, vs } from '@/utils/responsive';

type Props = CompositeScreenProps<
  BottomTabScreenProps<DeliveryTabParamList, 'Feed'>,
  NativeStackScreenProps<DeliveryPartnerStackParamList>
>;

const DAILY_DELIVERY_TARGET = 10;
const SHEET_RADIUS = 24;
const PEEK_HEIGHT = 132;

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

function primaryActive(orders: DeliveryOrder[]): DeliveryOrder | null {
  return orders.find(isActiveOrder) ?? null;
}

function stopCoord(stop: DeliveryStop | null | undefined) {
  if (!stop || typeof stop.latitude !== 'number' || typeof stop.longitude !== 'number') return null;
  return { latitude: stop.latitude, longitude: stop.longitude };
}

function goTab(screen: 'Gigs' | 'Pocket' | 'Feed') {
  if (!deliveryNavigationRef.isReady()) return;
  deliveryNavigationRef.navigate('Main', { screen });
}

function goStack(name: 'More' | 'Route' | 'OrderDetails' | 'Earnings', params?: object) {
  if (!deliveryNavigationRef.isReady()) return;
  (deliveryNavigationRef.navigate as unknown as (n: string, p?: object) => void)(name, params);
}

export function FeedScreen(_props: Props) {
  const C = useCockpitColors();
  const { loading, refresh } = useCockpitData();
  const rider = useDeliveryPartnerStore((s) => s.rider);
  const online = useDeliveryPartnerStore((s) => s.online);
  const orders = useCockpitStore((s) => s.orders);
  const shift = useCockpitStore((s) => s.shift);

  const [rules, setRules] = useState<DailyBonusRule[]>([]);
  const [content, setContent] = useState<PartnerContent | null>(null);
  const [boundary, setBoundary] = useState<DeliveryZoneBoundary | null>(null);
  const [position, setPosition] = useState<{ latitude: number; longitude: number } | null>(null);
  const [activeNow, setActiveNow] = useState(false);
  const [nextSlot, setNextSlot] = useState<{ date: string; hour: number } | null>(null);
  const [expanded, setExpanded] = useState(false);

  const { height: screenHeight } = useWindowDimensions();
  const expandedHeight = Math.min(Math.round(screenHeight * 0.78), 640);
  const collapsedY = Math.max(0, expandedHeight - PEEK_HEIGHT);
  const sheetY = useRef(new Animated.Value(collapsedY)).current;
  const expandedRef = useRef(false);
  const panStart = useRef(collapsedY);

  const snapTo = useCallback(
    (next: boolean) => {
      expandedRef.current = next;
      setExpanded(next);
      Animated.spring(sheetY, {
        toValue: next ? 0 : collapsedY,
        useNativeDriver: true,
        damping: 20,
        stiffness: 180,
        mass: 0.9,
      }).start();
    },
    [sheetY, collapsedY],
  );

  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dy) > 4,
        onPanResponderGrant: () => {
          sheetY.stopAnimation((value) => {
            panStart.current = typeof value === 'number' ? value : collapsedY;
          });
        },
        onPanResponderMove: (_e, g) => {
          const y = Math.min(collapsedY, Math.max(0, panStart.current + g.dy));
          sheetY.setValue(y);
        },
        onPanResponderRelease: (_e, g) => {
          const shouldOpen = panStart.current + g.dy < collapsedY * 0.5 || g.vy < -0.5;
          snapTo(shouldOpen);
          if (shouldOpen) void refresh();
        },
        onPanResponderTerminate: () => snapTo(expandedRef.current),
      }),
    [collapsedY, sheetY, snapTo, refresh],
  );

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      void getCoarsePosition()
        .then((pos) => {
          if (!cancelled) setPosition({ latitude: pos.latitude, longitude: pos.longitude });
        })
        .catch(() => undefined);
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
        .catch(() => undefined);
      void gateway
        .getDeliveryPartnerContent()
        .then((res) => {
          if (!cancelled) setContent(res);
        })
        .catch(() => undefined);
      void gateway
        .getDeliveryZoneBoundary()
        .then((res) => {
          if (!cancelled) setBoundary(res);
        })
        .catch(() => undefined);
      void gateway
        .getDeliveryBookedSlots()
        .then((res) => {
          if (cancelled) return;
          setActiveNow(res.activeNow);
          const future = [...res.slots]
            .filter((s) => s.status === 'BOOKED')
            .sort((a, b) => (a.date === b.date ? a.hour - b.hour : a.date.localeCompare(b.date)));
          setNextSlot(future[0] ? { date: future[0].date, hour: future[0].hour } : null);
        })
        .catch(() => undefined);
      return () => {
        cancelled = true;
      };
    }, []),
  );

  useEffect(() => {
    // Re-fit the sheet when the screen rotates / height changes.
    sheetY.setValue(expandedRef.current ? 0 : collapsedY);
  }, [collapsedY, sheetY]);

  const activeOrder = useMemo(() => primaryActive(orders), [orders]);
  const progress = useMemo(
    () => deliveryProgress(shift?.deliveriesToday ?? 0, rules),
    [shift, rules],
  );
  const earningsLabel = headlineRupees(shift?.shiftEarningsPaisa ?? 0);
  const deliveriesLabel = String(shift?.deliveriesToday ?? 0);

  const zonePolygon = useMemo(() => {
    if (!boundary || boundary.fallback) return null;
    const status = boundary.status ?? '';
    if (status && status !== 'LIVE' && status !== 'SOFT_LAUNCH') return null;
    return boundary.polygon && boundary.polygon.length > 2 ? boundary.polygon : null;
  }, [boundary]);

  const gigDetail = useMemo(() => {
    if (activeNow) return 'Active gig in progress · stay online to keep earning';
    if (nextSlot) return `Next booked slot · ${nextSlot.date} at ${String(nextSlot.hour).padStart(2, '0')}:00`;
    if (content?.enabled?.free_gig || content?.enabled?.gigs) return 'Free gig available · no minimum login hours';
    return 'No gigs booked yet · pick a slot to go online';
  }, [activeNow, nextSlot, content]);

  const onPrimaryCta = useCallback(() => {
    if (activeNow && !online) {
      void toggleDeliveryOnline(true);
      return;
    }
    goTab('Gigs');
  }, [activeNow, online]);

  const skeleton = loading && !shift && orders.length === 0;

  return (
    <View style={[styles.root, { backgroundColor: C.canvas }]}>
      {/* Layer 0 — full-bleed live map */}
      <TripMap
        testID="feed-map"
        style={StyleSheet.absoluteFill}
        interactive
        rider={position}
        zone={zonePolygon}
        pickup={stopCoord(activeOrder?.stops.find((s) => s.stopType === 'PICKUP'))}
        drop={stopCoord(activeOrder?.stops.find((s) => s.stopType === 'DROP'))}
        polyline={activeOrder?.polyline ?? null}
        fabBottom={collapsedY + CT_GRID[16]}
        recenterOnly={!activeOrder}
        hideControls={expanded}
      />

      {/* Map attribution shows above the peek handle (bottom-left) */}
      <AppText
        style={[styles.attribution, { color: C.inkMuted, bottom: collapsedY - CT_GRID[20] }]}
        pointerEvents="none"
      >
        Map data © Google
      </AppText>

      {/* Layer 1 — transparent floating header over the map */}
      <CockpitHeader title="Feed" isFeedRoot floating />

      {/* Layer 2 — draggable borderless 2-snap bottom sheet */}
      <Animated.View
        testID="feed-sheet"
        style={[
          styles.sheet,
          { height: expandedHeight, backgroundColor: C.card, transform: [{ translateY: sheetY }] },
        ]}
      >
        <View
          testID="feed-sheet-handle"
          {...pan.panHandlers}
          style={styles.handleZone}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={expanded ? 'Gigs panel expanded' : 'Gigs panel collapsed. Swipe up for gigs'}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(event) => {
            const action = event.nativeEvent.actionName;
            if (action === 'increment' && !expandedRef.current) {
              snapTo(true);
              void refresh();
            } else if (action === 'decrement' && expandedRef.current) {
              snapTo(false);
            }
          }}
        >
          <View style={[styles.handle, { backgroundColor: C.inkSubtle }]} />
          {expanded ? null : (
            <View style={styles.peekRow}>
              <View style={styles.peekLeft}>
                <AppText style={[styles.peekTitle, { color: C.ink }]} numberOfLines={1}>
                  {activeOrder ? 'Active trip assigned' : online ? 'You are online' : 'You are offline'}
                </AppText>
                <AppText style={[styles.peekSub, { color: C.inkMuted }]} numberOfLines={1}>
                  {activeOrder ? 'Tap to open the trip' : 'Swipe up for gigs & today’s progress'}
                </AppText>
              </View>
              {activeOrder ? (
                <Tappable
                  testID="feed-active-trip-cta"
                  onPress={() => goStack('Route')}
                  style={[styles.peekCta, { backgroundColor: C.ink }]}
                  accessibilityLabel="Open active trip"
                >
                  <AppText style={[styles.peekCtaText, { color: C.onInk }]}>Open trip</AppText>
                  <ChevronRight size={ms(16)} color={C.onInk} strokeWidth={2.4} />
                </Tappable>
              ) : (
                <AppText style={[styles.peekEarn, { color: C.ink }, NUMERAL]}>{earningsLabel}</AppText>
              )}
            </View>
          )}
        </View>

        <ScrollView
          style={styles.sheetScroll}
          contentContainerStyle={styles.sheetContent}
          showsVerticalScrollIndicator={false}
          scrollEnabled={expanded}
          nestedScrollEnabled
        >
          {skeleton ? (
            <View testID="feed-skeleton" style={styles.skeleton}>
              <View style={[styles.skelBar, { backgroundColor: C.canvas, width: '70%' }]} />
              <View style={[styles.skelBar, { backgroundColor: C.canvas, width: '100%', height: 56 }]} />
              <View style={[styles.skelBar, { backgroundColor: C.canvas, width: '90%' }]} />
            </View>
          ) : null}

          {activeOrder ? (
            <Tappable
              testID="feed-active-trip-banner"
              onPress={() => goStack('Route')}
              style={[styles.tripBanner, { backgroundColor: C.brand }]}
              accessibilityLabel="Open active trip"
            >
              <View style={styles.tripBannerText}>
                <AppText style={[styles.tripBannerTitle, { color: C.onBrand }]} numberOfLines={1}>
                  Active trip · {activeOrder.orderId.slice(-6).toUpperCase()}
                </AppText>
                <AppText style={[styles.tripBannerSub, { color: C.onBrand }]} numberOfLines={1}>
                  {activeOrder.stops.find((s) => s.stopType === 'DROP')?.label || 'Delivery in progress'}
                </AppText>
              </View>
              <ChevronRight size={ms(18)} color={C.onBrand} strokeWidth={2.4} />
            </Tappable>
          ) : null}

          {!position ? (
            <View style={[styles.locationStrip, { backgroundColor: C.warningSoft }]}>
              <AppText style={[CT_TYPE.caption, { color: C.ink }]} numberOfLines={2}>
                Location permission is off — enable it to show your live position on the map.
              </AppText>
            </View>
          ) : null}

          {/* Block 1 — REFER & EARN tonal band */}
          <Tappable
            testID="feed-refer-earn"
            onPress={() => goStack('More')}
            style={[styles.band, { backgroundColor: C.warningSoft }]}
            accessibilityLabel="Refer and earn"
          >
            <View style={[styles.bandIcon, { backgroundColor: C.warning }]}>
              <Gift size={ms(18)} color={C.onBrand} strokeWidth={2.1} />
            </View>
            <View style={styles.bandBody}>
              <SectionLabel>Refer &amp; Earn</SectionLabel>
              <AppText style={[CT_TYPE.caption, { color: C.ink }]} numberOfLines={1}>
                Invite other riders and earn rewards
              </AppText>
            </View>
            <View style={styles.bandCta}>
              <AppText style={[CT_TYPE.strong, { color: C.ink }]}>Refer now</AppText>
              <ChevronRight size={ms(16)} color={C.ink} strokeWidth={2.2} />
            </View>
          </Tappable>

          {/* Block 2 — SUPER GIGS tonal band */}
          <Tappable
            testID="feed-super-gigs"
            onPress={() => goTab('Gigs')}
            style={[styles.band, { backgroundColor: C.brandSoft }]}
            accessibilityLabel="Super gigs"
          >
            <View style={[styles.bandIcon, { backgroundColor: C.brand }]}>
              <Zap size={ms(18)} color={C.onBrand} strokeWidth={2.1} />
            </View>
            <View style={styles.bandBody}>
              <SectionLabel>Super Gigs</SectionLabel>
              <AppText style={[CT_TYPE.caption, { color: C.ink }]} numberOfLines={1}>
                Higher payouts on peak slots
              </AppText>
            </View>
            <View style={styles.bandCta}>
              <AppText style={[CT_TYPE.strong, { color: C.brand }]}>View</AppText>
              <ChevronRight size={ms(16)} color={C.brand} strokeWidth={2.2} />
            </View>
          </Tappable>

          {/* Block 3 — Gig details (open section) */}
          <View style={styles.gigSection}>
            <View style={styles.sectionHead}>
              <AppText style={[CT_TYPE.title, { color: C.ink }]}>Gig details</AppText>
              <Tappable onPress={() => goTab('Gigs')} style={styles.knowMore} accessibilityLabel="Know more about gigs">
                <AppText style={[CT_TYPE.label, { color: C.brand }]}>Know more</AppText>
                <ChevronRight size={ms(15)} color={C.brand} strokeWidth={2.2} />
              </Tappable>
            </View>
            <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}>{gigDetail}</AppText>
            <View style={styles.progressRow}>
              <AppText style={[styles.progressCount, { color: C.ink }, NUMERAL]}>
                {progress.completed}/{progress.target}
              </AppText>
              <AppText style={[CT_TYPE.caption, { color: C.inkMuted }]}> deliveries today</AppText>
            </View>
            <View style={styles.blocks}>
              {progress.blocks.map((done, index) => (
                <View
                  key={index}
                  style={[
                    styles.block,
                    { backgroundColor: done ? C.ink : C.canvas },
                  ]}
                />
              ))}
            </View>
            {progress.remaining > 0 && progress.bonusPaisa > 0 ? (
              <View style={styles.bonusRow}>
                <Sparkles size={ms(14)} color={C.success} strokeWidth={2.2} />
                <AppText style={[CT_TYPE.caption, { color: C.success }]}>
                  {progress.remaining} more {progress.remaining === 1 ? 'delivery' : 'deliveries'} for +
                  {headlineRupees(progress.bonusPaisa)} bonus
                </AppText>
              </View>
            ) : null}
            <Tappable
              testID="feed-book-cta"
              onPress={onPrimaryCta}
              style={[styles.primaryCta, { backgroundColor: C.ink }]}
              accessibilityLabel={activeNow ? 'Go online now' : 'Book and go online now'}
            >
              {activeNow && !online ? (
                <ActivityIndicator size="small" color={C.onInk} />
              ) : (
                <AppText style={[styles.primaryCtaText, { color: C.onInk }]}>
                  {activeNow ? 'Go online now' : 'Book and go online now'}
                </AppText>
              )}
            </Tappable>
          </View>

          <Hairline />

          {/* Block 4 — Today's progress, 2-column horizontal KPI row */}
          <View style={styles.todaySection}>
            <AppText style={[CT_TYPE.title, { color: C.ink }]}>Today’s progress</AppText>
            <View style={styles.kpiRow}>
              <KpiStat
                label="Earnings today →"
                value={earningsLabel}
                onPress={() => goStack('Earnings')}
              />
              <View style={[styles.kpiDivider, { backgroundColor: C.hairline }]} />
              <KpiStat
                label="Deliveries today →"
                value={deliveriesLabel}
                onPress={() => goStack('Earnings')}
              />
            </View>
          </View>
        </ScrollView>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  attribution: { position: 'absolute', left: CT_GRID[16], fontSize: ms(10) },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: SHEET_RADIUS,
    borderTopRightRadius: SHEET_RADIUS,
    overflow: 'hidden',
    ...CT_FLOAT_SHADOW,
  },
  handleZone: { paddingTop: CT_GRID[8], paddingHorizontal: CT_GRID[20], minHeight: PEEK_HEIGHT - 80 },
  handle: { alignSelf: 'center', width: ms(40), height: 4, borderRadius: 2, marginBottom: CT_GRID[12] },
  peekRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: CT_GRID[12] },
  peekLeft: { flex: 1, gap: 2 },
  peekTitle: { ...CT_TYPE.strong, fontSize: ms(16) },
  peekSub: { ...CT_TYPE.caption },
  peekEarn: { ...CT_TYPE.title, ...NUMERAL },
  peekCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: CT_TOUCH,
    paddingHorizontal: CT_GRID[16],
    borderRadius: CT_RADIUS.pill,
  },
  peekCtaText: { ...CT_TYPE.strong },

  sheetScroll: { flex: 1 },
  sheetContent: { paddingHorizontal: CT_GRID[20], paddingBottom: CT_GRID[32], gap: CT_GRID[16] },

  skeleton: { gap: CT_GRID[8], paddingTop: CT_GRID[8] },
  skelBar: { height: vs(18), borderRadius: CT_RADIUS.sm },

  tripBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: CT_RADIUS.md,
    paddingHorizontal: CT_GRID[16],
    paddingVertical: CT_GRID[12],
    minHeight: CT_TOUCH,
  },
  tripBannerText: { flex: 1, gap: 2 },
  tripBannerTitle: { ...CT_TYPE.strong },
  tripBannerSub: { ...CT_TYPE.caption },

  locationStrip: { borderRadius: CT_RADIUS.md, paddingHorizontal: CT_GRID[12], paddingVertical: CT_GRID[8] },

  band: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: CT_GRID[12],
    borderRadius: CT_RADIUS.lg,
    paddingHorizontal: CT_GRID[16],
    paddingVertical: CT_GRID[12],
    minHeight: CT_TOUCH + 8,
  },
  bandIcon: { width: ms(38), height: ms(38), borderRadius: ms(19), alignItems: 'center', justifyContent: 'center' },
  bandBody: { flex: 1, gap: 2 },
  bandCta: { flexDirection: 'row', alignItems: 'center', gap: 2 },

  gigSection: { gap: CT_GRID[8], paddingTop: CT_GRID[4] },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  knowMore: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: CT_TOUCH, paddingLeft: CT_GRID[12] },
  progressRow: { flexDirection: 'row', alignItems: 'baseline' },
  progressCount: { ...CT_TYPE.title, ...NUMERAL },
  blocks: { flexDirection: 'row', gap: 4, marginVertical: CT_GRID[4] },
  block: { flex: 1, height: 6, borderRadius: 3 },
  bonusRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  primaryCta: {
    alignSelf: 'stretch',
    borderRadius: CT_RADIUS.md,
    minHeight: CT_TOUCH + 4,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: CT_GRID[8],
  },
  primaryCtaText: { ...CT_TYPE.strong, fontSize: ms(15) },

  todaySection: { gap: CT_GRID[12], paddingTop: CT_GRID[8] },
  kpiRow: { flexDirection: 'row', alignItems: 'center', gap: CT_GRID[16] },
  kpiDivider: { width: StyleSheet.hairlineWidth, height: vs(40) },
});
