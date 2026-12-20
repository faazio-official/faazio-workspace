import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import MapView, { Circle, Marker, Polyline } from 'react-native-maps';
import { Crosshair, Navigation, Store, User } from 'lucide-react-native';
import AppText from '@/components/AppText';
import type { DeliveryStop } from '@/services/api/GatewayClient';
import { navigateToStop } from '@/features/delivery-partner/components/navigateToStop';
import { COCKPIT, CT_RADIUS, CT_TYPE } from '../theme/tokens';
import { decodePolyline, type LatLng } from '@/features/delivery-partner/routeGeometry';
import { ms } from '@/utils/responsive';
import { useRiderBearing, useSmoothedCoordinate } from './useSmoothedCoordinate';

interface Props {
  rider: LatLng | null;
  pickup?: DeliveryStop;
  drop?: DeliveryStop;
  /** The stop the Navigate action should open: the shop before pickup, the customer after. */
  target?: DeliveryStop;
  polyline?: string;
  interactive?: boolean;
  style?: StyleProp<ViewStyle>;
}

function hasFix(stop?: DeliveryStop): stop is DeliveryStop & { latitude: number; longitude: number } {
  return Boolean(stop && typeof stop.latitude === 'number' && typeof stop.longitude === 'number');
}

/** Interactive route map for the active cockpit: rider puck, store, drop, road polyline. */
export function TripMap({ rider, pickup, drop, target, polyline, interactive = true, style }: Props) {
  const mapRef = useRef<MapView | null>(null);
  const [ready, setReady] = useState(false);
  // The bike marker glides to each new fix across the ~7 s ping window instead of snapping, and a
  // missing fix leaves it where it was (never a jump to 0,0).
  const riderAt = useSmoothedCoordinate(rider);
  const riderHeading = useRiderBearing(rider);

  const points: LatLng[] = useMemo(() => {
    const decoded = decodePolyline(polyline);
    if (decoded.length > 1) return decoded;
    const fromStops: LatLng[] = [];
    if (rider) fromStops.push(rider);
    if (hasFix(pickup)) fromStops.push({ latitude: pickup.latitude, longitude: pickup.longitude });
    if (hasFix(drop)) fromStops.push({ latitude: drop.latitude, longitude: drop.longitude });
    return fromStops;
  }, [polyline, rider, pickup, drop]);

  const geometry = useMemo(() => {
    const pts = [...points];
    if (rider) pts.push(rider);
    if (hasFix(pickup)) pts.push({ latitude: pickup.latitude, longitude: pickup.longitude });
    if (hasFix(drop)) pts.push({ latitude: drop.latitude, longitude: drop.longitude });
    return pts.filter((p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude));
  }, [points, rider, pickup, drop]);

  const fit = useCallback(() => {
    if (!mapRef.current || geometry.length === 0) return;
    const timer = setTimeout(() => {
      try {
        mapRef.current?.fitToCoordinates(geometry, {
          edgePadding: { top: 64, right: 64, bottom: 64, left: 64 },
          animated: true,
        });
      } catch {
        // A map mid-layout cannot fit yet; the initial region stays.
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [geometry]);

  useEffect(() => {
    if (ready) fit();
  }, [ready, fit]);

  const recenter = useCallback(() => {
    if (!mapRef.current) return;
    if (geometry.length > 1) {
      fit();
      return;
    }
    const first = geometry[0] ?? rider;
    if (first) {
      mapRef.current.animateToRegion(
        { ...first, latitudeDelta: 0.02, longitudeDelta: 0.02 },
        350,
      );
    }
  }, [fit, geometry, rider]);

  const first = geometry[0] ?? { latitude: 10.8765, longitude: 78.8185 };
  const dropTarget = hasFix(drop) ? drop : undefined;
  // The Navigate action follows the current leg: the shop before the pickup is collected, the
  // customer only after it — never a straight line to the door while the parcel is still at the shop.
  const navTarget = target && hasFix(target) ? target : dropTarget;

  return (
    <View style={[styles.wrap, style]}>
      <MapView
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        initialRegion={{ ...first, latitudeDelta: 0.03, longitudeDelta: 0.03 }}
        showsUserLocation={false}
        toolbarEnabled={false}
        onMapReady={() => setReady(true)}
        scrollEnabled={interactive}
        zoomEnabled={interactive}
        rotateEnabled={interactive}
      >
        {points.length > 1 ? (
          <>
            <Polyline coordinates={points} strokeWidth={5} strokeColor={COCKPIT.brand} />
            <Polyline coordinates={points} strokeWidth={10} strokeColor="rgba(22,39,233,0.14)" />
          </>
        ) : null}
        {riderAt ? (
          <Circle center={riderAt} radius={28} fillColor="rgba(22,39,233,0.16)" strokeColor="transparent" />
        ) : null}
        {riderAt ? (
          <Marker
            coordinate={riderAt}
            anchor={{ x: 0.5, y: 0.5 }}
            rotation={riderHeading ?? 0}
            flat
            tracksViewChanges={false}
          >
            <View style={styles.puck}>
              <View style={styles.puckArrow} />
              <View style={styles.puckDot} />
            </View>
          </Marker>
        ) : null}
        {hasFix(pickup) ? (
          <Marker
            coordinate={{ latitude: pickup.latitude, longitude: pickup.longitude }}
            anchor={{ x: 0.5, y: 0.5 }}
            tracksViewChanges={false}
          >
            <View style={[styles.pin, styles.pinStore]}>
              <Store size={ms(15)} color={COCKPIT.warning} strokeWidth={2.2} />
            </View>
          </Marker>
        ) : null}
        {hasFix(drop) ? (
          <Marker
            coordinate={{ latitude: drop.latitude, longitude: drop.longitude }}
            anchor={{ x: 0.5, y: 0.5 }}
            tracksViewChanges={false}
          >
            <View style={[styles.pin, styles.pinDrop]}>
              <User size={ms(15)} color={COCKPIT.onBrand} strokeWidth={2.2} />
            </View>
          </Marker>
        ) : null}
      </MapView>

      <View style={styles.actions}>
        <Pressable
          onPress={recenter}
          style={styles.fab}
          accessibilityRole="button"
          accessibilityLabel="Recenter map on rider"
        >
          <Crosshair size={ms(18)} color={COCKPIT.brand} strokeWidth={2} />
        </Pressable>
        <Pressable
          onPress={() => navigateToStop(navTarget ?? dropTarget ?? pickup)}
          style={[styles.fab, styles.navigateFab]}
          accessibilityRole="button"
          accessibilityLabel="Open external navigation"
        >
          <Navigation size={ms(15)} color={COCKPIT.onBrand} strokeWidth={2.2} />
          <AppText style={styles.navigateText}>Navigate</AppText>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    overflow: 'hidden',
    backgroundColor: COCKPIT.canvas,
    borderRadius: CT_RADIUS.lg,
  },
  puck: {
    width: ms(26),
    height: ms(26),
    borderRadius: ms(13),
    backgroundColor: COCKPIT.brand,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: COCKPIT.onBrand,
  },
  puckArrow: {
    position: 'absolute',
    top: ms(-7),
    width: 0,
    height: 0,
    borderLeftWidth: ms(5),
    borderRightWidth: ms(5),
    borderBottomWidth: ms(8),
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderBottomColor: COCKPIT.brand,
  },
  puckDot: {
    width: ms(8),
    height: ms(8),
    borderRadius: ms(4),
    backgroundColor: COCKPIT.onBrand,
  },
  pin: {
    width: ms(32),
    height: ms(32),
    borderRadius: ms(16),
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: COCKPIT.onBrand,
  },
  pinStore: { backgroundColor: COCKPIT.warningSoft },
  pinDrop: { backgroundColor: COCKPIT.brand },
  actions: { position: 'absolute', right: ms(10), top: ms(10), gap: ms(8), alignItems: 'flex-end' },
  fab: {
    minWidth: ms(38),
    height: ms(38),
    borderRadius: ms(19),
    paddingHorizontal: ms(8),
    backgroundColor: COCKPIT.card,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: COCKPIT.border,
    shadowColor: COCKPIT.shadow,
    shadowOpacity: 0.1,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
  navigateFab: { flexDirection: 'row', gap: ms(3), width: 'auto', paddingHorizontal: ms(10) },
  navigateText: { ...CT_TYPE.micro, color: COCKPIT.onBrand },
});
