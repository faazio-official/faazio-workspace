import React, { memo } from 'react';
import { View, TouchableOpacity, Image, StyleSheet } from 'react-native';
import { hs, vs, ms } from '@/utils/responsive';
import { portalSectors } from '@data/home/rails';
import { subAppIdFor } from './common';
import type { SectionProps } from './common';
import { SECTOR_ART } from '@/theme/sectorArt';
import { parentRamp } from '@/theme/brandTokens';
import { TOUCH } from '@/theme/tokens';
import AppText from '@/components/AppText';

function ExploreSectorsSection({ onLaunchSubApp }: SectionProps) {
  return (
    <View style={styles.row}>
      {portalSectors.map((sector, index) => (
        <React.Fragment key={sector.name}>
          {index > 0 ? <View style={styles.divider} /> : null}
          <TouchableOpacity
            onPress={() => onLaunchSubApp(subAppIdFor(sector.app))}
            style={styles.tile}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={`Open ${sector.name}`}
          >
            <Image source={SECTOR_ART[sector.app]} style={styles.art} resizeMode="contain" />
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
    alignSelf: 'center',
    height: vs(46),
    backgroundColor: parentRamp.onBase,
    opacity: 0.25,
  },
  tile: {
    flex: 1,
    minHeight: TOUCH.min,
    alignItems: 'center',
    justifyContent: 'center',
    gap: vs(2),
    paddingVertical: vs(2),
  },
  art: {
    width: '100%',
    height: vs(46),
  },
  name: {
    fontSize: ms(12),
    fontWeight: '600',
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
