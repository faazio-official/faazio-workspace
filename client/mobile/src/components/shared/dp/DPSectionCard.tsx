import React, { useMemo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import AppText from '@/components/AppText';
import { DELIVERY, DP_TYPE, type DpTone } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { hs, vs } from '@/utils/responsive';

interface DPSectionCardProps {
  children: React.ReactNode;
  title?: string;
  action?: React.ReactNode;
  /** `flat` drops the tonal surface and padding for a bare grouping block. */
  variant?: 'card' | 'flat';
  style?: StyleProp<ViewStyle>;
}

/**
 * Borderless tonal band: a soft wash with no stroke and no shadow. Grouping comes from
 * whitespace rhythm, never from a box.
 */
export function DPSectionCard({
  children,
  title,
  action,
  variant = 'card',
  style,
}: DPSectionCardProps) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const hasHeader = Boolean(title || action);
  return (
    <View style={[variant === 'flat' ? styles.flat : styles.card, style]}>
      {hasHeader ? (
        <View style={styles.header}>
          <View style={styles.headerText}>
            {title ? <AppText style={styles.title}>{title}</AppText> : null}
          </View>
          {action ? <View style={styles.action}>{action}</View> : null}
        </View>
      ) : null}
      {children}
    </View>
  );
}

interface DPToneDotProps {
  tone?: DpTone;
  size?: number;
}

const toneColor = (C: CockpitPalette, tone: DpTone) => {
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

/** Small semantic presence dot (online/offline, stop type, status). */
export function DPToneDot({ tone = 'brand', size = 8 }: DPToneDotProps) {
  const C = useCockpitColors();
  return (
    <View
      style={{
        width: Math.max(6, (size * 1.0)),
        height: Math.max(6, (size * 1.0)),
        borderRadius: size / 2,
        backgroundColor: toneColor(C, tone),
      }}
    />
  );
}

/** Hairline divider inset to the text start. */
export function DPSeparator({ style }: { style?: StyleProp<ViewStyle> }) {
  const C = useCockpitColors();
  return (
    <View
      style={[
        {
          height: StyleSheet.hairlineWidth,
          backgroundColor: C.hairline,
          marginVertical: vs(12),
        },
        style,
      ]}
    />
  );
}

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    card: {
      backgroundColor: C.card,
      borderRadius: DELIVERY.radius.lg,
      padding: hs(16),
    },
    flat: { backgroundColor: 'transparent' },
    header: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: hs(8),
      marginBottom: vs(12),
    },
    headerText: { flex: 1 },
    title: { ...DP_TYPE.label, color: C.ink, fontWeight: '500' },
    action: { alignItems: 'flex-end' },
  });
