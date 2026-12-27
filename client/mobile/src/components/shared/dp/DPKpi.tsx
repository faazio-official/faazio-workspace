import React, { useMemo } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import AppText from '@/components/AppText';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { hs, vs } from '@/utils/responsive';

export type DPKpiSize = 'lead' | 'default';

interface DPKpiCardProps {
  label: string;
  value: string;
  /** `lead` makes the card wider with a display-size figure; one leads per strip. */
  size?: DPKpiSize;
  onPress?: () => void;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * Stat cell: a label and a big tabular figure on a borderless tonal wash. Hierarchy is
 * size and colour, not weight.
 */
export function DPKpiCard({
  label,
  value,
  size = 'default',
  onPress,
  accessibilityLabel,
  style,
}: DPKpiCardProps) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const lead = size === 'lead';
  const body = (
    <>
      <AppText
        style={[styles.value, lead && styles.valueLead]}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.6}
      >
        {value}
      </AppText>
      <AppText style={styles.label}>{label}</AppText>
    </>
  );

  if (!onPress) {
    return <View style={[styles.card, lead && styles.cardLead, style]}>{body}</View>;
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? `${label}: ${value}`}
      onPress={onPress}
      style={({ pressed }) => [styles.card, lead && styles.cardLead, pressed && styles.pressed, style]}
    >
      {body}
    </Pressable>
  );
}

interface DPKpiStripProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}

/** Row of KPI cells (reference "Today's progress" grid). */
export function DPKpiStrip({ children, style }: DPKpiStripProps) {
  return <View style={[baseStyles.strip, style]}>{children}</View>;
}

const baseStyles = StyleSheet.create({
  strip: { flexDirection: 'row', gap: hs(10) },
});

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    card: {
      flex: 1,
      backgroundColor: C.hudSoft,
      borderRadius: DELIVERY.radius.lg,
      padding: hs(12),
    },
    cardLead: { flex: 1.6 },
    pressed: { opacity: 0.85 },
    value: { ...DP_TYPE.title, color: C.ink, fontVariant: ['tabular-nums'] },
    valueLead: { ...DP_TYPE.display, color: C.ink, fontVariant: ['tabular-nums'] },
    label: { ...DP_TYPE.caption, color: C.inkMuted, marginTop: vs(2) },
  });
