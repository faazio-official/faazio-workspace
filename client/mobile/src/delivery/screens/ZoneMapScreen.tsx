import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import MapView, { Marker, Polygon } from 'react-native-maps';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Crosshair, Maximize, Store } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { gateway, type DeliveryOrder, type DeliveryZoneBoundary } from '@/services/api/GatewayClient';
import { getCoarsePosition } from '@/services/location';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';
import { COCKPIT, CT_RADIUS, CT_SHADOW, CT_TONE, CT_TYPE } from '../theme/tokens';
import type { LatLng } from '@/features/delivery-partner/routeGeometry';
import type { DeliveryPartnerStackParamList } from '@/features/delivery-partner/navigation';
import { hs, ms, vs } from '@/utils/responsive';

type Props = NativeStackScreenProps<DeliveryPartnerStackParamList, 'ZoneMap'>;

/**
 * The zone boundary look, shared with the application form's zone card: a crisp solid border
 * over a translucent fill, so the boundary reads on the dark rider map without hiding the roads.
 */
const ZONE_STROKE = 'rgba(22,163,74,1)';
const ZONE_FILL = 'rgba(22,163,74,0.22)';
const ZONE_OUTSIDE_STROKE = 'rgba(217,119,6,0.95)';
const ZONE_OUTSIDE_FILL = 'rgba(217,119,6,0.22)';

export function ZoneMapScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const rider = useDeliveryPartnerStore((s) => s.rider);
  const mapRef = useRef<MapView | null>(null);
  const [position, setPosition] = useState<LatLng | null>(null);
  const [orders, setOrders] = useState<DeliveryOrder[]>([]);
  /** The server's real H3 zone border (admins.district_master.h3_cells + polygon ring). */
  const [boundary, setBoundary] = useState<DeliveryZoneBoundary | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    void getCoarsePosition()
      .then((pos) => active && setPosition({ latitude: pos.latitude, longitude: pos.longitude }))
      .catch(() => undefined);
    void gateway
      .getActiveDeliveryOrders()
      .then((rows) => active && setOrders(rows))
      .catch(() => undefined);
    void gateway
      .getDeliveryZoneBoundary()
      .then((b) => active && setBoundary(b))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const stores = useMemo(() => {
    const seen = new Set<string>();
    return orders
      .flatMap((order) => order.stops.filter((s) => s.stopType === 'PICKUP'))
      .filter((stop) => {
        if (typeof stop.latitude !== 'number' || typeof stop.longitude !== 'number') return false;
        if (seen.has(stop.label)) return false;
        seen.add(stop.label);
        return true;
      })
      .map((stop) => ({
        id: stop.stopId,
        label: stop.label || 'Store',
        latitude: stop.latitude as number,
        longitude: stop.longitude as number,
      }));
  }, [orders]);

  // Every polygon of the zone's multipolygon (outer ring + its holes), so disjoint islands and
  // inner holes draw exactly as the server computed them. An older payload without
  // multiPolygon falls back to the single outer ring.
  const zonePolygons = useMemo<{ outer: LatLng[]; holes: LatLng[][] }[]>(() => {
    const mp = boundary?.multiPolygon;
    if (mp && mp.length > 0) {
      return mp
        .filter((loops) => (loops[0]?.length ?? 0) > 0)
        .map((loops) => ({ outer: loops[0] ?? [], holes: loops.slice(1) }));
    }
    const single = boundary?.polygon ?? [];
    return single.length > 0 ? [{ outer: single, holes: [] }] : [];
  }, [boundary]);
  const zone = useMemo<LatLng[]>(
    () => zonePolygons.flatMap((poly) => [...poly.outer, ...poly.holes.flat()]),
    [zonePolygons],
  );
  const zoneStatus = boundary?.status ?? '';
  const zoneLive = zoneStatus === '' || zoneStatus === 'LIVE' || zoneStatus === 'SOFT_LAUNCH';
  const inZone = boundary ? boundary.inZone || boundary.inBuffer : false;

  const fit = useCallback(() => {
    const points = [...zone, ...stores, ...(position ? [position] : [])];
    if (!mapRef.current || points.length === 0) return;
    try {
      mapRef.current.fitToCoordinates(points, {
        edgePadding: { top: 80, right: 80, bottom: 260, left: 80 },
        animated: true,
      });
    } catch {
      // Mid-layout map; keep the current region.
    }
  }, [position, stores, zone]);

  useEffect(() => {
    if (ready) {
      const timer = setTimeout(fit, 250);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [ready, fit]);

  const recenter = useCallback(() => {
    if (!mapRef.current || !position) return;
    mapRef.current.animateToRegion(
      { ...position, latitudeDelta: 0.018, longitudeDelta: 0.018 },
      350,
    );
  }, [position]);

  const center = position ?? { latitude: 10.8765, longitude: 78.8185 };
  const liveOffers = orders.filter((o) => o.status === 'ASSIGNED').length;
  const storeCount = stores.length || 0;
  const zoneName = rider ? [rider.hubZone, rider.city].filter(Boolean).join(' · ') || 'Your zone' : 'Your zone';

  return (
    <View style={styles.root}>
      <MapView
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        initialRegion={{ ...center, latitudeDelta: 0.03, longitudeDelta: 0.03 }}
        onMapReady={() => setReady(true)}
        toolbarEnabled={false}
        showsUserLocation={false}
      >
        {zonePolygons.map((poly, index) => (
          <Polygon
            key={`zone-poly-${index}`}
            coordinates={poly.outer}
            holes={poly.holes.length > 0 ? poly.holes : undefined}
            strokeColor={zoneLive && inZone ? ZONE_STROKE : ZONE_OUTSIDE_STROKE}
            strokeWidth={2.5}
            fillColor={zoneLive && inZone ? ZONE_FILL : ZONE_OUTSIDE_FILL}
          />
        ))}
        {position ? (
          <Marker coordinate={position} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false}>
            <View style={styles.riderDot}>
              <View style={styles.riderDotCore} />
            </View>
          </Marker>
        ) : null}
        {stores.map((store) => (
          <Marker
            key={store.id}
            coordinate={{ latitude: store.latitude, longitude: store.longitude }}
            anchor={{ x: 0.5, y: 0.5 }}
            tracksViewChanges={false}
          >
            <View style={styles.pin}>
              <Store size={ms(14)} color={COCKPIT.warning} strokeWidth={2.2} />
            </View>
          </Marker>
        ))}
      </MapView>

      <View style={[styles.topBar, { paddingTop: insets.top + vs(8) }]}>
        <Pressable
          onPress={() => navigation.goBack()}
          style={styles.back}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <ArrowLeft size={ms(18)} color={COCKPIT.ink} strokeWidth={2.2} />
        </Pressable>
        <View style={styles.zoneChip}>
          <AppText style={styles.zoneChipText} numberOfLines={1}>Assigned delivery zone</AppText>
        </View>
      </View>

      <View style={styles.fabColumn}>
        <Pressable
          onPress={recenter}
          style={styles.fab}
          accessibilityRole="button"
          accessibilityLabel="Recenter on rider"
        >
          <Crosshair size={ms(19)} color={COCKPIT.brand} strokeWidth={2} />
        </Pressable>
        <Pressable
          onPress={fit}
          style={styles.fab}
          accessibilityRole="button"
          accessibilityLabel="Fit entire zone"
        >
          <Maximize size={ms(18)} color={COCKPIT.inkMuted} strokeWidth={2} />
        </Pressable>
      </View>

      <View style={[styles.sheet, { paddingBottom: insets.bottom + vs(14) }]}>
        <View style={styles.sheetHead}>
          <AppText style={styles.sheetKicker}>YOUR OPERATING ZONE</AppText>
          <View style={styles.demandRow}>
            <View style={styles.demandDot} />
            <AppText style={styles.demandText}>
              {liveOffers > 0 ? `${liveOffers} live offer${liveOffers > 1 ? 's' : ''}` : 'Steady demand'}
            </AppText>
          </View>
        </View>
        <AppText style={styles.sheetTitle}>{zoneName}</AppText>
        {zoneStatus && !zoneLive ? (
          <View style={styles.outsidePill}>
            <AppText style={styles.outsidePillText}>Zone {zoneStatus}</AppText>
          </View>
        ) : null}
        {boundary && !inZone ? (
          <View style={styles.outsidePill}>
            <AppText style={styles.outsidePillText}>Outside assigned zone</AppText>
          </View>
        ) : null}
        <View style={styles.sheetMeta}>
          <View style={styles.metaItem}>
            <Store size={ms(14)} color={COCKPIT.brand} strokeWidth={2} />
            <AppText style={styles.metaText}>{storeCount} active store{storeCount === 1 ? '' : 's'}</AppText>
          </View>
          <AppText style={styles.metaMuted}>H3 zone coverage</AppText>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COCKPIT.canvas },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    paddingHorizontal: hs(16),
  },
  back: {
    width: ms(40),
    height: ms(40),
    borderRadius: ms(20),
    backgroundColor: COCKPIT.card,
    alignItems: 'center',
    justifyContent: 'center',
    ...CT_SHADOW.card,
  },
  zoneChip: {
    backgroundColor: COCKPIT.card,
    paddingHorizontal: hs(12),
    paddingVertical: vs(9),
    borderRadius: CT_RADIUS.md,
    ...CT_SHADOW.card,
  },
  zoneChipText: { ...CT_TYPE.micro, color: COCKPIT.ink },
  outsidePill: {
    alignSelf: 'flex-start',
    marginTop: vs(8),
    backgroundColor: COCKPIT.warningSoft,
    borderRadius: CT_RADIUS.pill,
    paddingHorizontal: hs(10),
    paddingVertical: vs(6),
    borderWidth: 1,
    borderColor: COCKPIT.warning,
  },
  outsidePillText: { ...CT_TYPE.micro, color: CT_TONE.warning.fg },
  fabColumn: { position: 'absolute', left: hs(16), bottom: vs(190), gap: vs(10) },
  fab: {
    width: ms(46),
    height: ms(46),
    borderRadius: ms(23),
    backgroundColor: COCKPIT.card,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: COCKPIT.border,
    ...CT_SHADOW.card,
  },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: COCKPIT.card,
    borderTopWidth: 1,
    borderTopColor: COCKPIT.border,
    paddingHorizontal: hs(20),
    paddingTop: vs(16),
    borderTopLeftRadius: CT_RADIUS.xl,
    borderTopRightRadius: CT_RADIUS.xl,
  },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sheetKicker: { ...CT_TYPE.micro, color: COCKPIT.brand },
  demandRow: { flexDirection: 'row', alignItems: 'center', gap: hs(5) },
  demandDot: { width: ms(6), height: ms(6), borderRadius: ms(3), backgroundColor: COCKPIT.success },
  demandText: { ...CT_TYPE.micro, color: COCKPIT.inkMuted },
  sheetTitle: { ...CT_TYPE.title, color: COCKPIT.ink, marginTop: vs(8) },
  sheetMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: vs(12),
    paddingTop: vs(12),
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: COCKPIT.border,
  },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: hs(6) },
  metaText: { ...CT_TYPE.micro, color: COCKPIT.ink },
  metaMuted: { ...CT_TYPE.micro, color: COCKPIT.inkSubtle },
  pin: {
    width: ms(28),
    height: ms(28),
    borderRadius: ms(14),
    backgroundColor: COCKPIT.warningSoft,
    borderWidth: 1,
    borderColor: COCKPIT.warning,
    alignItems: 'center',
    justifyContent: 'center',
  },
  riderDot: {
    width: ms(26),
    height: ms(26),
    borderRadius: ms(13),
    backgroundColor: 'rgba(22,39,233,0.22)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  riderDotCore: {
    width: ms(12),
    height: ms(12),
    borderRadius: ms(6),
    backgroundColor: COCKPIT.brand,
    borderWidth: 2,
    borderColor: COCKPIT.onBrand,
  },
});
