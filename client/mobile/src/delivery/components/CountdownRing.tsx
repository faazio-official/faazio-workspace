import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import AppText from '@/components/AppText';
import { type CockpitPalette, CT_TYPE } from '../theme/tokens';
import { useCockpitColors } from '../theme/themeStore';

interface Props {
  remaining: number;
  total: number;
  size?: number;
  /** Colour the ring danger once the offer is about to expire. */
  urgentAt?: number;
}

/** Circular SVG countdown driven by an absolute deadline, so backgrounding never pauses it. */
export function CountdownRing({ remaining, total, size = 48, urgentAt = 8 }: Props) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const stroke = Math.max(3, size * 0.07);
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const safeTotal = Math.max(1, total);
  const progress = Math.max(0, Math.min(1, remaining / safeTotal));
  const offset = circumference * (1 - progress);
  const color = remaining <= urgentAt ? C.danger : C.brand;

  return (
    <View style={[styles.wrap, { width: size, height: size }]}>
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={C.border}
          strokeWidth={stroke}
          fill="none"
        />
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={color}
          strokeWidth={stroke}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={`${circumference} ${circumference}`}
          strokeDashoffset={offset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </Svg>
      <AppText style={[CT_TYPE.timer, { color }]}>{Math.max(0, Math.ceil(remaining))}s</AppText>
    </View>
  );
}

const makeStyles = (C: CockpitPalette) => StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center' },
});
