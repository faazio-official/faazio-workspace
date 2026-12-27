import React, { useMemo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import AppText from '@/components/AppText';
import { DP_TYPE } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { hs, vs } from '@/utils/responsive';

export type DPStatSize = 'display' | 'title' | 'label';

interface DPStatProps {
  label: string;
  value: string;
  size?: DPStatSize;
  style?: StyleProp<ViewStyle>;
}

export function DPStat({ label, value, size = 'title', style }: DPStatProps) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <View style={style}>
      <AppText
        style={[
          styles.value,
          size === 'display' && styles.valueDisplay,
          size === 'label' && styles.valueLabel,
        ]}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.7}
      >
        {value}
      </AppText>
      <AppText style={styles.label}>{label}</AppText>
    </View>
  );
}

interface DPStatStripProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}

export function DPStatStrip({ children, style }: DPStatStripProps) {
  const C = useCockpitColors();
  const items = React.Children.toArray(children).filter(Boolean);
  return (
    <View style={[baseStyles.strip, style]}>
      {items.map((child, index) => (
        <React.Fragment key={index}>
          {index > 0 ? (
            <View style={[baseStyles.divider, { backgroundColor: C.hairline }]} />
          ) : null}
          {child}
        </React.Fragment>
      ))}
    </View>
  );
}

const baseStyles = StyleSheet.create({
  strip: { flexDirection: 'row', alignItems: 'center' },
  divider: {
    width: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
    marginHorizontal: hs(12),
  },
});

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    value: { ...DP_TYPE.title, color: C.ink, fontVariant: ['tabular-nums'] },
    valueDisplay: { ...DP_TYPE.display, color: C.ink, fontVariant: ['tabular-nums'] },
    valueLabel: { ...DP_TYPE.label, color: C.ink, fontWeight: '600', fontVariant: ['tabular-nums'] },
    label: { ...DP_TYPE.caption, color: C.inkMuted, marginTop: vs(2) },
  });
