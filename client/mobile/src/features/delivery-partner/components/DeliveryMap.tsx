import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import MapView, { Circle, Marker, Polyline } from 'react-native-maps';
import { MapPinOff } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import { hs, ms, vs } from '@/utils/responsive';
import type { LatLng } from '../routeGeometry';

/** One numbered pin. `kind` picks the pin colour; `done` mutes an already-finished stop. */
export interface MapStop extends LatLng {
  id: string;
  /** 1-based position on the route (never shown for a plain zone pin). */
  order?: number;
  kind: 'pickup' | 'drop';
  done?: boolean;
  title: string;
  subtitle?: string;
}

/** A coverage/demand ring drawn around the rider (hub zone). */
export interface MapZone extends LatLng {
  id: string;
  radiusMeters: number;
}

interface Props {
  stops: MapStop[];
  /** Decoded road polylines, drawn under the pins. */
  routes?: LatLng[][];
  zones?: MapZone[];
  /** Draw the device's own blue dot (needs the location permission). */
  showsUserLocation?: boolean;
  /** Static preview: gestures off (an offer the rider has not accepted yet). */
  interactive?: boolean;
  style?: StyleProp<ViewStyle>;
  /** Copy for the static card when there is nothing to draw yet. */
  placeholderTitle?: string;
  placeholderBody?: string;
}

/** How long the map gets to become ready before the static fallback replaces it. */
const READY_TIMEOUT_MS = 4000;
const PADDING = { top: vs(48), right: hs(48), bottom: vs(48), left: hs(48) };

function pinColor(stop: MapStop): string {
  if (stop.done) return DELIVERY.success;
  if (stop.kind === 'pickup') return DELIVERY.warning;
  return DELIVERY.brand;
}

/**
 * The rider cockpit's single map surface: pins, decoded road polylines, the hub coverage ring and
 * the device dot, auto-fitted to whatever the current state has to show. When the map cannot come up
 * (no key/tiles, flight mode, denied location) it degrades to a static card instead of a blank box.
 */
export function DeliveryMap({
  stops,
  routes,
  zones,
  showsUserLocation = true,
  interactive = true,
  style,
  placeholderTitle = 'Map unavailable',
  placeholderBody = 'Turn on location to see your route on the map.',
}: Props) {
  const mapRef = useRef<MapView | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  const pins = useMemo(
    () => stops.filter((s) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude)),
    [stops],
  );
  const geometry = useMemo(() => {
    const fromRoutes = (routes ?? []).flat();
    const fromZones = (zones ?? []).map((z) => ({ latitude: z.latitude, longitude: z.longitude }));
    const all = [...pins, ...fromRoutes, ...fromZones];
    return all.filter((p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude));
  }, [pins, routes, zones]);

  const fit = useCallback(() => {
    if (geometry.length === 0) return undefined;
    const timer = setTimeout(() => {
      try {
        mapRef.current?.fitToCoordinates(geometry, { edgePadding: PADDING, animated: false });
      } catch {
        // A map that is still laying out cannot fit yet; the initial region stays on screen.
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [geometry]);

  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => setFailed(true), READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [ready]);

  useEffect(() => {
    if (!ready) return undefined;
    return fit();
  }, [ready, fit]);

  const initialRegion = useMemo(() => {
    const first = geometry[0];
    return {
      latitude: first?.latitude ?? 0,
      longitude: first?.longitude ?? 0,
      latitudeDelta: 0.03,
      longitudeDelta: 0.03,
    };
  }, [geometry]);

  if (failed || geometry.length === 0) {
    return (
      <View style={[styles.fallback, style]}>
        <View style={styles.fallbackIcon}>
          <MapPinOff size={ms(20)} color={DELIVERY.inkMuted} strokeWidth={1.75} />
        </View>
        <AppText style={styles.fallbackTitle}>{placeholderTitle}</AppText>
        <AppText style={styles.fallbackBody}>{placeholderBody}</AppText>
      </View>
    );
  }

  return (
    <View style={[styles.wrap, style]}>
      <MapView
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        initialRegion={initialRegion}
        showsUserLocation={showsUserLocation}
        showsMyLocationButton={false}
        toolbarEnabled={false}
        scrollEnabled={interactive}
        zoomEnabled={interactive}
        rotateEnabled={false}
        pitchEnabled={false}
        onMapReady={() => setReady(true)}
      >
        {(zones ?? []).map((zone) => (
          <Circle
            key={zone.id}
            center={{ latitude: zone.latitude, longitude: zone.longitude }}
            radius={zone.radiusMeters}
            strokeColor={DELIVERY.brand}
            strokeWidth={1}
            fillColor={DELIVERY.brandTint}
          />
        ))}
        {(routes ?? []).map((line, index) => (
          <Polyline
            key={`route-${index}`}
            coordinates={line}
            strokeColor={DELIVERY.brand}
            strokeWidth={4}
          />
        ))}
        {pins.map((stop) => (
          <Marker
            key={stop.id}
            coordinate={{ latitude: stop.latitude, longitude: stop.longitude }}
            title={stop.title}
            description={stop.subtitle}
            tracksViewChanges={false}
          >
            <View style={[styles.pin, { backgroundColor: pinColor(stop) }]}>
              <AppText style={styles.pinLabel}>{stop.order ?? ''}</AppText>
            </View>
          </Marker>
        ))}
      </MapView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { overflow: 'hidden', backgroundColor: DELIVERY.surfaceAlt },
  pin: {
    width: ms(26),
    height: ms(26),
    borderRadius: ms(13),
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: DELIVERY.onBrand,
  },
  pinLabel: { ...DP_TYPE.micro, color: DELIVERY.onBrand, fontWeight: '600' },
  fallback: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: hs(24),
    paddingVertical: vs(20),
    backgroundColor: DELIVERY.surfaceAlt,
    gap: vs(4),
  },
  fallbackIcon: {
    width: ms(40),
    height: ms(40),
    borderRadius: ms(20),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: DELIVERY.surface,
    marginBottom: vs(6),
  },
  fallbackTitle: { ...DP_TYPE.label, color: DELIVERY.ink, textAlign: 'center' },
  fallbackBody: { ...DP_TYPE.caption, color: DELIVERY.inkMuted, textAlign: 'center' },
});