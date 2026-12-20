import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  MapPin,
  Navigation,
  PackageCheck,
  Phone,
  ShieldAlert,
  Store,
  User,
} from 'lucide-react-native';
import AppText from '@/components/AppText';
import { gateway, type DeliveryOrder, type DeliveryStop } from '@/services/api/GatewayClient';
import type { DeliveryPartnerStackParamList } from '@/features/delivery-partner/navigation';
import { formatRupees } from '@/features/delivery-partner/format';
import { useCockpitStore } from '@/state/deliveryCockpitStore';
import { TripMap, navigateTo } from '../components/TripMap';
import { ProgressStepper } from '../components/ProgressStepper';
import { SwipeAction } from '../components/SwipeAction';
import { VerificationModal, type CollectedMode } from '../components/VerificationModal';
import {
  codDuePaisa,
  dropOf,
  isCod,
  isDoneStop,
  needsHandoverOtp,
  orderStage,
  pickupOf,
  type DeliveryStage,
} from '../stage';
import {
  COCKPIT as BASE_COCKPIT,
  CT_RADIUS as BASE_RADIUS,
  CT_SHADOW as BASE_SHADOW,
  CT_TYPE as BASE_TYPE,
  NUMERAL,
} from '../theme/tokens';
import { ms, vs } from '@/utils/responsive';

/* Cockpit-local aliases: the trip sheet names surfaces and type roles the shared token file keeps
 * under its own keys, so the screen never hardcodes a colour or a font size. */
const COCKPIT = { ...BASE_COCKPIT, surface: BASE_COCKPIT.card, muted: BASE_COCKPIT.inkMuted };
const CT_RADIUS = { ...BASE_RADIUS, sheet: BASE_RADIUS.xl };
const CT_SHADOW = { level1: BASE_SHADOW.card, level2: BASE_SHADOW.raised };
const CT_TYPE = {
  ...BASE_TYPE,
  kicker: BASE_TYPE.micro,
  button: BASE_TYPE.strong,
  numeral: BASE_TYPE.timer,
};

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'OrderDetails'>;

/** The map owns the top 42% of the cockpit; the sheet scrolls beneath it. */
const MAP_RATIO = 0.42;

const STAGE_TITLE: Record<DeliveryStage, string> = {
  assigned: 'Head to store',
  at_store: 'At store',
  picked_up: 'Head to customer',
  at_dropoff: 'At customer',
  delivered: 'Delivered',
  rto_initiated: 'Return to store',
  returned_to_store: 'Returned',
};

const RTO_REASONS = [
  'Customer not reachable',
  'Customer refused the order',
  'Wrong address',
  'Customer asked to return',
];

/**
 * Single-order trip cockpit. Map first, one primary action at a time: arrive → sealed pickup →
 * arrive at customer → verify handover → delivered. Riders only ever see the store and the customer
 * — never what is inside the parcel. Every action is a live gateway call that returns the updated
 * order, so the server stays the source of truth and checkout.orders moves in the same transaction.
 */
export function OrderDetailsScreen({ navigation, route }: Props) {
  const { orderId } = route.params;
  const insets = useSafeAreaInsets();
  const orders = useCockpitStore((s) => s.orders);
  const setOrders = useCockpitStore((s) => s.setOrders);

  const order = useMemo(() => orders.find((o) => o.orderId === orderId), [orders, orderId]);
  const [loading, setLoading] = useState(!order);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sealed, setSealed] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [rtoOpen, setRtoOpen] = useState(false);
  const [rtoReason, setRtoReason] = useState(RTO_REASONS[0]);

  const reload = useCallback(async () => {
    try {
      const rows = await gateway.getActiveDeliveryOrders();
      setOrders(rows);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load this trip.');
    } finally {
      setLoading(false);
    }
  }, [setOrders]);

  useEffect(() => {
    if (!order) void reload();
  }, [order, reload]);

  const stage = order ? orderStage(order) : 'assigned';
  const pickup = order ? pickupOf(order) : undefined;
  const drop = order ? dropOf(order) : undefined;
  const target = stage === 'assigned' || stage === 'at_store' || stage === 'rto_initiated' ? pickup : drop;
  const codDue = order ? codDuePaisa(order) : 0;

  /** Apply an order the gateway just returned and leave the cockpit once the trip is over. */
  const accept = useCallback(
    (updated: DeliveryOrder) => {
      const next = useCockpitStore
        .getState()
        .orders.filter((o) => o.orderId !== updated.orderId)
        .concat(updated);
      setOrders(next);
      const nextStage = orderStage(updated);
      if (!['assigned', 'at_store', 'picked_up', 'at_dropoff', 'rto_initiated'].includes(nextStage)) {
        navigation.goBack();
      }
      return nextStage;
    },
    [navigation, setOrders],
  );

  const run = useCallback(
    async (fn: () => Promise<DeliveryOrder>) => {
      setBusy(true);
      setVerifyError(null);
      try {
        const updated = await fn();
        setSealed(false);
        setVerifyOpen(false);
        setRtoOpen(false);
        accept(updated);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Please try again.';
        setVerifyError(message);
        Alert.alert('Action failed', message, [{ text: 'OK' }]);
      } finally {
        setBusy(false);
      }
    },
    [accept],
  );

  const call = useCallback((stop: DeliveryStop | undefined) => {
    if (!stop?.phone) {
      Alert.alert('No number', 'No contact number for this stop.');
      return;
    }
    void Linking.openURL(`tel:${stop.phone}`).catch(() => undefined);
  }, []);

  /** Handover: COD cash-vs-GPay confirmation, then the 4-digit code, then the DELIVERED stop. */
  const submitHandover = useCallback(
    (otp: string, collected: CollectedMode | null) => {
      if (!order || !drop) return;
      void run(async () => {
        if (isCod(order) && collected) {
          await gateway.markDeliveryPaymentReceived(order.orderId, drop.stopId, collected);
        }
        if (needsHandoverOtp(order)) {
          await gateway.verifyDeliveryOtp(drop.stopId, otp);
        }
        return gateway.updateDeliveryStop(drop.stopId, 'DELIVERED');
      });
    },
    [drop, order, run],
  );

  if (loading && !order) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color={COCKPIT.brand} />
        <AppText style={styles.loadingText}>Loading trip…</AppText>
      </View>
    );
  }

  if (!order) {
    return (
      <View style={[styles.centered, { paddingTop: insets.top }]}>
        <AppText style={styles.emptyTitle}>Trip not available</AppText>
        <AppText style={styles.emptyBody}>{error ?? 'This trip is no longer assigned to you.'}</AppText>
        <Pressable style={styles.emptyButton} onPress={() => navigation.goBack()}>
          <AppText style={styles.emptyButtonText}>Back to feed</AppText>
        </Pressable>
      </View>
    );
  }

  const arriveStatus = stage === 'picked_up' ? 'AT_CUSTOMER' : 'AT_PICKUP';
  const arriveStop = stage === 'picked_up' ? drop : pickup;
  const cod = isCod(order);
  const otpRequired = needsHandoverOtp(order);
  const tip = order.tipPaisa ?? 0;
  const distanceKm = order.totalDistanceMeters > 0 ? order.totalDistanceMeters / 1000 : 0;
  const etaMin = order.estimatedDurationSeconds > 0 ? Math.round(order.estimatedDurationSeconds / 60) : 0;

  return (
    <View style={styles.root}>
      <View style={styles.mapWrap}>
        <TripMap
          pickup={pickup}
          drop={drop}
          target={target}
          polyline={order.polyline}
          rider={null}
          style={styles.map}
        />
        <View style={[styles.mapTools, { top: insets.top + vs(10) }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back to feed"
            style={styles.toolButton}
            onPress={() => navigation.goBack()}
          >
            <ArrowLeft size={ms(20)} color={COCKPIT.ink} />
          </Pressable>
          <View style={styles.toolSpacer} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Call ${stage === 'assigned' || stage === 'at_store' ? 'store' : 'customer'}`}
            style={styles.toolButton}
            onPress={() => call(target)}
          >
            <Phone size={ms(19)} color={COCKPIT.ink} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Navigate to stop"
            style={[styles.toolButton, styles.toolPrimary]}
            onPress={() => (target ? navigateTo(target.latitude, target.longitude, target.address) : undefined)}
          >
            <Navigation size={ms(19)} color={COCKPIT.onBrand} />
          </Pressable>
        </View>
      </View>

      <ScrollView
        style={styles.sheet}
        contentContainerStyle={[styles.sheetContent, { paddingBottom: insets.bottom + vs(24) }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.headRow}>
          <View style={styles.headText}>
            <AppText style={styles.kicker}>#{order.orderId.slice(-6).toUpperCase()}</AppText>
            <AppText style={styles.title}>{STAGE_TITLE[stage]}</AppText>
          </View>
          <View style={styles.payoutChip}>
            <AppText style={styles.payoutValue}>{formatRupees(order.payoutAmountPaisa + tip)}</AppText>
            <AppText style={styles.payoutLabel}>{tip > 0 ? 'fee + tip' : 'payout'}</AppText>
          </View>
        </View>

        <View style={styles.chipRow}>
          <View style={[styles.chip, cod ? styles.chipWarn : styles.chipOk]}>
            <AppText style={[styles.chipText, cod ? styles.chipTextWarn : styles.chipTextOk]}>
              {cod ? 'COD' : 'PREPAID'}
            </AppText>
          </View>
          {order.serviceLevel ? (
            <View style={styles.chip}>
              <AppText style={styles.chipText}>
                {order.serviceLevel === 'EXPRESS' ? 'Express' : 'Standard'}
              </AppText>
            </View>
          ) : null}
          {tip > 0 ? (
            <View style={[styles.chip, styles.chipOk]}>
              <AppText style={[styles.chipText, styles.chipTextOk]}>Tip {formatRupees(tip)}</AppText>
            </View>
          ) : null}
          {distanceKm > 0 ? (
            <View style={styles.chip}>
              <AppText style={styles.chipText}>
                {distanceKm.toFixed(1)} km{etaMin > 0 ? ` · ${etaMin} min` : ''}
              </AppText>
            </View>
          ) : null}
        </View>

        <ProgressStepper stage={stage} />

        <View style={[styles.banner, cod ? styles.bannerWarn : styles.bannerOk]}>
          <AppText style={[styles.bannerText, cod ? styles.bannerTextWarn : styles.bannerTextOk]}>
            {cod
              ? codDue > 0
                ? `Collect ${formatRupees(codDue)} in cash (COD)`
                : 'Collect cash on delivery'
              : 'Paid online · No cash to collect'}
          </AppText>
        </View>

        <StopCard
          kicker="PICKUP FROM"
          stop={pickup}
          done={Boolean(pickup && isDoneStop(pickup))}
          icon="store"
          onCall={() => call(pickup)}
          onNavigate={() => (pickup ? navigateTo(pickup.latitude, pickup.longitude, pickup.address) : undefined)}
        />
        <StopCard
          kicker="DELIVER TO"
          stop={drop}
          done={Boolean(drop && drop.status === 'DELIVERED')}
          icon="drop"
          onCall={() => call(drop)}
          onNavigate={() => (drop ? navigateTo(drop.latitude, drop.longitude, drop.address) : undefined)}
        />

        {stage === 'at_store' ? (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: sealed }}
            style={[styles.sealCard, sealed && styles.sealCardOn]}
            onPress={() => setSealed((value) => !value)}
          >
            <View style={[styles.sealBox, sealed && styles.sealBoxOn]}>
              {sealed ? <Check size={ms(14)} color={COCKPIT.onBrand} strokeWidth={3} /> : null}
            </View>
            <View style={styles.sealBody}>
              <AppText style={styles.sealTitle}>Sealed package collected</AppText>
              <AppText style={styles.sealHint}>Confirm at the counter</AppText>
            </View>
            <PackageCheck size={ms(18)} color={sealed ? COCKPIT.success : COCKPIT.inkSubtle} />
          </Pressable>
        ) : null}

        <View style={styles.footer}>
          {stage === 'assigned' ? (
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              style={[styles.primary, busy && styles.disabled]}
              onPress={() => pickup && void run(() => gateway.updateDeliveryStop(pickup.stopId, 'AT_PICKUP'))}
            >
              <AppText style={styles.primaryText}>I&apos;ve arrived at store</AppText>
            </Pressable>
          ) : null}

          {stage === 'at_store' ? (
            <SwipeAction
              label="Swipe to confirm pickup"
              tone="success"
              disabled={!sealed || busy}
              disabledReason="Confirm package first"
              onConfirm={() => pickup && void run(() => gateway.updateDeliveryStop(pickup.stopId, 'PICKED_UP'))}
            />
          ) : null}

          {stage === 'picked_up' ? (
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              style={[styles.primary, busy && styles.disabled]}
              onPress={() => drop && void run(() => gateway.updateDeliveryStop(drop.stopId, 'AT_CUSTOMER'))}
            >
              <AppText style={styles.primaryText}>I&apos;ve arrived at customer</AppText>
            </Pressable>
          ) : null}

          {stage === 'at_dropoff' ? (
            <>
              <SwipeAction
                label="Swipe to deliver"
                tone="success"
                disabled={busy}
                onConfirm={() => {
                  if (!cod && !otpRequired) {
                    if (drop) void run(() => gateway.updateDeliveryStop(drop.stopId, 'DELIVERED'));
                    return;
                  }
                  setVerifyError(null);
                  setVerifyOpen(true);
                }}
              />
              <Pressable
                accessibilityRole="button"
                style={styles.ghost}
                onPress={() => {
                  setRtoReason(RTO_REASONS[0]);
                  setRtoOpen(true);
                }}
              >
                <ShieldAlert size={ms(16)} color={COCKPIT.danger} />
                <AppText style={styles.ghostText}>Customer unreachable?</AppText>
              </Pressable>
            </>
          ) : null}

          {stage === 'rto_initiated' ? (
            <SwipeAction
              label="Swipe to hand back at store"
              tone="danger"
              disabled={busy}
              onConfirm={() => void run(() => gateway.completeDeliveryRTO(order.orderId))}
            />
          ) : null}

          {stage === 'delivered' || stage === 'returned_to_store' ? (
            <Pressable
              accessibilityRole="button"
              style={styles.primary}
              onPress={() => navigation.goBack()}
            >
              <AppText style={styles.primaryText}>Back to feed</AppText>
            </Pressable>
          ) : null}

          {stage === 'assigned' ? (
            <Pressable
              accessibilityRole="link"
              style={styles.ghost}
              onPress={() => (target ? navigateTo(target.latitude, target.longitude, target.address) : undefined)}
            >
              <Navigation size={ms(15)} color={COCKPIT.brand} />
              <AppText style={styles.ghostLink}>Navigate to store</AppText>
            </Pressable>
          ) : null}

          {error ? <AppText style={styles.errorText}>{error}</AppText> : null}
        </View>
      </ScrollView>

      {order ? (
        <VerificationModal
          visible={verifyOpen}
          order={order}
          busy={busy}
          error={verifyError}
          onClose={() => setVerifyOpen(false)}
          onSubmit={submitHandover}
        />
      ) : null}

      <Modal visible={rtoOpen} transparent animationType="fade" onRequestClose={() => setRtoOpen(false)}>
        <View style={styles.rtoBackdrop}>
          <View style={styles.rtoSheet}>
            <AppText style={styles.rtoTitle}>Return to store</AppText>
            <AppText style={styles.rtoBody}>Order cancelled · parcel returns to store</AppText>
            {RTO_REASONS.map((reason) => (
              <Pressable
                key={reason}
                accessibilityRole="radio"
                accessibilityState={{ selected: rtoReason === reason }}
                style={[styles.rtoOption, rtoReason === reason && styles.rtoOptionOn]}
                onPress={() => setRtoReason(reason)}
              >
                <View style={[styles.rtoDot, rtoReason === reason && styles.rtoDotOn]} />
                <AppText style={styles.rtoOptionText}>{reason}</AppText>
              </Pressable>
            ))}
            <Pressable style={styles.rtoCall} onPress={() => call(drop)}>
              <Phone size={ms(16)} color={COCKPIT.ink} />
              <AppText style={styles.rtoCallText}>
                {drop?.phone ? `Call ${drop.customerName || 'customer'}` : 'No number on file'}
              </AppText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              style={[styles.rtoConfirm, busy && styles.disabled]}
              onPress={() =>
                void run(() => gateway.initiateDeliveryRTO(order.orderId, rtoReason))
              }
            >
              <AppText style={styles.rtoConfirmText}>Initiate return</AppText>
            </Pressable>
            <Pressable style={styles.rtoCancel} onPress={() => setRtoOpen(false)}>
              <AppText style={styles.rtoCancelText}>Keep trying</AppText>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

function StopCard({
  kicker,
  stop,
  done,
  icon,
  onCall,
  onNavigate,
}: {
  kicker: string;
  stop: DeliveryStop | undefined;
  done: boolean;
  icon: 'store' | 'drop';
  onCall: () => void;
  onNavigate: () => void;
}) {
  if (!stop) return null;
  const Icon = icon === 'store' ? Store : User;
  const title = icon === 'store' ? stop.label || 'Store' : stop.customerName || 'Customer';
  return (
    <View style={[styles.stop, done && styles.stopDone]}>
      <View style={styles.stopHead}>
        <View style={styles.stopIcon}>
          <Icon size={ms(16)} color={done ? COCKPIT.success : COCKPIT.brand} />
        </View>
        <View style={styles.stopBody}>
          <AppText style={styles.stopKicker}>{kicker}</AppText>
          <AppText style={styles.stopTitle} numberOfLines={1}>
            {title}
          </AppText>
          {stop.address ? (
            <AppText style={styles.stopAddress} numberOfLines={2}>
              {stop.address}
            </AppText>
          ) : null}
        </View>
        {done ? <Check size={ms(18)} color={COCKPIT.success} /> : <ChevronRight size={ms(16)} color={COCKPIT.inkSubtle} />}
      </View>
      {done ? null : (
        <View style={styles.stopActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={icon === 'store' ? 'Call store' : 'Call customer'}
            style={styles.stopAction}
            onPress={onCall}
          >
            <Phone size={ms(15)} color={COCKPIT.ink} />
            <AppText style={styles.stopActionText}>{icon === 'store' ? 'Call store' : 'Call customer'}</AppText>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Navigate"
            style={styles.stopAction}
            onPress={onNavigate}
          >
            <MapPin size={ms(15)} color={COCKPIT.ink} />
            <AppText style={styles.stopActionText}>Navigate</AppText>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COCKPIT.canvas },
  mapWrap: { height: `${MAP_RATIO * 100}%` },
  map: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  mapTools: {
    position: 'absolute',
    left: ms(16),
    right: ms(16),
    flexDirection: 'row',
    alignItems: 'center',
    gap: ms(8),
  },
  toolSpacer: { flex: 1 },
  toolButton: {
    width: ms(44),
    height: ms(44),
    borderRadius: CT_RADIUS.pill,
    backgroundColor: COCKPIT.surface,
    alignItems: 'center',
    justifyContent: 'center',
    ...CT_SHADOW.level2,
  },
  toolPrimary: { backgroundColor: COCKPIT.brand },
  sheet: {
    flex: 1,
    marginTop: -vs(22),
    backgroundColor: COCKPIT.canvas,
    borderTopLeftRadius: CT_RADIUS.sheet,
    borderTopRightRadius: CT_RADIUS.sheet,
  },
  sheetContent: { padding: ms(16), gap: vs(12) },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: ms(12) },
  headText: { flex: 1, gap: vs(2) },
  kicker: { ...CT_TYPE.kicker, color: COCKPIT.muted },
  title: { ...CT_TYPE.title, color: COCKPIT.ink },
  payoutChip: {
    alignItems: 'flex-end',
    paddingHorizontal: ms(12),
    paddingVertical: vs(6),
    borderRadius: CT_RADIUS.md,
    backgroundColor: COCKPIT.brandSoft,
  },
  payoutValue: { ...CT_TYPE.numeral, ...NUMERAL, color: COCKPIT.brand },
  payoutLabel: { ...CT_TYPE.kicker, color: COCKPIT.brand },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: ms(6) },
  chip: {
    paddingHorizontal: ms(9),
    paddingVertical: vs(4),
    borderRadius: CT_RADIUS.pill,
    backgroundColor: COCKPIT.surface,
    borderWidth: 1,
    borderColor: COCKPIT.border,
  },
  chipOk: { backgroundColor: COCKPIT.successSoft, borderColor: COCKPIT.successSoft },
  chipWarn: { backgroundColor: COCKPIT.warningSoft, borderColor: COCKPIT.warningSoft },
  chipText: { ...CT_TYPE.micro, color: COCKPIT.muted },
  chipTextOk: { color: COCKPIT.successStrong },
  chipTextWarn: { color: COCKPIT.warning },
  banner: {
    paddingHorizontal: ms(12),
    paddingVertical: vs(10),
    borderRadius: CT_RADIUS.md,
    borderWidth: 1,
  },
  bannerWarn: { backgroundColor: COCKPIT.warningSoft, borderColor: COCKPIT.warning },
  bannerOk: { backgroundColor: COCKPIT.successSoft, borderColor: COCKPIT.successSoft },
  bannerText: { ...CT_TYPE.strong, ...NUMERAL },
  bannerTextWarn: { color: COCKPIT.warning },
  bannerTextOk: { color: COCKPIT.successStrong },
  stop: {
    padding: ms(12),
    gap: vs(10),
    borderRadius: CT_RADIUS.md,
    backgroundColor: COCKPIT.surface,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    ...CT_SHADOW.level1,
  },
  stopDone: { opacity: 0.7 },
  stopHead: { flexDirection: 'row', alignItems: 'center', gap: ms(10) },
  stopIcon: {
    width: ms(34),
    height: ms(34),
    borderRadius: CT_RADIUS.sm,
    backgroundColor: COCKPIT.brandSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopBody: { flex: 1, gap: vs(1) },
  stopKicker: { ...CT_TYPE.kicker, color: COCKPIT.muted },
  stopTitle: { ...CT_TYPE.strong, color: COCKPIT.ink },
  stopAddress: { ...CT_TYPE.caption, color: COCKPIT.muted },
  stopActions: { flexDirection: 'row', gap: ms(8) },
  stopAction: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: ms(6),
    height: vs(38),
    borderRadius: CT_RADIUS.sm,
    backgroundColor: COCKPIT.canvas,
    borderWidth: 1,
    borderColor: COCKPIT.border,
  },
  stopActionText: { ...CT_TYPE.label, color: COCKPIT.ink },
  sealCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: ms(10),
    padding: ms(12),
    borderRadius: CT_RADIUS.md,
    backgroundColor: COCKPIT.surface,
    borderWidth: 1,
    borderColor: COCKPIT.border,
  },
  sealCardOn: { borderColor: COCKPIT.success, backgroundColor: COCKPIT.successSoft },
  sealBox: {
    width: ms(22),
    height: ms(22),
    borderRadius: ms(6),
    borderWidth: 1.5,
    borderColor: COCKPIT.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sealBoxOn: { backgroundColor: COCKPIT.success, borderColor: COCKPIT.success },
  sealBody: { flex: 1, gap: vs(1) },
  sealTitle: { ...CT_TYPE.strong, color: COCKPIT.ink },
  sealHint: { ...CT_TYPE.caption, color: COCKPIT.muted },
  footer: { gap: vs(10) },
  primary: {
    height: vs(50),
    borderRadius: CT_RADIUS.sm,
    backgroundColor: COCKPIT.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryText: { ...CT_TYPE.button, color: COCKPIT.onBrand },
  ghost: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: ms(6),
    height: vs(42),
    borderRadius: CT_RADIUS.sm,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.surface,
  },
  ghostText: { ...CT_TYPE.label, color: COCKPIT.danger },
  ghostLink: { ...CT_TYPE.label, color: COCKPIT.brand },
  disabled: { opacity: 0.45 },
  errorText: { ...CT_TYPE.body, color: COCKPIT.danger, textAlign: 'center' },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: vs(10), padding: ms(24) },
  loadingText: { ...CT_TYPE.body, color: COCKPIT.muted },
  emptyTitle: { ...CT_TYPE.title, color: COCKPIT.ink },
  emptyBody: { ...CT_TYPE.body, color: COCKPIT.muted, textAlign: 'center' },
  emptyButton: {
    marginTop: vs(8),
    paddingHorizontal: ms(18),
    paddingVertical: vs(12),
    borderRadius: CT_RADIUS.sm,
    backgroundColor: COCKPIT.brand,
  },
  emptyButtonText: { ...CT_TYPE.button, color: COCKPIT.onBrand },
  rtoBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    justifyContent: 'flex-end',
  },
  rtoSheet: {
    backgroundColor: COCKPIT.surface,
    borderTopLeftRadius: CT_RADIUS.sheet,
    borderTopRightRadius: CT_RADIUS.sheet,
    padding: ms(18),
    paddingBottom: vs(28),
    gap: vs(10),
  },
  rtoTitle: { ...CT_TYPE.title, color: COCKPIT.ink },
  rtoBody: { ...CT_TYPE.caption, color: COCKPIT.muted },
  rtoOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: ms(10),
    paddingHorizontal: ms(12),
    paddingVertical: vs(11),
    borderRadius: CT_RADIUS.sm,
    borderWidth: 1,
    borderColor: COCKPIT.border,
  },
  rtoOptionOn: { borderColor: COCKPIT.brand, backgroundColor: COCKPIT.brandSoft },
  rtoDot: {
    width: ms(14),
    height: ms(14),
    borderRadius: ms(7),
    borderWidth: 1.5,
    borderColor: COCKPIT.border,
  },
  rtoDotOn: { borderColor: COCKPIT.brand, backgroundColor: COCKPIT.brand },
  rtoOptionText: { ...CT_TYPE.label, color: COCKPIT.ink },
  rtoCall: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: ms(6),
    height: vs(42),
    borderRadius: CT_RADIUS.sm,
    borderWidth: 1,
    borderColor: COCKPIT.border,
  },
  rtoCallText: { ...CT_TYPE.label, color: COCKPIT.ink },
  rtoConfirm: {
    height: vs(50),
    borderRadius: CT_RADIUS.sm,
    backgroundColor: COCKPIT.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rtoConfirmText: { ...CT_TYPE.button, color: COCKPIT.onBrand },
  rtoCancel: { alignItems: 'center', paddingVertical: vs(8) },
  rtoCancelText: { ...CT_TYPE.label, color: COCKPIT.muted },
});
