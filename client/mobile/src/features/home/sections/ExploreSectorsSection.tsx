import React, { memo, useMemo } from 'react';
import { View, TouchableOpacity, Image, Linking, StyleSheet } from 'react-native';
import Animated, { type SharedValue, useAnimatedStyle } from 'react-native-reanimated';
import { hs, vs, ms } from '@/utils/responsive';
import { subAppIdFor } from './common';
import type { SectionProps } from './common';
import { DEFAULT_SECTOR_TILES, SECTOR_ART } from '@/theme/sectorArt';
import { SECTOR_ART_H } from '@/features/home/hubHeader';
import { parentRamp } from '@/theme/brandTokens';
import AppText from '@/components/AppText';
import type { SduiSectorTile } from '@/services/api/sduiLayout';
import type { AppBrand } from '@data/types';

/**
 * Resolve an authored tile image. Only an absolute https URL is directly drawable by the app (a
 * media key needs the CDN base the client does not carry), so any other value leaves the tile on
 * its own sector art instead of a broken image.
 */
function resolveTileImage(raw?: string): string | null {
  const value = raw?.trim();
  return value && /^https:\/\//i.test(value) ? value : null;
}

interface ExploreSectorsProps extends SectionProps {
  /** 0 while the feed rests at the top → 1 once scrolled past the tiny top threshold. */
  artProgress?: SharedValue<number>;
  /** The header theme's tiles; null/empty keeps the app's own three. */
  tiles?: SduiSectorTile[] | null;
}

interface SectorItem {
  key: string;
  label: string;
  app: AppBrand;
  route: string | null;
  accentHex: string | null;
  badge: string | null;
  imageUri: string | null;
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

  // Published header tiles win. When the theme carries none (or is unset), the app's own three
  // sectors stand in from `DEFAULT_SECTOR_TILES` with their bundled art — no `@data/*` fixture and no
  // hardcoded array at the call site. A published tile with no drawable `image_url` also lands on its
  // own `SECTOR_ART` instead of a blank box.
  const items = useMemo<SectorItem[]>(() => {
    const published = (tiles ?? []).filter((tile) => tile.enabled);
    if (published.length > 0) {
      return published.map((tile) => ({
        key: tile.id,
        label: tile.label,
        app: (tile.app === 'mart' ? 'MART' : tile.app === 'food' ? 'FOOD' : 'PHARMA') as AppBrand,
        route: tile.route ?? null,
        accentHex: tile.accent_hex ?? null,
        badge: tile.badge ?? null,
        imageUri: resolveTileImage(tile.image_url),
      }));
    }
    return DEFAULT_SECTOR_TILES.map((tile) => ({
      key: tile.id,
      label: tile.label,
      app: tile.app,
      route: null,
      accentHex: null,
      badge: null,
      imageUri: null,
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
                source={item.imageUri ? { uri: item.imageUri } : SECTOR_ART[item.app]}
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
