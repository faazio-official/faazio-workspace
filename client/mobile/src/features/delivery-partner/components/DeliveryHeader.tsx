import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Linking, Pressable, StyleSheet, View } from 'react-native';
import { AlertTriangle, Bell } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { DP_TYPE } from '@/theme/deliveryTokens';
import { gateway } from '@/services/api/GatewayClient';
import { requestLocationPermission } from '@/services/location';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { hs, ms, vs } from '@/utils/responsive';
import { toggleDeliveryOnline } from '../availability';
import { deliveryNavigationRef } from '../navigationRef';
import { useLocationAvailability } from '../useLocationAvailability';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { CT_TOUCH, type CockpitPalette } from '@/delivery/theme/tokens';

/**
 * The rider cockpit's compact top bar: the Faazio mark, the live hub/zone line, the duty switch and
 * the unified alerts badge — plus a GPS warning the moment location stops working mid-shift, because
 * a rider who cannot be located is a rider dispatch cannot send work to.
 */
export function DeliveryHeader() {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const rider = useDeliveryPartnerStore((s) => s.rider);
  const online = useDeliveryPartnerStore((s) => s.online);
  const unread = useDeliveryPartnerStore((s) => s.unread);
  const setRider = useDeliveryPartnerStore((s) => s.setRider);
  const setOnline = useDeliveryPartnerStore((s) => s.setOnline);
  const setUnread = useDeliveryPartnerStore((s) => s.setUnread);
  const [pending, setPending] = useState<boolean | null>(null);
  const busy = pending !== null;
  const visualOn = pending ?? online;
  const pendingRef = useRef<boolean | null>(null);
  pendingRef.current = pending;
  const locationIssue = useLocationAvailability();

  // Deep-link cold starts can open a pushed page before Home has loaded the rider.
  useEffect(() => {
    if (rider) return;
    let active = true;
    void gateway
      .getDeliveryPartnerMe()
      .then((me) => {
        if (!active) return;
        setRider(me);
        setOnline(me.isAvailable);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [rider, setOnline, setRider]);

  // One server-side count drives both this bell and the Alerts tab — never a local tally.
  useEffect(() => {
    let active = true;
    const load = () => {
      void gateway
        .getUnreadNotificationCount()
        .then((n) => {
          if (active) setUnread(n);
        })
        .catch(() => undefined);
    };
    load();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') load();
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, [setUnread]);

  const onToggleOnline = useCallback(async () => {
    if (pendingRef.current !== null) return;
    const next = !online;
    pendingRef.current = next;
    setPending(next);
    try {
      await toggleDeliveryOnline(next);
    } catch (err) {
      setPending(null);
      pendingRef.current = null;
      Alert.alert(
        'Could not change availability',
        err instanceof Error ? err.message : 'Please try again.',
      );
      return;
    }
    // A gate rejection resolves without flipping the store — the pill springs back to the real
    // online state while the gate sheet is already on screen.
    setPending(null);
    pendingRef.current = null;
  }, [online]);

  const onFixLocation = useCallback(async () => {
    if (locationIssue === 'services-off') {
      try {
        await Linking.openSettings();
      } catch {
        Alert.alert('Location is off', 'Turn on device location to receive orders.');
      }
      return;
    }
    const granted = await requestLocationPermission();
    if (!granted) {
      Alert.alert(
        'Location permission needed',
        'Faazio Delivery needs your location to offer nearby orders and navigate the route.',
      );
    }
  }, [locationIssue]);

  const onOpenAlerts = useCallback(() => {
    if (deliveryNavigationRef.isReady()) {
      deliveryNavigationRef.navigate('Notifications');
    }
  }, []);

  const zone = rider ? [rider.hubZone, rider.city].filter(Boolean).join(' · ') : '';
  const gpsCopy =
    locationIssue === 'services-off'
      ? 'Device location is off — you will not receive orders.'
      : locationIssue === 'denied'
        ? 'Location permission removed — dispatch cannot see you.'
        : '';

  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        <View style={styles.titles}>
          <AppText style={styles.title} numberOfLines={1}>
            Delivery
          </AppText>
          <AppText style={styles.subtitle} numberOfLines={1}>
            {zone || 'No hub assigned'}
          </AppText>
        </View>

        <Pressable
          accessibilityRole="switch"
          accessibilityState={{ checked: visualOn, disabled: busy, busy }}
          accessibilityLabel={visualOn ? 'Online. Tap to go offline' : 'Offline. Tap to go online'}
          onPress={() => void onToggleOnline()}
          disabled={busy}
          style={({ pressed }) => [
            styles.duty,
            visualOn ? styles.dutyOn : styles.dutyOff,
            (pressed || busy) && styles.pressed,
          ]}
        >
          {busy ? (
            <ActivityIndicator size="small" color={visualOn ? C.onBrand : C.ink} />
          ) : (
            <View style={[styles.dutyDot, visualOn ? styles.dutyDotOn : styles.dutyDotOff]} />
          )}
          <AppText style={[styles.dutyText, visualOn ? styles.dutyTextOn : styles.dutyTextOff]}>
            {visualOn ? 'ONLINE' : 'OFFLINE'}
          </AppText>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={unread > 0 ? `Alerts, ${unread} unread` : 'Alerts'}
          onPress={onOpenAlerts}
          hitSlop={hs(4)}
          style={({ pressed }) => [styles.bell, pressed && styles.pressed]}
        >
          <Bell size={ms(18)} color={C.ink} strokeWidth={1.75} />
          {unread > 0 ? (
            <View style={styles.badge}>
              <AppText style={styles.badgeText}>{unread > 9 ? '9+' : String(unread)}</AppText>
            </View>
          ) : null}
        </Pressable>
      </View>

      {locationIssue ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Fix location"
          onPress={() => void onFixLocation()}
          style={({ pressed }) => [styles.gps, pressed && styles.pressed]}
        >
          <AlertTriangle size={ms(14)} color={C.warning} strokeWidth={1.75} />
          <AppText style={styles.gpsText} numberOfLines={2}>
            {gpsCopy}
          </AppText>
          <AppText style={styles.gpsAction}>Fix</AppText>
        </Pressable>
      ) : null}
    </View>
  );
}

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    wrap: {
      backgroundColor: C.card,
      paddingHorizontal: hs(16),
      paddingVertical: vs(6),
      gap: vs(6),
    },
    row: { flexDirection: 'row', alignItems: 'center', gap: hs(10), minHeight: CT_TOUCH },
    titles: { flex: 1, minWidth: 0 },
    title: { ...DP_TYPE.label, color: C.ink, fontWeight: '600' },
    subtitle: { ...DP_TYPE.micro, color: C.inkMuted, fontWeight: '400' },
    duty: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: hs(6),
      minHeight: CT_TOUCH,
      minWidth: 96,
      paddingHorizontal: hs(12),
      borderRadius: 999,
    },
    dutyOn: { backgroundColor: C.success },
    dutyOff: { backgroundColor: C.canvas },
    dutyDot: { width: ms(6), height: ms(6), borderRadius: ms(3) },
    dutyDotOn: { backgroundColor: C.onBrand },
    dutyDotOff: { backgroundColor: C.inkSubtle },
    dutyText: { ...DP_TYPE.micro, fontWeight: '600', letterSpacing: 0.4 },
    dutyTextOn: { color: C.onBrand },
    dutyTextOff: { color: C.inkMuted },
    bell: {
      width: CT_TOUCH,
      height: CT_TOUCH,
      borderRadius: 999,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: C.canvas,
    },
    badge: {
      position: 'absolute',
      top: ms(4),
      right: ms(4),
      minWidth: ms(18),
      height: ms(18),
      borderRadius: ms(9),
      paddingHorizontal: ms(4),
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    badgeText: { ...DP_TYPE.micro, color: C.onBrand },
    gps: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: hs(8),
      backgroundColor: C.warningSoft,
      borderRadius: 10,
      paddingHorizontal: hs(10),
      minHeight: CT_TOUCH,
    },
    gpsText: { ...DP_TYPE.micro, color: C.ink, flex: 1 },
    gpsAction: { ...DP_TYPE.micro, color: C.warning, fontWeight: '600' },
    pressed: { opacity: 0.85 },
  });
