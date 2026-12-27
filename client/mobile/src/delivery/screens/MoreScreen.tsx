import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  Share,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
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
  Settings,
  ShieldCheck,
  Star,
  Store,
  User,
  Wallet,
  X,
} from 'lucide-react-native';
import AppText from '@/components/AppText';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import {
  gateway,
  type DeliveryIncentiveStatus,
  type DeliveryPartnerRider,
  type DeliverySlotView,
  type DeliveryReferralInfo,
  type PartnerContent,
} from '@/services/api/GatewayClient';
import { deliveryNavigationRef } from '@/features/delivery-partner/navigationRef';
import { confirmDeliveryLogout } from '@/features/delivery-partner/deliveryLogout';
import type { DeliveryPartnerStackParamList } from '@/features/delivery-partner/navigation';
import { formatNumber, headlineRupees } from '@/features/delivery-partner/format';
import { formatISTDateLong } from '../format';
import { openTrustedUrl } from '@/lib/externalLinks';
import { PRIVACY_URL, TERMS_URL } from '@/lib/site';
import { useCockpitStore } from '@/state/deliveryCockpitStore';
import { useCockpitData } from '../useCockpitData';
import { CockpitScreen } from '../Shell';
import { initials } from '../stage';
import { type CockpitPalette, CT_FLOAT_SHADOW, CT_RADIUS, CT_TYPE } from '../theme/tokens';
import { useCockpitColors } from '../theme/themeStore';
import { hs, ms, vs } from '@/utils/responsive';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'More'>;

function Tile({
  icon: Icon,
  label,
  hint,
  onPress,
  compact = false,
}: {
  icon: typeof User;
  label: string;
  hint: string;
  onPress: () => void;
  compact?: boolean;
}) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <Pressable style={compact ? styles.quickRowTile : styles.tile} onPress={onPress} accessibilityRole="button">
      <View style={styles.tileIcon}>
        <Icon size={ms(18)} color={C.brand} strokeWidth={2} />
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
  onPress?: () => void;
}) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  if (!onPress) {
    return (
      <View style={styles.row}>
        <View style={styles.rowIcon}>
          <Icon size={ms(16)} color={C.inkMuted} strokeWidth={2} />
        </View>
        <View style={styles.rowBody}>
          <AppText style={styles.rowLabel}>{label}</AppText>
          {value ? <AppText style={styles.rowValue}>{value}</AppText> : null}
        </View>
      </View>
    );
  }
  return (
    <Pressable style={styles.row} onPress={onPress} accessibilityRole="button">
      <View style={styles.rowIcon}>
        <Icon size={ms(16)} color={C.inkMuted} strokeWidth={2} />
      </View>
      <View style={styles.rowBody}>
        <AppText style={styles.rowLabel}>{label}</AppText>
        {value ? <AppText style={styles.rowValue}>{value}</AppText> : null}
      </View>
      <ChevronRight size={ms(16)} color={C.inkSubtle} />
    </Pressable>
  );
}

export function MoreScreen({ navigation }: Props) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const { loading, refresh } = useCockpitData();
  const rider = useDeliveryPartnerStore((s) => s.rider);
  const setRider = useDeliveryPartnerStore((s) => s.setRider);
  const summary = useCockpitStore((s) => s.summary);
  const shift = useCockpitStore((s) => s.shift);

  const [bookedSlots, setBookedSlots] = useState<DeliverySlotView[]>([]);
  const [incentives, setIncentives] = useState<DeliveryIncentiveStatus | null>(null);
  const [referralInfo, setReferralInfo] = useState<DeliveryReferralInfo | null>(null);
  const [applyCode, setApplyCode] = useState('');
  const [cash, setCash] = useState(false);
  const [legal, setLegal] = useState(false);
  const [refer, setRefer] = useState(false);
  const [applying, setApplying] = useState(false);
  const [content, setContent] = useState<PartnerContent | null>(null);
  const [assets, setAssets] = useState<{ id: string; name: string; kind?: string; details?: string; assignedAt?: string }[]>([]);
  const [agreements, setAgreements] = useState<{ id: string; title: string; pdfUrl: string; signedAt?: string }[]>([]);
  const [listModal, setListModal] = useState<{
    title: string;
    rows: { id: string; title: string; sub?: string; url?: string }[];
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void gateway
      .getDeliveryPartnerContent()
      .then((res) => {
        if (!cancelled) setContent(res);
      })
      .catch(() => {
        if (!cancelled) setContent(null);
      });
    void gateway
      .getDeliveryPartnerAssets()
      .then((res) => {
        if (!cancelled) setAssets(res.assets ?? []);
      })
      .catch(() => {
        if (!cancelled) setAssets([]);
      });
    void gateway
      .getDeliveryPartnerAgreements()
      .then((res) => {
        if (!cancelled) setAgreements(res.agreements ?? []);
      })
      .catch(() => {
        if (!cancelled) setAgreements([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const enabledBenefits = useMemo(
    () =>
      (content?.benefits ?? [])
        .filter((b) => b.enabled)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [content],
  );
  const fleetCoach = content?.fleetCoach ?? null;
  const hasVideos = (content?.videos?.length ?? 0) > 0;
  const watchVideoUrl = content?.watchVideoUrl?.startsWith('http') ? content.watchVideoUrl : null;
  const assignedStore = content?.assignedStore ?? null;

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

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      void gateway
        .getDeliveryBookedSlots()
        .then((res) => {
          if (!cancelled) setBookedSlots(res.slots);
        })
        .catch(() => {
          if (!cancelled) setBookedSlots([]);
        });
      return () => {
        cancelled = true;
      };
    }, []),
  );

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
    confirmDeliveryLogout();
  }, []);

  const go = useCallback((route: keyof DeliveryPartnerStackParamList) => {
    if (deliveryNavigationRef.isReady()) deliveryNavigationRef.navigate(route as never);
  }, []);

  const refreshControl = (
    <RefreshControl refreshing={loading} onRefresh={() => void refresh()} tintColor={C.brand} />
  );

  return (
    <CockpitScreen title="Profile" onBack={() => navigation.goBack()} refreshControl={refreshControl}>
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
              {rider ? `${rider.riderId} · ${rider.city}` : 'Faazio Delivery Partner'}
            </AppText>
            <View style={styles.profileStats}>
              <View style={styles.profileStat}>
                <Star size={ms(12)} color={C.warning} strokeWidth={2.2} />
                <AppText style={styles.profileStatText}>{rider ? rider.rating.toFixed(1) : '—'}</AppText>
              </View>
              <View style={styles.profileStat}>
                <ShieldCheck size={ms(12)} color={C.success} strokeWidth={2.2} />
                <AppText style={styles.profileStatText}>
                  {rider ? `${formatNumber(rider.completedOrders)} deliveries` : '—'}
                </AppText>
              </View>
              <View style={styles.profileStat}>
                <Wallet size={ms(12)} color={C.brand} strokeWidth={2.2} />
                <AppText style={styles.profileStatText}>{headlineRupees(summary.codCollectedPaisa)} cash</AppText>
              </View>
              <View style={styles.profileStat}>
                <ShieldCheck size={ms(12)} color={C.success} strokeWidth={2.2} />
                <AppText style={styles.profileStatText}>
                  {rider?.healthScore != null ? `Health ${rider.healthScore}` : '—'}
                </AppText>
              </View>
            </View>
          </View>
        </View>
      </View>

      {/* Store row */}
      {assignedStore ? (
        <View style={styles.section}>
          <Row
            icon={Store}
            label={`Go to store${assignedStore.name ? ` · ${assignedStore.name}` : ''}`}
            value="Map"
            onPress={() => go('ZoneMap')}
          />
        </View>
      ) : null}

      {/* 3-column compact quick tiles */}
      <View style={styles.section}>
        <AppText style={styles.sectionTitle}>Quick actions</AppText>
        <View style={styles.quickRow}>
          <Tile compact icon={CalendarDays} label="Gigs history" hint="Booked shifts" onPress={() => go('ShiftSlots')} />
          <Tile compact icon={Wallet} label="Trips history" hint="Earnings ledger" onPress={() => go('Payouts')} />
          <Tile compact icon={Gift} label="Your offers" hint="Incentives" onPress={() => go('Incentives')} />
        </View>
      </View>

      <View style={styles.section}>
        <View style={styles.tileGrid}>
          <Tile icon={User} label="My Profile" hint="Identity & vehicle" onPress={() => go('EditProfile')} />
          <Tile icon={Banknote} label="Floating Cash" hint="COD in hand" onPress={() => setCash(true)} />
          <Tile icon={MessageCircle} label="Order Issues" hint="Report a problem" onPress={() => go('Support')} />
          <Tile icon={Inbox} label="Inbox" hint="Alerts & updates" onPress={() => go('Notifications')} />
        </View>
      </View>

      {/* Refer & Earn tonal band */}
      <Pressable
        onPress={() => setRefer(true)}
        style={styles.referBand}
        accessibilityRole="button"
        accessibilityLabel="Refer and earn"
      >
        <Gift size={ms(18)} color={C.brand} strokeWidth={2.1} />
        <View style={styles.rowBody}>
          <AppText style={styles.referBandTitle}>Refer &amp; Earn</AppText>
          <AppText style={styles.rowValue}>Invite riders and earn rewards</AppText>
        </View>
        <ChevronRight size={ms(16)} color={C.brand} />
      </Pressable>

      {/* Fleet coach / videos / benefits / assets / agreement — real backend content only */}
      {fleetCoach || hasVideos || enabledBenefits.length > 0 || assets.length > 0 || agreements.length > 0 ? (
        <View style={styles.section}>
          <AppText style={styles.sectionTitle}>For you</AppText>
          <View style={styles.card}>
            {fleetCoach ? (
              <Row
                icon={ShieldCheck}
                label={`Fleet coach${fleetCoach.name ? ` · ${fleetCoach.name}` : ''}`}
                value={fleetCoach.phone ? 'Call' : undefined}
                onPress={fleetCoach.phone ? () => void Linking.openURL(`tel:${fleetCoach.phone}`) : undefined}
              />
            ) : null}
            {hasVideos && watchVideoUrl ? (
              <Row icon={FileText} label="Videos for you" onPress={() => void openTrustedUrl(watchVideoUrl)} />
            ) : null}
            {enabledBenefits.map((benefit) => (
              <Row
                key={benefit.key}
                icon={ShieldCheck}
                label={benefit.title}
                value={benefit.description}
                onPress={
                  typeof benefit.config?.url === 'string' && /^https?:\/\//.test(benefit.config.url)
                    ? () => void openTrustedUrl(benefit.config.url as string)
                    : undefined
                }
              />
            ))}
            {assets.length > 0 ? (
              <Row
                icon={Inbox}
                label="Assets"
                value={`${assets.length}`}
                onPress={() =>
                  setListModal({
                    title: 'Your assets',
                    rows: assets.map((a) => ({
                      id: a.id,
                      title: a.name,
                      sub: [a.kind, a.details, a.assignedAt].filter(Boolean).join(' · ') || undefined,
                    })),
                  })
                }
              />
            ) : null}
            {agreements.length > 0 ? (
              <Row
                icon={FileText}
                label="Agreements"
                value={`${agreements.length}`}
                onPress={() =>
                  setListModal({
                    title: 'Your agreements',
                    rows: agreements.map((a) => ({
                      id: a.id,
                      title: a.title,
                      sub: a.signedAt ? `Signed ${a.signedAt}` : undefined,
                      url: a.pdfUrl,
                    })),
                  })
                }
              />
            ) : null}
          </View>
        </View>
      ) : null}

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
            <CalendarDays size={ms(13)} color={C.onBrand} strokeWidth={2.2} />
            <AppText style={styles.slotCtaText}>Book Hourly Slots</AppText>
          </Pressable>
        </View>
        {bookedSlots.length > 0 ? (
          <View style={styles.card}>
            <View style={styles.slotList}>
              {bookedSlots.map((slot) => (
                <View key={`${slot.date}-${slot.hour}`} style={styles.slotRow}>
                  <View style={styles.slotBody}>
                    <AppText style={styles.slotLabel}>{slot.label}</AppText>
                    <AppText style={styles.slotTime}>{formatISTDateLong(slot.date)}</AppText>
                  </View>
                  <View style={[styles.slotBook, styles.slotBookOn]}>
                    <AppText style={[styles.slotBookText, styles.slotBookTextOn]}>Booked</AppText>
                  </View>
                </View>
              ))}
            </View>
          </View>
        ) : (
          <View style={styles.emptyCard}>
            <CalendarDays size={ms(18)} color={C.inkSubtle} strokeWidth={1.8} />
            <AppText style={styles.emptyTitle}>No shifts booked yet</AppText>
            <AppText style={styles.emptyBody}>Book an hourly slot to go online.</AppText>
          </View>
        )}
      </View>

      {/* Offers & incentives */}
      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <AppText style={styles.sectionTitle}>Offers & Incentives</AppText>
          <Gift size={ms(16)} color={C.inkSubtle} strokeWidth={2} />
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
                    {locked ? <Lock size={ms(11)} color={C.inkSubtle} /> : <ShieldCheck size={ms(11)} color={C.success} />}
                  </View>
                );
              })}
            </View>
          </View>
        ) : incentives?.restricted ? (
          <View style={styles.emptyCard}>
            <Lock size={ms(18)} color={C.inkSubtle} strokeWidth={1.8} />
            <AppText style={styles.emptyTitle}>Incentives paused</AppText>
            <AppText style={styles.emptyBody}>Talk to your hub about the active restriction.</AppText>
          </View>
        ) : (
          <View style={styles.emptyCard}>
            <Gift size={ms(18)} color={C.inkSubtle} strokeWidth={1.8} />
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
          <Row icon={Gift} label="Incentives & offers" onPress={() => go('Incentives')} />
          <Row icon={MessageCircle} label="Help centre" onPress={() => go('Support')} />
          <Row icon={Inbox} label="Support tickets" onPress={() => go('SupportTickets')} />
          <Row icon={FileText} label="Legal" onPress={() => setLegal(true)} />
          <Row icon={Settings} label="App settings" onPress={() => go('Settings')} />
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
                <X size={ms(20)} color={C.inkMuted} />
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

      {/* Assets / agreements list modal */}
      <Modal visible={listModal !== null} transparent animationType="fade" onRequestClose={() => setListModal(null)}>
        <View style={styles.modalScrim}>
          <View style={styles.modalCard}>
            <View style={styles.modalHead}>
              <AppText style={styles.modalTitle}>{listModal?.title ?? ''}</AppText>
              <Pressable onPress={() => setListModal(null)} hitSlop={12} accessibilityLabel="Close">
                <X size={ms(20)} color={C.inkMuted} />
              </Pressable>
            </View>
            {listModal?.rows.length ? (
              listModal.rows.map((item) => (
                <Pressable
                  key={item.id}
                  disabled={!item.url}
                  onPress={() => item.url && /^https?:\/\//.test(item.url) && void openTrustedUrl(item.url)}
                  style={styles.listRow}
                >
                  <View style={styles.rowBody}>
                    <AppText style={styles.rowLabel}>{item.title}</AppText>
                    {item.sub ? <AppText style={styles.rowValue}>{item.sub}</AppText> : null}
                  </View>
                  {item.url ? <ChevronRight size={ms(16)} color={C.inkSubtle} /> : null}
                </Pressable>
              ))
            ) : (
              <AppText style={styles.rowValue}>Nothing here yet.</AppText>
            )}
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
                <X size={ms(20)} color={C.inkMuted} />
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
                <X size={ms(20)} color={C.inkMuted} />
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
                placeholderTextColor={C.inkSubtle}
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

const makeStyles = (C: CockpitPalette) => StyleSheet.create({
  section: { paddingHorizontal: hs(20), marginTop: vs(24) },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: vs(8) },
  sectionTitle: { ...CT_TYPE.micro, color: C.inkMuted, letterSpacing: 1.1, textTransform: 'uppercase', marginBottom: 8 },
  slotCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(5),
    paddingHorizontal: hs(10),
    paddingVertical: vs(6),
    borderRadius: CT_RADIUS.pill,
    backgroundColor: C.brand,
  },
  slotCtaText: { ...CT_TYPE.micro, color: C.onBrand },
  codeChip: {
    alignSelf: 'stretch',
    alignItems: 'center',
    gap: vs(4),
    paddingVertical: vs(12),
    borderRadius: CT_RADIUS.sm,
    backgroundColor: C.brandSoft,
    marginBottom: vs(12),
  },
  codeChipLabel: { ...CT_TYPE.micro, color: C.inkMuted },
  codeChipValue: { ...CT_TYPE.title, color: C.brand, letterSpacing: 2 },
  applyRow: { flexDirection: 'row', gap: hs(8), alignSelf: 'stretch', marginBottom: vs(12) },
  applyInput: {
    flex: 1,
    height: vs(42),
    borderRadius: CT_RADIUS.sm,
    backgroundColor: C.canvas,
    paddingHorizontal: hs(12),
    color: C.ink,
    ...CT_TYPE.strong,
  },
  applyBtn: {
    height: vs(42),
    paddingHorizontal: hs(16),
    borderRadius: CT_RADIUS.sm,
    backgroundColor: C.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyBtnText: { ...CT_TYPE.label, color: C.onBrand },

  profileCard: { flexDirection: 'row', gap: hs(12), paddingVertical: vs(8) },
  avatarBig: { width: ms(54), height: ms(54), borderRadius: ms(27), backgroundColor: C.brand, alignItems: 'center', justifyContent: 'center' },
  avatarBigText: { ...CT_TYPE.title, color: C.onBrand },
  profileBody: { flex: 1, minWidth: 0 },
  profileName: { ...CT_TYPE.title, color: C.ink },
  profileRole: { ...CT_TYPE.micro, color: C.inkMuted, marginTop: vs(2) },
  profileStats: { flexDirection: 'row', flexWrap: 'wrap', gap: hs(10), marginTop: vs(8) },
  profileStat: { flexDirection: 'row', alignItems: 'center', gap: hs(3) },
  profileStatText: { ...CT_TYPE.micro, color: C.inkMuted },

  quickRow: { flexDirection: 'row', gap: hs(8) },
  quickTile: { flex: 1 },
  tileGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: hs(10) },
  tile: { width: '48.4%', backgroundColor: C.card, borderRadius: CT_RADIUS.lg, padding: hs(14), minHeight: 88 },
  quickRowTile: { flex: 1, backgroundColor: C.card, borderRadius: CT_RADIUS.lg, padding: hs(10), minHeight: 92 },
  tileIcon: { width: ms(34), height: ms(34), borderRadius: ms(17), backgroundColor: C.brandSoft, alignItems: 'center', justifyContent: 'center', marginBottom: vs(8) },
  tileLabel: { ...CT_TYPE.label, color: C.ink },
  tileHint: { ...CT_TYPE.micro, color: C.inkSubtle, marginTop: vs(2) },

  referBand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    marginHorizontal: hs(20),
    marginTop: vs(24),
    backgroundColor: C.warningSoft,
    borderRadius: CT_RADIUS.lg,
    paddingHorizontal: hs(14),
    minHeight: 56,
  },
  referBandTitle: { ...CT_TYPE.strong, color: C.ink },

  card: { backgroundColor: C.card, borderRadius: CT_RADIUS.lg, overflow: 'hidden' },
  slotList: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.hairline },
  slotRow: { flexDirection: 'row', alignItems: 'center', gap: hs(10), paddingHorizontal: hs(14), paddingVertical: vs(11), borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.hairline },
  slotBody: { flex: 1 },
  slotLabel: { ...CT_TYPE.strong, color: C.ink },
  slotTime: { ...CT_TYPE.micro, color: C.inkSubtle, marginTop: vs(2) },
  slotBook: { paddingHorizontal: hs(12), paddingVertical: vs(5), borderRadius: CT_RADIUS.pill, backgroundColor: C.brandSoft },
  slotBookOn: { backgroundColor: C.successSoft },
  slotBookText: { ...CT_TYPE.micro, color: C.brand },
  slotBookTextOn: { color: C.successStrong },

  incHead: { flexDirection: 'row', justifyContent: 'space-between', padding: hs(14) },
  incTitle: { ...CT_TYPE.strong, color: C.ink },
  incSub: { ...CT_TYPE.micro, color: C.inkSubtle, marginTop: vs(2) },
  incMax: { ...CT_TYPE.title, color: C.brand },
  tierRow: { flexDirection: 'row', gap: hs(6), paddingHorizontal: hs(12), paddingBottom: hs(12) },
  tier: { flex: 1, alignItems: 'center', gap: vs(4) },
  tierReward: { backgroundColor: C.brandSoft, borderRadius: CT_RADIUS.sm, paddingVertical: vs(5), width: '100%', alignItems: 'center' },
  tierRewardText: { ...CT_TYPE.micro, color: C.brand },
  tierTrips: { ...CT_TYPE.micro, color: C.inkMuted },

  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    paddingHorizontal: hs(14),
    minHeight: 52,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: C.hairline,
  },
  rowBody: { flex: 1, minWidth: 0 },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: hs(10), paddingVertical: vs(12), minHeight: 48, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.hairline },
  rowIcon: { width: ms(30), height: ms(30), borderRadius: ms(15), backgroundColor: C.canvas, alignItems: 'center', justifyContent: 'center' },
  rowLabel: { ...CT_TYPE.body, color: C.ink, flex: 1 },
  rowValue: { ...CT_TYPE.micro, color: C.inkSubtle },

  emptyCard: { alignItems: 'center', paddingVertical: vs(24), paddingHorizontal: hs(20), gap: vs(6) },
  emptyTitle: { ...CT_TYPE.strong, color: C.ink },
  emptyBody: { ...CT_TYPE.caption, color: C.inkMuted, textAlign: 'center' },
  footer: { ...CT_TYPE.micro, color: C.inkSubtle, textAlign: 'center', marginBottom: vs(8) },

  modalScrim: { flex: 1, backgroundColor: 'rgba(15,23,42,0.5)', justifyContent: 'center', paddingHorizontal: hs(24) },
  modalCard: { backgroundColor: C.card, borderRadius: CT_RADIUS.xl, padding: hs(20) },
  modalHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: vs(12) },
  modalTitle: { ...CT_TYPE.title, color: C.ink },
  cashValue: { ...CT_TYPE.display, color: C.ink },
  cashHint: { ...CT_TYPE.caption, color: C.inkMuted, marginTop: vs(2) },
  cashNote: { backgroundColor: C.warningSoft, borderRadius: CT_RADIUS.md, padding: hs(12), marginTop: vs(14) },
  cashNoteText: { ...CT_TYPE.caption, color: C.warningInk },
  modalDone: { marginTop: vs(16), height: ms(46), borderRadius: CT_RADIUS.md, backgroundColor: C.brand, alignItems: 'center', justifyContent: 'center' },
  modalDoneText: { ...CT_TYPE.strong, color: C.onBrand },
  referBody: { ...CT_TYPE.body, color: C.inkMuted },
});
