import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { Shapes } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { AppImage } from '@/components/shared/AppImage';
import { gateway, type Category } from '@/services/api/GatewayClient';
import type { CategoryApp } from '@data/types';
import { categoryToRailItem, type CategoryRailItem } from '@/services/categoryRail';
import { GUTTER, SPACE } from '@/theme/spacing';
import { neutral } from '@/theme/brandTokens';
import { hs, ms } from '@/utils/responsive';
import { useLanguageStore } from '@/state/languageStore';

/** Tiles per row for each admin-selected size, and the square edge the app draws. */
const TILE: Record<'sm' | 'md' | 'lg', { columns: number; edge: number }> = {
  sm: { columns: 5, edge: ms(56) },
  md: { columns: 4, edge: ms(68) },
  lg: { columns: 3, edge: ms(84) },
};

const DEFAULT_ROWS = 3;
const DEFAULT_MAX_ITEMS = 24;

interface CategoryImageRailProps {
  /** Sub-app whose curated rail this is (`FA_MART` today). */
  app: CategoryRailItem['app'];
  /** Taxonomy pool to read when the app owns its own tree (MART reads its own rail). */
  categoryApp: CategoryApp;
  onCategoryPress: (item: CategoryRailItem) => void;
  /** Reported so the scroll body can reserve the rail's slot while it loads. */
  onAvailabilityChange?: (available: boolean) => void;
  /** Heading above the grid; each sub-app names its own rail. */
  title?: string;
}

/**
 * The Mart home category rail: a stacked, image-tile grid drawn directly under the hero banner
 * (it used to be a horizontal chip strip inside the pinned header, where scrolled-away chips were
 * unreachable). Tiles are the superadmin-curated `taxonomy.categories` rows (`show_on_home_rail`),
 * their cropped `railImageUrl` art (0167) and the grid's shape from `taxonomy.rail_layouts` — rows,
 * tile size and how many tiles show are all portal-editable.
 *
 * With no uploaded art yet, a tile draws its category icon and, failing that, a neutral glyph, so
 * every curated category stays tappable exactly like the Food category rail. Server-only: a failed
 * or empty read renders nothing rather than a fixture grid.
 */
const CategoryImageRail = memo(function CategoryImageRail({
  app,
  categoryApp,
  onCategoryPress,
  onAvailabilityChange,
  title = "What's on your mind?",
}: CategoryImageRailProps) {
  const language = useLanguageStore((s) => s.language);
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [rows, setRows] = useState(DEFAULT_ROWS);
  const [columns, setColumns] = useState(TILE.md.columns);
  const [edge, setEdge] = useState(TILE.md.edge);
  const [maxItems, setMaxItems] = useState(DEFAULT_MAX_ITEMS);
  const [showLabels, setShowLabels] = useState(true);

  useEffect(() => {
    let active = true;
    gateway
      .fetchCategoryRail()
      .then((cats) => {
        if (active) setCategories(cats);
      })
      .catch(() => {
        // Honest empty rail: no fixture tiles when the curated read fails.
        if (active) setCategories([]);
      });
    gateway
      .fetchRailLayout(categoryApp)
      .then((layout) => {
        if (!active) return;
        // A missing row answers as an empty shape: fall back to the default 4-column labelled grid
        // instead of collapsing every tile away.
        setRows(layout.rows > 0 ? layout.rows : DEFAULT_ROWS);
        setColumns((TILE[layout.tileSize] ?? TILE.md).columns);
        setEdge((TILE[layout.tileSize] ?? TILE.md).edge);
        setMaxItems(layout.maxItems > 0 ? layout.maxItems : DEFAULT_MAX_ITEMS);
        setShowLabels(layout.showLabels);
      })
      .catch(() => {
        // The default labelled 4-column grid is the contract when the layout read fails.
        if (!active) return;
        setRows(DEFAULT_ROWS);
        setColumns(TILE.md.columns);
        setEdge(TILE.md.edge);
        setMaxItems(DEFAULT_MAX_ITEMS);
        setShowLabels(true);
      });
    return () => {
      active = false;
    };
  }, [categoryApp]);

  const items = useMemo(
    () =>
      (categories ?? [])
        .map((c) => categoryToRailItem(c, language))
        .filter((c): c is CategoryRailItem => c !== null && c.app === app)
        .slice(0, rows * columns > maxItems ? maxItems : rows * columns),
    [categories, language, app, rows, columns, maxItems],
  );

  const available = items.length > 0;
  useEffect(() => {
    onAvailabilityChange?.(available);
  }, [available, onAvailabilityChange]);

  const onPress = useCallback(
    (item: CategoryRailItem) => {
      onCategoryPress(item);
    },
    [onCategoryPress],
  );

  if (items.length === 0) return null;

  return (
    <View style={styles.rail}>
      <AppText style={styles.title} accessibilityRole="header">
        {title}
      </AppText>
      <View style={styles.grid}>
        {items.map((item) => (
          <CategoryTile
            key={item.id}
            item={item}
            edge={edge}
            columns={columns}
            showLabel={showLabels}
            onPress={onPress}
          />
        ))}
      </View>
    </View>
  );
});

export default CategoryImageRail;

const CategoryTile = memo(function CategoryTile({
  item,
  edge,
  columns,
  showLabel,
  onPress,
}: {
  item: CategoryRailItem;
  edge: number;
  columns: number;
  showLabel: boolean;
  onPress: (item: CategoryRailItem) => void;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  const uri = item.image || item.icon;
  const showImage = Boolean(uri) && !imageFailed;

  return (
    <TouchableOpacity
      style={[styles.item, { width: `${100 / columns}%` }]}
      onPress={() => onPress(item)}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel={`Browse ${item.name}`}
    >
      <View style={[styles.art, { width: edge, height: edge }]}>
        {showImage ? (
          <AppImage
            source={{ uri }}
            style={styles.image}
            contentFit="cover"
            onError={() => setImageFailed(true)}
          />
        ) : (
          <Shapes size={Math.round(edge * 0.42)} color="#4B5563" strokeWidth={1.8} />
        )}
      </View>
      {showLabel && (
        <AppText style={styles.label} numberOfLines={2}>
          {item.name}
        </AppText>
      )}
    </TouchableOpacity>
  );
});

const styles = StyleSheet.create({
  rail: {
    paddingHorizontal: GUTTER,
    paddingTop: SPACE.BLOCK,
    paddingBottom: SPACE.ITEM,
  },
  title: {
    fontSize: ms(16),
    fontWeight: '800',
    color: neutral.ink,
    marginBottom: SPACE.ITEM,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    rowGap: SPACE.ITEM,
  },
  item: {
    alignItems: 'center',
    gap: hs(6),
  },
  art: {
    borderRadius: ms(14),
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F3F4F6',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  label: {
    fontSize: ms(11),
    lineHeight: ms(14),
    textAlign: 'center',
    paddingHorizontal: hs(2),
  },
});
