import React, { memo } from 'react';
import { View, StyleSheet } from 'react-native';
import { hs, ms, vs } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { SkeletonBlock } from '@/components/shared/Skeleton';
import { usePharmaGridItemWidth } from '../pharma-home/PharmaGrid';
import { useRailCardWidth } from '@/theme/cards';

/**
 * Pharma home loading skeleton — mirrors the Pharma feed layout (feature chips,
 * hero banner, category rail, horizontal peek product rails).
 */
const PharmaHomeSkeleton = memo(function PharmaHomeSkeleton() {
  const itemWidth = usePharmaGridItemWidth();
  const railWidth = useRailCardWidth();
  return (
    <View style={styles.container}>
      <View style={styles.chipRow}>
        {[0, 1, 2].map((i) => (
          <SkeletonBlock key={i} width={hs(90)} height={vs(30)} radius={ms(15)} />
        ))}
      </View>

      <SkeletonBlock width="92%" height={vs(150)} radius={ms(16)} />

      <SkeletonBlock width="45%" height={vs(16)} radius={ms(6)} style={styles.title} />
      <View style={styles.gridRow}>
        {[0, 1, 2, 3].map((i) => (
          <SkeletonBlock key={i} width={hs(70)} height={vs(86)} radius={ms(14)} />
        ))}
      </View>

      <SkeletonBlock width="38%" height={vs(16)} radius={ms(6)} style={styles.title} />
      <View style={styles.railRow}>
        {[0, 1, 2, 3].map((i) => (
          <SkeletonBlock key={i} width={railWidth} height={vs(210)} radius={ms(16)} />
        ))}
      </View>
    </View>
  );
});

export default PharmaHomeSkeleton;

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: hs(16),
    paddingTop: vs(12),
    paddingBottom: SPACE.LIST_BOTTOM,
  },
  chipRow: {
    flexDirection: 'row',
    gap: hs(8),
    marginBottom: SPACE.BLOCK,
  },
  title: {
    marginTop: SPACE.SECTION,
    marginBottom: SPACE.BLOCK,
  },
  gridRow: {
    flexDirection: 'row',
    gap: hs(12),
    overflow: 'hidden',
  },
  railRow: {
    flexDirection: 'row',
    gap: hs(12),
    overflow: 'hidden',
  },
});
