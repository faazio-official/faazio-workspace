import React, { memo } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import AppText from '@/components/AppText';
import VegMark from '@/components/shared/VegMark';
import { neutral } from '@/theme/brandTokens';
import { hs, ms, vs } from '@/utils/responsive';
import { useFoodFilterStore, type DietFilter } from '@/state/foodFilterStore';

const SEGMENTS: { value: DietFilter; label: string; isVeg?: boolean }[] = [
  { value: 'all', label: 'All' },
  { value: 'veg', label: 'Veg', isVeg: true },
  { value: 'nonveg', label: 'Non-Veg', isVeg: false },
];

interface DietToggleProps {
  /** Controlled value; omit to use the shared `foodFilterStore` (home/search). */
  value?: DietFilter;
  /** Controlled change handler; omit to write the shared `foodFilterStore`. */
  onChange?: (filter: DietFilter) => void;
  /** Drop the Veg/Non-Veg marks and tighten padding — for the cramped Food headers. */
  compact?: boolean;
}

/**
 * Zomato-style 3-segment All / Veg / Non-Veg pill.
 *
 * Uncontrolled (no props): reads + writes the shared `foodFilterStore`, so
 * flipping it on any Food screen updates every Food screen at once — used in
 * the Food home + Search headers. Controlled (`value` + `onChange`): drives a
 * screen-local override without touching the store — used on RestaurantProfile
 * so the restaurant toggle seeds from home but never leaks back.
 */
const DietToggle = memo(function DietToggle({ value, onChange, compact = false }: DietToggleProps) {
  const storeValue = useFoodFilterStore((s) =>
    value === undefined ? s.dietFilter : undefined,
  );
  const setDietFilter = useFoodFilterStore((s) => s.setDietFilter);
  const dietFilter = value ?? storeValue ?? 'all';
  const handleChange = onChange ?? setDietFilter;

  return (
    <View style={styles.container} accessibilityRole="tablist">
      {SEGMENTS.map((seg) => {
        const active = dietFilter === seg.value;
        return (
          <TouchableOpacity
            key={seg.value}
            style={[styles.pill, compact && styles.pillCompact, active && styles.pillActive]}
            onPress={() => handleChange(seg.value)}
            activeOpacity={0.8}
            accessibilityRole="tab"
            accessibilityLabel={seg.label}
            accessibilityState={{ selected: active }}
          >
            {!compact && seg.isVeg !== undefined ? (
              <VegMark
                isVeg={seg.isVeg}
                decorative
                color={active ? neutral.card : undefined}
              />
            ) : null}
            <AppText style={[styles.label, active && styles.labelActive]}>
              {seg.label}
            </AppText>
          </TouchableOpacity>
        );
      })}
    </View>
  );
});

export default DietToggle;

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(6),
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: ms(5),
    paddingHorizontal: hs(12),
    paddingVertical: vs(6),
    borderRadius: ms(999),
    borderWidth: 1,
    borderColor: neutral.border,
    backgroundColor: neutral.surface,
  },
  pillCompact: {
    paddingHorizontal: hs(9),
    gap: 0,
  },
  pillActive: {
    borderColor: neutral.ink,
    backgroundColor: neutral.ink,
  },
  label: {
    fontSize: ms(12),
    fontWeight: '700',
    color: neutral.ink,
  },
  labelActive: {
    color: neutral.card,
  },
});
