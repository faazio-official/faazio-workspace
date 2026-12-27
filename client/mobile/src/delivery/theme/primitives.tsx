import React, { useMemo } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  View,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import AppText from '@/components/AppText';
import { useCockpitColors } from './themeStore';
import { CT_GRID, CT_KEYLINE, CT_RADIUS, CT_TOUCH, CT_TYPE, NUMERAL, type CockpitPalette } from './tokens';

/**
 * Borderless open-layout primitives for the delivery partner UI.
 *
 * Hard visual contract: no card boxes, no stroked borders, no shadows on stacked content.
 * Separation comes from a continuous flat canvas, whitespace proximity, tonal bands and inset
 * hairlines. Elevation is reserved for floating map overlays and modal sheets.
 */

/** Memoised palette-bound style factory so every screen themes from `useCockpitColors()`. */
export function useCockpitStyles<T>(factory: (colors: CockpitPalette) => T): T {
  const colors = useCockpitColors();
  return useMemo(() => factory(colors), [colors, factory]);
}

/** Hairline inset divider: never a full box stroke. */
export function Hairline({ inset = CT_KEYLINE, style }: { inset?: number; style?: StyleProp<ViewStyle> }) {
  const C = useCockpitColors();
  return (
    <View
      style={[{ height: StyleSheet.hairlineWidth, backgroundColor: C.hairline, marginLeft: inset }, style]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}

/** Uppercase tracked section label (12–13sp semibold muted). */
export function SectionLabel({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const C = useCockpitColors();
  return (
    <View style={[{ marginBottom: CT_GRID[8] }, style]}>
      <AppText style={[styles.sectionLabel, { color: C.inkMuted }]}>{children}</AppText>
    </View>
  );
}

/** Borderless tonal band: full-width soft wash used for promo strips and grouped actions. */
export function TonalBand({
  children,
  tone = 'neutral',
  style,
}: {
  children: React.ReactNode;
  tone?: 'neutral' | 'brand' | 'warning' | 'success';
  style?: StyleProp<ViewStyle>;
}) {
  const C = useCockpitColors();
  const bg =
    tone === 'brand'
      ? C.brandSoft
      : tone === 'warning'
        ? C.warningSoft
        : tone === 'success'
          ? C.successSoft
          : C.card;
  return <View style={[{ backgroundColor: bg, borderRadius: CT_RADIUS.md }, style]}>{children}</View>;
}

/** 48dp-minimum press target with immediate opacity feedback (Doherty threshold). */
export function Tappable({
  children,
  style,
  disabled,
  ...rest
}: PressableProps & { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      {...rest}
      style={({ pressed }) => [styles.tappable, style, pressed ? { opacity: 0.7 } : null, disabled ? { opacity: 0.5 } : null]}
    >
      {children}
    </Pressable>
  );
}

/** Primary/tonal text-only button (filled or tonal, never stroked). */
export function CockpitButton({
  label,
  onPress,
  variant = 'primary',
  disabled,
  busy,
  icon,
  style,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'tonal' | 'soft';
  disabled?: boolean;
  busy?: boolean;
  icon?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const C = useCockpitColors();
  const bg = variant === 'primary' ? C.ink : variant === 'tonal' ? C.brandSoft : C.card;
  const fg = variant === 'primary' ? C.onBrand : variant === 'tonal' ? C.brand : C.ink;
  return (
    <Tappable
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityLabel={accessibilityLabel ?? label}
      style={[styles.button, { backgroundColor: bg }, style]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={fg} />
      ) : (
        <>
          {icon}
          <AppText style={[styles.buttonLabel, { color: fg }]}>{label}</AppText>
        </>
      )}
    </Tappable>
  );
}

/** Open KPI block: label + tabular value, no box. */
export function KpiStat({
  label,
  value,
  hint,
  onPress,
  align = 'left',
}: {
  label: string;
  value: string;
  hint?: string;
  onPress?: () => void;
  align?: 'left' | 'center';
}) {
  const C = useCockpitColors();
  const body = (
    <>
      <AppText style={[styles.kpiValue, { color: C.ink }]} numberOfLines={1}>
        {value}
      </AppText>
      <AppText style={[styles.kpiLabel, { color: C.inkMuted }]} numberOfLines={1}>
        {label}
      </AppText>
      {hint ? (
        <AppText style={[styles.kpiHint, { color: C.inkSubtle }]} numberOfLines={1}>
          {hint}
        </AppText>
      ) : null}
    </>
  );
  const bodyStyle = [styles.kpi, align === 'center' ? styles.kpiCenter : null];
  if (onPress) {
    return (
      <Tappable onPress={onPress} style={bodyStyle} accessibilityLabel={`${label}: ${value}`}>
        {body}
      </Tappable>
    );
  }
  return <View style={bodyStyle}>{body}</View>;
}

export const PRIMITIVE_LAYOUT = { keyline: CT_KEYLINE, grid: CT_GRID, touch: CT_TOUCH } as const;

const styles = StyleSheet.create({
  sectionLabel: {
    ...CT_TYPE.micro,
    letterSpacing: 1.1,
    textTransform: 'uppercase',
  },
  tappable: {
    minHeight: CT_TOUCH,
    justifyContent: 'center',
  },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: CT_GRID[8],
    borderRadius: CT_RADIUS.md,
    paddingHorizontal: CT_GRID[16],
    minHeight: CT_TOUCH,
  },
  buttonLabel: { ...CT_TYPE.strong },
  kpi: { flex: 1, gap: CT_GRID[4], minHeight: CT_TOUCH, justifyContent: 'center' },
  kpiCenter: { alignItems: 'center' },
  kpiValue: { ...CT_TYPE.hero, ...NUMERAL },
  kpiLabel: { ...CT_TYPE.caption },
  kpiHint: { ...CT_TYPE.micro },
});
