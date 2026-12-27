import React, { useMemo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { MapPin, Package, Store } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { DP_TYPE } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { hs, ms, vs } from '@/utils/responsive';

export type DPRouteStopKind = 'pickup' | 'drop' | 'stop';

export interface DPRouteRailStop {
  label: string;
  done?: boolean;
  kind?: DPRouteStopKind;
}

function iconForStop(stop: DPRouteRailStop, index: number, total: number): typeof Store {
  if (stop.kind === 'pickup') return Store;
  if (stop.kind === 'drop') return MapPin;
  if (stop.kind === 'stop') return Package;
  const label = stop.label.toLowerCase();
  if (/store|pickup|shop|mart|restaurant|pharma|pick/.test(label)) return Store;
  if (/customer|drop|home|door|deliver/.test(label)) return MapPin;
  if (index === 0) return Store;
  if (index === total - 1) return MapPin;
  return Package;
}

interface DPRouteRailProps {
  stops: DPRouteRailStop[];
  activeIndex?: number;
  style?: StyleProp<ViewStyle>;
}

/** Route progress rail: a thin route line with one stop marker per leg. */
export function DPRouteRail({ stops, activeIndex = 0, style }: DPRouteRailProps) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  if (stops.length === 0) return null;
  return (
    <View
      style={[styles.rail, style]}
      accessibilityRole="progressbar"
      accessibilityLabel={`Route: ${stops.map((stop) => stop.label).join(' to ')}`}
    >
      {stops.map((stop, index) => {
        const isDone = stop.done ?? index < activeIndex;
        const isCurrent = !isDone && index === activeIndex;
        const reached = isDone || isCurrent;
        const leftDone = isDone || index <= activeIndex;
        const rightDone = isDone || index < activeIndex;
        const StopIcon = iconForStop(stop, index, stops.length);
        return (
          <View key={`${stop.label}-${index}`} style={styles.cell}>
            <View style={styles.dotRow}>
              <View
                style={[
                  styles.halfLine,
                  { backgroundColor: leftDone ? C.brand : C.hairline },
                  index === 0 && styles.hidden,
                ]}
              />
              <View
                style={[
                  styles.node,
                  reached
                    ? { backgroundColor: C.brand }
                    : { backgroundColor: C.hudSoft },
                  isCurrent && styles.nodeCurrent,
                ]}
              >
                <StopIcon
                  size={ms(13)}
                  color={reached ? C.onBrand : C.inkMuted}
                  strokeWidth={1.8}
                />
              </View>
              <View
                style={[
                  styles.halfLine,
                  { backgroundColor: rightDone ? C.brand : C.hairline },
                  index === stops.length - 1 && styles.hidden,
                ]}
              />
            </View>
            <AppText style={[styles.label, reached && styles.labelActive]} numberOfLines={1}>
              {stop.label}
            </AppText>
          </View>
        );
      })}
    </View>
  );
}

const NODE = ms(24);
const LINE = Math.max(2, vs(2));

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    rail: { flexDirection: 'row', alignItems: 'flex-start' },
    cell: { flex: 1 },
    dotRow: { flexDirection: 'row', alignItems: 'center' },
    halfLine: { flex: 1, height: LINE, borderRadius: LINE / 2, marginHorizontal: hs(2) },
    node: {
      width: NODE,
      height: NODE,
      borderRadius: NODE / 2,
      alignItems: 'center',
      justifyContent: 'center',
    },
    nodeCurrent: { borderWidth: ms(2), borderColor: C.brandSoft },
    hidden: { opacity: 0 },
    label: { ...DP_TYPE.caption, color: C.inkMuted, marginTop: vs(8), textAlign: 'center' },
    labelActive: { color: C.ink },
  });
