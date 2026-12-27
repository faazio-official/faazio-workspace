import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import MapView, { Marker, Polygon } from 'react-native-maps';
import { MapPin, RefreshCw } from 'lucide-react-native';
import AppText from '@/components/AppText';
import SelectDropdown from '@/components/shared/SelectDropdown';
import { DPButton, DPField, DPStatusPill } from '@/components/shared/dp';
import { DP_TYPE } from '@/theme/deliveryTokens';
import { useCockpitColors, type DeliveryTheme } from '@/delivery/theme/themeStore';
import { useDpStyles } from '@/delivery/theme/useDpStyles';
import {
  getHighAccuracyPosition,
  requestLocationAccess,
  reverseGeocode,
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

/**
 * The rider's address, filled only by the GPS fix and the on-device OS reverse geocoder. The
 * rider never types it: a typed address is a string nobody can verify.
 */
export interface LiveLocation {
  address: string;
  city: string;
  pincode: string;
}

type ZoneStatus = 'locating' | 'ready' | 'needs-pick' | 'denied' | 'unavailable';

interface Point {
  latitude: number;
  longitude: number;
}

interface Props {
  /** The zone already on the rider's record (profile edit). Cleared when GPS resolves. */
  value: ResolvedZone | null;
  onResolved: (zone: ResolvedZone) => void;
  /** Render the locked Address / City / Pincode fields under the map (the application form). */
  showLocation?: boolean;
  /** The address on file from a previous submission (a returned application), until GPS wins. */
  initialLocation?: LiveLocation;
  /** Fires with the GPS-derived address whenever a fresh fix is geocoded. */
  onLocation?: (location: LiveLocation) => void;
}

/** The read-only badge the rider sees: pin + `Karaikal · Karaikal, PY`. */
function zoneBadge(zone: ResolvedZone): string {
  const place = zone.city ? `${zone.city}, ${zone.stateCode}` : zone.stateCode;
  return `${zone.zoneName} · ${place}`;
}

/** The zone boundary look: a crisp solid border over a translucent fill. */
const ZONE_STROKE = 'rgba(22,39,233,1)';
const ZONE_FILL = 'rgba(22,39,233,0.22)';
const OUTSIDE_STROKE = 'rgba(217,119,6,0.95)';
const OUTSIDE_FILL = 'rgba(217,119,6,0.16)';

/** How much of the frame one embedded map shows, at minimum. */
const MIN_DELTA = 0.02;

/**
 * The region that frames a boundary (or a bare fix), padded so no border sits on the edge of the
 * little map. Falls back to the fix's neighbourhood when there is nothing to frame.
 */
function regionFor(points: Point[], fix: Point | null) {
  const framed = points.length > 0 ? points : fix ? [fix] : [];
  if (framed.length === 0) {
    return {
      latitude: 10.8765,
      longitude: 78.8185,
      latitudeDelta: MIN_DELTA,
      longitudeDelta: MIN_DELTA,
    };
  }
  let minLat = framed[0].latitude;
  let maxLat = framed[0].latitude;
  let minLng = framed[0].longitude;
  let maxLng = framed[0].longitude;
  for (const point of framed) {
    minLat = Math.min(minLat, point.latitude);
    maxLat = Math.max(maxLat, point.latitude);
    minLng = Math.min(minLng, point.longitude);
    maxLng = Math.max(maxLng, point.longitude);
  }
  if (fix) {
    minLat = Math.min(minLat, fix.latitude);
    maxLat = Math.max(maxLat, fix.latitude);
    minLng = Math.min(minLng, fix.longitude);
    maxLng = Math.max(maxLng, fix.longitude);
  }
  return {
    latitude: (minLat + maxLat) / 2,
    longitude: (minLng + maxLng) / 2,
    latitudeDelta: Math.max(MIN_DELTA, (maxLat - minLat) * 1.6),
    longitudeDelta: Math.max(MIN_DELTA, (maxLng - minLng) * 1.6),
  };
}

/** The one-line street address the OS geocoder reported, or `""` when it knows none. */
function addressFromPlace(
  place: { street?: string | null; name?: string | null; district?: string | null } | null,
): string {
  const parts = [place?.name, place?.street]
    .map((part) => (part ?? '').trim())
    .filter(Boolean);
  const unique = parts.filter((part, index) => parts.indexOf(part) === index);
  return unique.join(', ') || (place?.district ?? '').trim();
}

/**
 * Live zone card: the rider's GPS fix resolved to a real `delivery.zones` row by the gateway
 * (`GET /delivery/geo/resolve-zone`, H3 resolution-7 cell → GIN-indexed cells, ₹0). The card
 * embeds a compact map of the zone's real polygon — or of the nearest polygons when the fix is
 * just outside every zone, where the rider taps one from the list. There is no free-text zone
 * field and no free-text address: the gateway rejects any code the database does not know.
 */
export function LiveZoneCard({
  value,
  onResolved,
  showLocation = false,
  initialLocation,
  onLocation,
}: Props) {
  const C = useCockpitColors();
  const styles = useDpStyles(makeStyles);
  const [status, setStatus] = useState<ZoneStatus>(value ? 'ready' : 'locating');
  const [matched, setMatched] = useState<ResolvedZone | null>(value);
  const [polygon, setPolygon] = useState<Point[]>([]);
  const [nearest, setNearest] = useState<NearestDeliveryZone[]>([]);
  const [fix, setFix] = useState<Point | null>(null);
  // A returned application shows the address already on file until a fresh fix replaces it; a new
  // application starts empty and fills from the OS geocoder only.
  const [location, setLocation] = useState<LiveLocation>({
    address: initialLocation?.address ?? '',
    city: initialLocation?.city ?? '',
    pincode: initialLocation?.pincode ?? '',
  });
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
    const position = await getHighAccuracyPosition().catch(() => null);
    if (!mounted.current) return;
    if (!position) {
      setStatus('unavailable');
      setMessage('Could not read your GPS fix. Turn location on and try again.');
      return;
    }
    const here: Point = { latitude: position.latitude, longitude: position.longitude };
    setFix(here);
    const resolved = await gateway
      .resolveDeliveryZone(here.latitude, here.longitude)
      .catch((err: unknown) => {
        // Never swallow the failure silently: a network / 4xx / 5xx error is the difference
        // between "your zone is unresolved" and a zone resolution that never happened. Dev only
        // (Logcat), and no token or coordinate is logged.
        if (__DEV__) console.warn('[LiveZoneCard] resolveDeliveryZone failed', err);
        return null;
      });
    if (!mounted.current) return;
    if (!resolved) {
      setStatus('unavailable');
      setMessage('Could not reach the zone service. Check your connection and try again.');
      return;
    }
    const place = await reverseGeocode(here.latitude, here.longitude).catch(() => null);
    if (!mounted.current) return;
    const postcode = (place?.postalCode ?? '').trim();
    const next: LiveLocation = {
      address: addressFromPlace(place),
      city: (place?.city || place?.adminDistrict || '').trim(),
      pincode: /^\d{6}$/.test(postcode) ? postcode : '',
    };
    setLocation(next);
    onLocation?.(next);

    if (resolved.matched && resolved.zoneCode && resolved.stateCode && resolved.districtCode) {
      const zone: ResolvedZone = {
        stateCode: resolved.stateCode,
        stateName: resolved.stateName ?? resolved.stateCode,
        districtCode: resolved.districtCode,
        zoneCode: resolved.zoneCode,
        zoneName: resolved.zoneName ?? resolved.zoneCode,
        city: resolved.city ?? '',
      };
      setMatched(zone);
      setPolygon(resolved.polygon ?? []);
      setNearest([]);
      setStatus('ready');
      onResolved(zone);
      return;
    }

    const options = resolved.nearestZones ?? [];
    setMatched(null);
    setPolygon([]);
    setNearest(options);
    setStatus(options.length > 0 ? 'needs-pick' : 'unavailable');
    if (options.length === 0) {
      setMessage('No delivery zone covers your area yet. Try again from your hub.');
    }
  }, [onLocation, onResolved]);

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
      setPolygon(picked.polygon ?? []);
      setStatus('ready');
      onResolved(zone);
    },
    [nearest, onResolved],
  );

  // The little map frames the zone the rider is in — or every nearest boundary when the fix sits
  // outside them all, so the tap-to-pick list has its polygons drawn behind it.
  const pickedRing = useMemo(() => {
    if (polygon.length >= 3) return polygon;
    if (!matched) return [];
    return nearest.find((z) => z.zoneCode === matched.zoneCode)?.polygon ?? [];
  }, [matched, nearest, polygon]);
  const framed = useMemo(() => {
    if (pickedRing.length >= 3) return pickedRing;
    return nearest.flatMap((z) => z.polygon ?? []);
  }, [nearest, pickedRing]);
  const region = useMemo(() => regionFor(framed, fix), [fix, framed]);
  const mapRef = useRef<MapView | null>(null);

  // With nothing to frame (unmatched, or the fix sits outside every zone) the little map still
  // re-centres on the rider's GPS fix, so it never sits on a blank tile with no clue where they are.
  useEffect(() => {
    if (!fix || framed.length > 0) return;
    mapRef.current?.animateToRegion(regionFor([], fix), 350);
  }, [fix, framed]);

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <AppText style={styles.label}>Delivery zone</AppText>
        <DPButton
          label="Refresh location"
          iconOnly
          size="sm"
          variant="outline"
          fullWidth={false}
          onPress={() => void locate()}
          icon={<RefreshCw size={ms(15)} color={C.brand} strokeWidth={2} />}
          accessibilityLabel="Refresh location"
        />
      </View>

      <View style={styles.mapWrap}>
        <MapView
          ref={mapRef}
          style={StyleSheet.absoluteFill}
          region={region}
          scrollEnabled={false}
          zoomEnabled={false}
          rotateEnabled={false}
          pitchEnabled={false}
          toolbarEnabled={false}
          showsUserLocation={false}
          showsPointsOfInterests={false}
          showsBuildings={false}
          showsCompass={false}
          pointerEvents="none"
        >
          {pickedRing.length >= 3 ? (
            <Polygon
              coordinates={pickedRing}
              strokeColor={ZONE_STROKE}
              strokeWidth={2}
              fillColor={ZONE_FILL}
            />
          ) : null}
          {status === 'needs-pick'
            ? nearest
                .filter((z) => (z.polygon?.length ?? 0) >= 3)
                .map((z) => (
                  <Polygon
                    key={z.zoneCode}
                    coordinates={z.polygon ?? []}
                    strokeColor={OUTSIDE_STROKE}
                    strokeWidth={2}
                    fillColor={OUTSIDE_FILL}
                  />
                ))
            : null}
          {fix ? (
            <Marker coordinate={fix} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false}>
              <View style={styles.riderDot} />
            </Marker>
          ) : null}
        </MapView>
        {status === 'locating' ? (
          <View style={styles.mapOverlay}>
            <ActivityIndicator color={C.brand} />
          </View>
        ) : null}
      </View>

      {status === 'ready' && matched ? (
        <View style={styles.badge}>
          <MapPin size={ms(14)} color={C.brand} strokeWidth={2.2} />
          <AppText
            style={styles.badgeText}
            accessibilityLabel={`Delivery zone: ${matched.zoneName}`}
          >
            {zoneBadge(matched)}
          </AppText>
        </View>
      ) : null}

      {status === 'needs-pick' ? (
        <View style={styles.pick}>
          <AppText style={styles.hint}>
            You&apos;re just outside every zone. Pick the closest one.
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
        </View>
      ) : null}

      {showLocation ? (
        <View style={styles.location}>
          <DPField
            label="Address"
            value={location.address}
            editable={false}
            placeholder="Tap refresh to fetch location"
          />
          <View style={styles.row}>
            <View style={styles.rowItem}>
              <DPField
                label="City"
                value={location.city}
                editable={false}
                placeholder="Tap refresh to fetch location"
              />
            </View>
            <View style={styles.rowItem}>
              <DPField
                label="Pincode"
                value={location.pincode}
                editable={false}
                placeholder="Tap refresh to fetch location"
              />
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = (C: DeliveryTheme) => StyleSheet.create({
  card: {
    backgroundColor: C.surfaceAlt,
    borderRadius: C.radius.md,
    padding: hs(12),
    marginBottom: vs(12),
  },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: hs(8) },
  label: { ...DP_TYPE.label, color: C.inkMuted },
  mapWrap: {
    height: vs(150),
    borderRadius: C.radius.md,
    overflow: 'hidden',
    marginTop: vs(10),
    backgroundColor: C.surfaceAlt,
  },
  mapOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.55)',
  },
  riderDot: {
    width: ms(14),
    height: ms(14),
    borderRadius: ms(7),
    backgroundColor: C.brand,
    borderWidth: 2,
    borderColor: C.onBrand,
  },
  badge: {
    marginTop: vs(10),
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(6),
    backgroundColor: C.brandTint,
    borderRadius: C.radius.sm,
    paddingVertical: vs(8),
    paddingHorizontal: hs(10),
  },
  badgeText: { ...DP_TYPE.label, color: C.brand, flex: 1 },
  pick: { marginTop: vs(4) },
  pillRow: { marginTop: vs(10) },
  hint: { ...DP_TYPE.caption, color: C.inkSubtle, marginTop: vs(8) },
  location: { marginTop: vs(12) },
  row: { flexDirection: 'row', gap: hs(10) },
  rowItem: { flex: 1 },
});
