import React, { memo } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { hs, ms, vs } from '@/utils/responsive';
import { GUTTER, SPACE } from '@/theme/spacing';
import { neutral, parentRamp } from '@/theme/brandTokens';

interface FoodSectionHeaderProps {
  title: string;
  subtitle?: string;
  /** Trailing action copy; defaults to "See all". */
  actionLabel?: string;
  onSeeAll?: () => void;
}

/**
 * Compact section header — ink title (~15) on the left, Faazio Blue
 * "See all >" on the right.
 */
const FoodSectionHeader = memo(function FoodSectionHeader({
  title,
  subtitle,
  actionLabel = 'See all',
  onSeeAll,
}: FoodSectionHeaderProps) {
  return (
    <View style={styles.row}>
      <View style={styles.titleGroup}>
        <AppText style={styles.title} numberOfLines={1}>
          {title}
        </AppText>
        {subtitle ? (
          <AppText style={styles.subtitle} numberOfLines={1}>
            {subtitle}
          </AppText>
        ) : null}
      </View>
      {onSeeAll ? (
        <TouchableOpacity
          onPress={onSeeAll}
          style={styles.seeAllBtn}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={`${title}, ${actionLabel}`}
        >
          <AppText style={styles.seeAllText}>{actionLabel}</AppText>
          <ChevronRight size={ms(14)} color={parentRamp.base} strokeWidth={2.6} />
        </TouchableOpacity>
      ) : null}
    </View>
  );
});

export default FoodSectionHeader;

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: GUTTER,
    paddingTop: SPACE.BLOCK,
    paddingBottom: SPACE.BLOCK,
  },
  title: {
    fontSize: ms(15),
    fontWeight: '800',
    color: neutral.ink,
    flexShrink: 1,
  },
  titleGroup: {
    flex: 1,
    flexShrink: 1,
    paddingRight: hs(8),
  },
  subtitle: {
    fontSize: ms(11),
    fontWeight: '500',
    color: neutral.inkMuted,
    marginTop: 1,
  },
  seeAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: vs(40),
    paddingLeft: hs(12),
    marginRight: hs(-2),
  },
  seeAllText: {
    fontSize: ms(12),
    fontWeight: '800',
    color: parentRamp.base,
  },
});
