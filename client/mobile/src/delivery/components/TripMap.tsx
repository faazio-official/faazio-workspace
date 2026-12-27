import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import MapView, { Marker, Polygon, Polyline, type Region } from 'react-native-maps';
import { Crosshair, Navigation, Store, User } from 'lucide-react-native';
import AppText from '@/components/AppText';
import type { LatLng } from '@/features/delivery-partner/routeGeometry';
import { decodePolyline } from '@/features/delivery-partner/routeGeometry';
import { useCockpitColors } from '../theme/themeStore';
import { useCockpitTheme } from '../theme/themeStore';
import { CT_FLOAT_SHADOW, CT_RADIUS, CT_TOUCH, CT_TYPE } from '../theme/tokens';
import { DARK_MAP_STYLE, LIGHT_MAP_STYLE } from './mapStyles';
import { useRiderBearing, useSmoothedCoordinate } from './useSmoothedCoordinate';
import { ms } from '@/utils/responsive';

type Coord = { latitude: number; longitude: number };

interface Props {
  rider: (Coord & { heading?: number }) | null;
  pickup?: Coord | null;
  drop?: Coord | null;
  target?: Coord | null;
  polyline?: string | null;
  interactive?: boolean;
  style?: StyleProp<ViewStyle>;
  /** Assigned zone border (outer ring) drawn under the route. */
  zone?: LatLng[] | null;
  /** Extra bottom offset for the recenter FAB (e.g. above the Feed peek sheet). */
  fabBottom?: number;
  /** Hide the built-in Navigate button and show only the recenter FAB (Feed collapsed map). */
  recenterOnly?: boolean;
  /** Hide the floating map buttons entirely (e.g. while the Feed sheet is expanded). */
  hideControls?: boolean;
  testID?: string;
}

function hasFix(p: Coord | null | undefined): p is Coord {
  return !!p && Number.isFinite(p.latitude) && Number.isFinite(p.longitude);
}

export function TripMap({
  rider,
  pickup,
  drop,
  target,
  polyline,
  interactive = true,
  style,
  zone,
  fabBottom,
  recenterOnly = false,
  hideControls = false,
  testID,
}: Props) {
  const C = useCockpitColors();
  const dark = useCockpitTheme((s) => s.dark);
  const mapRef = useRef<MapView | null>(null);
  const [ready, setReady] = useState(false);
  const riderAt = useSmoothedCoordinate(rider);
  const riderHeading = useRiderBearing(rider);

  const points: LatLng[] = useMemo(() => {
    const decoded = decodePolyline(polyline);
    if (decoded.length > 1) return decoded;
    const fromStops: LatLng[] = [];
    if (hasFix(rider)) fromStops.push({ latitude: rider.latitude, longitude: rider.longitude });
    if (hasFix(pickup)) fromStops.push({ latitude: pickup.latitude, longitude: pickup.longitude });
    if (hasFix(drop)) fromStops.push({ latitude: drop.latitude, longitude: drop.longitude });
    return fromStops;
  }, [polyline, rider, pickup, drop]);

  const geometry = useMemo(() => {
    const pts = [...points];
    if (hasFix(rider)) pts.push({ latitude: rider.latitude, longitude: rider.longitude });
    if (hasFix(pickup)) pts.push({ latitude: pickup.latitude, longitude: pickup.longitude });
    if (hasFix(drop)) pts.push({ latitude: drop.latitude, longitude: drop.longitude });
    if (zone && zone.length > 0) pts.push(...zone);
    return pts.filter((p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude));
  }, [points, rider, pickup, drop, zone]);

  const fit = useCallback(() => {
    if (!mapRef.current || geometry.length === 0) return;
    const timer = setTimeout(() => {
      mapRef.current?.fitToCoordinates(geometry, {
        edgePadding: { top: 120, right: 72, bottom: 260, left: 72 },
        animated: true,
      });
    }, 80);
    return () => clearTimeout(timer);
  }, [geometry]);

  useEffect(() => {
    if (!ready) return;
    return fit();
  }, [ready, fit]);

  const navigateTarget = target && hasFix(target) ? target : hasFix(drop) ? drop : null;
  const openDirections = useCallback(() => {
    if (!navigateTarget) return;
    const url =
      `https://www.google.com/maps/dir/?api=1&destination=` +
      `${navigateTarget.latitude},${navigateTarget.longitude}&travelmode=driving`;
    void import('react-native').then(({ Linking }) => Linking.openURL(url));
  }, [navigateTarget]);

  const initialRegion: Region = useMemo(() => {
    if (hasFix(rider)) {
      return { latitude: rider.latitude, longitude: rider.longitude, latitudeDelta: 0.02, longitudeDelta: 0.02 };
    }
    if (geometry.length > 0) {
      const first = geometry[0];
      return { latitude: first.latitude, longitude: first.longitude, latitudeDelta: 0.04, longitudeDelta: 0.04 };
    }
    return { latitude: 20.5937, longitude: 78.9629, latitudeDelta: 8, longitudeDelta: 8 };
    // Initial region only — subsequent fits use fitToCoordinates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <View testID={testID} style={[styles.wrap, { backgroundColor: C.canvas }, style]}>
      <MapView
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        initialRegion={initialRegion}
        customMapStyle={dark ? DARK_MAP_STYLE : LIGHT_MAP_STYLE}
        onMapReady={() => setReady(true)}
        showsUserLocation={false}
        showsMyLocationButton={false}
        toolbarEnabled={false}
        rotateEnabled={interactive}
        scrollEnabled={interactive}
        zoomEnabled={interactive}
        pitchEnabled={false}
      >
        {zone && zone.length > 2 ? (
          <Polygon
            coordinates={zone}
            strokeColor={C.brand}
            strokeWidth={1.5}
            fillColor={dark ? 'rgba(52,211,153,0.14)' : 'rgba(22,163,74,0.10)'}
          />
        ) : null}
        {points.length > 1 ? (
          <Polyline coordinates={points} strokeColor={C.brand} strokeWidth={4} />
        ) : null}
        {hasFix(pickup) ? (
          <Marker coordinate={pickup} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false}>
            <View style={[styles.pin, { backgroundColor: C.card }]}>
              <Store size={ms(16)} color={C.warning} strokeWidth={2.2} />
            </View>
          </Marker>
        ) : null}
        {hasFix(drop) ? (
          <Marker coordinate={drop} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false}>
            <View style={[styles.pin, { backgroundColor: C.ink }]}>
              <User size={ms(16)} color={C.onInk} strokeWidth={2.2} />
            </View>
          </Marker>
        ) : null}
        {riderAt ? (
          <Marker coordinate={riderAt} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false} flat>
            <View style={[styles.puckHalo, { backgroundColor: dark ? 'rgba(96,165,250,0.24)' : 'rgba(37,99,235,0.18)' }]}>
              <View style={[styles.puck, { backgroundColor: C.brand }]}>
                <View
                  style={[
                    styles.puckArrow,
                    { backgroundColor: C.onBrand, transform: [{ rotate: `${riderHeading ?? 0}deg` }] },
                  ]}
                />
              </View>
            </View>
          </Marker>
        ) : null}
      </MapView>

      <View
        style={[
          styles.actions,
          fabBottom !== undefined ? { bottom: fabBottom } : null,
          hideControls ? { display: 'none' } : null,
        ]}
        pointerEvents="box-none"
      >
        <Pressable
          onPress={fit}
          accessibilityRole="button"
          accessibilityLabel="Recenter map on my location"
          style={({ pressed }) => [
            styles.fab,
            { backgroundColor: C.card, opacity: pressed ? 0.75 : 1 },
          ]}
        >
          <Crosshair size={ms(22)} color={C.ink} strokeWidth={2} />
        </Pressable>
        {!recenterOnly && navigateTarget ? (
          <Pressable
            onPress={openDirections}
            accessibilityRole="button"
            accessibilityLabel="Navigate to destination"
            style={({ pressed }) => [
              styles.navigateFab,
              { backgroundColor: C.ink, opacity: pressed ? 0.8 : 1 },
            ]}
          >
            <Navigation size={ms(16)} color={C.onInk} strokeWidth={2.2} />
            <AppText style={[styles.navigateText, { color: C.onInk }]}>Navigate</AppText>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, overflow: 'hidden', borderRadius: CT_RADIUS.lg },
  actions: {
    position: 'absolute',
    right: 16,
    bottom: 24,
    alignItems: 'flex-end',
    gap: 12,
  },
  fab: {
    width: CT_TOUCH,
    height: CT_TOUCH,
    borderRadius: CT_TOUCH / 2,
    alignItems: 'center',
    justifyContent: 'center',
    ...CT_FLOAT_SHADOW,
  },
  navigateFab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: CT_TOUCH,
    paddingHorizontal: 16,
    borderRadius: CT_TOUCH / 2,
    ...CT_FLOAT_SHADOW,
  },
  navigateText: { ...CT_TYPE.label },
  pin: {
    width: ms(34),
    height: ms(34),
    borderRadius: ms(17),
    alignItems: 'center',
    justifyContent: 'center',
  },
  puckHalo: {
    width: ms(42),
    height: ms(42),
    borderRadius: ms(21),
    alignItems: 'center',
    justifyContent: 'center',
  },
  puck: {
    width: ms(22),
    height: ms(22),
    borderRadius: ms(11),
    alignItems: 'center',
    justifyContent: 'center',
  },
  puckArrow: {
    width: ms(8),
    height: ms(4),
    borderRadius: 2,
    marginTop: -ms(6),
  },
});
