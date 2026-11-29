import React, { memo } from 'react';
import { View, TouchableOpacity, Image, StyleSheet } from 'react-native';
import Animated, { type SharedValue, useAnimatedStyle } from 'react-native-reanimated';
import { hs, vs, ms } from '@/utils/responsive';
import { portalSectors } from '@data/home/rails';
import { subAppIdFor } from './common';
import type { SectionProps } from './common';
import { SECTOR_ART } from '@/theme/sectorArt';
import { SECTOR_ART_H } from '@/features/home/hubHeader';
import { parentRamp } from '@/theme/brandTokens';
import AppText from '@/components/AppText';

interface ExploreSectorsProps extends SectionProps {
  /** 0 while the feed rests at the top → 1 once scrolled past the tiny top threshold. */
  artProgress?: SharedValue<number>;
}

function ExploreSectorsSection({ onLaunchSubApp, artProgress }: ExploreSectorsProps) {
  // Transform + opacity only (both run on the UI thread, no layout). `artProgress` is driven by the
  // raw scroll offset, so the art is visible only while the feed truly rests at the top: it vanishes
  // on the first scroll and cannot re-appear merely because the header `clamp` accumulator dropped
  // while the feed is still scrolled down. The label rises by the same distance so the reclaimed
  // space never leaves a blank band. Using transforms (not a per-frame `height`) keeps scrolling
  // jank-free.
  const artStyle = useAnimatedStyle(() => {
    const p = artProgress ? artProgress.value : 0;
    return {
      opacity: 1 - p,
      transform: [{ translateY: -SECTOR_ART_H * p }],
    };
  });
  const labelStyle = useAnimatedStyle(() => {
    const p = artProgress ? artProgress.value : 0;
    return { transform: [{ translateY: -SECTOR_ART_H * p }] };
  });

  return (
    <View style={styles.row}>
      {portalSectors.map((sector, index) => (
        <React.Fragment key={sector.name}>
          {index > 0 ? <View style={styles.divider} /> : null}
          <TouchableOpacity
            onPress={() => onLaunchSubApp(subAppIdFor(sector.app))}
            style={styles.tile}
            activeOpacity={0.8}
            hitSlop={{ top: 10, bottom: 10 }}
            accessibilityRole="button"
            accessibilityLabel={`Open ${sector.name}`}
          >
            <View style={styles.artWrap}>
              <Animated.Image
                source={SECTOR_ART[sector.app]}
                style={[styles.art, artStyle]}
                resizeMode="contain"
              />
            </View>
            <Animated.View style={[styles.labelBlock, labelStyle]}>
              <AppText style={styles.name} numberOfLines={1}>
                {sector.name}
              </AppText>
              <View style={styles.dash} />
            </Animated.View>
          </TouchableOpacity>
        </React.Fragment>
      ))}
    </View>
  );
}

export default memo(ExploreSectorsSection);

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'stretch',
    width: '100%',
  },
  divider: {
    width: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
    backgroundColor: parentRamp.onBase,
    opacity: 0.25,
  },
  tile: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'flex-start',
    gap: vs(2),
    paddingVertical: vs(2),
  },
  artWrap: {
    width: '100%',
    height: SECTOR_ART_H,
    overflow: 'hidden',
  },
  art: {
    width: '100%',
    height: SECTOR_ART_H,
  },
  labelBlock: {
    alignItems: 'center',
    gap: vs(2),
  },
  name: {
    fontSize: ms(12),
    fontWeight: '800',
    color: parentRamp.onBase,
  },
  dash: {
    width: hs(18),
    height: 2,
    borderRadius: 1,
    backgroundColor: parentRamp.onBase,
    opacity: 0.85,
  },
});
