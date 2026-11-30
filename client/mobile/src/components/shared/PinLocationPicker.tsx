import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import MapView, { PROVIDER_GOOGLE } from 'react-native-maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, LocateFixed, MapPin, X } from 'lucide-react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import AppText from '@/components/AppText';
import OverlaySurface from '@/components/shared/OverlaySurface';
import { ms, vs, hs } from '@/utils/responsive';
import {
  reverseGeocode,
  type Coordinates,
  type ReverseGeocodeResult,
} from '@/services/location';
import { refreshLiveLocation } from '@/hooks/useLiveLocation';
import PreciseLocationSheet from '@/components/shared/PreciseLocationSheet';
import { useLocationStore } from '@/state/locationStore';
import { neutral, semantic, semanticTint } from '@/theme/brandTokens';

/** A confirmed delivery point: the map-centre coordinate plus its reverse-geocoded label. */
export interface PinSelection {
  coordinates: Coordinates;
  address: string;
  place: ReverseGeocodeResult | null;
}

interface Props {
  visible: boolean;
  /** Existing point (a saved address, or the current origin) — the marker starts here. */
  initial: Coordinates | null;
  title?: string;
  onCancel: () => void;
  onPick: (selection: PinSelection) => void;
}

interface BodyProps {
  /** Existing point (a saved address, or the current origin) — the marker starts here. */
  initial: Coordinates | null;
  title?: string;
  onCancel: () => void;
  onPick: (selection: PinSelection) => void;
  /**
   * `overlay` (default) is the in-tree sheet path (saved-address editor). `screen` is the full
   * navigation page pushed from the Home header — it swaps the close glyph for a back chevron.
   */
  variant?: 'overlay' | 'screen';
}

// Tighter zoom for an explicit "use my location", so the pin lands on a building rather than a street.
const LOCATE_DELTA = 0.0025;
// Balloon pin geometry. The SVG viewBox is 100×120 and the tip is drawn exactly at y=120, so the
// rendered tip sits on the bottom edge of the box. Height is kept proportional to width.
const PIN_W = ms(60);
const PIN_H = (PIN_W * 120) / 100;

/** Big red balloon pin. Its pointed tip is the exact map centre — the confirm coordinate. */
export function DeliveryBalloon() {
  return (
    <Svg viewBox="0 0 100 120" width={PIN_W} height={PIN_H}>
      <Path
        d="M 50,120 C 50,120 12,74 10,52 C 8,26 26,6 50,6 C 74,6 92,26 90,52 C 88,74 50,120 50,120 Z"
        fill={semantic.danger}
      />
      <Circle cx="50" cy="46" r="17" fill={neutral.card} opacity={0.95} />
      <Circle cx="50" cy="46" r="8" fill={semantic.danger} />
    </Svg>
  );
}

// Map centre when neither a saved point nor a live fix exists. Karaikal town — the service area's
// home. Viewport default only: never submitted as a delivery point.
const FALLBACK = { latitude: 10.9254, longitude: 79.838 };

/**
 * Customer map pin drop. Used when the user is near no saved address and needs the pin exactly on
 * their gate/building rather than the street centroid a reverse geocode returns.
 *
 * The map is native (`react-native-maps`). Confirming only requires a tapped/dragged point, so a
 * missing Maps key never blocks the flow — the address preview just falls back to coordinates.
 *
 * The body is exported so the same map can render either as an in-tree overlay (saved-address
 * editor) or as its own navigation page (`PinLocationScreen`, pushed from the Home header).
 */
export function PinLocationBody({
  initial,
  title = 'Set your delivery point',
  onCancel,
  onPick,
  variant = 'overlay',
}: BodyProps) {
  const insets = useSafeAreaInsets();
  // Select the store object itself (stable identity between store updates) and derive the point
  // with useMemo — a selector returning a fresh object per call breaks useSyncExternalStore's
  // snapshot cache and re-renders forever ("Maximum update depth exceeded").
  const activeLocation = useLocationStore((s) => s.activeLocation);
  const stored = useMemo(
    () =>
      activeLocation &&
      typeof activeLocation.latitude === 'number' &&
      typeof activeLocation.longitude === 'number' &&
      !(activeLocation.latitude === 0 && activeLocation.longitude === 0)
        ? { latitude: activeLocation.latitude, longitude: activeLocation.longitude }
        : null,
    [activeLocation],
  );
  const [pin, setPin] = useState<Coordinates>(initial ?? stored ?? FALLBACK);
  const [address, setAddress] = useState('');
  const [place, setPlace] = useState<ReverseGeocodeResult | null>(null);
  const [resolving, setResolving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [accuracySheet, setAccuracySheet] = useState(false);
  // A pin only counts once it is real — an existing point, or a deliberate tap/drag. The fallback
  // is a viewport centre for orientation and must never be confirmed as the delivery point.
  const [picked, setPicked] = useState(initial != null || stored != null);
  const mapRef = useRef<MapView>(null);
  // Stale-guard + debounce handle for the settle-then-geocode cycle (useRef survives re-renders).
  const resolveSeq = useRef(0);
  const resolveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const real = initial ?? stored;
    const start = real ?? FALLBACK;
    setPin(start);
    setPicked(real != null);
    setAddress('');
    setPlace(null);
    if (real) void resolve(start);
    // Mount-time seed only: a fresh open (overlay) or a fresh navigation (screen) starts here;
    // dragging afterwards updates the pin deliberately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const resolve = async (point: Coordinates) => {
    const requestId = ++resolveSeq.current;
    setResolving(true);
    const result = await reverseGeocode(point.latitude, point.longitude);
    if (requestId !== resolveSeq.current) return; // a newer drag superseded this lookup
    const formatted =
      [result?.name, result?.street, result?.district, result?.city, result?.region]
        .filter(Boolean)
        .join(', ') || `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`;
    setPlace(result);
    setAddress(formatted);
    setResolving(false);
  };

  // Reverse geocoding runs only after the map stops moving, and never while the user is still
  // dragging — each settle restarts a short timer so a pinch-zoom chain fires one lookup, not six.
  const scheduleResolve = (point: Coordinates) => {
    setPin(point);
    setPicked(true);
    setResolving(true);
    if (resolveTimer.current) clearTimeout(resolveTimer.current);
    resolveTimer.current = setTimeout(() => void resolve(point), 400);
  };

  const moveTo = (point: Coordinates) => {
    setPin(point);
    setPicked(true);
    void resolve(point);
  };

  /** Slide the map so `point` becomes the visual centre (where the balloon tip sits). */
  const focusMap = (point: Coordinates) => {
    mapRef.current?.animateToRegion(
      {
        latitude: point.latitude,
        longitude: point.longitude,
        latitudeDelta: LOCATE_DELTA,
        longitudeDelta: LOCATE_DELTA,
      },
      450,
    );
  };

  const useMyLocation = async () => {
    setLocating(true);
    const outcome = await refreshLiveLocation(true);
    setLocating(false);
    if (outcome === 'approximate') {
      // Coarse grant accepted: the map centres on the neighbourhood fix and the sheet offers the
      // precise upgrade. The pin-drop flow itself is the manual fallback, so onboarding continues.
      setAccuracySheet(true);
    }
    if (outcome !== 'ready' && outcome !== 'approximate') return;
    const fix = useLocationStore.getState().deviceFix;
    if (!fix) return;
    const point = { latitude: fix.latitude, longitude: fix.longitude };
    moveTo(point);
    // The pin is fixed at the centre, so the map must travel to the fix for the tip to land on it.
    focusMap(point);
  };

  // Pending timer must not resolve after the sheet closes.
  useEffect(
    () => () => {
      if (resolveTimer.current) clearTimeout(resolveTimer.current);
    },
    [],
  );

  return (
    <View style={styles.container}>
        <View style={[styles.header, { paddingTop: insets.top + vs(8) }]}>
          <Pressable
            onPress={onCancel}
            style={styles.iconBtn}
            accessibilityLabel={variant === 'screen' ? 'Back' : 'Close map'}
          >
            {variant === 'screen' ? (
              <ChevronLeft size={ms(22)} color={neutral.ink} />
            ) : (
              <X size={ms(20)} color={neutral.ink} />
            )}
          </Pressable>
          <AppText style={styles.title}>{title}</AppText>
          <View style={styles.iconBtn} />
        </View>

        <View style={styles.mapWrap}>
          <MapView
            ref={mapRef}
            style={styles.map}
            provider={Platform.OS === 'android' ? PROVIDER_GOOGLE : undefined}
            initialRegion={{
              latitude: pin.latitude,
              longitude: pin.longitude,
              latitudeDelta: 0.012,
              longitudeDelta: 0.012,
            }}
            onRegionChangeComplete={(region) =>
              scheduleResolve({ latitude: region.latitude, longitude: region.longitude })
            }
          />
          {/* The balloon is fixed at the visual centre; the map moves under it. Its pointed tip is
              lifted so it rests on the exact centre pixel — that is the coordinate we confirm. */}
          <View pointerEvents="none" style={styles.centrePin}>
            <View style={styles.pinLift}>
              <DeliveryBalloon />
            </View>
          </View>
        </View>

        <View style={[styles.sheet, { paddingBottom: insets.bottom + vs(14) }]}>
          <View style={styles.pinRow}>
            <MapPin size={ms(18)} color={semantic.success} />
            <View style={{ flex: 1 }}>
              <AppText style={styles.pinLabel}>Selected point</AppText>
              <AppText style={styles.pinValue} numberOfLines={2}>
                {!picked
                  ? 'Tap the map or drag the pin to your exact door'
                  : resolving
                    ? 'Resolving address…'
                    : address}
              </AppText>
            </View>
          </View>

          <View style={styles.actions}>
            <Pressable
              style={({ pressed }) => [styles.locateBtn, pressed && { opacity: 0.7 }]}
              onPress={() => void useMyLocation()}
              disabled={locating}
              accessibilityRole="button"
              accessibilityLabel="Use my current location"
            >
              {locating ? (
                <ActivityIndicator size="small" color={semantic.success} />
              ) : (
                <LocateFixed size={ms(15)} color={semantic.success} />
              )}
              <AppText style={styles.locateText}>Use my location</AppText>
            </Pressable>
            <Pressable
              style={({ pressed }) => [
                styles.confirmBtn,
                pressed && { opacity: 0.9 },
                !picked && styles.confirmBtnDisabled,
              ]}
              onPress={() => onPick({ coordinates: pin, address, place })}
              disabled={resolving || !picked}
              accessibilityRole="button"
              accessibilityState={{ disabled: resolving || !picked }}
              accessibilityLabel="Confirm delivery point"
            >
              <AppText style={styles.confirmText}>Confirm point</AppText>
            </Pressable>
          </View>
        </View>
        <PreciseLocationSheet
          visible={accuracySheet}
          onClose={() => setAccuracySheet(false)}
        />
    </View>
  );
}

/**
 * In-tree overlay wrapper (saved-address editor). The map body itself is `PinLocationBody`, so the
 * Home header can push the same map as its own navigation page instead of painting over the feed.
 */
export default function PinLocationPicker({ visible, initial, title, onCancel, onPick }: Props) {
  return (
    <OverlaySurface visible={visible} onRequestClose={onCancel} fade={false}>
      <PinLocationBody
        initial={initial}
        title={title}
        onCancel={onCancel}
        onPick={onPick}
        variant="overlay"
      />
    </OverlaySurface>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: neutral.card },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: hs(16),
    paddingBottom: vs(10),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: neutral.border,
  },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: ms(15), fontWeight: '600', color: neutral.ink },
  map: { flex: 1 },
  mapWrap: { flex: 1 },
  centrePin: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Half the balloon height lifts the box so its bottom edge (the tip) sits on the exact centre.
  pinLift: {
    width: PIN_W,
    height: PIN_H,
    transform: [{ translateY: -PIN_H / 2 }],
  },
  sheet: {
    paddingHorizontal: hs(16),
    paddingTop: vs(14),
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: neutral.border,
    backgroundColor: neutral.card,
  },
  pinRow: { flexDirection: 'row', gap: hs(10), alignItems: 'flex-start' },
  pinLabel: { fontSize: ms(11), fontWeight: '600', color: neutral.inkMuted },
  pinValue: { fontSize: ms(12), fontWeight: '600', color: neutral.ink, marginTop: vs(2) },
  actions: { flexDirection: 'row', gap: hs(10), marginTop: vs(14) },
  locateBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: hs(6),
    paddingVertical: vs(11),
    borderRadius: ms(10),
    backgroundColor: semanticTint.success,
  },
  locateText: { fontSize: ms(12), fontWeight: '600', color: semantic.success },
  confirmBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: vs(11),
    borderRadius: ms(10),
    backgroundColor: semantic.success,
  },
  confirmText: { fontSize: ms(12), fontWeight: '600', color: neutral.card },
  confirmBtnDisabled: { opacity: 0.4 },
});
