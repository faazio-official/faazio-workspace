import React, { useMemo } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import AppText from '@/components/AppText';
import { DP_TYPE } from '@/theme/deliveryTokens';
import { type CockpitPalette } from '@/delivery/theme/tokens';
import { useCockpitColors } from '@/delivery/theme/themeStore';
import { hs, vs } from '@/utils/responsive';

export interface DPTabStripItem {
  key: string;
  label: string;
  count?: number;
}

interface DPTabStripProps {
  tabs: DPTabStripItem[];
  active: string;
  onChange: (key: string) => void;
  style?: StyleProp<ViewStyle>;
}

export function DPTabStrip({ tabs, active, onChange, style }: DPTabStripProps) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <View style={[styles.strip, style]} accessibilityRole="tablist">
      {tabs.map((tab) => {
        const selected = tab.key === active;
        return (
          <Pressable
            key={tab.key}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={
              typeof tab.count === 'number' ? `${tab.label}, ${tab.count}` : tab.label
            }
            onPress={() => onChange(tab.key)}
            style={({ pressed }) => [
              styles.tab,
              selected ? styles.tabActive : styles.tabInactive,
              pressed && styles.pressed,
            ]}
          >
            <AppText style={[styles.label, selected ? styles.labelActive : styles.labelInactive]}>
              {tab.label}
            </AppText>
            {typeof tab.count === 'number' ? (
              <AppText style={[styles.count, selected && styles.countActive]}>{tab.count}</AppText>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const makeStyles = (C: CockpitPalette) =>
  StyleSheet.create({
    strip: {
      flexDirection: 'row',
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.hairline,
    },
    tab: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: hs(6),
      minHeight: Math.max(48, vs(46)),
      borderBottomWidth: 2,
      marginBottom: -StyleSheet.hairlineWidth,
    },
    tabActive: { borderBottomColor: C.brand },
    tabInactive: { borderBottomColor: 'transparent' },
    pressed: { opacity: 0.8 },
    label: { ...DP_TYPE.label },
    labelActive: { color: C.brand, fontWeight: '600' },
    labelInactive: { color: C.inkMuted },
    count: { ...DP_TYPE.caption, color: C.inkSubtle },
    countActive: { color: C.brand },
  });
