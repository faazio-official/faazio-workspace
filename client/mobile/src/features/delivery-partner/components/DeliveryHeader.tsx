import { useCallback, useEffect, useState } from 'react';
import { Alert, AppState, Linking, Pressable, StyleSheet, View } from 'react-native';
import { AlertTriangle, Bell } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { FaazioLogo } from '@/components/FaazioLogo';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import { gateway } from '@/services/api/GatewayClient';
import { requestLocationPermission } from '@/services/location';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { hs, ms, vs } from '@/utils/responsive';
import { toggleDeliveryOnline } from '../availability';
import { deliveryNavigationRef } from '../navigationRef';
import { useLocationAvailability } from '../useLocationAvailability';

/**
 * The rider cockpit's compact top bar: the Faazio mark, the live hub/zone line, the duty switch and
 * the unified alerts badge — plus a GPS warning the moment location stops working mid-shift, because
 * a rider who cannot be located is a rider dispatch cannot send work to.
 */
export function DeliveryHeader() {
  const rider = useDeliveryPartnerStore((s) => s.rider);
  const online = useDeliveryPartnerStore((s) => s.online);
  const unread = useDeliveryPartnerStore((s) => s.unread);
  const setRider = useDeliveryPartnerStore((s) => s.setRider);
  const setOnline = useDeliveryPartnerStore((s) => s.setOnline);
  const setUnread = useDeliveryPartnerStore((s) => s.setUnread);
  const [busy, setBusy] = useState(false);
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
      deliveryNavigationRef.navigate('Main', { screen: 'Notifications' });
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
        <FaazioLogo size={ms(22)} variant="welcome" />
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
          accessibilityState={{ checked: online, disabled: busy }}
          accessibilityLabel={online ? 'Online. Tap to go offline' : 'Offline. Tap to go online'}
          onPress={() => void onToggleOnline()}
          disabled={busy}
          style={({ pressed }) => [
            styles.duty,
            online ? styles.dutyOn : styles.dutyOff,
            (pressed || busy) && styles.pressed,
          ]}
        >
          <View style={[styles.dutyDot, online ? styles.dutyDotOn : styles.dutyDotOff]} />
          <AppText style={[styles.dutyText, online ? styles.dutyTextOn : styles.dutyTextOff]}>
            {online ? 'ONLINE' : 'OFFLINE'}
          </AppText>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={unread > 0 ? `Alerts, ${unread} unread` : 'Alerts'}
          onPress={onOpenAlerts}
          hitSlop={hs(8)}
          style={({ pressed }) => [styles.bell, pressed && styles.pressed]}
        >
          <Bell size={ms(18)} color={DELIVERY.ink} strokeWidth={1.75} />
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
          accessibilityLabel={`${gpsCopy} Tap to fix location.`}
          onPress={() => void onFixLocation()}
          style={({ pressed }) => [styles.gps, pressed && styles.pressed]}
        >
          <AlertTriangle size={ms(14)} color={DELIVERY.warning} strokeWidth={1.75} />
          <AppText style={styles.gpsText} numberOfLines={2}>
            {gpsCopy}
          </AppText>
          <AppText style={styles.gpsAction}>Fix</AppText>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: DELIVERY.card,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: DELIVERY.border,
    paddingHorizontal: hs(16),
    paddingVertical: vs(6),
    gap: vs(6),
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: hs(10) },
  titles: { flex: 1, minWidth: 0 },
  title: { ...DP_TYPE.label, color: DELIVERY.ink, fontWeight: '600' },
  subtitle: { ...DP_TYPE.micro, color: DELIVERY.inkMuted, fontWeight: '400' },
  duty: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(6),
    minHeight: vs(30),
    paddingHorizontal: hs(10),
    borderRadius: DELIVERY.radius.pill,
  },
  dutyOn: { backgroundColor: DELIVERY.success },
  dutyOff: { backgroundColor: DELIVERY.neutral },
  dutyDot: { width: ms(6), height: ms(6), borderRadius: ms(3) },
  dutyDotOn: { backgroundColor: DELIVERY.onBrand },
  dutyDotOff: { backgroundColor: DELIVERY.surfaceAlt },
  dutyText: { ...DP_TYPE.micro, fontWeight: '600', letterSpacing: 0.4 },
  dutyTextOn: { color: DELIVERY.onBrand },
  dutyTextOff: { color: DELIVERY.onBrand },
  bell: {
    width: ms(34),
    height: ms(34),
    borderRadius: DELIVERY.radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DELIVERY.border,
    backgroundColor: DELIVERY.card,
  },
  badge: {
    position: 'absolute',
    top: -ms(2),
    right: -ms(2),
    minWidth: ms(18),
    height: ms(18),
    borderRadius: ms(9),
    paddingHorizontal: ms(4),
    backgroundColor: DELIVERY.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { ...DP_TYPE.micro, color: DELIVERY.onBrand },
  gps: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(8),
    backgroundColor: DELIVERY.warningTint,
    borderRadius: DELIVERY.radius.sm,
    paddingHorizontal: hs(10),
    paddingVertical: vs(6),
  },
  gpsText: { ...DP_TYPE.micro, color: DELIVERY.ink, flex: 1 },
  gpsAction: { ...DP_TYPE.micro, color: DELIVERY.warning, fontWeight: '600' },
  pressed: { opacity: 0.85 },
});