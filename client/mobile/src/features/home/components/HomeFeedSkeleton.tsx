import React, { memo } from 'react';
import { View, StyleSheet } from 'react-native';
import { hs, ms, vs } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { SkeletonBlock } from '@/components/shared/Skeleton';
import { useGridMetrics, useRailCardWidth } from '@/theme/cards';

/**
 * Placeholder for one feed rail: a title bar over a row of product cards. Sized from the real card
 * width so the swap to live rows never shifts the page.
 */
export const HomeSectionSkeleton = memo(function HomeSectionSkeleton({ cards = 3 }: { cards?: number }) {
  const railWidth = useRailCardWidth();
  const grid = useGridMetrics();
  return (
    <View style={[styles.section, { paddingHorizontal: grid.gutter }]}>
      <SkeletonBlock width={hs(132)} height={vs(16)} radius={ms(6)} />
      <View style={[styles.railRow, { gap: grid.gap }]}>
        {Array.from({ length: cards }, (_, index) => (
          <SkeletonBlock
            key={index}
            width={railWidth}
            height={railWidth + vs(64)}
            radius={ms(14)}
          />
        ))}
      </View>
    </View>
  );
});

/**
 * Home feed skeleton — shown only when the feed genuinely has no rows yet (a cold start where the
 * splash-warmed read has not landed, or an offline first launch). Mirrors the rail layout so the
 * first live frame fills the same space instead of jumping.
 */
const HomeFeedSkeleton = memo(function HomeFeedSkeleton() {
  return (
    <View
      style={styles.wrap}
      accessibilityRole="progressbar"
      accessibilityLabel="Loading your feed"
    >
      <HomeSectionSkeleton />
      <HomeSectionSkeleton />
      <HomeSectionSkeleton />
    </View>
  );
});

export default HomeFeedSkeleton;

const styles = StyleSheet.create({
  wrap: {
    paddingTop: vs(16),
    paddingBottom: SPACE.LIST_BOTTOM,
  },
  section: {
    marginBottom: vs(26),
  },
  railRow: {
    flexDirection: 'row',
    marginTop: vs(12),
  },
});
