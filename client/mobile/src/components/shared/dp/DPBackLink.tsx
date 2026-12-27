import React, { useMemo } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { ChevronLeft } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { hs, ms, vs } from '@/utils/responsive';

interface DPBackLinkProps {
  onPress: () => void;
  label?: string;
  accessibilityLabel?: string;
}

export function DPBackLink({ onPress, label = 'Back', accessibilityLabel = 'Back' }: DPBackLinkProps) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [styles.back, pressed && styles.pressed]}
    >
      <ChevronLeft size={ms(18)} color={C.brand} strokeWidth={2} />
      <AppText style={styles.label}>{label}</AppText>
    </Pressable>
  );
}

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    back: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: hs(2),
      alignSelf: 'flex-start',
      minHeight: Math.max(48, DELIVERY.touch.min),
      paddingTop: vs(8),
      paddingBottom: vs(4),
    },
    pressed: { opacity: 0.7 },
    label: { ...DP_TYPE.label, color: C.brand, fontWeight: '600' },
  });
