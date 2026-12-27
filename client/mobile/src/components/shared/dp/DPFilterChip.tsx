import React, { useMemo } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import AppText from '@/components/AppText';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { hs, vs } from '@/utils/responsive';

interface DPFilterChipProps {
  label: string;
  active?: boolean;
  onPress: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
}

/** Active/inactive tonal pill chip — filled active, soft wash inactive, no stroke. */
export function DPFilterChip({
  label,
  active = false,
  onPress,
  disabled = false,
  accessibilityLabel,
}: DPFilterChipProps) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active, disabled }}
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.chip,
        active ? styles.active : styles.inactive,
        disabled && styles.disabled,
        pressed && !disabled ? styles.pressed : null,
      ]}
    >
      <AppText style={[styles.text, active ? styles.textActive : styles.textInactive]}>
        {label}
      </AppText>
    </Pressable>
  );
}

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    chip: {
      minHeight: Math.max(48, vs(30)),
      borderRadius: DELIVERY.radius.pill,
      paddingHorizontal: hs(14),
      alignItems: 'center',
      justifyContent: 'center',
    },
    active: { backgroundColor: C.brand },
    inactive: { backgroundColor: C.hudSoft },
    disabled: { opacity: 0.5 },
    pressed: { opacity: 0.85 },
    text: { ...DP_TYPE.caption, fontWeight: '600' },
    textActive: { color: C.onBrand },
    textInactive: { color: C.inkMuted },
  });
