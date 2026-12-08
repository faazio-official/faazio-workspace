/**
 * PREVIEW RAIL — the floating "Preview" control of the `deliveryPreview` APK.
 *
 * Mounted only by `index.delivery.preview.js`, so it never ships in the production bundle. It does
 * two jobs: jump straight to any delivery screen, and switch the scenario the preview gateway is
 * serving. PickupOtpSheet and PayoutBreakdownModal are not routes, so the rail mounts them itself
 * with fixture props instead of faking a navigation target for them.
 */
import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Eye, X } from 'lucide-react-native';
import AppText from '@/components/AppText';
import OverlaySurface from '@/components/shared/OverlaySurface';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import { hs, ms, vs } from '@/utils/responsive';
import { deliveryNavigationRef } from '../navigationRef';
import { PickupOtpSheet } from '../screens/PickupOtpSheet';
import { PayoutBreakdownModal } from '../screens/PayoutBreakdownModal';
import type { DeliveryPartnerStackParamList } from '../navigation';
import {
  activeOrders,
  getPreviewState,
  injectNetworkError,
  resetScenario,
  setOnline,
  setScenario,
  subscribe,
  SCENARIOS,
  verifyPickup,
  type PreviewState,
} from '../../../../data/delivery/previewController';

type StackRoute = keyof DeliveryPartnerStackParamList;

interface Jump {
  key: string;
  label: string;
  /** Tab jumps land on `Main` with the tab preselected. */
  tab?: 'Dashboard' | 'Payouts' | 'OrderHistory' | 'Notifications' | 'RiderProfile';
  route?: StackRoute;
  params?: object;
  /** Sheets are mounted by the rail rather than navigated to. */
  sheet?: 'pickup-otp' | 'payout-breakdown';
}

const JUMPS: Jump[] = [
  { key: 'phone', label: 'Phone entry', route: 'PhoneEntry' },
  { key: 'otp', label: 'OTP verify', route: 'OtpVerify', params: { phone: '+919000000001' } },
  { key: 'register', label: 'Registration + KYC', route: 'Register' },
  { key: 'status', label: 'Application status', route: 'SubmissionSuccess' },
  { key: 'dashboard', label: 'Dashboard', tab: 'Dashboard' },
  { key: 'offer', label: 'Offer sheet', route: 'AcceptReject', params: { orderId: 'preview-offer-single' } },
  { key: 'route', label: 'Active route', route: 'Route' },
  { key: 'rto', label: 'RTO return', route: 'Route' },
  { key: 'pickup-otp', label: 'Pickup OTP sheet', sheet: 'pickup-otp' },
  { key: 'payouts', label: 'Payouts', tab: 'Payouts' },
  { key: 'breakdown', label: 'Payout breakdown', sheet: 'payout-breakdown' },
  { key: 'earnings', label: 'Earnings detail', route: 'EarningsDetail', params: { orderId: 'FZ-2608-118427' } },
  { key: 'history', label: 'Order history', tab: 'OrderHistory' },
  { key: 'alerts', label: 'Notifications', tab: 'Notifications' },
  { key: 'profile', label: 'Rider profile', tab: 'RiderProfile' },
  { key: 'edit', label: 'Edit profile', route: 'EditProfile' },
  { key: 'settings', label: 'Settings', route: 'Settings' },
  { key: 'support', label: 'Support / SOS', route: 'Support' },
  { key: 'call', label: 'Active call', route: 'ActiveCall' },
];

function navigate(name: StackRoute, params?: object) {
  if (!deliveryNavigationRef.isReady()) return;
  const go = deliveryNavigationRef.navigate as unknown as (route: string, args?: object) => void;
  go(name, params);
}

export function PreviewScenarioRail() {
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<PreviewState>(() => getPreviewState());
  const [sheet, setSheet] = useState<Jump['sheet']>(undefined);
  const [otpError, setOtpError] = useState<string | null>(null);

  // The rail is the only subscriber: screens re-read on focus, the rail needs the live highlight.
  React.useEffect(() => {
    const unsubscribe = subscribe(() => setState(getPreviewState()));
    return unsubscribe;
  }, []);

  const breakdownPayout = useMemo(() => state.payouts.find((row) => row.status === 'PENDING') ?? state.payouts[0], [state.payouts]);

  const jump = useCallback(
    (target: Jump) => {
      setOpen(false);
      if (target.sheet) {
        setOtpError(null);
        setTimeout(() => setSheet(target.sheet), 180);
        return;
      }
      if (target.tab) {
        navigate('Main', { screen: target.tab });
        return;
      }
      if (target.route) navigate(target.route, target.params);
    },
    [],
  );

  const submitPickupOtp = useCallback(
    (code: string) => {
      const order = activeOrders()[0];
      const stop = order?.stops.find((row) => row.stopType === 'PICKUP' && row.status !== 'PICKED_UP');
      if (!stop) {
        setOtpError('Preview: there is no pickup stop on the active route.');
        return;
      }
      try {
        verifyPickup(stop.stopId, code);
        setOtpError(null);
        setSheet(undefined);
      } catch (error) {
        setOtpError(error instanceof Error ? error.message : 'That pickup code is not correct.');
      }
    },
    [],
  );

  return (
    <>
      {/* The pill is a host-level child, so it paints above the overlays; step aside while one is
          open instead of covering the sheet's own buttons. */}
      {open || sheet ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open preview controls"
          onPress={() => setOpen(true)}
          style={[styles.pill, { top: insets.top + 56 }]}
        >
          <Eye size={ms(14)} color={DELIVERY.onBrand} strokeWidth={2.4} />
          <AppText style={styles.pillLabel}>Preview</AppText>
        </Pressable>
      )}

      {/* In-tree overlay, never RN `<Modal>`: modal surfaces crash RN 0.86.3 natively (see
          docs/RUNBOOKS/TROUBLESHOOTING.md), and this rail lives inside the app root's host. */}
      <OverlaySurface visible={open} onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)} />
        <View style={styles.sheet}>
          <View style={styles.sheetHeader}>
            <View style={styles.sheetTitleBlock}>
              <AppText style={styles.sheetTitle}>Preview controls</AppText>
              <AppText style={styles.sheetSubtitle}>
                {state.scenario} · {state.online ? 'on duty' : 'off duty'}
              </AppText>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close preview controls"
              onPress={() => setOpen(false)}
              style={styles.close}
            >
              <X size={ms(18)} color={DELIVERY.inkMuted} />
            </Pressable>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scroll}>
            <View style={styles.toggleRow}>
              <View style={styles.toggleCopy}>
                <AppText style={styles.rowLabel}>Simulate network error</AppText>
                <AppText style={styles.rowHint}>Every gateway read rejects — reach the error states.</AppText>
              </View>
              <Switch
                value={state.networkError}
                onValueChange={injectNetworkError}
                trackColor={{ false: DELIVERY.border, true: DELIVERY.brand }}
                thumbColor={DELIVERY.surface}
              />
            </View>

            <View style={styles.toggleRow}>
              <View style={styles.toggleCopy}>
                <AppText style={styles.rowLabel}>Duty online</AppText>
                <AppText style={styles.rowHint}>Drives the header switch and the shift lifecycle.</AppText>
              </View>
              <Switch
                value={state.online}
                onValueChange={setOnline}
                trackColor={{ false: DELIVERY.border, true: DELIVERY.brand }}
                thumbColor={DELIVERY.surface}
              />
            </View>

            <AppText style={styles.sectionLabel}>Scenario</AppText>
            {SCENARIOS.map((scenario) => {
              const active = scenario.id === state.scenario;
              return (
                <Pressable
                  key={scenario.id}
                  accessibilityRole="button"
                  onPress={() => setScenario(scenario.id)}
                  style={[styles.scenarioRow, active && styles.scenarioRowActive]}
                >
                  <View style={styles.scenarioCopy}>
                    <AppText style={[styles.rowLabel, active && styles.rowLabelActive]}>{scenario.label}</AppText>
                    <AppText style={styles.rowHint}>{scenario.hint}</AppText>
                  </View>
                  {active ? <AppText style={styles.activeTag}>ACTIVE</AppText> : null}
                </Pressable>
              );
            })}

            <AppText style={styles.sectionLabel}>Jump to screen</AppText>
            <View style={styles.grid}>
              {JUMPS.map((target) => (
                <Pressable
                  key={target.key}
                  accessibilityRole="button"
                  onPress={() => jump(target)}
                  style={styles.jump}
                >
                  <AppText style={styles.jumpLabel}>{target.label}</AppText>
                </Pressable>
              ))}
            </View>

            <Pressable
              accessibilityRole="button"
              onPress={() => {
                resetScenario();
                setOpen(false);
              }}
              style={styles.reset}
            >
              <AppText style={styles.resetLabel}>Reset this scenario</AppText>
            </Pressable>
          </ScrollView>
        </View>
      </OverlaySurface>

      <PickupOtpSheet
        visible={sheet === 'pickup-otp'}
        error={otpError}
        onClose={() => {
          setSheet(undefined);
          setOtpError(null);
        }}
        onSubmit={submitPickupOtp}
      />

      <PayoutBreakdownModal
        visible={sheet === 'payout-breakdown'}
        payout={breakdownPayout ?? null}
        orderRef={breakdownPayout?.orderId.slice(-6)}
        baseDistanceKm={state.rateCard.baseDistanceKm}
        onClose={() => setSheet(undefined)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  pill: {
    position: 'absolute',
    right: hs(12),
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(6),
    paddingHorizontal: hs(14),
    paddingVertical: vs(10),
    borderRadius: DELIVERY.radius.pill,
    backgroundColor: DELIVERY.ink,
    zIndex: 40,
    elevation: 12,
    shadowColor: DELIVERY.shadow,
    shadowOpacity: 0.24,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
  pillLabel: { ...DP_TYPE.caption, color: DELIVERY.onBrand, letterSpacing: 0.4 },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(9, 14, 24, 0.44)' },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    maxHeight: '86%',
    backgroundColor: DELIVERY.surface,
    borderTopLeftRadius: DELIVERY.radius.xl,
    borderTopRightRadius: DELIVERY.radius.xl,
    paddingTop: vs(14),
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: hs(20),
    paddingBottom: vs(10),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: DELIVERY.border,
  },
  sheetTitleBlock: { flex: 1, gap: vs(3) },
  sheetTitle: { ...DP_TYPE.title, color: DELIVERY.ink },
  sheetSubtitle: { ...DP_TYPE.caption, color: DELIVERY.inkMuted },
  close: { padding: hs(8) },
  scroll: { paddingHorizontal: hs(20), paddingBottom: vs(28), gap: vs(10) },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: hs(12),
    paddingVertical: vs(10),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: DELIVERY.border,
  },
  toggleCopy: { flex: 1, gap: vs(2) },
  rowLabel: { ...DP_TYPE.body, color: DELIVERY.ink },
  rowHint: { ...DP_TYPE.caption, color: DELIVERY.inkMuted },
  sectionLabel: {
    ...DP_TYPE.micro,
    color: DELIVERY.inkSubtle,
    marginTop: vs(14),
    marginBottom: vs(2),
  },
  scenarioRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    padding: hs(12),
    borderRadius: DELIVERY.radius.lg,
    borderWidth: 1,
    borderColor: DELIVERY.border,
    backgroundColor: DELIVERY.card,
  },
  scenarioRowActive: { borderColor: DELIVERY.brand, backgroundColor: DELIVERY.brandTint },
  scenarioCopy: { flex: 1, gap: vs(2) },
  rowLabelActive: { color: DELIVERY.brandDark },
  activeTag: { ...DP_TYPE.micro, color: DELIVERY.brandDark },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: hs(8) },
  jump: {
    width: '48%',
    paddingVertical: vs(11),
    paddingHorizontal: hs(12),
    borderRadius: DELIVERY.radius.lg,
    backgroundColor: DELIVERY.surfaceAlt,
  },
  jumpLabel: { ...DP_TYPE.caption, color: DELIVERY.ink },
  reset: {
    marginTop: vs(16),
    alignItems: 'center',
    paddingVertical: vs(12),
    borderRadius: DELIVERY.radius.lg,
    backgroundColor: DELIVERY.dangerTint,
  },
  resetLabel: { ...DP_TYPE.body, color: DELIVERY.danger },
});
