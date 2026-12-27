import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Modal, Pressable, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Clock, MapPin, Store } from 'lucide-react-native';
import AppText from '@/components/AppText';
import {
  GatewayHttpError,
  gateway,
  type DeliveryOrder,
} from '@/services/api/GatewayClient';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { deliveryNavigationRef } from '@/features/delivery-partner/navigationRef';
import { formatKm, formatEta, offerLegSplit } from '@/features/delivery-partner/routeGeometry';
import { useCockpitStore } from '@/state/deliveryCockpitStore';
import { isActiveOrder, isCod } from './stage';
import { resolveFaceGateMode } from './face/faceGate';
import { CountdownRing } from './components/CountdownRing';
import { SwipeAction } from './components/SwipeAction';
import { type CockpitPalette, CT_FLOAT_SHADOW, CT_RADIUS, CT_TYPE } from './theme/tokens';
import { useCockpitColors } from './theme/themeStore';
import { headlineRupees } from '@/features/delivery-partner/format';
import { hs, ms, vs } from '@/utils/responsive';

const OFFER_SECONDS = 30;
const PREVIEW_DELAY_MS = 8_000;

function isPreviewBuild(): boolean {
  return Boolean((globalThis as { __FAZIO_DELIVERY_PREVIEW__?: unknown }).__FAZIO_DELIVERY_PREVIEW__);
}

/**
 * Global incoming-offer surface. Polls dispatch while on duty with no active job, shows the 30 s
 * countdown from the server deadline (never a paused local timer) and guards the accept swipe in the
 * last second. Accept/reject mutate the store so the HUD and Feed follow immediately.
 */
export function IncomingOfferHost() {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const insets = useSafeAreaInsets();
  const online = useDeliveryPartnerStore((s) => s.online);
  const orders = useCockpitStore((s) => s.orders);
  const setOrders = useCockpitStore((s) => s.setOrders);
  const [hiddenId, setHiddenId] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const deadlineRef = useRef<number>(0);
  const totalRef = useRef<number>(OFFER_SECONDS);
  const currentIdRef = useRef<string | null>(null);

  const activeExists = orders.some(isActiveOrder);
  const offer = useMemo(
    () => orders.find((o) => o.status === 'ASSIGNED' && o.orderId !== hiddenId) ?? null,
    [orders, hiddenId],
  );

  // Global dispatch poll. Preview uses the same path so the UI is identical; the fixtures decide
  // what the simulated dispatcher returns.
  useEffect(() => {
    if (!online) return undefined;
    let mounted = true;
    const poll = () => {
      if (AppState.currentState !== 'active') return;
      void gateway
        .getActiveDeliveryOrders()
        .then((rows) => {
          if (mounted) setOrders(rows);
        })
        .catch(() => undefined);
    };
    poll();
    const timer = setInterval(poll, 8_000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, [online, setOrders]);

  // Tick the clock once a second only while a sheet is visible.
  useEffect(() => {
    if (!offer || activeExists) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [offer, activeExists]);

  // Stamp the absolute deadline when a new offer appears; backgrounding cannot pause this.
  useEffect(() => {
    if (!offer) {
      currentIdRef.current = null;
      setArmed(false);
      return undefined;
    }
    if (currentIdRef.current === offer.orderId) return undefined;
    currentIdRef.current = offer.orderId;
    const parsed = offer.expiresAt ? Date.parse(offer.expiresAt) : NaN;
    const deadline = Number.isFinite(parsed) ? parsed : Date.now() + OFFER_SECONDS * 1000;
    deadlineRef.current = deadline;
    totalRef.current = Math.max(1, Math.ceil((deadline - Date.now()) / 1000));
    setNow(Date.now());
    // Preview only: hold the sheet for the dispatched delay so the "8s simulated dispatch" is real.
    if (isPreviewBuild()) {
      setArmed(false);
      const timer = setTimeout(() => setArmed(true), PREVIEW_DELAY_MS);
      return () => clearTimeout(timer);
    }
    setArmed(true);
    return undefined;
  }, [offer]);

  const remaining = offer ? Math.max(0, Math.ceil((deadlineRef.current - now) / 1000)) : 0;

  // Auto-dismiss at zero without touching the server (the dispatcher already reassigns it).
  useEffect(() => {
    if (!offer || !armed) return;
    if (remaining <= 0) {
      setHiddenId(offer.orderId);
      setToast('Offer expired');
    }
  }, [armed, offer, remaining]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 3_000);
    return () => clearTimeout(timer);
  }, [toast]);

  const dismiss = useCallback((id: string) => {
    setHiddenId(id);
    setOrders(useCockpitStore.getState().orders.filter((o) => o.orderId !== id));
  }, [setOrders]);

  const accept = useCallback(async () => {
    if (!offer) return;
    setBusy(true);
    try {
      // 0241: the server owns the between-order face gate. When it answers 403
      // FACE_CHECK_REQUIRED the rider verifies FIRST and the accept is retried after the gate
      // clears — the offer is never left accepted-but-unverified behind a face screen.
      const openGateThenRetry = async () => {
        if (!deliveryNavigationRef.isReady()) return;
        const resolved = await resolveFaceGateMode();
        const mode = resolved.kind === 'gate' ? resolved.mode : 'VERIFY';
        deliveryNavigationRef.reset({
          index: 0,
          routes: [
            {
              name: 'FaceGate',
              params: { mode, origin: 'ORDER_ACCEPT', orderId: offer.orderId },
            },
          ],
        });
      };
      try {
        await gateway.acceptDeliveryOrder(offer.orderId);
      } catch (acceptErr) {
        const gated =
          acceptErr instanceof GatewayHttpError &&
          acceptErr.status === 403 &&
          (acceptErr.code === 'FACE_CHECK_REQUIRED' || /FACE_CHECK_REQUIRED/.test(acceptErr.message));
        if (gated) {
          setHiddenId(offer.orderId);
          await openGateThenRetry();
          return;
        }
        throw acceptErr;
      }
      const rows = await gateway.getActiveDeliveryOrders().catch(() => [] as DeliveryOrder[]);
      if (rows.length > 0) setOrders(rows);
      setHiddenId(offer.orderId);
      if (deliveryNavigationRef.isReady()) {
        // The server owns the gate: a rider with no armed check goes straight to the trip, a gated
        // one verifies first, and a rider with no enrolled embedding registers instead of an
        // unverifiable check.
        const resolved = await resolveFaceGateMode();
        if (resolved.kind === 'clear') {
          deliveryNavigationRef.reset({
            index: 1,
            routes: [
              { name: 'Main', params: { screen: 'Feed' } },
              { name: 'OrderDetails', params: { orderId: offer.orderId } },
            ],
          });
          return;
        }
        const mode = resolved.kind === 'gate' ? resolved.mode : 'VERIFY';
        deliveryNavigationRef.reset({
          index: 0,
          routes: [
            {
              name: 'FaceGate',
              params: { mode, origin: 'ORDER_ACCEPT', orderId: offer.orderId },
            },
          ],
        });
      }
    } catch (err) {
      const conflict =
        err instanceof GatewayHttpError && (err.status === 409 || err.status === 410);
      setToast(
        conflict
          ? 'Offer expired or assigned to another rider'
          : err instanceof Error
            ? err.message
            : 'Could not accept this offer.',
      );
      dismiss(offer.orderId);
    } finally {
      setBusy(false);
    }
  }, [dismiss, offer, setOrders]);

  const decline = useCallback(async () => {
    if (!offer) return;
    setBusy(true);
    try {
      await gateway.rejectDeliveryOrder(offer.orderId).catch(() => undefined);
      dismiss(offer.orderId);
    } finally {
      setBusy(false);
    }
  }, [dismiss, offer]);

  const visible = Boolean(offer && armed && !activeExists && online);
  if (!visible && !toast) return null;

  const store = offer?.stops.find((s) => s.stopType === 'PICKUP');
  const drop = offer?.stops.find((s) => s.stopType === 'DROP');
  const distanceKm = offer ? Math.max(0.1, offer.totalDistanceMeters / 1000) : 1;
  const perKm = offer ? Math.round(offer.payoutAmountPaisa / 100 / distanceKm) : 0;
  const locked = remaining <= 1 || busy;
  // Same leg split as AcceptRejectScreen (shared helper): "To shop" / "To customer" with the
  // >2-stop guard falling back to the single total, and no street address / phone pre-accept.
  const legs = offerLegSplit(offer?.stops, offer?.totalDistanceMeters ?? 0, offer?.estimatedDurationSeconds ?? 0);

  return (
    <>
      <Modal visible={visible} transparent animationType="slide" onRequestClose={() => offer && decline()} statusBarTranslucent>
        <GestureHandlerRootView style={styles.modalRoot}>
        <View style={styles.scrim}>
          <View style={[styles.sheet, { paddingBottom: insets.bottom + vs(16) }]}>
            <View style={styles.grabber} />
            <View style={styles.head}>
              <View style={styles.headText}>
                <AppText style={styles.kicker}>NEW DELIVERY</AppText>
                <AppText style={styles.title}>A trip for you</AppText>
              </View>
              <CountdownRing remaining={remaining} total={totalRef.current} size={ms(52)} />
            </View>

            {offer ? (
              <>
                <View style={styles.payout}>
                  <AppText style={styles.payoutValue}>{headlineRupees(offer.payoutAmountPaisa)}</AppText>
                  <View style={styles.payoutMeta}>
                    <AppText style={styles.perKm}>₹{perKm}/km</AppText>
                    <View style={styles.chipRow}>
                      <View style={[styles.chip, isCod(offer) ? styles.chipCod : styles.chipPrepaid]}>
                        <AppText style={[styles.chipText, isCod(offer) ? styles.chipCodText : styles.chipPrepaidText]}>
                          {isCod(offer) ? 'COD' : 'PREPAID'}
                        </AppText>
                      </View>
                      {(offer.tipPaisa ?? 0) > 0 ? (
                        <View style={[styles.chip, styles.chipTip]}>
                          <AppText style={[styles.chipText, styles.chipTipText]}>
                            + {headlineRupees(offer.tipPaisa ?? 0)} Customer Tip
                          </AppText>
                        </View>
                      ) : null}
                    </View>
                  </View>
                </View>

                <View style={styles.tripBar}>
                  <View style={styles.tripItem}>
                    <Clock size={ms(14)} color={C.brand} strokeWidth={2} />
                    <AppText style={styles.tripText}>
                      {legs.totalOnly
                        ? formatEta(offer.estimatedDurationSeconds)
                        : formatEta(legs.toShopSeconds)}
                    </AppText>
                  </View>
                  <View style={styles.tripItem}>
                    <MapPin size={ms(14)} color={C.brand} strokeWidth={2} />
                    <AppText style={styles.tripText}>
                      {legs.totalOnly
                        ? formatKm(offer.totalDistanceMeters)
                        : formatKm(legs.toShopMeters)}
                    </AppText>
                  </View>
                </View>

                {!legs.totalOnly ? (
                  <View style={styles.legRows}>
                    <View style={styles.legRow}>
                      <AppText style={styles.legLabel}>To shop</AppText>
                      <AppText style={styles.legValue}>
                        {formatKm(legs.toShopMeters)} · {formatEta(legs.toShopSeconds)}
                      </AppText>
                    </View>
                    <View style={styles.legRow}>
                      <AppText style={styles.legLabel}>To customer</AppText>
                      <AppText style={styles.legValue}>
                        {formatKm(legs.toCustomerMeters)} · {formatEta(legs.toCustomerSeconds)}
                      </AppText>
                    </View>
                  </View>
                ) : null}

                <View style={styles.stops}>
                  <View style={styles.stopRow}>
                    <View style={styles.stopIcon}><Store size={ms(15)} color={C.warning} strokeWidth={2} /></View>
                    <View style={styles.stopBody}>
                      <AppText style={styles.stopLabel}>PICKUP FROM</AppText>
                      <AppText style={styles.stopName} numberOfLines={1}>{store?.label || 'Store'}</AppText>
                    </View>
                  </View>
                  <View style={styles.divider} />
                  <View style={styles.stopRow}>
                    <View style={[styles.stopIcon, styles.dropIcon]}><MapPin size={ms(15)} color={C.brand} strokeWidth={2} /></View>
                    <View style={styles.stopBody}>
                      <AppText style={styles.stopLabel}>DELIVER TO</AppText>
                      <AppText style={styles.stopName} numberOfLines={1}>{drop?.label || drop?.customerName || 'Customer'}</AppText>
                      {drop?.customerName && drop.label && drop.customerName !== drop.label ? (
                        <AppText style={styles.stopName} numberOfLines={1}>{drop.customerName}</AppText>
                      ) : null}
                    </View>
                  </View>
                </View>

                <View style={styles.actions}>
                  <SwipeAction
                    label="Swipe to accept"
                    onConfirm={() => void accept()}
                    disabled={locked}
                    disabledReason={remaining <= 1 ? 'Offer expiring…' : 'Accepting…'}
                    tone="success"
                  />
                  <Pressable
                    onPress={() => void decline()}
                    disabled={busy}
                    style={styles.decline}
                    accessibilityRole="button"
                  >
                    <AppText style={styles.declineText}>Decline</AppText>
                  </Pressable>
                </View>
              </>
            ) : null}
          </View>
        </View>
        </GestureHandlerRootView>
      </Modal>

      {toast ? (
        <View pointerEvents="none" style={[styles.toast, { top: insets.top + vs(12) }]}>
          <AppText style={styles.toastText}>{toast}</AppText>
        </View>
      ) : null}
    </>
  );
}

const makeStyles = (C: CockpitPalette) => StyleSheet.create({
  modalRoot: { flex: 1 },
  scrim: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: C.card,
    borderTopLeftRadius: CT_RADIUS.xl,
    borderTopRightRadius: CT_RADIUS.xl,
    paddingHorizontal: hs(20),
    paddingTop: vs(10),
    ...CT_FLOAT_SHADOW,
  },
  grabber: { alignSelf: 'center', width: ms(40), height: ms(4), borderRadius: ms(2), backgroundColor: C.border, marginBottom: vs(12) },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headText: { flex: 1 },
  kicker: { ...CT_TYPE.micro, color: C.brand },
  title: { ...CT_TYPE.title, color: C.ink, marginTop: vs(3) },
  payout: { marginTop: vs(14) },
  payoutValue: { ...CT_TYPE.display, color: C.ink },
  payoutMeta: { flexDirection: 'row', alignItems: 'center', gap: hs(8), marginTop: vs(4) },
  perKm: { ...CT_TYPE.micro, color: C.inkMuted },
  chipRow: { flexDirection: 'row', gap: hs(6) },
  chip: { paddingHorizontal: hs(8), paddingVertical: vs(3), borderRadius: CT_RADIUS.sm },
  chipPrepaid: { backgroundColor: C.successSoft },
  chipCod: { backgroundColor: C.warningSoft },
  chipText: { ...CT_TYPE.micro },
  chipPrepaidText: { color: C.successStrong },
  chipCodText: { color: C.warningInk },
  // Customer tips are the rider's money in full — emerald, like every other tip surface.
  chipTip: { backgroundColor: 'rgba(22,163,74,0.12)' },
  chipTipText: { color: C.success },
  tripBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(20),
    marginTop: vs(14),
    paddingVertical: vs(10),
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: C.border,
  },
  tripItem: { flexDirection: 'row', alignItems: 'center', gap: hs(5) },
  tripText: { ...CT_TYPE.strong, color: C.ink },
  legRows: { marginTop: vs(8), gap: vs(4) },
  legRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: hs(10) },
  legLabel: { ...CT_TYPE.micro, color: C.inkSubtle },
  legValue: { ...CT_TYPE.strong, color: C.ink, fontVariant: ['tabular-nums'] },
  stops: { marginTop: vs(12) },
  stopRow: { flexDirection: 'row', gap: hs(10) },
  stopIcon: {
    width: ms(34),
    height: ms(34),
    borderRadius: ms(17),
    backgroundColor: C.warningSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dropIcon: { backgroundColor: C.brandSoft },
  stopBody: { flex: 1, minWidth: 0 },
  stopLabel: { ...CT_TYPE.micro, color: C.inkSubtle },
  stopName: { ...CT_TYPE.strong, color: C.ink, marginTop: vs(1) },
  stopAddress: { ...CT_TYPE.caption, color: C.inkMuted, marginTop: vs(1) },
  divider: { height: 1, backgroundColor: C.border, marginVertical: vs(10), marginLeft: hs(44) },
  actions: { marginTop: vs(18), gap: vs(6) },
  decline: { alignItems: 'center', paddingVertical: vs(12) },
  declineText: { ...CT_TYPE.strong, color: C.inkMuted },
  toast: {
    position: 'absolute',
    left: hs(20),
    right: hs(20),
    backgroundColor: C.ink,
    borderRadius: CT_RADIUS.md,
    paddingHorizontal: hs(16),
    paddingVertical: vs(12),
  },
  toastText: { ...CT_TYPE.label, color: C.onInk, textAlign: 'center' },
});
