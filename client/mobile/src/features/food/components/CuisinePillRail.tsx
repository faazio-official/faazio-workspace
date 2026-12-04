import React, { memo } from 'react';
import { ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import AppText from '@/components/AppText';
import { neutral } from '@/theme/brandTokens';
import { hs, ms, vs } from '@/utils/responsive';
import type { CuisinePill } from '@/services/api/GatewayClient';

/**
 * The cuisine / category pill rail under the Food diet bar. Server-derived: the gateway returns the
 * cuisines that actually have ACTIVE dishes in the shopper's district, newest approval first, so the
 * rail never advertises a cuisine with nothing behind it. Tapping a pill opens Food search for it.
 * Renders nothing when the district has no dishes yet (honest empty, no authored fixture list).
 */
const CuisinePillRail = memo(function CuisinePillRail({
  cuisines,
  onPress,
}: {
  cuisines: CuisinePill[];
  onPress: (label: string) => void;
}) {
  if (cuisines.length === 0) return null;
  return (
    <View style={styles.wrap}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
        accessibilityRole="tablist"
      >
        {cuisines.map((c) => (
          <TouchableOpacity
            key={c.id}
            style={styles.pill}
            activeOpacity={0.85}
            onPress={() => onPress(c.label)}
            accessibilityRole="button"
            accessibilityLabel={`${c.label}, ${c.count} dishes`}
          >
            <AppText style={styles.label}>{c.label}</AppText>
            <AppText style={styles.count}>{c.count}</AppText>
          </TouchableOpacity>
        ))}
      </ScrollView>
    </View>
  );
});

export default CuisinePillRail;

const styles = StyleSheet.create({
  wrap: {
    paddingTop: vs(10),
  },
  row: {
    flexDirection: 'row',
    gap: hs(8),
    paddingHorizontal: hs(16),
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: ms(6),
    paddingHorizontal: hs(12),
    paddingVertical: vs(7),
    borderRadius: ms(999),
    borderWidth: 1,
    borderColor: neutral.border,
    backgroundColor: neutral.surface,
  },
  label: {
    fontSize: ms(12),
    fontWeight: '700',
    color: neutral.ink,
  },
  count: {
    fontSize: ms(11),
    fontWeight: '600',
    color: neutral.inkSubtle,
  },
});
