import React, { memo, useMemo } from 'react';
import { View, TouchableOpacity, Image, Linking, StyleSheet } from 'react-native';
import Animated, { type SharedValue, useAnimatedStyle } from 'react-native-reanimated';
import { hs, vs, ms } from '@/utils/responsive';
import { portalSectors } from '@data/home/rails';
import { subAppIdFor } from './common';
import type { SectionProps } from './common';
import { SECTOR_ART } from '@/theme/sectorArt';
import { SECTOR_ART_H } from '@/features/home/hubHeader';
import { parentRamp } from '@/theme/brandTokens';
import AppText from '@/components/AppText';
import type { SduiSectorTile } from '@/services/api/sduiLayout';
import type { AppBrand } from '@data/types';

interface ExploreSectorsProps extends SectionProps {
  /** 0 while the feed rests at the top → 1 once scrolled past the tiny top threshold. */
  artProgress?: SharedValue<number>;
  /** The header theme's tiles; null/empty keeps the app's own three. */
  tiles?: SduiSectorTile[] | null;
}

function ExploreSectorsSection({ onLaunchSubApp, artProgress, tiles }: ExploreSectorsProps) {
  // Transform + opacity only (both run on the UI thread, no layout). `artProgress` is a latched,
  // time-animated 0→1 toggle (see `HomeTabScreen`), so the art collapses once on a deliberate scroll
  // instead of tracking every pixel — a slight/held scroll cannot make the images flicker. The label
  // rises by the same distance so the reclaimed space never leaves a blank band. Using transforms
  // (not a per-frame `height`) keeps scrolling jank-free.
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

  // Server tiles win; the defaults only stand in while no theme is published for this scope.
  const items = useMemo(() => {
    const published = (tiles ?? []).filter((tile) => tile.enabled);
    if (published.length > 0) {
      return published.map((tile) => ({
        key: tile.id,
        label: tile.label,
        app: (tile.app === 'mart' ? 'MART' : tile.app === 'food' ? 'FOOD' : 'PHARMA') as AppBrand,
        route: tile.route ?? null,
        accentHex: tile.accent_hex,
        badge: tile.badge ?? null,
      }));
    }
    return portalSectors.map((sector) => ({
      key: sector.name,
      label: sector.name,
      app: sector.app,
      route: null,
      accentHex: null,
      badge: null,
    }));
  }, [tiles]);

  return (
    <View style={styles.row}>
      {items.map((item, index) => (
        <React.Fragment key={item.key}>
          {index > 0 ? <View style={styles.divider} /> : null}
          <TouchableOpacity
            onPress={() => {
              if (item.route) {
                void Linking.openURL(item.route);
                return;
              }
              onLaunchSubApp(subAppIdFor(item.app));
            }}
            style={styles.tile}
            activeOpacity={0.8}
            hitSlop={{ top: 10, bottom: 10 }}
            accessibilityRole="button"
            accessibilityLabel={`Open ${item.label}`}
          >
            <View style={styles.artWrap}>
              <Animated.Image
                source={SECTOR_ART[item.app]}
                style={[styles.art, artStyle]}
                resizeMode="contain"
              />
            </View>
            <Animated.View style={[styles.labelBlock, labelStyle]}>
              {item.badge ? (
                <AppText style={styles.badge} numberOfLines={1}>
                  {item.badge}
                </AppText>
              ) : null}
              <AppText style={styles.name} numberOfLines={1}>
                {item.label}
              </AppText>
              <View
                style={[styles.dash, item.accentHex ? { backgroundColor: item.accentHex } : null]}
              />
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
  badge: {
    fontSize: ms(11),
    fontWeight: '600',
    letterSpacing: 0.3,
    color: parentRamp.onBase,
    opacity: 0.85,
  },
  dash: {
    width: hs(18),
    height: 2,
    borderRadius: 1,
    backgroundColor: parentRamp.onBase,
    opacity: 0.85,
  },
});
