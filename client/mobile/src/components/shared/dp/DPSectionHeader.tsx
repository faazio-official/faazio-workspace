import React, { useMemo } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { hs, ms } from '@/utils/responsive';

interface DPSectionHeaderProps {
  title: string;
  count?: number;
  actionLabel?: string;
  onAction?: () => void;
  style?: StyleProp<ViewStyle>;
}

export function DPSectionHeader({
  title,
  count,
  actionLabel,
  onAction,
  style,
}: DPSectionHeaderProps) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <View style={[styles.head, style]}>
      <View style={styles.titleRow}>
        <AppText style={styles.title}>{title}</AppText>
        {typeof count === 'number' ? <AppText style={styles.count}>{count}</AppText> : null}
      </View>
      {actionLabel && onAction ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={actionLabel}
          onPress={onAction}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
        >
          <AppText style={styles.actionText}>{actionLabel}</AppText>
          <ChevronRight size={ms(16)} color={C.brand} strokeWidth={1.5} />
        </Pressable>
      ) : null}
    </View>
  );
}

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    head: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: hs(8),
      marginBottom: DELIVERY.space.BLOCK,
    },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: hs(8), flexShrink: 1 },
    title: { ...DP_TYPE.label, color: C.ink, fontWeight: '500' },
    count: { ...DP_TYPE.caption, color: C.inkSubtle },
    action: { flexDirection: 'row', alignItems: 'center', gap: hs(2) },
    pressed: { opacity: 0.7 },
    actionText: { ...DP_TYPE.label, color: C.brand, fontWeight: '500' },
  });
