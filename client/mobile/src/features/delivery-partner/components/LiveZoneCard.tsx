import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { MapPin, RefreshCw } from 'lucide-react-native';
import AppText from '@/components/AppText';
import SelectDropdown from '@/components/shared/SelectDropdown';
import { DPButton, DPStatusPill } from '@/components/shared/dp';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import {
  getHighAccuracyPosition,
  requestLocationAccess,
  reverseGeocode,
  type ReverseGeocodeResult,
} from '@/services/location';
import { gateway, type NearestDeliveryZone } from '@/services/api/GatewayClient';
import { hs, ms, vs } from '@/utils/responsive';

/** The zone a rider's application is filed against: real DB codes, never typed text. */
export interface ResolvedZone {
  stateCode: string;
  stateName: string;
  districtCode: string;
  zoneCode: string;
  zoneName: string;
  /** Administrative district name the reverse geocoder reported, when it reported one. */
  city: string;
}

type ZoneStatus = 'locating' | 'ready' | 'needs-pick' | 'denied' | 'unavailable';

interface Props {
  /** The zone already on the rider's record (profile edit). Cleared when GPS resolves. */
  value: ResolvedZone | null;
  onResolved: (zone: ResolvedZone) => void;
  /** On-device OS reverse geocoder result for the same fix (city/pincode prefill, ₹0). */
  onPlace?: (place: ReverseGeocodeResult | null) => void;
}

/** The read-only badge the rider sees: pin + `Karaikal · Karaikal, PY`. */
function zoneBadge(zone: ResolvedZone): string {
  const place = zone.city ? `${zone.city}, ${zone.stateCode}` : zone.stateCode;
  return `${zone.zoneName} · ${place}`;
}

/**
 * Live zone card: the rider's GPS fix resolved to a real `delivery.zones` row by the gateway
 * (`GET /delivery/geo/resolve-zone`, H3 resolution-7 cell → GIN-indexed cells, ₹0). A fix just
 * outside every polygon shows a tap-to-pick list of the real nearest zones. There is no free-text
 * zone field: the gateway rejects any code the database does not know.
 */
export function LiveZoneCard({ value, onResolved, onPlace }: Props) {
  const [status, setStatus] = useState<ZoneStatus>(value ? 'ready' : 'locating');
  const [matched, setMatched] = useState<ResolvedZone | null>(value);
  const [nearest, setNearest] = useState<NearestDeliveryZone[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const locate = useCallback(async () => {
    setStatus('locating');
    setMessage(null);
    const access = await requestLocationAccess();
    if (!mounted.current) return;
    if (access !== 'granted' && access !== 'approximate') {
      setStatus('denied');
      setMessage(
        access === 'blocked'
          ? 'Location is blocked for this app. Allow it in Settings so your zone can be resolved.'
          : 'Allow location so your live position can be matched to a delivery zone.',
      );
      return;
    }
    const fix = await getHighAccuracyPosition().catch(() => null);
    if (!mounted.current) return;
    if (!fix) {
      setStatus('unavailable');
      setMessage('Could not read your GPS fix. Turn location on and try again.');
      return;
    }
    const resolved = await gateway
      .resolveDeliveryZone(fix.latitude, fix.longitude)
      .catch(() => null);
    if (!mounted.current) return;
    if (!resolved) {
      setStatus('unavailable');
      setMessage('Could not reach the zone service. Check your connection and try again.');
      return;
    }
    const place = await reverseGeocode(fix.latitude, fix.longitude);
    if (!mounted.current) return;
    onPlace?.(place);

    if (
      resolved.matched &&
      resolved.zoneCode &&
      resolved.stateCode &&
      resolved.districtCode
    ) {
      const zone: ResolvedZone = {
        stateCode: resolved.stateCode,
        stateName: resolved.stateName ?? resolved.stateCode,
        districtCode: resolved.districtCode,
        zoneCode: resolved.zoneCode,
        zoneName: resolved.zoneName ?? resolved.zoneCode,
        city: resolved.city ?? '',
      };
      setMatched(zone);
      setNearest([]);
      setStatus('ready');
      onResolved(zone);
      return;
    }

    const options = resolved.nearestZones ?? [];
    setMatched(null);
    setNearest(options);
    setStatus(options.length > 0 ? 'needs-pick' : 'unavailable');
    if (options.length === 0) {
      setMessage('No delivery zone covers your area yet. Try again from your hub.');
    }
  }, [onPlace, onResolved]);

  useEffect(() => {
    void locate();
  }, [locate]);

  const pickOptions = useMemo(
    () =>
      nearest.map((z) => ({
        value: z.zoneCode,
        label: `${z.zoneName} · ${z.districtCode}, ${z.stateCode} · ${z.distanceKm} km`,
      })),
    [nearest],
  );

  const pick = useCallback(
    (zoneCode: string) => {
      const picked = nearest.find((z) => z.zoneCode === zoneCode);
      if (!picked) return;
      const zone: ResolvedZone = {
        stateCode: picked.stateCode,
        stateName: picked.stateCode,
        districtCode: picked.districtCode,
        zoneCode: picked.zoneCode,
        zoneName: picked.zoneName,
        city: '',
      };
      setMatched(zone);
      setStatus('ready');
      onResolved(zone);
    },
    [nearest, onResolved],
  );

  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <AppText style={styles.label}>Hub zone (live GPS)</AppText>
        <DPButton
          label="Refresh GPS"
          iconOnly
          size="sm"
          variant="outline"
          fullWidth={false}
          onPress={() => void locate()}
          icon={<RefreshCw size={ms(15)} color={DELIVERY.brand} strokeWidth={2} />}
          accessibilityLabel="Refresh GPS"
        />
      </View>

      {status === 'locating' ? (
        <View style={styles.locating}>
          <ActivityIndicator color={DELIVERY.brand} />
          <AppText style={styles.hint}>Finding your zone…</AppText>
        </View>
      ) : null}

      {status === 'ready' && matched ? (
        <View style={styles.badge}>
          <MapPin size={ms(14)} color={DELIVERY.brand} strokeWidth={2.2} />
          <AppText style={styles.badgeText} accessibilityLabel={`Hub zone: ${matched.zoneName}`}>
            {zoneBadge(matched)}
          </AppText>
        </View>
      ) : null}

      {status === 'needs-pick' ? (
        <View>
          <AppText style={styles.hint}>
            You&apos;re just outside every zone. Pick the closest one:
          </AppText>
          <SelectDropdown
            label="Nearest zones"
            options={pickOptions}
            value={matched?.zoneCode ?? null}
            onChange={pick}
            placeholder="Choose your zone"
          />
        </View>
      ) : null}

      {status === 'denied' || status === 'unavailable' ? (
        <View>
          <View style={styles.pillRow}>
            <DPStatusPill status="PENDING" label="Zone not resolved" />
          </View>
          {message ? <AppText style={styles.hint}>{message}</AppText> : null}
          <DPButton
            label="Try GPS again"
            size="sm"
            variant="outline"
            onPress={() => void locate()}
            style={styles.retry}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderColor: DELIVERY.border,
    backgroundColor: DELIVERY.card,
    borderRadius: DELIVERY.radius.md,
    padding: hs(12),
    marginBottom: vs(12),
  },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: hs(8) },
  label: { ...DP_TYPE.label, color: DELIVERY.inkMuted },
  locating: { flexDirection: 'row', alignItems: 'center', gap: hs(8), marginTop: vs(8) },
  badge: {
    marginTop: vs(8),
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(6),
    backgroundColor: DELIVERY.brandTint,
    borderRadius: DELIVERY.radius.sm,
    paddingVertical: vs(8),
    paddingHorizontal: hs(10),
  },
  badgeText: { ...DP_TYPE.label, color: DELIVERY.brand },
  pillRow: { marginTop: vs(8) },
  hint: { ...DP_TYPE.caption, color: DELIVERY.inkSubtle, marginTop: vs(8) },
  retry: { marginTop: vs(10) },
});
