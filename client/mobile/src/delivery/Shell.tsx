import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Image,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type StyleProp,
  type RefreshControlProps,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { ChevronLeft, ChevronRight, CircleHelp, Siren } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { gateway } from '@/services/api/GatewayClient';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { deliveryNavigationRef } from '@/features/delivery-partner/navigationRef';
import { toggleDeliveryOnline } from '@/features/delivery-partner/availability';
import { useCockpitStore } from '@/state/deliveryCockpitStore';
import { formatKm, formatEta } from '@/features/delivery-partner/routeGeometry';
import { hudLabel, initials, isActiveOrder } from './stage';
import { CT_RADIUS, CT_TOUCH, CT_TYPE, NUMERAL } from './theme/tokens';
import { useCockpitColors } from './theme/themeStore';
import { DELIVERY_TABS } from './tabDefs';
import { hs, ms, vs } from '@/utils/responsive';

const HEADER_HEIGHT = ms(56);
const TOGGLE_W = ms(104);
const TOGGLE_H = ms(42);
const KNOB = ms(22);
const KNOB_PAD = ms(4);
const KNOB_TRAVEL = TOGGLE_W - KNOB_PAD * 2 - KNOB;

function go(route: string) {
  if (!deliveryNavigationRef.isReady()) return;
  deliveryNavigationRef.navigate(route as never);
}

/**
 * Offline / Online pill toggle.
 * Optimistic: flips to green immediately with a centred spinner while the availability request
 * is in flight, then springs back to Offline if the gateway rejects (gate sheet opens on its
 * own — no duplicate Alert from here).
 */
function OnlineToggle({ compact = false }: { compact?: boolean }) {
  const C = useCockpitColors();
  const online = useDeliveryPartnerStore((s) => s.online);
  const [pending, setPending] = useState<boolean | null>(null);
  const visualOn = pending ?? online;
  const knobX = useRef(new Animated.Value(visualOn ? 1 : 0)).current;

  useEffect(() => {
    Animated.spring(knobX, {
      toValue: visualOn ? 1 : 0,
      useNativeDriver: true,
      damping: 18,
      stiffness: 200,
      mass: 0.8,
    }).start();
  }, [visualOn, knobX]);

  const toggle = useCallback(async () => {
    if (pending !== null) return;
    const next = !online;
    setPending(next);
    try {
      await toggleDeliveryOnline(next);
    } catch (err) {
      // The gateway threw (permission denied, network): snap back and explain once.
      setPending(null);
      Alert.alert(
        'Could not change availability',
        err instanceof Error ? err.message : 'Please try again.',
      );
      return;
    }
    // A gate rejection resolves without flipping the store — pending clears and the knob springs
    // back to the real `online` value while the gate sheet is already on screen.
    setPending(null);
  }, [online, pending]);

  const busy = pending !== null;
  const translateX = knobX.interpolate({ inputRange: [0, 1], outputRange: [0, KNOB_TRAVEL] });

  return (
    <Pressable
      onPress={toggle}
      disabled={busy}
      accessibilityRole="switch"
      accessibilityState={{ checked: visualOn, busy }}
      accessibilityLabel={visualOn ? 'Go offline' : 'Go online'}
      hitSlop={8}
      style={[
        styles.toggle,
        compact ? styles.toggleCompact : null,
        { backgroundColor: visualOn ? C.success : C.card },
      ]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={C.onBrand} style={StyleSheet.absoluteFill} />
      ) : (
        <>
          <AppText
            style={[styles.toggleLabel, { color: visualOn ? C.onBrand : C.ink }]}
            numberOfLines={1}
          >
            {visualOn ? 'Online' : 'Offline'}
          </AppText>
          <Animated.View
            style={[
              styles.knob,
              compact ? styles.knobCompact : null,
              { backgroundColor: visualOn ? C.onBrand : C.inkSubtle, transform: [{ translateX }] },
            ]}
          />
        </>
      )}
    </Pressable>
  );
}

function CircleButton({
  label,
  onPress,
  bg,
  children,
}: {
  label: string;
  onPress: () => void;
  bg: string;
  children: React.ReactNode;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.circleBtn,
        { backgroundColor: bg, opacity: pressed ? 0.7 : 1 },
      ]}
    >
      {children}
    </Pressable>
  );
}

/** Rider avatar: real profile photo from `/delivery/me/avatar`, initials fallback if absent/error. */
function RiderAvatar({ onPress }: { onPress: () => void }) {
  const C = useCockpitColors();
  const rider = useDeliveryPartnerStore((s) => s.rider);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    void gateway
      .getDeliveryAvatar()
      .then((res) => {
        if (cancelled) return;
        setPhotoUrl(res.avatarUrl && /^https?:\/\//.test(res.avatarUrl) ? res.avatarUrl : null);
      })
      .catch(() => {
        if (!cancelled) setPhotoUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [rider?.riderId]);

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Partner profile"
      style={({ pressed }) => [
        styles.avatar,
        { backgroundColor: C.brandSoft, opacity: pressed ? 0.75 : 1 },
      ]}
    >
      {photoUrl && !failed ? (
        <Image source={{ uri: photoUrl }} style={styles.avatarImg} onError={() => setFailed(true)} />
      ) : (
        <AppText style={[styles.avatarText, { color: C.brand }]}>
          {initials(rider?.fullName)}
        </AppText>
      )}
    </Pressable>
  );
}

/**
 * ONE slim top bar shared by every delivery screen. No bottom box border: on the Feed root it is
 * a transparent floating strip over the full-bleed map; elsewhere it sits on the flat canvas and
 * gains a subtle hairline only once the body scrolls.
 */
export function CockpitHeader({
  title,
  onBack,
  isFeedRoot = false,
  showActions = true,
  floating = false,
  showDivider = false,
  right,
}: {
  title: string;
  onBack?: () => void;
  isFeedRoot?: boolean;
  showActions?: boolean;
  floating?: boolean;
  showDivider?: boolean;
  right?: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const C = useCockpitColors();

  const openSos = useCallback(() => {
    Alert.alert('Emergency SOS', 'Call the Faazio partner emergency line now?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Call 112', style: 'destructive', onPress: () => void Linking.openURL('tel:112') },
    ]);
  }, []);

  return (
    <View
      style={[
        styles.header,
        floating ? styles.headerFloating : { backgroundColor: C.canvas },
        { paddingTop: insets.top },
      ]}
    >
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          {isFeedRoot ? (
            <OnlineToggle />
          ) : (
            <>
              <Pressable
                onPress={onBack ?? (() => go('Main'))}
                accessibilityRole="button"
                accessibilityLabel="Back"
                style={styles.backBtn}
              >
                <ChevronLeft size={ms(24)} color={C.ink} strokeWidth={2.2} />
              </Pressable>
              <AppText style={[styles.title, { color: C.ink }]} numberOfLines={1}>
                {title}
              </AppText>
            </>
          )}
        </View>
        <View style={styles.headerRight}>
          {right}
          {showActions ? (
            <>
              <CircleButton
                label="Emergency SOS"
                onPress={openSos}
                bg={floating ? C.card : C.dangerSoft}
              >
                <Siren size={ms(19)} color={C.danger} strokeWidth={2} />
              </CircleButton>
              <CircleButton label="Help" onPress={() => go('Support')} bg={C.card}>
                <CircleHelp size={ms(20)} color={C.ink} strokeWidth={1.9} />
              </CircleButton>
              <RiderAvatar onPress={() => go('More')} />
            </>
          ) : null}
        </View>
      </View>
      {showDivider && !floating ? (
        <View style={[styles.headerHairline, { backgroundColor: C.hairline }]} />
      ) : null}
    </View>
  );
}

/** Flat-canvas screen shell: header + scrolling body on the 20dp outer keyline. */
export function CockpitScreen({
  title,
  onBack,
  isFeedRoot = false,
  showActions = true,
  right,
  children,
  contentStyle,
  refreshControl,
  scrollable = true,
}: {
  title: string;
  onBack?: () => void;
  isFeedRoot?: boolean;
  showActions?: boolean;
  right?: React.ReactNode;
  children: React.ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
  refreshControl?: React.ReactElement<RefreshControlProps>;
  scrollable?: boolean;
}) {
  const C = useCockpitColors();
  const [scrolled, setScrolled] = useState(false);
  const body = scrollable ? (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={[styles.scrollContent, contentStyle]}
      showsVerticalScrollIndicator={false}
      refreshControl={refreshControl}
      scrollEventThrottle={16}
      onScroll={(e) => {
        const next = e.nativeEvent.contentOffset.y > 4;
        if (next !== scrolled) setScrolled(next);
      }}
    >
      {children}
    </ScrollView>
  ) : (
    <View style={[styles.scroll, contentStyle]}>{children}</View>
  );
  return (
    <View style={[styles.screen, { backgroundColor: C.canvas }]}>
      <CockpitHeader
        title={title}
        onBack={onBack}
        isFeedRoot={isFeedRoot}
        showActions={showActions}
        showDivider={scrolled}
        right={right}
      />
      {body}
    </View>
  );
}

function ActiveOrderHud() {
  const C = useCockpitColors();
  const orders = useCockpitStore((s) => s.orders);
  const active = orders.find((o) => isActiveOrder(o));
  if (!active) return null;
  const info = hudLabel(active);
  const alertRto = info.stage === 'rto_initiated';
  return (
    <Pressable
      onPress={() => {
        if (deliveryNavigationRef.isReady()) {
          deliveryNavigationRef.navigate('OrderDetails', { orderId: active.orderId });
        }
      }}
      style={[styles.hud, { backgroundColor: alertRto ? C.warning : C.hud }]}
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
        <ChevronRight size={ms(15)} color={C.onBrand} strokeWidth={2.4} />
      </View>
    </Pressable>
  );
}

const TABS = DELIVERY_TABS;

/** Flat 3-tab bottom bar (Feed · Pocket · Gigs) with the active-order HUD pill above it. */
export function CockpitTabBar({ state, navigation }: BottomTabBarProps) {
  const C = useCockpitColors();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.tabShell, { backgroundColor: C.card, paddingBottom: insets.bottom }]}>
      <View style={[styles.tabHairline, { backgroundColor: C.hairline }]} />
      <ActiveOrderHud />
      <View style={styles.tabRow}>
        {state.routes
          .filter((r) => TABS.some((t) => t.name === r.name))
          .map((route) => {
            const index = state.routes.findIndex((r) => r.key === route.key);
            const focused = state.index === index;
            const tab = TABS.find((t) => t.name === route.name) ?? TABS[0];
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
                  size={ms(22)}
                  color={focused ? C.ink : C.inkMuted}
                  strokeWidth={focused ? 2.4 : 1.8}
                />
                <AppText
                  style={[
                    styles.tabLabel,
                    { color: focused ? C.ink : C.inkMuted },
                    focused ? styles.tabLabelActive : null,
                  ]}
                >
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
  screen: { flex: 1 },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: hs(20), paddingBottom: vs(28) },

  header: { zIndex: 5 },
  headerFloating: { position: 'absolute', top: 0, left: 0, right: 0, backgroundColor: 'transparent' },
  headerRow: {
    minHeight: HEADER_HEIGHT,
    paddingHorizontal: hs(16),
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', flex: 1, gap: hs(8) },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: hs(8) },
  headerHairline: { height: StyleSheet.hairlineWidth },
  backBtn: {
    minWidth: CT_TOUCH,
    minHeight: CT_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: -hs(12),
  },
  title: { ...CT_TYPE.title, flexShrink: 1 },

  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: TOGGLE_W,
    height: TOGGLE_H,
    minHeight: 40,
    borderRadius: CT_RADIUS.pill,
    paddingHorizontal: KNOB_PAD,
  },
  toggleCompact: { width: ms(86), height: ms(34), minHeight: 34 },
  toggleLabel: { ...CT_TYPE.strong, fontSize: ms(13), marginLeft: hs(8) },
  knob: { width: KNOB, height: KNOB, borderRadius: KNOB / 2 },
  knobCompact: { width: ms(18), height: ms(18), borderRadius: ms(9) },

  circleBtn: {
    width: CT_TOUCH,
    height: CT_TOUCH,
    minWidth: 44,
    minHeight: 44,
    borderRadius: CT_TOUCH / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatar: {
    width: CT_TOUCH,
    height: CT_TOUCH,
    borderRadius: CT_TOUCH / 2,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarImg: { width: '100%', height: '100%' },
  avatarText: { ...CT_TYPE.strong, fontSize: ms(15) },

  tabShell: { paddingHorizontal: hs(8), paddingTop: vs(6) },
  tabHairline: { height: StyleSheet.hairlineWidth, marginBottom: vs(4) },
  tabRow: { flexDirection: 'row' },
  tabItem: {
    flex: 1,
    minHeight: CT_TOUCH + 8,
    alignItems: 'center',
    justifyContent: 'center',
    gap: vs(2),
  },
  tabLabel: { ...CT_TYPE.micro },
  tabLabelActive: { ...CT_TYPE.micro, fontFamily: CT_TYPE.strong.fontFamily },

  hud: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: CT_RADIUS.lg,
    paddingHorizontal: hs(14),
    paddingVertical: vs(10),
    marginBottom: vs(6),
    minHeight: CT_TOUCH,
  },
  hudLeft: { flex: 1, minWidth: 0, gap: vs(2) },
  hudTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: hs(8) },
  hudStage: { ...CT_TYPE.micro, color: '#FFFFFF', letterSpacing: 0.8 },
  hudMeta: { flexDirection: 'row', alignItems: 'center', gap: hs(4) },
  hudMetaText: { ...CT_TYPE.micro, color: 'rgba(255,255,255,0.85)', ...NUMERAL },
  hudDot: { ...CT_TYPE.micro, color: 'rgba(255,255,255,0.7)' },
  hudSubtitle: { ...CT_TYPE.caption, color: 'rgba(255,255,255,0.92)' },
  hudCta: { flexDirection: 'row', alignItems: 'center', gap: hs(2), marginLeft: hs(10) },
  hudCtaText: { ...CT_TYPE.label, color: '#FFFFFF' },
});
