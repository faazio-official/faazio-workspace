import React, { memo, useCallback, useEffect, useState } from 'react';
import { View, StyleSheet, LayoutChangeEvent, TouchableOpacity } from 'react-native';
import { AppImage } from '@/components/shared/AppImage';
import { hs, ms } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { useGridMetrics } from '@/theme/cards';
import { useDerivedValue, useSharedValue, runOnJS, type SharedValue } from 'react-native-reanimated';
import type { Product } from '@data/types';
import { gateway } from '@/services/api/GatewayClient';
import UniversalFeedCard from '@/features/home/cards/UniversalFeedCard';
import FilterChipsRail from '@/features/home/cards/FilterChipsRail';
import type { FilterChipItem } from '@/features/home/cards/FilterChipsRail';
import {
  SectionHeader,
  usePricedProducts,
} from './common';
import type { SectionProps } from './common';
import { useBatchedFeed } from '@/hooks/useBatchedFeed';
import AppText from '@/components/AppText';
import { SkeletonBlock } from '@/components/shared/Skeleton';
import { brandRamp } from '@/theme/brandTokens';

const BATCH_SIZE = 8;

interface FilterFeedSectionProps extends SectionProps {
  /**
   * SDUI feed chips → product ids, keyed by chip id. The active chip's rows are resolved
   * through the gateway; an absent/empty list is an honest empty, never a local pool.
   */
  chipProducts?: Record<string, string[]>;
  /** Server-authored chip row (label + accent). Absent/empty renders no chips and no grid. */
  chips?: FilterChipItem[];
  title?: string;
  accent?: string;
  scrollY: SharedValue<number>;
  viewportH: SharedValue<number>;
}

// Filter-chip carousel + batched 3-column feed. Auto-loads the next batch when
// the user has scrolled through ~60% of the currently visible grid, and
// prefetches the next batch's images (AppImage) so they decode ahead of the
// fold. The grid is a plain flexWrap View (NOT a nested FlatList) because the
// whole home feed is already one outer FlatList — nesting a second vertical
// list would hit RN's "VirtualizedLists should never be nested" warning.
//
// Scroll position is read as Reanimated SharedValues (never mirrored to JS
// state) so scrolling does not re-render the section or its cards. Batch
// loading is edge-triggered in a UI-thread worklet and dispatched via runOnJS.
function FilterFeedSection({
  chipProducts,
  chips,
  title,
  accent,
  onProductClick,
  quantityOf,
  onAddToCart,
  onUpdateQuantity,
  scrollY,
  viewportH,
}: FilterFeedSectionProps) {
  const [activeChipId, setActiveChipId] = useState<string | null>(null);
  const chipList = chips ?? [];
  const activeChip =
    activeChipId && chipList.some((chip) => chip.id === activeChipId)
      ? activeChipId
      : chipList[0]?.id;
  const offline = !gateway.remoteEnabled;
  // SDUI-resolved rows for the active chip. `null` means "not fetched yet"; an empty array is
  // an honest authoritative empty — no authored pool stands in for the server.
  const [feedPool, setFeedPool] = useState<Product[] | null>(null);
  const [fetchState, setFetchState] = useState<'idle' | 'loading' | 'live' | 'error'>('idle');
  const [reloadNonce, setReloadNonce] = useState(0);
  const feedIds = activeChip ? chipProducts?.[activeChip] : undefined;

  useEffect(() => {
    if (offline) return;
    if (!feedIds || feedIds.length === 0) {
      setFeedPool([]);
      setFetchState('live');
      return;
    }
    let active = true;
    setFetchState('loading');
    gateway
      .getProductsByIds(feedIds)
      .then((rows) => {
        if (!active) return;
        setFeedPool(rows as unknown as Product[]);
        setFetchState('live');
      })
      .catch(() => {
        if (!active) return;
        setFeedPool([]);
        setFetchState('error');
      });
    return () => {
      active = false;
    };
  }, [feedIds, offline, reloadNonce]);

  const pool = feedPool ?? [];
  const pricedPool = usePricedProducts(pool);
  const { visibleItems, hasMore, loadMore, total, visibleCount } = useBatchedFeed(pricedPool, BATCH_SIZE);
  const grid = useGridMetrics();
  const gridStyle = { columnGap: grid.gap, paddingHorizontal: grid.gutter };

  const sectionTop = useSharedValue(0);
  const sectionH = useSharedValue(0);
  const lastLoadH = useSharedValue(0);

  const onSectionLayout = useCallback((e: LayoutChangeEvent) => {
    sectionTop.value = e.nativeEvent.layout.y;
    sectionH.value = e.nativeEvent.layout.height;
  }, [sectionTop, sectionH]);

  // Prefetches the image URLs of the next unloaded batch so they decode while
  // the user is still reading the current one — never mid-fling. Non-blocking;
  // fire-and-forget into the native memory-disk image cache.
  const prefetchNextBatch = useCallback(() => {
    const next = pool.slice(visibleCount, visibleCount + BATCH_SIZE);
    if (next.length > 0) {
      AppImage.prefetch(next.map((p) => p.image));
    }
  }, [pool, visibleCount]);

  const onLoadMore = useCallback(() => {
    // Defer the batch mount to the next frame so the 8-card mount (image decode +
    // layout) doesn't land mid-fling and cause a frame spike at threshold crossings.
    requestAnimationFrame(() => {
      loadMore();
      prefetchNextBatch();
    });
  }, [loadMore, prefetchNextBatch]);

  useDerivedValue(() => {
    const visibleBottom = scrollY.value + viewportH.value;
    // Load ahead at ~60% of the visible grid so the next batch mounts while the
    // user is still reading, not mid-scroll (Flipkart/Amazon prefetch pattern).
    const reached60 = sectionH.value > 0 && visibleBottom - sectionTop.value >= sectionH.value * 0.6;
    if (reached60 && hasMore && sectionH.value > lastLoadH.value) {
      lastLoadH.value = sectionH.value;
      runOnJS(onLoadMore)();
    }
  });

  const handlePress = useCallback(
    (product: Product) => onProductClick?.(product),
    [onProductClick],
  );

  // No server-authored chips means no Discover rail at all — never a locally invented chip row.
  if (chipList.length === 0) return null;

  return (
    <View onLayout={onSectionLayout}>
      <SectionHeader title={title ?? 'Discover'} accent={accent} />
      <FilterChipsRail chips={chipList} activeId={activeChip ?? ''} onSelect={setActiveChipId} />
      {!offline && fetchState === 'loading' ? (
        <View style={[styles.grid, gridStyle]}>
          {[0, 1, 2, 3, 4, 5].map((index) => (
            <SkeletonBlock
              key={index}
              width={grid.itemWidth}
              height={grid.itemWidth + ms(56)}
              radius={ms(14)}
            />
          ))}
        </View>
      ) : !offline && fetchState === 'error' ? (
        <View style={styles.stateWrap}>
          <AppText style={styles.emptyState}>Could not load this category.</AppText>
          <TouchableOpacity onPress={() => setReloadNonce((n) => n + 1)} activeOpacity={0.8} accessibilityRole="button">
            <AppText style={styles.retryText}>Try again</AppText>
          </TouchableOpacity>
        </View>
      ) : (
        <>
          <View style={[styles.grid, gridStyle]}>
            {visibleItems.map((product) => {
              const quantity = quantityOf?.(product.id) ?? 0;
              return (
                <UniversalFeedCard
                  key={product.id}
                  product={product}
                  width={grid.itemWidth}
                  imageAspect={1}
                  nameLines={2}
                  quantity={quantity}
                  isAdded={quantity > 0}
                  showRating={false}
                  showBadge={false}
                  compactPrice
                  onPress={handlePress}
                  onAdd={() => onAddToCart?.(product)}
                  onIncrement={() => onUpdateQuantity?.(product.id, 1)}
                  onDecrement={() => onUpdateQuantity?.(product.id, -1)}
                />
              );
            })}
          </View>
          {total === 0 ? (
            <AppText style={styles.emptyState}>No items in this category yet.</AppText>
          ) : !hasMore ? (
            <AppText style={styles.endState}>All {total} items loaded</AppText>
          ) : null}
        </>
      )}
    </View>
  );
}

export default memo(FilterFeedSection);

const styles = StyleSheet.create({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  stateWrap: {
    alignItems: 'center',
    paddingVertical: SPACE.SECTION,
    gap: 6,
  },
  emptyState: {
    fontSize: ms(12),
    fontWeight: '700',
    color: '#94a3b8',
    textAlign: 'center',
    paddingVertical: SPACE.SECTION,
  },
  retryText: {
    fontSize: ms(12),
    fontWeight: '700',
    color: brandRamp.MART.base,
    textAlign: 'center',
  },
  endState: {
    fontSize: ms(10),
    fontWeight: '700',
    color: '#94a3b8',
    textAlign: 'center',
    paddingVertical: SPACE.BLOCK,
  },
});
