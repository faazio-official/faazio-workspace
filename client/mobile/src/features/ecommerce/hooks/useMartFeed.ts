import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import {
  consumePrefetchedData,
  invalidateRouteData,
  prefetchRouteData,
} from '@/services/routePrefetchCache';
import { ROUTE_PREFETCH_KEYS } from '@/services/routePrefetch';
import { useRefreshStore } from '@/state/refreshStore';
import { fetchMartFeed, type MartFeed } from '../services/martService';

const FEED_KEY = ROUTE_PREFETCH_KEYS.martFeed;

export interface MartFeedState {
  feed: MartFeed | null;
  /** True while a manual pull-to-refresh is in flight (the initial load shows the skeleton). */
  refreshing: boolean;
  /** Re-fetch the feed (pull-to-refresh / retry affordance). No-op while one is in flight. */
  refresh: () => void;
}

/**
 * Loads the Mart home feed once, then exposes a `refresh` for pull-to-refresh / retry.
 * `fetchMartFeed` never rejects: a failed read becomes an empty, non-authoritative feed, so the
 * skeleton only ever shows until the first resolve and the screen can render an honest retry state.
 */
export function useMartFeed(): MartFeedState {
  // Seed from the tap-time prefetch so a warm route renders without a second read.
  const [feed, setFeed] = useState<MartFeed | null>(
    () => consumePrefetchedData<MartFeed>(FEED_KEY) ?? null,
  );
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useRef(true);

  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const load = useCallback(async (force = false) => {
    if (force) invalidateRouteData(FEED_KEY);
    const data = await prefetchRouteData(FEED_KEY, () => fetchMartFeed());
    if (mounted.current) setFeed(data);
  }, []);

  // A usable fix (or a pull) bumps the shared `mart` counter: re-read with the shopper's
  // coordinate so the 25 km radius applies the moment location access arrives (and the
  // all-districts combined feed returns when it goes away).
  const martTick = useRefreshStore((s) => s.mart);
  const seenMartTick = useRef(martTick);
  useEffect(() => {
    if (martTick === seenMartTick.current) return;
    seenMartTick.current = martTick;
    void load(true);
  }, [martTick, load]);

  // Attach to the in-flight tap-time prefetch (or read it synchronously) instead of refetching.
  useEffect(() => {
    if (feed) return;
    void load();
  }, [load, feed]);

  // A vendor that paused while this screen sat behind another one must already be grey when the
  // shopper comes back, so the rows are re-read on focus and on foreground (the same rule the SDUI
  // screens follow). Only once a feed exists, so a cold start is still a single read.
  const hasFeed = useRef(false);
  hasFeed.current = feed !== null;
  useFocusEffect(
    useCallback(() => {
      if (hasFeed.current) void load(true);
    }, [load]),
  );
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && hasFeed.current) void load(true);
    });
    return () => sub.remove();
  }, [load]);

  const refresh = useCallback(() => {
    if (refreshing) return;
    setRefreshing(true);
    void load(true).finally(() => {
      if (mounted.current) setRefreshing(false);
    });
  }, [load, refreshing]);

  return { feed, refreshing, refresh };
}
