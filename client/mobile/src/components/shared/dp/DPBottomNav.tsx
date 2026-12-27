import React, { useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import AppText from '@/components/AppText';
import { DELIVERY, DP_TYPE } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { hs, ms, vs } from '@/utils/responsive';

export interface DPBottomNavTab {
  key: string;
  label: string;
  icon: React.ComponentType<{
    size?: number;
    color?: string;
    strokeWidth?: number;
    fill?: string;
  }>;
}

interface DPBottomNavProps {
  tabs: DPBottomNavTab[];
  active: string;
  onSelect: (key: string) => void;
}

export function DPBottomNav({ tabs, active, onSelect }: DPBottomNavProps) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <View style={styles.bar} accessibilityRole="tablist">
      {tabs.map((tab) => {
        const selected = tab.key === active;
        const Icon = tab.icon;
        const color = selected ? C.brand : C.inkMuted;
        return (
          <Pressable
            key={tab.key}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={tab.label}
            onPress={() => onSelect(tab.key)}
            style={styles.tab}
          >
            <Icon
              size={ms(18)}
              color={color}
              strokeWidth={selected ? 2 : 1.5}
              fill={selected ? color : 'transparent'}
            />
            <AppText style={[styles.label, { color }]}>{tab.label}</AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    bar: {
      flexDirection: 'row',
      height: vs(80),
      paddingTop: vs(8),
      paddingHorizontal: hs(12),
      paddingBottom: vs(12),
      backgroundColor: C.card,
    },
    tab: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: vs(4) },
    label: { ...DP_TYPE.micro },
  });
