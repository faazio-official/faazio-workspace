import React, { useMemo } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { DELIVERY, DP_TYPE, type DpTone } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { hs, ms, vs } from '@/utils/responsive';

const toneFg = (C: CockpitPalette, tone: DpTone) => {
  switch (tone) {
    case 'success':
      return C.success;
    case 'warning':
      return C.warning;
    case 'danger':
      return C.danger;
    case 'info':
      return C.brand;
    case 'neutral':
      return C.inkMuted;
    default:
      return C.brand;
  }
};

const toneBg = (C: CockpitPalette, tone: DpTone) => {
  switch (tone) {
    case 'success':
      return C.successSoft;
    case 'warning':
      return C.warningSoft;
    case 'danger':
      return C.dangerSoft;
    case 'neutral':
      return C.hudSoft;
    default:
      return C.brandSoft;
  }
};

interface DPKeyValueRowProps {
  label: string;
  value: string;
  valueTone?: DpTone;
  style?: StyleProp<ViewStyle>;
}

/** Label / value pair used in detail cards (offer, earnings, profile). */
export function DPKeyValueRow({ label, value, valueTone, style }: DPKeyValueRowProps) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <View style={[styles.kvRow, style]}>
      <AppText style={styles.kvLabel}>{label}</AppText>
      <AppText style={[styles.kvValue, valueTone ? { color: toneFg(C, valueTone) } : null]}>
        {value}
      </AppText>
    </View>
  );
}

interface DPListRowProps {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

/** Tappable list row with an optional chevron, matching the reference service rows. */
export function DPListRow({ title, subtitle, right, onPress, accessibilityLabel, style }: DPListRowProps) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const content = (
    <>
      <View style={styles.listText}>
        <AppText style={styles.listTitle}>{title}</AppText>
        {subtitle ? <AppText style={styles.listSubtitle}>{subtitle}</AppText> : null}
      </View>
      {right ?? (onPress ? <ChevronRight size={ms(18)} color={C.inkSubtle} strokeWidth={1.5} /> : null)}
    </>
  );

  if (!onPress) {
    return <View style={[styles.listRow, style]}>{content}</View>;
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      onPress={onPress}
      style={({ pressed }) => [styles.listRow, pressed && styles.pressed, style]}
    >
      {content}
    </Pressable>
  );
}

interface DPAvatarProps {
  name: string;
  size?: number;
  tone?: DpTone;
}

/** Initials avatar (reference profile header). */
export function DPAvatar({ name, size = 48, tone = 'brand' }: DPAvatarProps) {
  const C = useCockpitColors();
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
  return (
    <View
      style={{
        width: ms(size),
        height: ms(size),
        borderRadius: ms(size / 2),
        backgroundColor: toneBg(C, tone),
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <AppText style={{ fontSize: ms(size / 2.6), fontWeight: '500', color: toneFg(C, tone) }}>
        {initials || 'F'}
      </AppText>
    </View>
  );
}

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    kvRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: hs(12),
      paddingVertical: vs(8),
    },
    kvLabel: { ...DP_TYPE.body, color: C.inkMuted, flexShrink: 1 },
    kvValue: { ...DP_TYPE.body, color: C.ink, fontWeight: '500', textAlign: 'right', flexShrink: 1 },
    listRow: {
      minHeight: Math.max(DELIVERY.touch.min, vs(52)),
      flexDirection: 'row',
      alignItems: 'center',
      gap: hs(12),
      paddingVertical: vs(8),
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.hairline,
    },
    pressed: { opacity: 0.7 },
    listText: { flex: 1 },
    listTitle: { ...DP_TYPE.label, color: C.ink, fontWeight: '500' },
    listSubtitle: { ...DP_TYPE.caption, color: C.inkMuted, marginTop: vs(2) },
  });
