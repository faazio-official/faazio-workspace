import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  RefreshControl,
  Share,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  Banknote,
  CalendarDays,
  ChevronRight,
  FileText,
  Gift,
  Inbox,
  Lock,
  LogOut,
  MessageCircle,
  QrCode,
  ShieldCheck,
  Star,
  User,
  Wallet,
  X,
} from 'lucide-react-native';
import AppText from '@/components/AppText';
import { useAuthStore } from '@/state/authStore';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import {
  gateway,
  type DeliveryIncentiveStatus,
  type DeliveryPartnerRider,
  type DeliveryReferralInfo,
} from '@/services/api/GatewayClient';
import { deliveryNavigationRef } from '@/features/delivery-partner/navigationRef';
import { shutdownCalling } from '@/features/delivery-partner/calling/callController';
import { saveIOSBackgroundConsent, stopIOSBackgroundLocation } from '@/services/deliveryBackgroundLocation';
import type {
  DeliveryPartnerStackParamList,
  DeliveryTabParamList,
} from '@/features/delivery-partner/navigation';
import { formatNumber, headlineRupees } from '@/features/delivery-partner/format';
import { openTrustedUrl } from '@/lib/externalLinks';
import { PRIVACY_URL, TERMS_URL } from '@/lib/site';
import { previewBridge } from '@/lib/previewBridge';
import { useCockpitStore } from '@/state/deliveryCockpitStore';
import { useCockpitData } from '../useCockpitData';
import { CockpitScreen } from '../Shell';
import { initials } from '../stage';
import { COCKPIT, CT_RADIUS, CT_SHADOW, CT_TYPE } from '../theme/tokens';
import { hs, ms, vs } from '@/utils/responsive';

type Props = CompositeScreenProps<
  BottomTabScreenProps<DeliveryTabParamList, 'More'>,
  NativeStackScreenProps<DeliveryPartnerStackParamList>
>;

function Tile({
  icon: Icon,
  label,
  hint,
  onPress,
}: {
  icon: typeof User;
  label: string;
  hint: string;
  onPress: () => void;
}) {
  return (
    <Pressable style={styles.tile} onPress={onPress} accessibilityRole="button">
      <View style={styles.tileIcon}>
        <Icon size={ms(18)} color={COCKPIT.brand} strokeWidth={2} />
      </View>
      <AppText style={styles.tileLabel}>{label}</AppText>
      <AppText style={styles.tileHint} numberOfLines={1}>{hint}</AppText>
    </Pressable>
  );
}

function Row({
  icon: Icon,
  label,
  value,
  onPress,
}: {
  icon: typeof User;
  label: string;
  value?: string;
  onPress: () => void;
}) {
  return (
    <Pressable style={styles.row} onPress={onPress} accessibilityRole="button">
      <View style={styles.rowIcon}>
        <Icon size={ms(16)} color={COCKPIT.inkMuted} strokeWidth={2} />
      </View>
      <AppText style={styles.rowLabel}>{label}</AppText>
      {value ? <AppText style={styles.rowValue}>{value}</AppText> : null}
      <ChevronRight size={ms(16)} color={COCKPIT.inkSubtle} />
    </Pressable>
  );
}

export function MoreScreen(_props: Props) {
  const { loading, refresh } = useCockpitData();
  const rider = useDeliveryPartnerStore((s) => s.rider);
  const setRider = useDeliveryPartnerStore((s) => s.setRider);
  const online = useDeliveryPartnerStore((s) => s.online);
  const reset = useDeliveryPartnerStore((s) => s.reset);
  const logout = useAuthStore((s) => s.logout);
  const summary = useCockpitStore((s) => s.summary);
  const shift = useCockpitStore((s) => s.shift);

  const bridge = useMemo(() => previewBridge(), []);
  const gigDays = bridge?.gigDays ?? [];
  const [incentives, setIncentives] = useState<DeliveryIncentiveStatus | null>(null);
  const [referralInfo, setReferralInfo] = useState<DeliveryReferralInfo | null>(null);
  const [applyCode, setApplyCode] = useState('');
  const [cash, setCash] = useState(false);
  const [legal, setLegal] = useState(false);
  const [refer, setRefer] = useState(false);
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void gateway
      .getDeliveryIncentives()
      .then((res) => {
        if (!cancelled) setIncentives(res);
      })
      .catch(() => {
        if (!cancelled) setIncentives(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!refer) return;
    let cancelled = false;
    void gateway
      .getDeliveryReferral()
      .then((res) => {
        if (!cancelled) setReferralInfo(res);
      })
      .catch(() => {
        if (!cancelled) setReferralInfo(null);
      });
    return () => {
      cancelled = true;
    };
  }, [refer]);

  const [gigDay, setGigDay] = useState<number>(gigDays[0]?.dayOffset ?? 0);
  const [booked, setBooked] = useState<Set<string>>(
    () => new Set(gigDays[0]?.slots.filter((s) => s.demand === 'HIGH').slice(0, 1).map((s) => s.id) ?? []),
  );

  const daySlots = gigDays.find((d) => d.dayOffset === gigDay)?.slots ?? [];
  const deliveriesToday = shift?.deliveriesToday ?? 0;

  const onApplyReferral = useCallback(() => {
    const code = applyCode.trim().toUpperCase();
    if (code.length === 0 || applying) return;
    setApplying(true);
    void gateway
      .applyDeliveryReferral(code)
      .then((rider) => {
        setRider(rider);
        setApplyCode('');
        return gateway.getDeliveryReferral().then((info) => setReferralInfo(info));
      })
      .catch((err: unknown) => {
        Alert.alert('Could not apply', err instanceof Error ? err.message : 'Check the code and try again.');
      })
      .finally(() => setApplying(false));
  }, [applyCode, applying, setRider]);

  const onLogout = useCallback(() => {
    Alert.alert('Sign out?', 'You will stop receiving orders on this device.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign out',
        style: 'destructive',
        onPress: () => {
          stopIOSBackgroundLocation();
          void saveIOSBackgroundConsent(false);
          if (online) void gateway.setDeliveryAvailability(false).catch(() => undefined);
          void shutdownCalling();
          void logout().finally(() => {
            reset();
            useCockpitStore.getState().reset();
            if (deliveryNavigationRef.isReady()) {
              deliveryNavigationRef.reset({ index: 0, routes: [{ name: 'PhoneEntry' }] });
            }
          });
        },
      },
    ]);
  }, [logout, online, reset]);

  const go = useCallback((route: keyof DeliveryPartnerStackParamList) => {
    if (deliveryNavigationRef.isReady()) deliveryNavigationRef.navigate(route as never);
  }, []);

  const refreshControl = (
    <RefreshControl refreshing={loading} onRefresh={() => void refresh()} tintColor={COCKPIT.brand} />
  );

  return (
    <CockpitScreen title="More" refreshControl={refreshControl}>
      {/* Profile card */}
      <View style={styles.section}>
        <View style={styles.profileCard}>
          <View style={styles.avatarBig}>
            <AppText style={styles.avatarBigText}>{initials(rider?.fullName)}</AppText>
          </View>
          <View style={styles.profileBody}>
            <AppText style={styles.profileName} numberOfLines={1}>
              {rider?.fullName ?? 'Delivery Partner'}
            </AppText>
            <AppText style={styles.profileRole} numberOfLines={1}>
              {rider ? `${rider.hubZone} · ${rider.city}` : 'Faazio Delivery Partner'}
            </AppText>
            <View style={styles.profileStats}>
              <View style={styles.profileStat}>
                <Star size={ms(12)} color={COCKPIT.warning} strokeWidth={2.2} />
                <AppText style={styles.profileStatText}>{rider ? rider.rating.toFixed(1) : '—'}</AppText>
              </View>
              <View style={styles.profileStat}>
                <ShieldCheck size={ms(12)} color={COCKPIT.success} strokeWidth={2.2} />
                <AppText style={styles.profileStatText}>
                  {rider ? `${formatNumber(rider.completedOrders)} deliveries` : '—'}
                </AppText>
              </View>
              <View style={styles.profileStat}>
                <Wallet size={ms(12)} color={COCKPIT.brand} strokeWidth={2.2} />
                <AppText style={styles.profileStatText}>{headlineRupees(summary.codCollectedPaisa)} cash</AppText>
              </View>
              <View style={styles.profileStat}>
                <ShieldCheck size={ms(12)} color={COCKPIT.success} strokeWidth={2.2} />
                <AppText style={styles.profileStatText}>
                  {rider?.healthScore != null ? `Health ${rider.healthScore}` : '—'}
                </AppText>
              </View>
            </View>
          </View>
        </View>
      </View>

      {/* 4-tile grid */}
      <View style={styles.section}>
        <View style={styles.tileGrid}>
          <Tile icon={User} label="My Profile" hint="Identity & vehicle" onPress={() => go('EditProfile')} />
          <Tile icon={Banknote} label="Floating Cash" hint="COD in hand" onPress={() => setCash(true)} />
          <Tile icon={MessageCircle} label="Order Issues" hint="Report a problem" onPress={() => go('Support')} />
          <Tile icon={Inbox} label="Inbox" hint="Alerts & updates" onPress={() => go('Notifications')} />
        </View>
      </View>

      {/* Gigs / Shifts */}
      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <AppText style={styles.sectionTitle}>My Gigs / Shifts</AppText>
          <Pressable
            onPress={() => go('ShiftSlots')}
            style={styles.slotCta}
            accessibilityRole="button"
            accessibilityLabel="Book hourly slots"
          >
            <CalendarDays size={ms(13)} color={COCKPIT.onBrand} strokeWidth={2.2} />
            <AppText style={styles.slotCtaText}>Book Hourly Slots</AppText>
          </Pressable>
        </View>
        {gigDays.length > 0 ? (
          <View style={styles.card}>
            <View style={styles.dayStrip}>
              {gigDays.map((day) => {
                const active = day.dayOffset === gigDay;
                return (
                  <Pressable
                    key={day.dayOffset}
                    style={[styles.dayChip, active ? styles.dayChipOn : null]}
                    onPress={() => setGigDay(day.dayOffset)}
                    accessibilityRole="button"
                  >
                    <AppText style={[styles.dayChipLabel, active ? styles.dayChipLabelOn : null]}>
                      {day.label}
                    </AppText>
                    <AppText style={[styles.dayChipDate, active ? styles.dayChipLabelOn : null]}>
                      {day.date}
                    </AppText>
                  </Pressable>
                );
              })}
            </View>
            <View style={styles.slotList}>
              {daySlots.map((slot) => {
                const isBooked = booked.has(slot.id);
                return (
                  <Pressable
                    key={slot.id}
                    style={styles.slotRow}
                    onPress={() =>
                      setBooked((prev) => {
                        const next = new Set(prev);
                        if (next.has(slot.id)) next.delete(slot.id);
                        else next.add(slot.id);
                        return next;
                      })
                    }
                    accessibilityRole="button"
                  >
                    <View style={styles.slotBody}>
                      <AppText style={styles.slotLabel}>{slot.label}</AppText>
                      <AppText style={styles.slotTime}>{slot.time}</AppText>
                    </View>
                    {slot.bonusPaisa > 0 ? (
                      <AppText style={styles.slotBonus}>+{headlineRupees(slot.bonusPaisa)}</AppText>
                    ) : null}
                    <View style={[styles.slotBook, isBooked ? styles.slotBookOn : null]}>
                      <AppText style={[styles.slotBookText, isBooked ? styles.slotBookTextOn : null]}>
                        {isBooked ? 'Booked' : 'Book'}
                      </AppText>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : (
          <View style={styles.emptyCard}>
            <CalendarDays size={ms(18)} color={COCKPIT.inkSubtle} strokeWidth={1.8} />
            <AppText style={styles.emptyTitle}>No shifts published</AppText>
            <AppText style={styles.emptyBody}>Your hub will publish booking slots here.</AppText>
          </View>
        )}
      </View>

      {/* Offers & incentives */}
      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <AppText style={styles.sectionTitle}>Offers & Incentives</AppText>
          <Gift size={ms(16)} color={COCKPIT.inkSubtle} strokeWidth={2} />
        </View>
        {incentives && !incentives.restricted && incentives.rules.length > 0 ? (
          <View style={styles.card}>
            <View style={styles.incHead}>
              <View>
                <AppText style={styles.incTitle}>Milestone bonuses</AppText>
                <AppText style={styles.incSub}>
                  {incentives.accruedPaisa > 0
                    ? `${headlineRupees(incentives.accruedPaisa)} earned`
                    : 'Complete trips to unlock'}
                </AppText>
              </View>
            </View>
            <View style={styles.tierRow}>
              {incentives.rules.map((rule) => {
                const locked = !rule.achieved;
                return (
                  <View key={rule.ruleId} style={styles.tier}>
                    <View style={styles.tierReward}>
                      <AppText style={styles.tierRewardText}>{headlineRupees(rule.bonusPaisa)}</AppText>
                    </View>
                    <AppText style={styles.tierTrips}>
                      {rule.current}/{rule.threshold} {rule.metric === 'REFERRALS' ? 'refers' : 'trips'}
                    </AppText>
                    {locked ? <Lock size={ms(11)} color={COCKPIT.inkSubtle} /> : <ShieldCheck size={ms(11)} color={COCKPIT.success} />}
                  </View>
                );
              })}
            </View>
          </View>
        ) : incentives?.restricted ? (
          <View style={styles.emptyCard}>
            <Lock size={ms(18)} color={COCKPIT.inkSubtle} strokeWidth={1.8} />
            <AppText style={styles.emptyTitle}>Incentives paused</AppText>
            <AppText style={styles.emptyBody}>Talk to your hub about the active restriction.</AppText>
          </View>
        ) : (
          <View style={styles.emptyCard}>
            <Gift size={ms(18)} color={COCKPIT.inkSubtle} strokeWidth={1.8} />
            <AppText style={styles.emptyTitle}>No incentives running</AppText>
            <AppText style={styles.emptyBody}>New milestone offers appear here when your hub launches them.</AppText>
          </View>
        )}
      </View>

      {/* Service rows */}
      <View style={styles.section}>
        <View style={styles.card}>
          <Row icon={QrCode} label="Payment QR" onPress={() => go('PaymentQr')} />
          <Row icon={Wallet} label="Earnings ledger" onPress={() => go('Payouts')} />
          <Row icon={Gift} label="Refer & Earn" onPress={() => setRefer(true)} />
          <Row icon={MessageCircle} label="Support" onPress={() => go('Support')} />
          <Row icon={FileText} label="Legal" onPress={() => setLegal(true)} />
          <Row icon={LogOut} label="Logout" onPress={onLogout} />
        </View>
      </View>

      <View style={styles.section}>
        <AppText style={styles.footer}>Faazio Delivery Partner</AppText>
      </View>

      {/* Floating cash modal */}
      <Modal visible={cash} transparent animationType="fade" onRequestClose={() => setCash(false)}>
        <View style={styles.modalScrim}>
          <View style={styles.modalCard}>
            <View style={styles.modalHead}>
              <AppText style={styles.modalTitle}>Floating cash</AppText>
              <Pressable onPress={() => setCash(false)} hitSlop={12} accessibilityLabel="Close">
                <X size={ms(20)} color={COCKPIT.inkMuted} />
              </Pressable>
            </View>
            <AppText style={styles.cashValue}>{headlineRupees(summary.codCollectedPaisa)}</AppText>
            <AppText style={styles.cashHint}>Cash collected on completed COD orders</AppText>
            <View style={styles.cashNote}>
              <AppText style={styles.cashNoteText}>
                Cash is customer payment, not additional earnings. Hand it back at the hub; this screen
                never triggers a deposit.
              </AppText>
            </View>
            <Pressable
              style={styles.modalDone}
              onPress={() => {
                setCash(false);
                go('PaymentQr');
              }}
              accessibilityRole="button"
            >
              <AppText style={styles.modalDoneText}>View payment QR</AppText>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* Legal modal */}
      <Modal visible={legal} transparent animationType="fade" onRequestClose={() => setLegal(false)}>
        <View style={styles.modalScrim}>
          <View style={styles.modalCard}>
            <View style={styles.modalHead}>
              <AppText style={styles.modalTitle}>Legal</AppText>
              <Pressable onPress={() => setLegal(false)} hitSlop={12} accessibilityLabel="Close">
                <X size={ms(20)} color={COCKPIT.inkMuted} />
              </Pressable>
            </View>
            <Row icon={FileText} label="Terms of service" onPress={() => void openTrustedUrl(TERMS_URL)} />
            <Row icon={FileText} label="Privacy policy" onPress={() => void openTrustedUrl(PRIVACY_URL)} />
          </View>
        </View>
      </Modal>

      {/* Refer & Earn modal */}
      <Modal visible={refer} transparent animationType="fade" onRequestClose={() => setRefer(false)}>
        <View style={styles.modalScrim}>
          <View style={styles.modalCard}>
            <View style={styles.modalHead}>
              <AppText style={styles.modalTitle}>Refer & Earn</AppText>
              <Pressable onPress={() => setRefer(false)} hitSlop={12} accessibilityLabel="Close">
                <X size={ms(20)} color={COCKPIT.inkMuted} />
              </Pressable>
            </View>
            <AppText style={styles.referBody}>
              Invite a rider you trust to the Faazio Delivery Partner app. Rewards are credited after
              their first completed trips.
            </AppText>
            {referralInfo?.referralCode ? (
              <Pressable
                style={styles.codeChip}
                onPress={() =>
                  void Share.share({
                    message: `My Faazio rider referral code: ${referralInfo.referralCode}`,
                  }).catch(() => undefined)
                }
                accessibilityRole="button"
              >
                <AppText style={styles.codeChipLabel}>Your code</AppText>
                <AppText style={styles.codeChipValue}>{referralInfo.referralCode}</AppText>
              </Pressable>
            ) : null}
            <View style={styles.applyRow}>
              <TextInput
                style={styles.applyInput}
                value={applyCode}
                onChangeText={(t) => setApplyCode(t.toUpperCase())}
                placeholder="Enter a referral code"
                placeholderTextColor={COCKPIT.inkSubtle}
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={16}
              />
              <Pressable style={styles.applyBtn} onPress={onApplyReferral} disabled={applying} accessibilityRole="button">
                <AppText style={styles.applyBtnText}>{applying ? '…' : 'Apply'}</AppText>
              </Pressable>
            </View>
            <Pressable
              style={styles.modalDone}
              onPress={() => {
                void Share.share({
                  message: referralInfo?.referralCode
                    ? `Join me on the Faazio Delivery Partner app — use my code ${referralInfo.referralCode}: https://faazio.com/delivery`
                    : 'Join me on the Faazio Delivery Partner app and start earning with Faazio.',
                }).catch(() => undefined);
                setRefer(false);
              }}
              accessibilityRole="button"
            >
              <AppText style={styles.modalDoneText}>Share invite</AppText>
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
  slotCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(5),
    paddingHorizontal: hs(10),
    paddingVertical: vs(6),
    borderRadius: CT_RADIUS.pill,
    backgroundColor: COCKPIT.brand,
  },
  slotCtaText: { ...CT_TYPE.micro, color: COCKPIT.onBrand },
  codeChip: {
    alignSelf: 'stretch',
    alignItems: 'center',
    gap: vs(4),
    paddingVertical: vs(12),
    borderRadius: CT_RADIUS.sm,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.brandSoft,
    marginBottom: vs(12),
  },
  codeChipLabel: { ...CT_TYPE.micro, color: COCKPIT.inkMuted },
  codeChipValue: { ...CT_TYPE.title, color: COCKPIT.brand, letterSpacing: 2 },
  applyRow: { flexDirection: 'row', gap: hs(8), alignSelf: 'stretch', marginBottom: vs(12) },
  applyInput: {
    flex: 1,
    height: vs(42),
    borderRadius: CT_RADIUS.sm,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.card,
    paddingHorizontal: hs(12),
    color: COCKPIT.ink,
    ...CT_TYPE.strong,
  },
  applyBtn: {
    height: vs(42),
    paddingHorizontal: hs(16),
    borderRadius: CT_RADIUS.sm,
    backgroundColor: COCKPIT.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyBtnText: { ...CT_TYPE.label, color: COCKPIT.onBrand },

  profileCard: { flexDirection: 'row', gap: hs(12), backgroundColor: COCKPIT.card, borderRadius: CT_RADIUS.lg, borderWidth: 1, borderColor: COCKPIT.border, padding: hs(16), ...CT_SHADOW.card },
  avatarBig: { width: ms(54), height: ms(54), borderRadius: ms(27), backgroundColor: COCKPIT.brand, alignItems: 'center', justifyContent: 'center' },
  avatarBigText: { ...CT_TYPE.title, color: COCKPIT.onBrand },
  profileBody: { flex: 1, minWidth: 0 },
  profileName: { ...CT_TYPE.title, color: COCKPIT.ink },
  profileRole: { ...CT_TYPE.micro, color: COCKPIT.inkMuted, marginTop: vs(2) },
  profileStats: { flexDirection: 'row', flexWrap: 'wrap', gap: hs(10), marginTop: vs(8) },
  profileStat: { flexDirection: 'row', alignItems: 'center', gap: hs(3) },
  profileStatText: { ...CT_TYPE.micro, color: COCKPIT.inkMuted },

  tileGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: hs(10) },
  tile: { width: '48.4%', backgroundColor: COCKPIT.card, borderRadius: CT_RADIUS.lg, borderWidth: 1, borderColor: COCKPIT.border, padding: hs(14), ...CT_SHADOW.card },
  tileIcon: { width: ms(34), height: ms(34), borderRadius: ms(17), backgroundColor: COCKPIT.brandSoft, alignItems: 'center', justifyContent: 'center', marginBottom: vs(8) },
  tileLabel: { ...CT_TYPE.strong, color: COCKPIT.ink },
  tileHint: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle, marginTop: vs(2) },

  card: { backgroundColor: COCKPIT.card, borderRadius: CT_RADIUS.lg, borderWidth: 1, borderColor: COCKPIT.border, overflow: 'hidden', ...CT_SHADOW.card },
  dayStrip: { flexDirection: 'row', gap: hs(6), padding: hs(10) },
  dayChip: { flex: 1, alignItems: 'center', paddingVertical: vs(8), borderRadius: CT_RADIUS.md, backgroundColor: COCKPIT.canvas },
  dayChipOn: { backgroundColor: COCKPIT.brand },
  dayChipLabel: { ...CT_TYPE.micro, color: COCKPIT.ink },
  dayChipDate: { ...CT_TYPE.micro, fontSize: ms(8), color: COCKPIT.inkSubtle, marginTop: vs(2) },
  dayChipLabelOn: { color: COCKPIT.onBrand },
  slotList: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COCKPIT.border },
  slotRow: { flexDirection: 'row', alignItems: 'center', gap: hs(10), paddingHorizontal: hs(14), paddingVertical: vs(11), borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COCKPIT.border },
  slotBody: { flex: 1 },
  slotLabel: { ...CT_TYPE.strong, color: COCKPIT.ink },
  slotTime: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle, marginTop: vs(2) },
  slotBonus: { ...CT_TYPE.micro, color: COCKPIT.success },
  slotBook: { paddingHorizontal: hs(12), paddingVertical: vs(5), borderRadius: CT_RADIUS.pill, backgroundColor: COCKPIT.brandSoft },
  slotBookOn: { backgroundColor: COCKPIT.successSoft },
  slotBookText: { ...CT_TYPE.micro, color: COCKPIT.brand },
  slotBookTextOn: { color: COCKPIT.successStrong },

  incHead: { flexDirection: 'row', justifyContent: 'space-between', padding: hs(14) },
  incTitle: { ...CT_TYPE.strong, color: COCKPIT.ink },
  incSub: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle, marginTop: vs(2) },
  incMax: { ...CT_TYPE.title, color: COCKPIT.brand },
  tierRow: { flexDirection: 'row', gap: hs(6), paddingHorizontal: hs(12), paddingBottom: hs(12) },
  tier: { flex: 1, alignItems: 'center', gap: vs(4) },
  tierReward: { backgroundColor: COCKPIT.brandSoft, borderRadius: CT_RADIUS.sm, paddingVertical: vs(5), width: '100%', alignItems: 'center' },
  tierRewardText: { ...CT_TYPE.micro, color: COCKPIT.brand },
  tierTrips: { ...CT_TYPE.micro, fontSize: ms(9), color: COCKPIT.inkMuted },

  row: { flexDirection: 'row', alignItems: 'center', gap: hs(10), paddingHorizontal: hs(14), paddingVertical: vs(14), borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COCKPIT.border },
  rowIcon: { width: ms(30), height: ms(30), borderRadius: ms(15), backgroundColor: COCKPIT.canvas, alignItems: 'center', justifyContent: 'center' },
  rowLabel: { ...CT_TYPE.body, color: COCKPIT.ink, flex: 1 },
  rowValue: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle },

  emptyCard: { alignItems: 'center', backgroundColor: COCKPIT.card, borderRadius: CT_RADIUS.lg, borderWidth: 1, borderColor: COCKPIT.border, paddingVertical: vs(24), paddingHorizontal: hs(20), gap: vs(6) },
  emptyTitle: { ...CT_TYPE.strong, color: COCKPIT.ink },
  emptyBody: { ...CT_TYPE.caption, color: COCKPIT.inkMuted, textAlign: 'center' },
  footer: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle, textAlign: 'center', marginBottom: vs(8) },

  modalScrim: { flex: 1, backgroundColor: 'rgba(15,23,42,0.5)', justifyContent: 'center', paddingHorizontal: hs(24) },
  modalCard: { backgroundColor: COCKPIT.card, borderRadius: CT_RADIUS.xl, padding: hs(20) },
  modalHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: vs(12) },
  modalTitle: { ...CT_TYPE.title, color: COCKPIT.ink },
  cashValue: { ...CT_TYPE.display, color: COCKPIT.ink },
  cashHint: { ...CT_TYPE.caption, color: COCKPIT.inkMuted, marginTop: vs(2) },
  cashNote: { backgroundColor: COCKPIT.warningSoft, borderRadius: CT_RADIUS.md, padding: hs(12), marginTop: vs(14) },
  cashNoteText: { ...CT_TYPE.caption, color: '#92400E' },
  modalDone: { marginTop: vs(16), height: ms(46), borderRadius: CT_RADIUS.md, backgroundColor: COCKPIT.brand, alignItems: 'center', justifyContent: 'center' },
  modalDoneText: { ...CT_TYPE.strong, color: COCKPIT.onBrand },
  referBody: { ...CT_TYPE.body, color: COCKPIT.inkMuted },
});
