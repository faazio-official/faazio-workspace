import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Animated,
  Easing,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type StyleProp,
  type RefreshControlProps,
  type ViewStyle,
} from 'react-native';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Bell,
  ChevronRight,
  CircleHelp,
  Radio,
  ShieldAlert,
  Wallet,
  X,
  type LucideIcon,
} from 'lucide-react-native';
import AppText from '@/components/AppText';
import { DELIVERY_TABS } from './tabDefs';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { deliveryNavigationRef } from '@/features/delivery-partner/navigationRef';
import { toggleDeliveryOnline } from '@/features/delivery-partner/availability';
import { useCockpitStore } from '@/state/deliveryCockpitStore';
import { formatKm, formatEta } from '@/features/delivery-partner/routeGeometry';
import { hudLabel, initials, orderStage, isActiveOrder } from './stage';
import { COCKPIT, CT_RADIUS, CT_SHADOW, CT_TYPE, NUMERAL } from './theme/tokens';
import { hs, ms, vs } from '@/utils/responsive';

/** `HH:MM` duty clock from a worked-seconds base plus the live tick while online. */
function formatDuty(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function useDutyClock(online: boolean): number {
  const shiftBase = useCockpitStore((s) => s.shift?.onlineSecondsToday ?? 0);
  const loadedAt = useCockpitStore((s) => s.lastLoadedAt);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!online) return undefined;
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [online]);
  return useMemo(() => {
    const elapsed = online && loadedAt > 0 ? Math.max(0, Math.floor((Date.now() - loadedAt) / 1000)) : 0;
    // `tick` keeps the memo dirty every second without recomputing on unrelated renders.
    void tick;
    return shiftBase + elapsed;
  }, [shiftBase, loadedAt, online, tick]);
}

function PulseDot({ color, size = 8 }: { color: string; size?: number }) {
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(pulse, {
        toValue: 1,
        duration: 1400,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View
        style={{
          position: 'absolute',
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: color,
          opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.5, 0] }),
          transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 2.4] }) }],
        }}
      />
      <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />
    </View>
  );
}

function SosModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalScrim}>
        <View style={styles.modalCard}>
          <View style={styles.modalHead}>
            <View style={styles.sosIcon}>
              <ShieldAlert size={ms(20)} color={COCKPIT.danger} strokeWidth={2.2} />
            </View>
            <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
              <X size={ms(20)} color={COCKPIT.inkMuted} />
            </Pressable>
          </View>
          <AppText style={styles.modalTitle}>Emergency assistance</AppText>
          <AppText style={styles.modalBody}>
            Stop somewhere safe. For an immediate emergency, call emergency services.
          </AppText>
          <Pressable
            onPress={() => void Linking.openURL('tel:112').catch(() => undefined)}
            style={styles.sosCall}
            accessibilityRole="button"
            accessibilityLabel="Call 112"
          >
            <AppText style={styles.sosCallText}>Call 112</AppText>
          </Pressable>
          <AppText style={styles.modalHint}>
            This opens your phone dialler. It does not send a location or dispatch assistance.
          </AppText>
        </View>
      </View>
    </Modal>
  );
}

/** Tier 1 utility panel + Tier 2 title bar. Sticky because it sits outside the screen scroll. */
export function CockpitHeader({
  title,
  right,
  onZonePress,
}: {
  title: string;
  right?: React.ReactNode;
  onZonePress?: () => void;
}) {
  const insets = useSafeAreaInsets();
  const rider = useDeliveryPartnerStore((s) => s.rider);
  const online = useDeliveryPartnerStore((s) => s.online);
  const unread = useDeliveryPartnerStore((s) => s.unread);
  const [busy, setBusy] = useState(false);
  const [sos, setSos] = useState(false);
  const duty = useDutyClock(online);

  const toggle = useCallback(async () => {
    setBusy(true);
    try {
      await toggleDeliveryOnline(!online);
    } catch (err) {
      Alert.alert(
        'Could not change availability',
        err instanceof Error ? err.message : 'Please try again.',
      );
    } finally {
      setBusy(false);
    }
  }, [online]);

  const go = useCallback((route: string) => {
    if (!deliveryNavigationRef.isReady()) return;
    deliveryNavigationRef.navigate(route as never);
  }, []);

  return (
    <View style={{ backgroundColor: COCKPIT.card }}>
      <View style={[styles.utility, { paddingTop: insets.top + vs(8) }]}>
        <Pressable
          onPress={toggle}
          disabled={busy}
          accessibilityRole="switch"
          accessibilityState={{ checked: online }}
          accessibilityLabel={online ? 'Go offline' : 'Go online'}
          style={[
            styles.duty,
            { backgroundColor: online ? COCKPIT.success : COCKPIT.canvas },
          ]}
        >
          {online ? <PulseDot color={COCKPIT.onBrand} size={ms(7)} /> : <View style={styles.offDot} />}
          <AppText style={[styles.dutyLabel, { color: online ? COCKPIT.onBrand : COCKPIT.inkMuted }]}>
            {online ? 'Online' : 'Offline'}
          </AppText>
          {online ? <AppText style={styles.dutyClock}>{formatDuty(duty)}</AppText> : null}
        </Pressable>

        <View style={styles.utilityRight}>
          <Pressable onPress={() => setSos(true)} style={styles.sosButton} hitSlop={6} accessibilityLabel="SOS">
            <ShieldAlert size={ms(17)} color={COCKPIT.warning} strokeWidth={2.2} />
          </Pressable>
          <Pressable onPress={() => go('Notifications')} style={styles.iconButton} accessibilityLabel="Notifications">
            <Bell size={ms(18)} color={COCKPIT.ink} strokeWidth={1.9} />
            {unread > 0 ? (
              <View style={styles.badge}>
                <AppText style={styles.badgeText}>{unread > 9 ? '9+' : unread}</AppText>
              </View>
            ) : null}
          </Pressable>
          <Pressable onPress={() => go('Support')} style={styles.iconButton} accessibilityLabel="Help">
            <CircleHelp size={ms(18)} color={COCKPIT.ink} strokeWidth={1.9} />
          </Pressable>
          <Pressable
            onPress={() => deliveryNavigationRef.isReady() && deliveryNavigationRef.navigate('Main', { screen: 'More' })}
            style={styles.avatar}
            accessibilityLabel="Partner profile"
          >
            <AppText style={styles.avatarText}>{initials(rider?.fullName)}</AppText>
          </Pressable>
        </View>
      </View>

      <View style={styles.titleBar}>
        <AppText style={styles.screenTitle} numberOfLines={1}>{title}</AppText>
        {right ?? null}
        {onZonePress && !right ? (
          <Pressable onPress={onZonePress} style={styles.zoneAction} accessibilityRole="button">
            <AppText style={styles.zoneActionText} numberOfLines={1}>
              {rider?.hubZone || 'Zone'}
            </AppText>
            <ChevronRight size={ms(15)} color={COCKPIT.brand} strokeWidth={2.2} />
          </Pressable>
        ) : null}
      </View>

      <SosModal visible={sos} onClose={() => setSos(false)} />
    </View>
  );
}

/** Sticky header + scrolling body. Every tab is a `CockpitScreen`. */
export function CockpitScreen({
  title,
  right,
  onZonePress,
  children,
  contentStyle,
  refreshControl,
}: {
  title: string;
  right?: React.ReactNode;
  onZonePress?: () => void;
  children: React.ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
  refreshControl?: React.ReactElement<RefreshControlProps>;
}) {
  return (
    <View style={styles.screen}>
      <CockpitHeader title={title} right={right} onZonePress={onZonePress} />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, contentStyle]}
        showsVerticalScrollIndicator={false}
        refreshControl={refreshControl}
      >
        {children}
      </ScrollView>
    </View>
  );
}

function ActiveOrderHud() {
  const orders = useCockpitStore((s) => s.orders);
  const active = orders.find((o) => isActiveOrder(o));
  if (!active) return null;
  const info = hudLabel(active);
  const alertRto = info.stage === 'rto_initiated';
  return (
    <Pressable
      onPress={() =>
        deliveryNavigationRef.isReady() &&
        deliveryNavigationRef.navigate('OrderDetails', { orderId: active.orderId })
      }
      style={[styles.hud, { backgroundColor: alertRto ? COCKPIT.warning : COCKPIT.hud }]}
      accessibilityRole="button"
      accessibilityLabel={`Active order: ${info.subtitle}. View`}
    >
      <View style={styles.hudLeft}>
        <View style={styles.hudTopRow}>
          <AppText style={styles.hudStage} numberOfLines={1}>
            {alertRto ? 'RETURN TO STORE' : info.title.toUpperCase()}
          </AppText>
          <View style={styles.hudMeta}>
            <AppText style={styles.hudMetaText}>{formatKm(active.totalDistanceMeters)}</AppText>
            <AppText style={styles.hudDot}>·</AppText>
            <AppText style={styles.hudMetaText}>{formatEta(active.estimatedDurationSeconds)}</AppText>
          </View>
        </View>
        <AppText style={styles.hudSubtitle} numberOfLines={1}>{info.subtitle}</AppText>
      </View>
      <View style={styles.hudCta}>
        <AppText style={styles.hudCtaText}>View</AppText>
        <ChevronRight size={ms(15)} color={COCKPIT.onBrand} strokeWidth={2.4} />
      </View>
    </Pressable>
  );
}

const TABS = DELIVERY_TABS;
/** 3-tab bottom bar with the persistent active-order HUD pill above it. */
export function CockpitTabBar({ state, navigation }: BottomTabBarProps) {
  return (
    <View style={styles.tabShell}>
      <ActiveOrderHud />
      <View style={styles.tabRow}>
        {state.routes.map((route, index) => {
          const focused = state.index === index;
          const tab = TABS.find((t) => t.name === route.name) ?? TABS[2];
          const Icon = tab.icon;
          const onPress = () => {
            const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
            if (!focused && !event.defaultPrevented) navigation.navigate(route.name);
          };
          return (
            <Pressable
              key={route.key}
              onPress={onPress}
              style={styles.tabItem}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={tab.label}
            >
              <Icon
                size={ms(21)}
                color={focused ? COCKPIT.brand : COCKPIT.inkSubtle}
                strokeWidth={focused ? 2.4 : 1.9}
              />
              <AppText style={[styles.tabLabel, focused ? styles.tabLabelActive : null]}>
                {tab.label}
              </AppText>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COCKPIT.canvas },
  scroll: { flex: 1 },
  scrollContent: { paddingBottom: vs(28) },

  utility: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: hs(16),
    paddingBottom: vs(8),
  },
  duty: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(6),
    height: ms(34),
    paddingHorizontal: hs(12),
    borderRadius: CT_RADIUS.pill,
  },
  dutyLabel: { ...CT_TYPE.strong, fontSize: ms(12) },
  dutyClock: { ...CT_TYPE.micro, color: 'rgba(255,255,255,0.9)', ...NUMERAL },
  offDot: { width: ms(7), height: ms(7), borderRadius: ms(4), backgroundColor: COCKPIT.inkSubtle },
  utilityRight: { flexDirection: 'row', alignItems: 'center', gap: hs(6) },
  sosButton: {
    width: ms(34),
    height: ms(34),
    borderRadius: ms(17),
    backgroundColor: COCKPIT.warningSoft,
    borderWidth: 1,
    borderColor: COCKPIT.warning,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconButton: {
    width: ms(34),
    height: ms(34),
    borderRadius: ms(17),
    backgroundColor: COCKPIT.card,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    position: 'absolute',
    top: -ms(3),
    right: -ms(3),
    minWidth: ms(16),
    height: ms(16),
    paddingHorizontal: ms(3),
    borderRadius: ms(8),
    backgroundColor: COCKPIT.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { ...CT_TYPE.micro, fontSize: ms(9), lineHeight: ms(11), color: COCKPIT.onBrand },
  avatar: {
    width: ms(34),
    height: ms(34),
    borderRadius: ms(17),
    backgroundColor: COCKPIT.brandSoft,
    borderWidth: 2,
    borderColor: COCKPIT.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { ...CT_TYPE.strong, fontSize: ms(11), color: COCKPIT.brand },

  titleBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: ms(46),
    paddingHorizontal: hs(16),
    paddingBottom: vs(10),
    borderBottomWidth: 1,
    borderBottomColor: COCKPIT.border,
    backgroundColor: COCKPIT.card,
  },
  screenTitle: { ...CT_TYPE.title, color: COCKPIT.ink, flexShrink: 1 },
  zoneAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(2),
    maxWidth: '58%',
  },
  zoneActionText: { ...CT_TYPE.label, color: COCKPIT.brand },

  modalScrim: { flex: 1, backgroundColor: 'rgba(15,23,42,0.5)', justifyContent: 'center', paddingHorizontal: hs(24) },
  modalCard: { backgroundColor: COCKPIT.card, borderRadius: CT_RADIUS.xl, padding: hs(20) },
  modalHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sosIcon: {
    width: ms(40),
    height: ms(40),
    borderRadius: ms(20),
    backgroundColor: COCKPIT.dangerSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalTitle: { ...CT_TYPE.title, color: COCKPIT.ink, marginTop: vs(14) },
  modalBody: { ...CT_TYPE.body, color: COCKPIT.inkMuted, marginTop: vs(6) },
  sosCall: {
    marginTop: vs(16),
    height: ms(48),
    borderRadius: CT_RADIUS.md,
    backgroundColor: COCKPIT.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sosCallText: { ...CT_TYPE.strong, color: COCKPIT.onBrand },
  modalHint: { ...CT_TYPE.caption, color: COCKPIT.inkSubtle, marginTop: vs(10) },

  tabShell: {
    backgroundColor: COCKPIT.card,
    borderTopWidth: 1,
    borderTopColor: COCKPIT.border,
    paddingHorizontal: hs(12),
    paddingTop: vs(8),
  },
  tabRow: { flexDirection: 'row', alignItems: 'center', paddingBottom: vs(6) },
  tabItem: { flex: 1, alignItems: 'center', gap: vs(3), paddingVertical: vs(4) },
  tabLabel: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle },
  tabLabelActive: { color: COCKPIT.brand, fontFamily: CT_TYPE.strong.fontFamily },

  hud: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: hs(10),
    paddingHorizontal: hs(14),
    paddingVertical: vs(10),
    borderRadius: CT_RADIUS.lg,
    marginBottom: vs(8),
    ...CT_SHADOW.raised,
  },
  hudLeft: { flex: 1, minWidth: 0 },
  hudTopRow: { flexDirection: 'row', alignItems: 'center', gap: hs(8) },
  hudStage: { ...CT_TYPE.micro, color: COCKPIT.onBrand, letterSpacing: 0.3, flexShrink: 1 },
  hudMeta: { flexDirection: 'row', alignItems: 'center', gap: hs(3) },
  hudMetaText: { ...CT_TYPE.micro, color: 'rgba(255,255,255,0.85)' },
  hudDot: { ...CT_TYPE.micro, color: 'rgba(255,255,255,0.6)' },
  hudSubtitle: { ...CT_TYPE.label, color: COCKPIT.onBrand, marginTop: vs(2) },
  hudCta: { flexDirection: 'row', alignItems: 'center', gap: hs(1) },
  hudCtaText: { ...CT_TYPE.strong, color: COCKPIT.onBrand, fontSize: ms(12) },
});
