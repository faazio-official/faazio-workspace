import React, { useCallback, useMemo, useState } from 'react';
import {
  Alert,
  Image,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { RotateCcw } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AppText from '@/components/AppText';
import DocumentCapture from '@/components/shared/DocumentCapture';
import {
  DPBackLink,
  DPButton,
  DPEmptyState,
  DPErrorState,
  DPField,
  DPRouteRail,
  DPSectionCard,
  DPSkeleton,
  DPStat,
  DPStatStrip,
  DPStatusPill,
} from '@/components/shared/dp';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import { gateway, type DeliveryOrder, type DeliveryStop, type DeliveryStopStatus } from '@/services/api/GatewayClient';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { hs, ms, vs } from '@/utils/responsive';
import { headlineRupees } from '../format';
import { isStopDone } from '../order';
import { activeOrderFrom } from '../activeOrder';
import type { DeliveryPartnerStackParamList } from '../navigation';
import { resetToTab } from '../navigationRoutes';
import { refreshDeliveryHeartbeat } from '../availability';
import { CallCustomerButton } from '../components/CallCustomerButton';
import { DeliveryHeader } from '../components/DeliveryHeader';
import { DeliveryMap, type MapStop } from '../components/DeliveryMap';
import { navigateToStop } from '../components/navigateToStop';
import { PickupOtpSheet } from './PickupOtpSheet';
import { useRoutePolylines } from '../useRoutePolylines';
import { formatKm, type LatLng } from '../routeGeometry';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'Route'>;

function nextAction(stop: DeliveryStop): { label: string; status: DeliveryStopStatus } | null {
  if (stop.status === 'DELIVERED' || stop.status === 'FAILED') return null;
  if (stop.stopType === 'PICKUP') {
    // AT_PICKUP → PICKED_UP completes in PickupOtpSheet with the seller's 4-digit pickup code
    // (the same handover check as the customer OTP). There is no QR scan on this screen.
    if (stop.status === 'PENDING') return { label: 'Arrived at store', status: 'AT_PICKUP' };
    return null;
  }
  if (stop.status === 'AT_CUSTOMER') return null;
  return { label: 'Arrived at customer', status: 'AT_CUSTOMER' };
}

function canFail(stop: DeliveryStop, pickedUpOrders: Set<string>): boolean {
  if (stop.stopType === 'PICKUP') {
    return stop.status === 'PENDING' || stop.status === 'AT_PICKUP';
  }
  return (
    (stop.status === 'PENDING' || stop.status === 'AT_CUSTOMER') &&
    pickedUpOrders.has(stop.deliveryOrderId)
  );
}

/** All open stops of every accepted job, ordered by the server's global route sequence. */
function mergeRoute(orders: DeliveryOrder[]): DeliveryStop[] {
  return orders
    .filter((o) => o.status === 'ACCEPTED')
    .flatMap((o) => o.stops)
    .sort((a, b) =>
      a.sequence !== b.sequence ? a.sequence - b.sequence : a.stopId.localeCompare(b.stopId),
    );
}

/** Jobs the rider is still carrying: an accepted route, or a cancelled one to hand back (RTO). */
const carriedOrders = (orders: DeliveryOrder[]) =>
  orders.filter((o) => o.status === 'ACCEPTED' || o.status === 'RTO');

export function RouteScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const setActiveOrder = useDeliveryPartnerStore((s) => s.setActiveOrder);
  const [orders, setOrders] = useState<DeliveryOrder[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [returning, setReturning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [otpByStop, setOtpByStop] = useState<Record<string, string>>({});
  const [otpNotice, setOtpNotice] = useState<Record<string, string>>({});
  const [resendingStop, setResendingStop] = useState<string | null>(null);
  const [failureFor, setFailureFor] = useState<DeliveryStop | null>(null);
  const [failureReason, setFailureReason] = useState('');
  const [qrUrl, setQrUrl] = useState('');
  const [scanStop, setScanStop] = useState<DeliveryStop | null>(null);
  const [pickupError, setPickupError] = useState<string | null>(null);
  // Optional contactless drop proof (0258): one photo per DROP, never part of the OTP/COD gate.
  const [photoFor, setPhotoFor] = useState<DeliveryStop | null>(null);
  const [photoState, setPhotoState] = useState<
    Record<string, 'uploading' | 'saved' | 'failed'>
  >({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const carried = carriedOrders(await gateway.getActiveDeliveryOrders());
      setOrders(carried);
      setActiveOrder(activeOrderFrom(carried));
      const qr = await gateway.getDeliveryUpipQr();
      setQrUrl(qr.qrUrl ?? '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the route.');
    } finally {
      setLoading(false);
    }
  }, [setActiveOrder]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // Optional contactless drop proof: the photo uploads on its own and attaches its private key to the
  // job. A failure only shows "retry" — the drop OTP and COD cash lock keep their own path.
  const saveDropPhoto = useCallback(async (stop: DeliveryStop, uri: string) => {
    setPhotoState((prev) => ({ ...prev, [stop.stopId]: 'uploading' }));
    try {
      await gateway.uploadDeliveryDropPhoto(stop.deliveryOrderId, uri);
      setPhotoState((prev) => ({ ...prev, [stop.stopId]: 'saved' }));
    } catch {
      setPhotoState((prev) => ({ ...prev, [stop.stopId]: 'failed' }));
    }
  }, []);

  const stops = useMemo(() => mergeRoute(orders), [orders]);
  const rtoOrder = useMemo(() => orders.find((o) => o.status === 'RTO'), [orders]);
  const orderByStopId = useMemo(() => {
    const map = new Map<string, DeliveryOrder>();
    for (const order of carriedOrders(orders)) {
      for (const stop of order.stops) map.set(stop.stopId, order);
    }
    return map;
  }, [orders]);
  const pickedUpOrders = useMemo(() => {
    const done = new Set<string>();
    for (const stop of stops) {
      if (stop.stopType === 'PICKUP' && stop.status === 'PICKED_UP') {
        done.add(stop.deliveryOrderId);
      }
    }
    return done;
  }, [stops]);
  const payout = useMemo(
    () => carriedOrders(orders).reduce((sum, o) => sum + o.payoutAmountPaisa, 0),
    [orders],
  );
  const distance = useMemo(
    () => carriedOrders(orders).reduce((sum, o) => sum + o.totalDistanceMeters, 0),
    [orders],
  );
  const acceptedCount = useMemo(
    () => orders.filter((o) => o.status === 'ACCEPTED').length,
    [orders],
  );
  const railActiveIndex = useMemo(() => {
    const idx = stops.findIndex((s) => s.status !== 'DELIVERED' && s.status !== 'FAILED');
    return idx === -1 ? stops.length : idx;
  }, [stops]);

  const pins: MapStop[] = useMemo(() => {
    const open = stops.filter(
      (s) => !isStopDone(s.status) && typeof s.latitude === 'number' && typeof s.longitude === 'number',
    );
    const source = open.length > 0 ? open : stops.filter((s) => typeof s.latitude === 'number');
    return source.map((s, index) => ({
      id: s.stopId,
      latitude: s.latitude as number,
      longitude: s.longitude as number,
      order: index + 1,
      kind: s.stopType === 'PICKUP' ? 'pickup' : 'drop',
      done: isStopDone(s.status),
      title: s.label || s.stopType,
      subtitle: s.address,
    }));
  }, [stops]);

  const stopPath: LatLng[] = useMemo(
    () => pins.map((p) => ({ latitude: p.latitude, longitude: p.longitude })),
    [pins],
  );
  const routeLines = useRoutePolylines(orders.filter((o) => o.status === 'ACCEPTED').map((o) => o.orderId));
  const routes = routeLines.length > 0 ? routeLines : stopPath.length > 1 ? [stopPath] : [];

  const refresh = useCallback(async () => {
    const fresh = carriedOrders(await gateway.getActiveDeliveryOrders());
    setOrders(fresh);
    setActiveOrder(activeOrderFrom(fresh));
    return fresh;
  }, [setActiveOrder]);

  const finishIfEmpty = useCallback(
    (updated: DeliveryOrder, fresh: DeliveryOrder[]) => {
      if (fresh.length > 0) return;
      if (updated.status === 'CANCELLED') {
        Alert.alert(
          'Delivery cancelled',
          'The pickup could not be completed. Your capacity is free again.',
          [{ text: 'Back to home', onPress: () => resetToTab(navigation, 'Feed') }],
        );
      } else if (updated.status === 'ROUTE_COMPLETE') {
        const failedDrop = updated.stops.some(
          (s) => s.stopType === 'DROP' && s.status === 'FAILED',
        );
        Alert.alert(
          failedDrop ? 'Route finished' : 'Route complete',
          failedDrop
            ? 'The route finished with a failed drop. Your capacity is free for the next order.'
            : 'All drops are done. Your capacity is free for the next order.',
          [{ text: 'Back to home', onPress: () => resetToTab(navigation, 'Feed') }],
        );
      }
    },
    [navigation],
  );

  const advance = useCallback(
    async (stop: DeliveryStop, status: DeliveryStopStatus, reason = '') => {
      setBusy(true);
      setError(null);
      try {
        // Geofenced status: the gateway compares against the cached heartbeat fix, so beat first —
        // a fix from the 2-minute cadence can be metres short of the door.
        if (status === 'AT_PICKUP' || status === 'DELIVERED') await refreshDeliveryHeartbeat();
        const updated = await gateway.updateDeliveryStop(stop.stopId, status, reason);
        if (status === 'FAILED') {
          setFailureFor(null);
          setFailureReason('');
        }
        finishIfEmpty(updated, await refresh());
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not update this stop.');
      } finally {
        setBusy(false);
      }
    },
    [finishIfEmpty, refresh],
  );

  const verifyPickup = useCallback(
    async (stop: DeliveryStop, code: string) => {
      setBusy(true);
      setPickupError(null);
      try {
        await refreshDeliveryHeartbeat();
        const updated = await gateway.verifyDeliveryPickup(stop.stopId, code);
        setScanStop(null);
        finishIfEmpty(updated, await refresh());
      } catch (err) {
        // Keep the sheet open on a wrong code so the rider can retype without leaving the stop.
        setPickupError(err instanceof Error ? err.message : 'Could not verify the pickup OTP.');
      } finally {
        setBusy(false);
      }
    },
    [finishIfEmpty, refresh],
  );

  const startFailure = useCallback((stop: DeliveryStop) => {
    setError(null);
    setFailureReason('');
    setFailureFor(stop);
  }, []);

  /** Records how a COD drop was collected, then refreshes the route. */
  const recordCollection = useCallback(
    async (orderId: string, stopId: string, mode: 'CASH' | 'UPI_QR') => {
      setBusy(true);
      setError(null);
      try {
        await gateway.markDeliveryPaymentReceived(orderId, stopId, mode);
        await refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not confirm the payment.');
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  /** Rider confirms "Payment received" for a COD DROP: physical cash or a GPay/UPI QR scan. */
  const confirmPayment = useCallback(
    (stop: DeliveryStop) => {
      const order = orderByStopId.get(stop.stopId);
      if (!order) return;
      Alert.alert('How was it paid?', 'Cash in hand and GPay/UPI are recorded separately.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Cash collected', onPress: () => void recordCollection(order.orderId, stop.stopId, 'CASH') },
        { text: 'GPay / UPI QR', onPress: () => void recordCollection(order.orderId, stop.stopId, 'UPI_QR') },
      ]);
    },
    [orderByStopId, recordCollection],
  );

  const deliverWithOtp = useCallback(
    async (stop: DeliveryStop) => {
      const code = otpByStop[stop.stopId] ?? '';
      if (code.replace(/\D/g, '').length !== 4) {
        setError('Enter the 4-digit OTP given by the customer.');
        return;
      }
      // COD gate (0077): an OTP verification completes the drop, so a COD order must be paid first.
      const order = orderByStopId.get(stop.stopId);
      if (order?.paymentRequired && !order.paymentReceived) {
        setError('Confirm "Payment received" (cash or QR) before delivering.');
        return;
      }
      setBusy(true);
      setError(null);
      try {
        await refreshDeliveryHeartbeat();
        const updated = await gateway.verifyDeliveryOtp(stop.stopId, code);
        setOtpByStop((prev) => {
          const next = { ...prev };
          delete next[stop.stopId];
          return next;
        });
        finishIfEmpty(updated, await refresh());
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Incorrect OTP.');
      } finally {
        setBusy(false);
      }
    },
    [finishIfEmpty, orderByStopId, otpByStop, refresh],
  );

  /** 'I did not get the code' — re-issues and re-sends the handover OTP for this stop. */
  const resendOtp = useCallback(
    async (stop: DeliveryStop) => {
      const order = orderByStopId.get(stop.stopId);
      if (!order) return;
      setResendingStop(stop.stopId);
      setError(null);
      try {
        const result = await gateway.resendDeliveryOtp(order.orderId, stop.stopId);
        setOtpNotice((prev) => ({
          ...prev,
          [stop.stopId]: result.notified
            ? 'New code sent to the customer.'
            : 'New code issued — read it to the customer over the call.',
        }));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not resend the code.');
      } finally {
        setResendingStop(null);
      }
    },
    [orderByStopId],
  );

  /** RTO: hand the cancelled parcel back at the store and close the job. */
  const returnParcel = useCallback(
    (order: DeliveryOrder) => {
      Alert.alert(
        'Hand the parcel back?',
        'Confirm only after the store has taken the parcel back. This closes the job.',
        [
          { text: 'Not yet', style: 'cancel' },
          {
            text: 'Returned to store',
            onPress: () => {
              setReturning(true);
              setError(null);
              void gateway
                .completeDeliveryRTO(order.orderId)
                .then(async () => {
                  const fresh = await refresh();
                  if (fresh.length === 0) {
                    Alert.alert('Parcel returned', 'Your capacity is free again.', [
                      { text: 'Back to home', onPress: () => resetToTab(navigation, 'Feed') },
                    ]);
                  }
                })
                .catch((err: unknown) => {
                  setError(err instanceof Error ? err.message : 'Could not close this RTO job.');
                })
                .finally(() => setReturning(false));
            },
          },
        ],
      );
    },
    [navigation, refresh],
  );

  const rtoStore = rtoOrder?.stops.find((s) => s.stopType === 'PICKUP');

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <DeliveryHeader />
      <View style={styles.titleRow}>
        <DPBackLink onPress={() => navigation.goBack()} />
        <AppText style={styles.title}>Route</AppText>
      </View>

      {stops.length > 0 || rtoOrder ? (
        <View style={styles.mapWrap}>
          <DeliveryMap
            style={styles.map}
            stops={pins}
            routes={routes}
            showsUserLocation
            placeholderTitle="Map unavailable"
            placeholderBody="Use Navigate on the next stop to open your maps app."
          />
        </View>
      ) : null}

      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
      >
        {stops.length > 0 ? (
          <DPSectionCard style={styles.summary}>
            <DPStatStrip>
              <DPStat
                style={styles.summaryPrimary}
                label="Payout on completion"
                value={headlineRupees(payout)}
              />
              <DPStat size="label" style={styles.summaryStat} label="Stops" value={String(stops.length)} />
              <DPStat
                size="label"
                style={styles.summaryStat}
                label="Pickups"
                value={String(stops.filter((s) => s.stopType === 'PICKUP').length)}
              />
              <DPStat size="label" style={styles.summaryStat} label="Orders" value={String(acceptedCount)} />
              <DPStat size="label" style={styles.summaryStat} label="Distance" value={formatKm(distance)} />
            </DPStatStrip>
            <DPRouteRail
              style={styles.rail}
              activeIndex={railActiveIndex}
              stops={stops.map((s) => ({
                label: s.label || s.stopType,
                done: isStopDone(s.status),
                kind: s.stopType === 'PICKUP' ? 'pickup' : s.stopType === 'DROP' ? 'drop' : 'stop',
              }))}
            />
          </DPSectionCard>
        ) : null}

        {rtoOrder ? (
          <View style={styles.rtoCard}>
            <View style={styles.rtoHead}>
              <View style={styles.rtoIcon}>
                <RotateCcw size={ms(16)} color={DELIVERY.danger} strokeWidth={1.8} />
              </View>
              <View style={styles.flex}>
                <AppText style={styles.rtoKicker}>RETURN PARCEL TO STORE (RTO)</AppText>
                <AppText style={styles.rtoTitle}>{rtoStore?.label || 'Store'}</AppText>
              </View>
            </View>
            <AppText style={styles.rtoAddress}>
              {rtoStore?.address || 'Hand the parcel back at the store counter.'}
            </AppText>
            <AppText style={styles.rtoNote}>
              {rtoOrder.rtoReason
                ? `Cancelled after pickup (${rtoOrder.rtoReason}). Hand it back to close the job.`
                : 'Cancelled after pickup. Hand it back to close the job.'}
            </AppText>
            <DPButton
              label="Return parcel to store"
              onPress={() => returnParcel(rtoOrder)}
              loading={returning}
              style={styles.actionGap}
            />
            <DPButton
              label="Navigate to store"
              variant="outline"
              onPress={() => navigateToStop(rtoStore)}
              style={styles.actionGap}
            />
          </View>
        ) : null}

        {loading && stops.length === 0 ? (
          <DPSkeleton lines={6} />
        ) : error && stops.length === 0 ? (
          <DPErrorState description={error} onRetry={() => void load()} />
        ) : (
          <>
            {error ? <AppText style={styles.error}>{error}</AppText> : null}
            {stops.length === 0 && !rtoOrder ? (
              <DPEmptyState
                title="No active deliveries"
                description="Accepted orders appear here as a route to run."
              />
            ) : null}
          </>
        )}

        {stops.map((stop, index) => {
          const action = nextAction(stop);
          const done = isStopDone(stop.status);
          const blockedDrop =
            stop.stopType === 'DROP' &&
            stop.status === 'PENDING' &&
            !pickedUpOrders.has(stop.deliveryOrderId);
          const otpDrop =
            stop.stopType === 'DROP' && stop.status === 'AT_CUSTOMER' && stop.requiresOtp;
          const dropOrder = orderByStopId.get(stop.stopId);
          const paymentRequired = !!dropOrder?.paymentRequired;
          const paymentReceived = !!dropOrder?.paymentReceived;
          // COD must be collected before the OTP can complete the drop, so the payment controls
          // render first — otherwise the OTP branch would hide the "Payment received" button and
          // the order could never be completed.
          const awaitingPayment =
            stop.stopType === 'DROP' &&
            stop.status === 'AT_CUSTOMER' &&
            paymentRequired &&
            !paymentReceived;
          return (
            <DPSectionCard key={stop.stopId} style={[styles.stop, done && styles.stopDone]}>
              <View style={styles.stopHead}>
                <View style={[styles.seq, done && styles.seqDone]}>
                  <AppText style={styles.seqText}>{index + 1}</AppText>
                </View>
                <View style={styles.flex}>
                  <View style={styles.stopTypeRow}>
                    <AppText style={styles.stopType}>
                      {stop.stopType === 'PICKUP' ? 'Pickup' : 'Drop'}
                    </AppText>
                    <DPStatusPill status={stop.status} />
                  </View>
                  <AppText style={styles.stopLabel}>{stop.label || 'Stop'}</AppText>
                  <AppText style={styles.stopAddress}>{stop.address}</AppText>
                  {!done ? (
                    <TouchableOpacity
                      onPress={() => navigateToStop(stop)}
                      style={styles.navigateAction}
                      accessibilityRole="button"
                      accessibilityLabel={`Navigate to ${stop.label || 'stop'}`}
                    >
                      <AppText style={styles.navigateText}>Navigate</AppText>
                    </TouchableOpacity>
                  ) : null}
                  {stop.stopType === 'DROP' && !done ? (
                    <CallCustomerButton
                      orderId={stop.deliveryOrderId}
                      showPstn
                      style={styles.callAction}
                    />
                  ) : null}
                  {stop.failureReason ? (
                    <AppText style={styles.failText}>{stop.failureReason}</AppText>
                  ) : null}
                </View>
              </View>

              {stop.stopType === 'DROP' && stop.status === 'AT_CUSTOMER' && !done ? (
                <TouchableOpacity
                  onPress={() => setPhotoFor(stop)}
                  disabled={photoState[stop.stopId] === 'uploading'}
                  style={styles.photoAction}
                  accessibilityRole="button"
                  accessibilityLabel="Add delivery photo"
                >
                  <AppText
                    style={[
                      styles.photoText,
                      photoState[stop.stopId] === 'failed' && styles.photoTextFailed,
                    ]}
                  >
                    {photoState[stop.stopId] === 'uploading'
                      ? 'Uploading photo…'
                      : photoState[stop.stopId] === 'saved'
                        ? 'Delivery photo added'
                        : photoState[stop.stopId] === 'failed'
                          ? 'Photo failed · retry'
                          : 'Add delivery photo'}
                  </AppText>
                </TouchableOpacity>
              ) : null}

              {awaitingPayment ? (
                <>
                  {qrUrl ? (
                    <Image
                      source={{ uri: qrUrl }}
                      style={styles.qr}
                      resizeMode="contain"
                      resizeMethod="resize"
                    />
                  ) : null}
                  <AppText style={styles.payHint}>
                    COD · collect cash or ask the customer to scan the QR, then confirm.
                  </AppText>
                  <DPButton
                    label="Payment received"
                    onPress={() => void confirmPayment(stop)}
                    loading={busy}
                  />
                </>
              ) : otpDrop ? (
                <>
                  <DPField
                    label="Customer OTP"
                    value={otpByStop[stop.stopId] ?? ''}
                    onChangeText={(v) =>
                      setOtpByStop((prev) => ({
                        ...prev,
                        [stop.stopId]: v.replace(/\D/g, '').slice(0, 4),
                      }))
                    }
                    keyboardType="number-pad"
                    placeholder="4-digit code"
                    maxLength={4}
                    returnKeyType="done"
                    onSubmitEditing={() => void deliverWithOtp(stop)}
                    containerStyle={styles.actionGap}
                  />
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Resend the customer OTP"
                    disabled={resendingStop === stop.stopId}
                    onPress={() => void resendOtp(stop)}
                    style={styles.resendRow}
                  >
                    <AppText style={styles.resendText}>
                      {resendingStop === stop.stopId ? 'Sending…' : 'Didn’t get the code? Resend'}
                    </AppText>
                  </TouchableOpacity>
                  {otpNotice[stop.stopId] ? (
                    <AppText style={styles.otpNotice}>{otpNotice[stop.stopId]}</AppText>
                  ) : null}
                  <DPButton
                    label="Verify & deliver"
                    onPress={() => void deliverWithOtp(stop)}
                    loading={busy}
                  />
                </>
              ) : stop.stopType === 'PICKUP' && stop.status === 'AT_PICKUP' ? (
                <DPButton
                  label="Enter seller pickup OTP"
                  onPress={() => {
                    setPickupError(null);
                    setScanStop(stop);
                  }}
                  loading={busy}
                  style={styles.actionGap}
                />
              ) : action && !blockedDrop ? (
                <DPButton
                  label={action.label}
                  onPress={() => void advance(stop, action.status)}
                  loading={busy}
                  style={styles.actionGap}
                />
              ) : stop.stopType === 'DROP' && stop.status === 'AT_CUSTOMER' ? (
                <DPButton
                  label="Mark delivered"
                  onPress={() => void advance(stop, 'DELIVERED')}
                  loading={busy}
                  style={styles.actionGap}
                />
              ) : null}

              {failureFor?.stopId === stop.stopId ? (
                <View style={styles.failureBox}>
                  <DPField
                    label="What went wrong?"
                    value={failureReason}
                    onChangeText={setFailureReason}
                    placeholder="e.g. customer unreachable"
                  />
                  <DPButton
                    label="Submit failure"
                    variant="danger"
                    onPress={() => void advance(stop, 'FAILED', failureReason.trim())}
                    loading={busy}
                    disabled={failureReason.trim().length < 3}
                  />
                  <TouchableOpacity
                    onPress={() => {
                      setFailureFor(null);
                      setFailureReason('');
                    }}
                    style={styles.failButton}
                    accessibilityRole="button"
                  >
                    <AppText style={styles.cancelText}>Cancel</AppText>
                  </TouchableOpacity>
                </View>
              ) : !done && canFail(stop, pickedUpOrders) ? (
                <TouchableOpacity
                  onPress={() => startFailure(stop)}
                  style={styles.failButton}
                  accessibilityRole="button"
                >
                  <AppText style={styles.failButtonText}>Report a problem</AppText>
                </TouchableOpacity>
              ) : null}
            </DPSectionCard>
          );
        })}

        {stops.length > 0 && stops.every((s) => s.status === 'DELIVERED' || s.status === 'FAILED') ? (
          <DPButton label="Back to home" onPress={() => resetToTab(navigation, 'Feed')} />
        ) : null}
      </ScrollView>

      <PickupOtpSheet
        visible={!!scanStop}
        busy={busy}
        error={pickupError}
        onClose={() => {
          if (!busy) setScanStop(null);
        }}
        onSubmit={(code) => {
          if (scanStop) void verifyPickup(scanStop, code);
        }}
      />

      <DocumentCapture
        visible={!!photoFor}
        title="Delivery photo"
        hint="Optional: photograph the parcel where you left it at the door."
        onClose={() => setPhotoFor(null)}
        onCaptured={(uri) => {
          const stop = photoFor;
          setPhotoFor(null);
          if (stop) void saveDropPhoto(stop, uri);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: DELIVERY.surface },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    paddingHorizontal: hs(16),
    paddingBottom: vs(8),
  },
  title: { ...DP_TYPE.title, color: DELIVERY.ink },
  content: {
    paddingHorizontal: hs(16),
    paddingTop: vs(12),
    paddingBottom: DELIVERY.space.LIST_BOTTOM,
  },
  summary: { marginBottom: vs(12) },
  summaryPrimary: { flex: 1.6 },
  summaryStat: { flex: 1 },
  rail: { marginTop: vs(14) },
  mapWrap: { height: vs(230), overflow: 'hidden', backgroundColor: DELIVERY.surfaceAlt },
  map: { flex: 1 },
  stop: { marginBottom: vs(10) },
  stopDone: { opacity: 0.7 },
  stopHead: { flexDirection: 'row', gap: hs(12) },
  seq: {
    width: ms(28),
    height: ms(28),
    borderRadius: DELIVERY.radius.pill,
    backgroundColor: DELIVERY.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  seqDone: { backgroundColor: DELIVERY.success },
  seqText: { ...DP_TYPE.micro, color: DELIVERY.onBrand, fontWeight: '600' },
  flex: { flex: 1 },
  stopTypeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: hs(8) },
  stopType: { ...DP_TYPE.micro, color: DELIVERY.inkMuted },
  stopLabel: { ...DP_TYPE.label, color: DELIVERY.ink, fontWeight: '600', marginTop: vs(4) },
  stopAddress: { ...DP_TYPE.caption, color: DELIVERY.inkMuted, marginTop: vs(2) },
  callAction: { marginTop: vs(10) },
  navigateAction: {
    alignSelf: 'flex-start',
    marginTop: vs(8),
    paddingHorizontal: hs(14),
    paddingVertical: vs(8),
    borderRadius: ms(10),
    borderWidth: 1,
    borderColor: DELIVERY.brand,
  },
  navigateText: { ...DP_TYPE.label, color: DELIVERY.brand },
  failText: { ...DP_TYPE.caption, color: DELIVERY.danger, marginTop: vs(4) },
  qr: {
    width: '62%',
    aspectRatio: 1,
    alignSelf: 'center',
    marginTop: vs(10),
    borderRadius: DELIVERY.radius.md,
    backgroundColor: DELIVERY.card,
    borderWidth: 1,
    borderColor: DELIVERY.border,
  },
  payHint: {
    ...DP_TYPE.caption,
    color: DELIVERY.inkMuted,
    marginTop: vs(8),
    marginBottom: vs(8),
    textAlign: 'center',
  },
  actionGap: { marginTop: vs(12) },
  photoAction: {
    alignSelf: 'flex-start',
    minHeight: DELIVERY.touch.min,
    justifyContent: 'center',
    marginTop: vs(8),
  },
  photoText: { ...DP_TYPE.caption, fontWeight: '600', color: DELIVERY.brand },
  photoTextFailed: { color: DELIVERY.danger },
  resendRow: { alignSelf: 'center', minHeight: DELIVERY.touch.min, justifyContent: 'center' },
  resendText: { ...DP_TYPE.caption, color: DELIVERY.brand, fontWeight: '600' },
  otpNotice: { ...DP_TYPE.caption, color: DELIVERY.success, textAlign: 'center', marginBottom: vs(8) },
  failButton: {
    alignItems: 'center',
    minHeight: DELIVERY.touch.min,
    justifyContent: 'center',
    marginTop: vs(6),
  },
  failButtonText: { ...DP_TYPE.caption, fontWeight: '600', color: DELIVERY.danger },
  failureBox: {
    marginTop: vs(12),
    paddingTop: vs(10),
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: DELIVERY.border,
  },
  cancelText: { ...DP_TYPE.caption, fontWeight: '600', color: DELIVERY.inkMuted },
  error: { ...DP_TYPE.caption, color: DELIVERY.danger, marginBottom: vs(10) },
  rtoCard: {
    padding: hs(16),
    borderRadius: DELIVERY.radius.lg,
    backgroundColor: DELIVERY.dangerTint,
    borderWidth: 1,
    borderColor: DELIVERY.danger,
    marginBottom: vs(12),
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
});