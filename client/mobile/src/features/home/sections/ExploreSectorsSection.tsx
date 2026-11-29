import React, { memo } from 'react';
import { View, TouchableOpacity, Image, StyleSheet } from 'react-native';
import Animated, { type SharedValue, useAnimatedStyle, interpolate, Extrapolation } from 'react-native-reanimated';
import { hs, vs, ms } from '@/utils/responsive';
import { portalSectors } from '@data/home/rails';
import { subAppIdFor } from './common';
import type { SectionProps } from './common';
import { SECTOR_ART } from '@/theme/sectorArt';
import { SECTOR_ART_H, SECTOR_ART_COLLAPSE_STOP } from '@/features/home/hubHeader';
import { parentRamp } from '@/theme/brandTokens';
import AppText from '@/components/AppText';

interface ExploreSectorsProps extends SectionProps {
  /** 0 expanded → 1 collapsed. Slides the tile art up out of its slot while the label rises. */
  collapseProgress?: SharedValue<number>;
}

function ExploreSectorsSection({ onLaunchSubApp, collapseProgress }: ExploreSectorsProps) {
  // Transform + opacity only (both run on the UI thread, no layout). The sector art is shown only
  // while the feed is at the very top: the moment the user scrolls past `SECTOR_ART_COLLAPSE_STOP`
  // it has vanished, and the label rises by the same distance so the reclaimed space never leaves a
  // blank band. Using transforms (not a per-frame `height`) keeps scrolling jank-free.
  const artStyle = useAnimatedStyle(() => {
    const p = collapseProgress
      ? interpolate(collapseProgress.value, [0, SECTOR_ART_COLLAPSE_STOP], [0, 1], Extrapolation.CLAMP)
      : 0;
    return {
      opacity: 1 - p,
      transform: [{ translateY: -SECTOR_ART_H * p }],
    };
  });
  const labelStyle = useAnimatedStyle(() => {
    const p = collapseProgress
      ? interpolate(collapseProgress.value, [0, SECTOR_ART_COLLAPSE_STOP], [0, 1], Extrapolation.CLAMP)
      : 0;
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
