import React, { memo } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { hs, ms } from '@/utils/responsive';
import { GUTTER, SPACE } from '@/theme/spacing';
import { neutral, parentRamp } from '@/theme/brandTokens';
import { ICON, TOUCH } from '@/theme/tokens';

interface MartSectionHeaderProps {
  title: string;
  onViewAll?: () => void;
}

const MartSectionHeader = memo(function MartSectionHeader({
  title,
  onViewAll,
}: MartSectionHeaderProps) {
  return (
    <View style={styles.row}>
      <AppText style={styles.title} numberOfLines={1}>
        {title}
      </AppText>
      {onViewAll ? (
        <TouchableOpacity
          onPress={onViewAll}
          style={styles.viewAllBtn}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={`${title}, view all`}
        >
          <AppText style={styles.viewAllText}>View all</AppText>
          <ChevronRight size={ICON.sm} color={parentRamp.base} strokeWidth={2} />
        </TouchableOpacity>
      ) : null}
    </View>
  );
});

export default MartSectionHeader;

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
    fontSize: ms(16),
    fontWeight: '800',
    color: neutral.ink,
    flexShrink: 1,
  },
  viewAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: TOUCH.min,
    paddingLeft: hs(12),
    marginRight: hs(-2),
  },
  viewAllText: {
    fontSize: ms(12),
    fontWeight: '800',
    color: parentRamp.base,
  },
});
