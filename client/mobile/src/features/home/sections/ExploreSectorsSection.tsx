import React, { memo } from 'react';
import { View, TouchableOpacity, Image, StyleSheet } from 'react-native';
import Animated, { type SharedValue, useAnimatedStyle, interpolate, Extrapolation } from 'react-native-reanimated';
import { hs, vs, ms } from '@/utils/responsive';
import { portalSectors } from '@data/home/rails';
import { subAppIdFor } from './common';
import type { SectionProps } from './common';
import { SECTOR_ART } from '@/theme/sectorArt';
import { SECTOR_ART_H } from '@/features/home/hubHeader';
import { parentRamp } from '@/theme/brandTokens';
import AppText from '@/components/AppText';

interface ExploreSectorsProps extends SectionProps {
  /** 0 expanded → 1 collapsed. Collapses the tile art (and its space); the label and dash stay. */
  collapseProgress?: SharedValue<number>;
}

function ExploreSectorsSection({ onLaunchSubApp, collapseProgress }: ExploreSectorsProps) {
  // Matches the location row's fade: the art dissolves AND its height drops to 0 so the label
  // rises into the reclaimed space instead of leaving a gap behind.
  const artStyle = useAnimatedStyle(() => {
    const p = collapseProgress
      ? interpolate(collapseProgress.value, [0, 0.5], [0, 1], Extrapolation.CLAMP)
      : 0;
    return { height: SECTOR_ART_H * (1 - p), opacity: 1 - p };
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
            <Animated.View style={[styles.artWrap, artStyle]}>
              <Image source={SECTOR_ART[sector.app]} style={styles.art} resizeMode="contain" />
            </Animated.View>
            <AppText style={styles.name} numberOfLines={1}>
              {sector.name}
            </AppText>
            <View style={styles.dash} />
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
    justifyContent: 'center',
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
