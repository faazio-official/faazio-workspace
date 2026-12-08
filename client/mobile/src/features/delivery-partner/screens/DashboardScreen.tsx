import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Animated,
  AppState,
  Easing,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Vibration,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { ChevronRight, Navigation, PowerOff, RotateCcw, Route as RouteIcon } from 'lucide-react-native';
import AppText from '@/components/AppText';
import {
  DPPage,
  DPButton,
  DPSectionCard,
  DPSectionHeader,
  DPStat,
  DPStatStrip,
  DPStatusPill,
  DPTimer,
  DPSkeleton,
  DPErrorState,
  DPRouteRail,
  DPFadeIn,
  DPFadeOut,
} from '@/components/shared/dp';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import { gateway, type DeliveryOrder, type DeliveryShiftSummary } from '@/services/api/GatewayClient';
import { distanceMeters, getCoarsePosition } from '@/services/location';
import { startDeliveryPush } from '@/services/deliveryPush';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { useDeliverySettingsStore } from '@/state/deliverySettingsStore';
import { hs, ms, vs } from '@/utils/responsive';
import { headlineRupees, formatOnlineTime } from '../format';
import { isStopDone } from '../order';
import { type DeliveryPartnerStackParamList, type DeliveryTabParamList } from '../navigation';
import { activeOrderFrom, isActiveOrderStatus } from '../activeOrder';
import { playOfferChime } from '../offerAlert';
import { DeliveryHeader } from '../components/DeliveryHeader';
import { CallCustomerButton } from '../components/CallCustomerButton';
import { DeliveryMap, type MapStop } from '../components/DeliveryMap';
import { navigateToStop } from '../components/navigateToStop';
import { useRoutePolylines } from '../useRoutePolylines';
import { formatEta, formatKm, type LatLng } from '../routeGeometry';
import { toggleDeliveryOnline } from '../availability';

type Props = CompositeScreenProps<
  BottomTabScreenProps<DeliveryTabParamList, 'Dashboard'>,
  NativeStackScreenProps<DeliveryPartnerStackParamList>
>;

/** Payment tag for an offer/active order: prepaid (UPI) vs collect-at-door (COD) state. */
const paymentLabel = (order: DeliveryOrder): string => {
  if (!order.paymentMethod) return '';
  if (order.paymentRequired) {
    return order.paymentReceived ? 'Collected at door' : 'Collect at door';
  }
  return `${order.paymentMethod} prepaid`;
};

/** Short "Cash"/"Prepaid" tag for summary meta lines. */
const paymentMeta = (order: DeliveryOrder): string =>
  order.paymentRequired ? 'Cash' : 'Prepaid';

/** The order number the rider reads out loud — the customer's id, never the internal uuid. */
const orderRef = (order: DeliveryOrder): string => order.customerOrderId || order.orderId.slice(-6);

/** Pulsing radar dot shown while the rider is online with nothing to do. */
function SearchingRadar() {
  const pulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(pulse, {
        toValue: 1,
        duration: 1800,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  return (
    <View style={styles.radar}>
      <Animated.View
        style={[
          styles.radarRing,
          {
            opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0] }),
            transform: [
              { scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1.6] }) },
            ],
          },
        ]}
      />
      <View style={styles.radarCore} />
    </View>
  );
}

export function DashboardScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const rider = useDeliveryPartnerStore((s) => s.rider);
  const setRider = useDeliveryPartnerStore((s) => s.setRider);
  const setActiveOrder = useDeliveryPartnerStore((s) => s.setActiveOrder);
  const online = useDeliveryPartnerStore((s) => s.online);
  const setOnline = useDeliveryPartnerStore((s) => s.setOnline);
  const setUnread = useDeliveryPartnerStore((s) => s.setUnread);
  const [orders, setOrders] = useState<DeliveryOrder[]>([]);
  const [loading, setLoading] = useState(false);
  const [booting, setBooting] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shiftSummary, setShiftSummary] = useState<DeliveryShiftSummary | null>(null);
  const [exiting, setExiting] = useState<Record<string, boolean>>({});
  const [now, setNow] = useState(Date.now());
  const [riderPos, setRiderPos] = useState<LatLng | null>(null);
  const [returning, setReturning] = useState(false);
  const [bodyHeight, setBodyHeight] = useState(0);
  const vibrateOnOffer = useDeliverySettingsStore((s) => s.vibrateOnOffer);
  const soundOnOffer = useDeliverySettingsStore((s) => s.soundOnOffer);
  const hydrateSettings = useDeliverySettingsStore((s) => s.hydrate);
  const seenOffers = useRef<Set<string> | null>(null);

  const rootNavigation = useCallback(
    () => navigation.getParent<NativeStackNavigationProp<DeliveryPartnerStackParamList>>(),
    [navigation],
  );

  const offers = useMemo(() => orders.filter((o) => o.status === 'ASSIGNED'), [orders]);
  const activeOrders = useMemo(
    () => orders.filter((o) => isActiveOrderStatus(o.status)),
    [orders],
  );
  const rtoOrder = useMemo(() => activeOrders.find((o) => o.status === 'RTO'), [activeOrders]);
  const liveOrder = useMemo(
    () => activeOrders.find((o) => o.status === 'ACCEPTED'),
    [activeOrders],
  );

  useEffect(() => {
    void hydrateSettings();
  }, [hydrateSettings]);

  // Haptic + chime alert (local preferences) when a genuinely new offer lands after mount.
  useEffect(() => {
    if (seenOffers.current === null) {
      seenOffers.current = new Set(offers.map((o) => o.orderId));
      return;
    }
    const fresh = offers.filter((o) => !seenOffers.current?.has(o.orderId));
    offers.forEach((o) => seenOffers.current?.add(o.orderId));
    if (fresh.length === 0) return;
    if (vibrateOnOffer) Vibration.vibrate(200);
    if (soundOnOffer) playOfferChime();
  }, [offers, soundOnOffer, vibrateOnOffer]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const me = await gateway.getDeliveryPartnerMe();
      setRider(me);
      setOnline(me.isAvailable);
      // Resolve status first: GET /delivery/active rejects a non-ACTIVE rider with 409, so issuing
      // it concurrently would throw before this redirect and leave the rider on a broken dashboard.
      if (me.status !== 'ACTIVE') {
        setOrders([]);
        setActiveOrder(null);
        rootNavigation()?.replace('SubmissionSuccess');
        return;
      }
      const [nextOrders, unreadCount, shift] = await Promise.all([
        gateway.getActiveDeliveryOrders(),
        // Best-effort: the inbox badge is a courtesy; a failure must not block the shift.
        gateway.getUnreadNotificationCount().catch(() => 0),
        // Best-effort: a shift-summary failure shows "—", never a fabricated figure.
        gateway.getDeliveryShiftSummary().catch(() => null),
      ]);
      setOrders(nextOrders);
      setUnread(unreadCount);
      setActiveOrder(activeOrderFrom(nextOrders));
      setShiftSummary(shift);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your dashboard.');
    } finally {
      setLoading(false);
      setBooting(false);
    }
  }, [rootNavigation, setActiveOrder, setOnline, setRider, setUnread]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The map needs the rider's own fix for the coverage ring and the distance to the next stop.
  useEffect(() => {
    let active = true;
    void getCoarsePosition()
      .then((pos) => {
        if (active) setRiderPos({ latitude: pos.latitude, longitude: pos.longitude });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [online, orders.length]);

  useEffect(() => {
    setNow(Date.now());
    if (offers.length === 0) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [offers]);

  // Push is best-effort; poll while online so a missed FCM ping cannot hide an offer.
  // The same tick refreshes the raised active-order CTA so its label cannot go stale.
  useEffect(() => {
    if (!online) return;
    const timer = setInterval(() => {
      if (AppState.currentState !== 'active') return;
      void Promise.all([
        gateway.getActiveDeliveryOrders(),
        gateway.getDeliveryShiftSummary().catch(() => null),
      ])
        .then(([next, shift]) => {
          setOrders(next);
          setActiveOrder(activeOrderFrom(next));
          // Keep the last server value on a transient poll failure rather than flashing "—".
          if (shift) setShiftSummary(shift);
        })
        .catch(() => undefined);
    }, 20_000);
    return () => clearInterval(timer);
  }, [online, setActiveOrder]);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let active = true;
    void startDeliveryPush(() => {
      void refresh();
    })
      .then((cleanup) => {
        if (active) stop = cleanup;
        else cleanup();
      })
      .catch(() => undefined);
    return () => {
      active = false;
      stop?.();
    };
  }, [refresh]);

  const accept = useCallback(
    async (orderId: string) => {
      setBusy(orderId);
      setError(null);
      try {
        await gateway.acceptDeliveryOrder(orderId);
        await refresh();
        navigation.navigate('Route');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not accept this order.');
      } finally {
        setBusy(null);
      }
    },
    [navigation, refresh],
  );

  const reject = useCallback(
    async (orderId: string) => {
      setBusy(orderId);
      setError(null);
      try {
        await gateway.rejectDeliveryOrder(orderId);
        // Keep the card mounted through its DPFadeOut exit, then drop it from state.
        setExiting((prev) => ({ ...prev, [orderId]: true }));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not reject this order.');
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  const finishExit = useCallback((orderId: string) => {
    setExiting((prev) => {
      if (!prev[orderId]) return prev;
      const next = { ...prev };
      delete next[orderId];
      return next;
    });
    setOrders((prev) => prev.filter((o) => o.orderId !== orderId));
  }, []);

  const returnParcel = useCallback(
    (orderId: string) => {
      Alert.alert(
        'Hand the parcel back?',
        'Confirm only after the store has taken the parcel back. This closes the job.',
        [
          { text: 'Not yet', style: 'cancel' },
          {
            text: 'Returned to store',
            onPress: () => {
              setReturning(true);
              void gateway
                .completeDeliveryRTO(orderId)
                .then(() => refresh())
                .catch((err: unknown) => {
                  setError(err instanceof Error ? err.message : 'Could not close this RTO job.');
                })
                .finally(() => setReturning(false));
            },
          },
        ],
      );
    },
    [refresh],
  );

  const goOnline = useCallback(async () => {
    setBusy('duty');
    setError(null);
    try {
      await toggleDeliveryOnline(true);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not go online.');
    } finally {
      setBusy(null);
    }
  }, [refresh]);

  const refreshControl = (
    <RefreshControl refreshing={loading} onRefresh={() => void refresh()} />
  );

  // Above the `booting` early return: a hook below it changes the hook count once the boot resolves.
  const routeLines = useRoutePolylines(activeOrders.map((o) => o.orderId));

  if (booting) {
    return (
      <DPPage refreshControl={refreshControl} header={<DeliveryHeader />}>
        <DPSkeleton lines={7} />
      </DPPage>
    );
  }

  const fatal = Boolean(error) && !rider;

  // ── Map inputs ────────────────────────────────────────────────────────────────────────────────
  const mapSource = activeOrders.length > 0 ? activeOrders : offers.slice(0, 1);
  const mapPins: MapStop[] = (() => {
    const pins: MapStop[] = [];
    let position = 0;
    mapSource.forEach((order) => {
      order.stops.forEach((stop) => {
        if (typeof stop.latitude !== 'number' || typeof stop.longitude !== 'number') return;
        if (isStopDone(stop.status)) return;
        position += 1;
        pins.push({
          id: stop.stopId,
          latitude: stop.latitude,
          longitude: stop.longitude,
          order: position,
          kind: stop.stopType === 'PICKUP' ? 'pickup' : 'drop',
          title: stop.label || stop.stopType,
          subtitle: stop.address,
        });
      });
    });
    return pins;
  })();

  const routes =
    routeLines.length > 0
      ? routeLines
      : mapPins.length > 1
        ? [mapPins.map((p) => ({ latitude: p.latitude, longitude: p.longitude }))]
        : [];
  const zones = riderPos
    ? [{ id: 'zone', latitude: riderPos.latitude, longitude: riderPos.longitude, radiusMeters: 1200 }]
    : [];

  const nextStop = liveOrder?.stops.find((s) => !isStopDone(s.status));
  const nextDistanceMeters =
    riderPos && nextStop && typeof nextStop.latitude === 'number' && typeof nextStop.longitude === 'number'
      ? distanceMeters(riderPos, { latitude: nextStop.latitude, longitude: nextStop.longitude })
      : null;

  const mapHeight = bodyHeight > 0 ? Math.round(bodyHeight * 0.52) : vs(280);
  const stepLabel = liveOrder ? nextStepLabel(liveOrder) : '';

  const mapChip = rtoOrder
    ? 'RTO · return to store'
    : liveOrder
      ? `${stepLabel}${nextDistanceMeters ? ` · ${formatKm(nextDistanceMeters)}` : ''}`
      : online
        ? 'Online · looking for orders'
        : 'Offline';

  const summaryStrip = (
    <View style={styles.summaryWrap}>
      <DPStatStrip>
        <DPStat
          style={styles.summaryStat}
          label="Shift earnings"
          value={shiftSummary ? headlineRupees(shiftSummary.shiftEarningsPaisa) : '—'}
        />
        <DPStat
          style={styles.summaryStat}
          label="Delivered today"
          value={shiftSummary ? String(shiftSummary.deliveriesToday) : '—'}
        />
        <DPStat
          style={styles.summaryStat}
          label="Online today"
          value={shiftSummary ? formatOnlineTime(shiftSummary.onlineSecondsToday) : '—'}
        />
      </DPStatStrip>
    </View>
  );

  if (fatal) {
    return (
      <DPPage refreshControl={refreshControl} header={<DeliveryHeader />}>
        <DPErrorState
          title="Could not load your shift"
          description={error ?? undefined}
          onRetry={() => void refresh()}
        />
      </DPPage>
    );
  }

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <DeliveryHeader />

      <View
        style={styles.body}
        onLayout={(event) => setBodyHeight(event.nativeEvent.layout.height)}
      >
        <View style={[styles.mapZone, { height: mapHeight }]}>
          <DeliveryMap
            style={styles.map}
            stops={mapPins}
            routes={routes}
            zones={zones}
            showsUserLocation
            placeholderTitle={online ? 'Locating you' : 'You are offline'}
            placeholderBody={
              online
                ? 'Allow location so the map can show your zone and next stop.'
                : 'Go online to see your zone and live route on the map.'
            }
          />
          <View style={styles.mapChip} pointerEvents="none">
            <View
              style={[
                styles.mapChipDot,
                { backgroundColor: rtoOrder ? DELIVERY.danger : liveOrder ? DELIVERY.brand : online ? DELIVERY.success : DELIVERY.inkSubtle },
              ]}
            />
            <AppText style={styles.mapChipText} numberOfLines={1}>
              {mapChip}
            </AppText>
          </View>
        </View>

        <View style={styles.sheet}>
          <ScrollView
            contentContainerStyle={styles.sheetContent}
            refreshControl={refreshControl}
            showsVerticalScrollIndicator={false}
          >
            {error ? (
              <DPSectionCard style={styles.errorCard}>
                <AppText style={styles.errorText}>{error}</AppText>
                <DPButton
                  label="Retry"
                  variant="ghost"
                  size="sm"
                  fullWidth={false}
                  onPress={() => void refresh()}
                  style={styles.errorRetry}
                />
              </DPSectionCard>
            ) : null}

            {offers.length > 0 ? (
              <View style={styles.section}>
                <DPSectionHeader title="New offers" count={offers.length} />
                {offers.map((order, index) => {
                  // Only the server's window drives the countdown; never fabricate one.
                  const seconds = order.expiresAt
                    ? Math.max(0, Math.floor((new Date(order.expiresAt).getTime() - now) / 1000))
                    : null;
                  const pickup = order.stops.find((s) => s.stopType === 'PICKUP');
                  const drop = order.stops.find((s) => s.stopType === 'DROP');
                  return (
                    <DPFadeOut
                      key={order.orderId}
                      visible={!exiting[order.orderId]}
                      onExited={() => finishExit(order.orderId)}
                    >
                      <DPFadeIn index={index}>
                        <DPSectionCard style={styles.card}>
                          <View style={styles.offerTop}>
                            <View style={styles.offerPayout}>
                              <AppText style={styles.payout}>
                                {headlineRupees(order.payoutAmountPaisa)}
                              </AppText>
                              <AppText style={styles.offerMeta}>
                                {formatKm(order.totalDistanceMeters)} ·{' '}
                                {formatEta(order.estimatedDurationSeconds)} · {paymentMeta(order)}
                              </AppText>
                            </View>
                            {seconds !== null ? <DPTimer seconds={seconds} /> : null}
                          </View>
                          <DPRouteRail
                            style={styles.rail}
                            activeIndex={0}
                            stops={[
                              { label: pickup?.label || 'Store', kind: 'pickup' },
                              { label: drop?.label || 'Customer', kind: 'drop' },
                            ]}
                          />
                          <AppText style={styles.cardMeta} numberOfLines={2}>
                            {pickup?.address || 'Pickup address'} → {drop?.address || 'Drop address'}
                          </AppText>
                          {paymentLabel(order) ? (
                            <View style={styles.payTag}>
                              <DPStatusPill
                                status={
                                  order.paymentRequired
                                    ? order.paymentReceived
                                      ? 'PAID'
                                      : 'PENDING'
                                    : 'PAID'
                                }
                                label={paymentLabel(order)}
                              />
                            </View>
                          ) : null}
                          <View style={styles.actions}>
                            <View style={styles.flex}>
                              <DPButton
                                label="Accept"
                                onPress={() => void accept(order.orderId)}
                                loading={busy === order.orderId}
                                disabled={seconds === 0}
                              />
                            </View>
                            <DPButton
                              label="Reject"
                              variant="outline"
                              fullWidth={false}
                              onPress={() => void reject(order.orderId)}
                              disabled={busy === order.orderId}
                              style={styles.reject}
                            />
                          </View>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="View full offer details"
                            onPress={() =>
                              navigation.navigate('AcceptReject', {
                                orderId: order.orderId,
                                ...(order.expiresAt ? { expiresAt: order.expiresAt } : {}),
                              })
                            }
                            style={styles.offerLink}
                          >
                            <View style={styles.linkRow}>
                              <AppText style={styles.link}>View full offer</AppText>
                              <ChevronRight size={ms(16)} color={DELIVERY.brand} strokeWidth={1.5} />
                            </View>
                          </Pressable>
                        </DPSectionCard>
                      </DPFadeIn>
                    </DPFadeOut>
                  );
                })}
              </View>
            ) : null}

            {rtoOrder ? (
              <View style={styles.section}>
                <DPSectionHeader title="Return to store" />
                <View style={styles.rtoCard}>
                  <View style={styles.rtoHead}>
                    <View style={styles.rtoIcon}>
                      <RotateCcw size={ms(16)} color={DELIVERY.danger} strokeWidth={1.8} />
                    </View>
                    <View style={styles.flex}>
                      <AppText style={styles.rtoKicker}>RETURN PARCEL TO STORE (RTO)</AppText>
                      <AppText style={styles.rtoTitle} numberOfLines={2}>
                        {rtoStore(rtoOrder)?.label || 'Store'}
                      </AppText>
                    </View>
                  </View>
                  <AppText style={styles.rtoAddress}>
                    {rtoStore(rtoOrder)?.address || 'Hand the parcel back at the store counter.'}
                  </AppText>
                  <AppText style={styles.rtoNote}>
                    {rtoOrder.rtoReason
                      ? `Order ${orderRef(rtoOrder)} was cancelled after pickup (${rtoOrder.rtoReason}).`
                      : `Order ${orderRef(rtoOrder)} was cancelled after pickup.`}
                  </AppText>
                  <View style={styles.actions}>
                    <View style={styles.flex}>
                      <DPButton
                        label="Return parcel to store"
                        onPress={() => returnParcel(rtoOrder.orderId)}
                        loading={returning}
                      />
                    </View>
                    <DPButton
                      label="Navigate"
                      variant="outline"
                      fullWidth={false}
                      onPress={() => navigateToStop(rtoStore(rtoOrder))}
                      style={styles.reject}
                    />
                  </View>
                </View>
              </View>
            ) : null}

            {liveOrder ? (
              <View style={styles.section}>
                <DPSectionHeader title="Active delivery" />
                <View style={styles.taskCard}>
                  <View style={styles.taskHead}>
                    <View style={styles.stepPill}>
                      <AppText style={styles.stepText}>{stepLabel}</AppText>
                    </View>
                    <AppText style={styles.taskRef}>#{orderRef(liveOrder)}</AppText>
                  </View>

                  <View style={styles.taskStop}>
                    <View style={[styles.stopDot, { backgroundColor: DELIVERY.warning }]} />
                    <View style={styles.flex}>
                      <AppText style={styles.taskKicker}>PICK UP FROM</AppText>
                      <AppText style={styles.taskName} numberOfLines={2}>
                        {liveOrder.stops.find((s) => s.stopType === 'PICKUP')?.label || 'Store'}
                      </AppText>
                      <AppText style={styles.taskAddress} numberOfLines={2}>
                        {liveOrder.stops.find((s) => s.stopType === 'PICKUP')?.address || '—'}
                      </AppText>
                    </View>
                  </View>

                  <View style={styles.taskStop}>
                    <View style={[styles.stopDot, { backgroundColor: DELIVERY.success }]} />
                    <View style={styles.flex}>
                      <AppText style={styles.taskKicker}>DELIVER TO</AppText>
                      <AppText style={styles.taskName} numberOfLines={2}>
                        {liveOrder.stops.find((s) => s.stopType === 'DROP')?.label || 'Customer'}
                      </AppText>
                      <AppText style={styles.taskAddress} numberOfLines={2}>
                        {liveOrder.stops.find((s) => s.stopType === 'DROP')?.address || '—'}
                      </AppText>
                    </View>
                  </View>

                  <View style={styles.taskFoot}>
                    <AppText style={styles.taskMeta}>
                      {formatKm(liveOrder.totalDistanceMeters)} ·{' '}
                      {formatEta(liveOrder.estimatedDurationSeconds)} ·{' '}
                      {paymentMeta(liveOrder)}
                    </AppText>
                    <AppText style={styles.taskPayout}>
                      {headlineRupees(liveOrder.payoutAmountPaisa)}
                    </AppText>
                  </View>

                  <View style={styles.taskActions}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Open the route"
                      onPress={() => navigation.navigate('Route')}
                      style={({ pressed }) => [styles.taskPrimary, pressed && styles.pressed]}
                    >
                      <RouteIcon size={ms(16)} color={DELIVERY.brandDeep} strokeWidth={1.8} />
                      <AppText style={styles.taskPrimaryText}>Open route</AppText>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Navigate to the next stop"
                      onPress={() => navigateToStop(nextStop)}
                      style={({ pressed }) => [styles.taskSecondary, pressed && styles.pressed]}
                    >
                      <Navigation size={ms(16)} color={DELIVERY.onBrand} strokeWidth={1.8} />
                    </Pressable>
                  </View>
                </View>
                <CallCustomerButton orderId={liveOrder.orderId} style={styles.callButton} />
              </View>
            ) : null}

            {!rtoOrder && !liveOrder ? (
              <View style={styles.section}>
                {online ? (
                  <View style={styles.searchCard}>
                    <SearchingRadar />
                    <View style={styles.flex}>
                      <AppText style={styles.searchTitle}>Online · Searching for nearby orders</AppText>
                      <AppText style={styles.searchBody}>
                        Dispatch will ping you for deliveries around
                        {rider?.hubZone ? ` ${rider.hubZone}` : ' your zone'}.
                      </AppText>
                    </View>
                  </View>
                ) : (
                  <View style={styles.offlineCard}>
                    <View style={styles.offlineIcon}>
                      <PowerOff size={ms(20)} color={DELIVERY.inkMuted} strokeWidth={1.8} />
                    </View>
                    <AppText style={styles.offlineTitle}>You are offline</AppText>
                    <AppText style={styles.offlineBody}>
                      Go online to start earning in
                      {rider?.hubZone ? ` ${rider.hubZone}` : ' your zone'}.
                    </AppText>
                    <DPButton
                      label="Go Online"
                      onPress={() => void goOnline()}
                      loading={busy === 'duty'}
                      style={styles.goOnline}
                    />
                  </View>
                )}
              </View>
            ) : null}

            {summaryStrip}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Past deliveries"
              onPress={() => navigation.navigate('OrderHistory')}
              style={styles.historyLink}
            >
              <AppText style={styles.link}>Past deliveries</AppText>
              <ChevronRight size={ms(16)} color={DELIVERY.brand} strokeWidth={1.5} />
            </Pressable>
          </ScrollView>
        </View>
      </View>
    </View>
  );
}

/** The next unfinished step, as the pill the rider reads at a glance. */
function nextStepLabel(order: DeliveryOrder): string {
  const pickup = order.stops.find((s) => s.stopType === 'PICKUP' && !isStopDone(s.status));
  const drop = order.stops.find((s) => s.stopType === 'DROP' && !isStopDone(s.status));
  const total = order.stops.length;
  if (pickup) return `PICKUP ${pickup.sequence}/${total}`;
  if (drop) return `DROP ${drop.sequence}/${total}`;
  return `STOP ${total}/${total}`;
}

/** The store stop an RTO job returns to. */
function rtoStore(order: DeliveryOrder) {
  return order.stops.find((s) => s.stopType === 'PICKUP');
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: DELIVERY.surface },
  body: { flex: 1 },
  flex: { flex: 1 },
  mapZone: { width: '100%', backgroundColor: DELIVERY.surfaceAlt },
  map: { flex: 1 },
  mapChip: {
    position: 'absolute',
    left: hs(16),
    bottom: vs(24),
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(6),
    maxWidth: '78%',
    paddingHorizontal: hs(10),
    paddingVertical: vs(6),
    borderRadius: DELIVERY.radius.pill,
    backgroundColor: DELIVERY.card,
    shadowColor: DELIVERY.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.14,
    shadowRadius: 6,
    elevation: 3,
  },
  mapChipDot: { width: ms(7), height: ms(7), borderRadius: ms(4) },
  mapChipText: { ...DP_TYPE.micro, color: DELIVERY.ink, flexShrink: 1 },
  sheet: {
    flex: 1,
    marginTop: -vs(16),
    borderTopLeftRadius: DELIVERY.radius.xl,
    borderTopRightRadius: DELIVERY.radius.xl,
    backgroundColor: DELIVERY.surface,
    overflow: 'hidden',
  },
  sheetContent: {
    paddingHorizontal: hs(16),
    paddingTop: vs(12),
    paddingBottom: DELIVERY.space.LIST_BOTTOM,
  },
  section: { marginTop: DELIVERY.space.SECTION },
  card: { marginBottom: DELIVERY.space.ITEM },
  offerTop: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: hs(8) },
  offerPayout: { flexShrink: 1 },
  payout: { ...DP_TYPE.title, color: DELIVERY.ink, fontVariant: ['tabular-nums'] },
  offerMeta: { ...DP_TYPE.caption, color: DELIVERY.inkMuted, marginTop: vs(2) },
  rail: { marginTop: vs(12) },
  cardMeta: { ...DP_TYPE.caption, color: DELIVERY.inkMuted, marginTop: vs(8) },
  payTag: { marginTop: vs(8), flexDirection: 'row' },
  actions: { flexDirection: 'row', alignItems: 'center', gap: hs(8), marginTop: vs(12) },
  reject: { paddingHorizontal: hs(16) },
  offerLink: { marginTop: vs(8) },
  link: { ...DP_TYPE.label, color: DELIVERY.brand, fontWeight: '500' },
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: hs(2) },
  errorCard: { flexDirection: 'row', alignItems: 'center', gap: hs(8), marginTop: vs(8) },
  errorText: { ...DP_TYPE.caption, color: DELIVERY.danger, flex: 1 },
  errorRetry: { paddingHorizontal: hs(8) },
  // Searching
  searchCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(12),
    padding: hs(16),
    borderRadius: DELIVERY.radius.lg,
    backgroundColor: DELIVERY.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DELIVERY.border,
  },
  searchTitle: { ...DP_TYPE.label, color: DELIVERY.ink, fontWeight: '600' },
  searchBody: { ...DP_TYPE.caption, color: DELIVERY.inkMuted, marginTop: vs(2) },
  radar: { width: ms(44), height: ms(44), alignItems: 'center', justifyContent: 'center' },
  radarRing: {
    position: 'absolute',
    width: ms(44),
    height: ms(44),
    borderRadius: ms(22),
    backgroundColor: DELIVERY.success,
  },
  radarCore: { width: ms(12), height: ms(12), borderRadius: ms(6), backgroundColor: DELIVERY.success },
  // Offline
  offlineCard: {
    alignItems: 'center',
    padding: hs(20),
    borderRadius: DELIVERY.radius.lg,
    backgroundColor: DELIVERY.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DELIVERY.border,
    gap: vs(6),
  },
  offlineIcon: {
    width: ms(44),
    height: ms(44),
    borderRadius: ms(22),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: DELIVERY.surfaceAlt,
    marginBottom: vs(2),
  },
  offlineTitle: { ...DP_TYPE.title, color: DELIVERY.ink },
  offlineBody: { ...DP_TYPE.caption, color: DELIVERY.inkMuted, textAlign: 'center' },
  goOnline: { marginTop: vs(12) },
  // Active task
  taskCard: {
    backgroundColor: DELIVERY.brandDeep,
    borderRadius: DELIVERY.radius.lg,
    padding: hs(16),
    gap: vs(12),
  },
  taskHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: hs(8) },
  stepPill: {
    paddingHorizontal: hs(10),
    paddingVertical: vs(4),
    borderRadius: DELIVERY.radius.pill,
    backgroundColor: DELIVERY.brand,
  },
  stepText: { ...DP_TYPE.micro, color: DELIVERY.onBrand, fontWeight: '600', letterSpacing: 0.4 },
  taskRef: { ...DP_TYPE.micro, color: DELIVERY.onBrand, opacity: 0.75 },
  taskStop: { flexDirection: 'row', alignItems: 'flex-start', gap: hs(10) },
  stopDot: { width: ms(10), height: ms(10), borderRadius: ms(5), marginTop: vs(4) },
  taskKicker: { ...DP_TYPE.micro, color: DELIVERY.onBrand, opacity: 0.65, letterSpacing: 0.6 },
  taskName: { ...DP_TYPE.label, color: DELIVERY.onBrand, fontWeight: '600', marginTop: vs(1) },
  taskAddress: { ...DP_TYPE.caption, color: DELIVERY.onBrand, opacity: 0.75, marginTop: vs(1) },
  taskFoot: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: hs(8),
    paddingTop: vs(10),
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: DELIVERY.brand,
  },
  taskMeta: { ...DP_TYPE.caption, color: DELIVERY.onBrand, opacity: 0.75, flexShrink: 1 },
  taskPayout: { ...DP_TYPE.title, color: DELIVERY.onBrand, fontVariant: ['tabular-nums'] },
  taskActions: { flexDirection: 'row', alignItems: 'center', gap: hs(8) },
  taskPrimary: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: hs(8),
    height: vs(48),
    borderRadius: DELIVERY.radius.md,
    backgroundColor: DELIVERY.onBrand,
  },
  taskPrimaryText: { ...DP_TYPE.label, color: DELIVERY.brandDeep, fontWeight: '600' },
  taskSecondary: {
    width: vs(48),
    height: vs(48),
    borderRadius: DELIVERY.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: DELIVERY.brand,
  },
  callButton: { marginTop: vs(8) },
  // RTO
  rtoCard: {
    padding: hs(16),
    borderRadius: DELIVERY.radius.lg,
    backgroundColor: DELIVERY.dangerTint,
    borderWidth: 1,
    borderColor: DELIVERY.danger,
    gap: vs(6),
  },
  rtoHead: { flexDirection: 'row', alignItems: 'center', gap: hs(10) },
  rtoIcon: {
    width: ms(34),
    height: ms(34),
    borderRadius: ms(17),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: DELIVERY.card,
  },
  rtoKicker: { ...DP_TYPE.micro, color: DELIVERY.danger, fontWeight: '600', letterSpacing: 0.4 },
  rtoTitle: { ...DP_TYPE.label, color: DELIVERY.ink, fontWeight: '600' },
  rtoAddress: { ...DP_TYPE.caption, color: DELIVERY.inkMuted },
  rtoNote: { ...DP_TYPE.caption, color: DELIVERY.inkMuted },
  // Summary
  summaryWrap: {
    marginTop: DELIVERY.space.SECTION,
    padding: hs(14),
    borderRadius: DELIVERY.radius.lg,
    backgroundColor: DELIVERY.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DELIVERY.border,
  },
  summaryStat: { flex: 1 },
  historyLink: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: hs(2),
    paddingVertical: vs(14),
  },
  pressed: { opacity: 0.85 },
});