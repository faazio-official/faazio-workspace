import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { haversineKm } from '@/utils/distance';
import { useLiveOrigin } from '@/hooks/useLiveLocation';
import {
  consumePrefetchedData,
  invalidateRouteData,
  prefetchRouteData,
} from '@/services/routePrefetchCache';
import { ROUTE_PREFETCH_KEYS } from '@/services/routePrefetch';
import { useRefreshStore } from '@/state/refreshStore';
import { fetchRestaurantFeed, type RestaurantFeed } from '../services/restaurantFeedService';
import type { FoodRestaurant } from '../types';

const FEED_KEY = ROUTE_PREFETCH_KEYS.foodFeed;

/**
 * Nearest-first, recomputed from the live fix. Fixture rows already carry real
 * coordinates, so cards update in place as the poll lands without re-fetching.
 */
function byLiveDistance(
  restaurants: FoodRestaurant[],
  origin: { latitude: number; longitude: number } | null,
): FoodRestaurant[] {
  if (!origin) return restaurants;
  return restaurants
    .map((r) => {
      if (!r.latitude || !r.longitude) return r;
      const km = haversineKm(origin, {
        latitude: r.latitude,
        longitude: r.longitude,
      });
      return { ...r, distance: km };
    })
    .sort((a, b) => {
      const da = a.latitude && a.longitude ? a.distance : Number.POSITIVE_INFINITY;
      const db = b.latitude && b.longitude ? b.distance : Number.POSITIVE_INFINITY;
      return da - db;
    });
}

export interface RestaurantFeedState {
  feed: RestaurantFeed | null;
  /** True when the feed request failed and there is no previous feed to show. */
  error: boolean;
  /** True while a manual pull-to-refresh is in flight (the initial load shows the skeleton). */
  refreshing: boolean;
  /** Retry the failed read (empty/error state affordance). */
  reload: () => void;
  /** Re-fetch the feed (pull-to-refresh). No-op while one is in flight. */
  refresh: () => void;
}

export function useRestaurantFeed(): RestaurantFeedState {
  // Seed from the tap-time prefetch so a warm route renders without a second read.
  const [feed, setFeed] = useState<RestaurantFeed | null>(
    () => consumePrefetchedData<RestaurantFeed>(FEED_KEY) ?? null,
  );
  const [error, setError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const origin = useLiveOrigin();

  useEffect(() => {
    let active = true;
    setError(false);
    if (reloadKey > 0) invalidateRouteData(FEED_KEY);
    prefetchRouteData(FEED_KEY, () => fetchRestaurantFeed())
      .then((data) => {
        if (active) setFeed(data);
      })
      .catch(() => {
        // Keep the previously loaded feed so a failed pull never blanks the grid.
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setRefreshing(false);
      });
    return () => {
      active = false;
    };
  }, [reloadKey]);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  // A usable fix (or a pull) bumps the shared `food` counter: re-read with the shopper's
  // coordinate so the 25 km radius applies the moment location access arrives.
  const foodTick = useRefreshStore((s) => s.food);
  const seenFoodTick = useRef(foodTick);
  useEffect(() => {
    if (foodTick === seenFoodTick.current) return;
    seenFoodTick.current = foodTick;
    setReloadKey((key) => key + 1);
  }, [foodTick]);

  // A kitchen that paused while this screen sat behind another one must already be grey when the
  // shopper comes back, so the rows are re-read on focus and on foreground — the same rule the SDUI
  // screens follow. Guarded on an existing feed so a cold start stays a single read.
  const hasFeed = useRef(false);
  hasFeed.current = feed !== null;
  useFocusEffect(
    useCallback(() => {
      if (hasFeed.current) setReloadKey((key) => key + 1);
    }, []),
  );
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && hasFeed.current) setReloadKey((key) => key + 1);
    });
    return () => sub.remove();
  }, []);

  const refresh = useCallback(() => {
    if (refreshing) return;
    setRefreshing(true);
    setReloadKey((key) => key + 1);
  }, [refreshing]);

  const value = useMemo(() => {
    if (!feed) return null;
    return {
      ...feed,
      restaurants: byLiveDistance(feed.restaurants, origin),
    };
  }, [feed, origin]);

  return { feed: value, error, refreshing, reload, refresh };
}
