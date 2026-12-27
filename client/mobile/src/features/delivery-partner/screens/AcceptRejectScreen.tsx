import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import AppText from '@/components/AppText';
import {
  DPPage,
  DPButton,
  DPSectionCard,
  DPTimer,
  DPKeyValueRow,
  DPSeparator,
  DPStatusPill,
  DPSkeleton,
  DPEmptyState,
} from '@/components/shared/dp';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useDpStyles } from '@/delivery/theme/useDpStyles';
import { gateway, type DeliveryOrder } from '@/services/api/GatewayClient';
import { hs, vs } from '@/utils/responsive';
import { headlineRupees } from '../format';
import type { DeliveryPartnerStackParamList } from '../navigation';
import { resetToTab } from '../navigationRoutes';
import { DeliveryHeader } from '../components/DeliveryHeader';
import { DeliveryMap, type MapStop } from '../components/DeliveryMap';
import { formatEta, formatKm, offerLegSplit } from '../routeGeometry';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'AcceptReject'>;

const DEFAULT_WINDOW_SECONDS = 45;

/**
 * Dedicated offer screen for a push tap / deep link. The countdown is authoritative from the
 * server's expiresAt; reaching zero behaves exactly like a rejection so the dispatch fallback
 * chain keeps moving.
 */
export function AcceptRejectScreen({ navigation, route }: Props) {
  const styles = useDpStyles(makeStyles);
  const { orderId, expiresAt } = route.params;
  const [order, setOrder] = useState<DeliveryOrder | null>(null);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [activeCount, setActiveCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'accept' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [windowSeconds, setWindowSeconds] = useState(DEFAULT_WINDOW_SECONDS);
  // Synchronous claim on the offer. State (`busy`) is a render behind, so a Reject and an Accept
  // tapped in the same frame would both pass a state check; only this ref is written before the
  // first await from either handler.
  const settled = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [single, active] = await Promise.all([
        gateway.getDeliveryRoute(orderId),
        gateway.getActiveDeliveryOrders().catch(() => []),
      ]);
      if (single.status === 'ACCEPTED') {
        navigation.replace('Route');
        return;
      }
      if (single.status !== 'ASSIGNED') {
        setError('This offer is no longer available.');
        setOrder(single);
        return;
      }
      setOrder(single);
      setActiveCount(active.filter((o) => o.status === 'ACCEPTED').length);
      // The server is authoritative; the link's timestamp covers a payload that omits it, and the
      // local fallback keeps the 45 s window hard even if both are missing.
      const serverDeadline = single.expiresAt ? new Date(single.expiresAt).getTime() : NaN;
      const linkDeadline = expiresAt ? new Date(expiresAt).getTime() : NaN;
      const next = Number.isFinite(serverDeadline)
        ? serverDeadline
        : Number.isFinite(linkDeadline)
          ? linkDeadline
          : Date.now() + DEFAULT_WINDOW_SECONDS * 1000;
      setDeadline(next);
      setWindowSeconds(Math.max(1, Math.round((next - Date.now()) / 1000)));
      setNow(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load this offer.');
    } finally {
      setLoading(false);
    }
  }, [expiresAt, navigation, orderId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!order) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [order]);

  const seconds = useMemo(() => {
    if (deadline === null) return DEFAULT_WINDOW_SECONDS;
    const remaining = Math.floor((deadline - now) / 1000);
    return Math.max(0, Math.min(DEFAULT_WINDOW_SECONDS, remaining));
  }, [deadline, now]);

  const rejectAndLeave = useCallback(
    async (expired: boolean) => {
      if (settled.current) return;
      settled.current = true;
      setBusy('reject');
      setError(null);
      try {
        await gateway.rejectDeliveryOrder(orderId);
      } catch {
        // The offer may already have been expired server-side; leaving is still correct.
      }
      if (expired) setError(null);
      resetToTab(navigation, 'Feed');
    },
    [navigation, orderId],
  );

  useEffect(() => {
    if (!order || order.status !== 'ASSIGNED' || settled.current || busy) return;
    if (seconds > 0) return;
    void rejectAndLeave(true);
  }, [busy, order, rejectAndLeave, seconds]);

  const accept = useCallback(async () => {
    if (settled.current) return;
    // Claim first: the expiry effect and the Reject handler both test this ref, so from here on the
    // offer can only be settled once, whatever the user taps next.
    settled.current = true;
    setBusy('accept');
    setError(null);
    try {
      await gateway.acceptDeliveryOrder(orderId);
      navigation.replace('Route');
    } catch (err) {
      // The accept did not stick (taken by another rider / expired) — release the claim so the
      // screen can still be rejected or expire normally.
      settled.current = false;
      setError(err instanceof Error ? err.message : 'Could not accept this offer.');
      setBusy(null);
    }
  }, [navigation, orderId]);

  const pickup = order?.stops.find((s) => s.stopType === 'PICKUP');
  const drop = order?.stops.find((s) => s.stopType === 'DROP');
  const live = order?.status === 'ASSIGNED';
  const expired = live && seconds === 0;

  // Pedestrian-style leg split for the offer card (0258), shared with the in-cockpit offer
  // sheet: one helper so the two surfaces can never disagree.
  const totalMeters = order?.totalDistanceMeters ?? 0;
  const totalSecs = order?.estimatedDurationSeconds ?? 0;
  const legs = offerLegSplit(order?.stops, totalMeters, totalSecs);

  const previewPins: MapStop[] = order
    ? [pickup, drop].flatMap((stop, index) =>
        stop && typeof stop.latitude === 'number' && typeof stop.longitude === 'number'
          ? [
              {
                id: stop.stopId,
                latitude: stop.latitude,
                longitude: stop.longitude,
                order: index + 1,
                kind: stop.stopType === 'PICKUP' ? ('pickup' as const) : ('drop' as const),
                title: stop.label || stop.stopType,
                subtitle: stop.address,
              },
            ]
          : [],
      )
    : [];
  const previewPath = previewPins.map((pin) => ({ latitude: pin.latitude, longitude: pin.longitude }));

  return (
    <DPPage header={<DeliveryHeader />}>
      <View style={styles.headRow}>
        <View style={styles.flex}>
          <AppText style={styles.kicker}>
            {expired ? 'OFFER EXPIRED' : 'NEW OFFER'}
          </AppText>
          <AppText style={styles.headline}>
            {order ? headlineRupees(order.payoutAmountPaisa) : '—'}
          </AppText>
          {order ? (
            <AppText style={styles.headMeta}>
              {order.paymentRequired ? 'Cash at door' : 'Prepaid'}
            </AppText>
          ) : null}
        </View>
        <DPTimer seconds={seconds} />
      </View>

      <View style={styles.countdownTrack}>
        <View
          style={[styles.countdownFill, { width: `${Math.round(Math.min(1, seconds / windowSeconds) * 100)}%` }]}
        />
      </View>

      {error ? <AppText style={styles.error}>{error}</AppText> : null}

      {order ? (
        <>
          {previewPins.length > 0 ? (
            <View style={styles.mapWrap}>
              <DeliveryMap
                style={styles.map}
                stops={previewPins}
                routes={previewPath.length > 1 ? [previewPath] : []}
                interactive={false}
                placeholderTitle="Map unavailable"
                placeholderBody="The addresses below are still accurate."
              />
            </View>
          ) : null}

          <DPSectionCard style={styles.card}>
            <View style={styles.stopHead}>
              <AppText style={styles.section}>
                {legs.totalOnly ? 'To shop · pickup store' : 'To shop · pickup store'}
              </AppText>
              <DPStatusPill status="ASSIGNED" label="Collect" />
            </View>
            <AppText style={styles.name}>{pickup?.label || 'Store'}</AppText>
            <AppText style={styles.legMeta}>
              {legs.totalOnly
                ? `${formatKm(totalMeters)} · ${formatEta(totalSecs)}`
                : `${formatKm(legs.toShopMeters)} · ${formatEta(legs.toShopSeconds)}`}
            </AppText>
            <DPSeparator />
            <View style={styles.stopHead}>
              <AppText style={styles.section}>To customer · drop area</AppText>
              <DPStatusPill status="PENDING" label="Deliver" />
            </View>
            <AppText style={styles.name}>
              {drop?.label || drop?.customerName || 'Customer'}
            </AppText>
            {drop?.customerName && drop.label && drop.customerName !== drop.label ? (
              <AppText style={styles.meta}>{drop.customerName}</AppText>
            ) : null}
            {!legs.totalOnly ? (
              <AppText style={styles.legMeta}>
                {formatKm(legs.toCustomerMeters)} · {formatEta(legs.toCustomerSeconds)}
              </AppText>
            ) : null}
          </DPSectionCard>

          <DPSectionCard style={styles.card}>
            <DPKeyValueRow
              label="Locked payout"
              value={headlineRupees(order.payoutAmountPaisa)}
              valueTone="success"
            />
            <DPKeyValueRow
              label="Payment"
              value={
                order.paymentRequired
                  ? order.paymentReceived
                    ? 'Payment received'
                    : 'COD · collect cash or QR at the door'
                  : `${order.paymentMethod || 'Prepaid'} · prepaid`
              }
            />
            {legs.totalOnly ? (
              <DPKeyValueRow
                label="Route"
                value={`${formatKm(totalMeters)} · ${formatEta(totalSecs)}`}
              />
            ) : (
              <>
                <DPKeyValueRow
                  label="To shop"
                  value={`${formatKm(legs.toShopMeters)} · ${formatEta(legs.toShopSeconds)}`}
                />
                <DPKeyValueRow
                  label="To customer"
                  value={`${formatKm(legs.toCustomerMeters)} · ${formatEta(legs.toCustomerSeconds)}`}
                />
              </>
            )}
            <DPKeyValueRow
              label="Your route"
              value={
                activeCount === 0
                  ? 'First active order'
                  : `${activeCount} active order${activeCount === 1 ? '' : 's'}; this makes ${activeCount + 1}`
              }
            />
            {order.requireOtp ? (
              <AppText style={styles.otpNote}>Customer OTP required at handover.</AppText>
            ) : null}
          </DPSectionCard>

          {live ? (
            <>
              <DPButton
                label={expired ? 'Offer expired' : 'Accept offer'}
                onPress={() => void accept()}
                loading={busy === 'accept'}
                disabled={expired || busy !== null || loading}
              />
              <DPButton
                label="Reject"
                variant="danger"
                onPress={() => void rejectAndLeave(false)}
                loading={busy === 'reject'}
                disabled={expired || busy !== null || loading}
                style={styles.rejectWrap}
              />
            </>
          ) : (
            <DPButton
              label="Back to home"
              variant="outline"
              onPress={() => resetToTab(navigation, 'Feed')}
              style={styles.rejectWrap}
            />
          )}
        </>
      ) : loading ? (
        <DPSkeleton lines={5} />
      ) : (
        <DPEmptyState
          tone="neutral"
          title="Offer no longer available"
          description="It may have expired or moved to another rider."
        />
      )}

      {!loading && !order ? (
        <DPButton
          label="Back to home"
          variant="outline"
          onPress={() => resetToTab(navigation, 'Feed')}
          style={styles.rejectWrap}
        />
      ) : null}
    </DPPage>
  );
}

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    headRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: hs(10),
    },
    flex: { flex: 1 },
    kicker: { ...DP_TYPE.micro, color: C.inkMuted, letterSpacing: 0.6 },
    headline: { ...DP_TYPE.display, color: C.ink, fontVariant: ['tabular-nums'] },
    headMeta: { ...DP_TYPE.caption, color: C.inkMuted, marginTop: vs(2) },
    countdownTrack: {
      height: vs(4),
      borderRadius: DELIVERY.radius.pill,
      backgroundColor: C.hudSoft,
      overflow: 'hidden',
      marginTop: vs(10),
      marginBottom: vs(12),
    },
    countdownFill: { height: '100%', borderRadius: DELIVERY.radius.pill, backgroundColor: C.brand },
    mapWrap: {
      height: vs(160),
      borderRadius: DELIVERY.radius.lg,
      overflow: 'hidden',
      marginBottom: vs(12),
      backgroundColor: C.hudSoft,
    },
    map: { flex: 1 },
    card: { marginBottom: vs(12) },
    stopHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: hs(10) },
    section: { ...DP_TYPE.micro, color: C.inkMuted },
    name: { ...DP_TYPE.title, color: C.ink, fontWeight: '600', marginTop: vs(3) },
    meta: { ...DP_TYPE.caption, color: C.inkMuted, marginTop: vs(2) },
    legMeta: { ...DP_TYPE.body, color: C.ink, fontWeight: '600', marginTop: vs(3) },
    otpNote: { ...DP_TYPE.caption, fontWeight: '600', color: C.warning, marginTop: vs(8) },
    rejectWrap: { marginTop: vs(8) },
    error: { ...DP_TYPE.caption, color: C.danger, marginBottom: vs(10) },
  });