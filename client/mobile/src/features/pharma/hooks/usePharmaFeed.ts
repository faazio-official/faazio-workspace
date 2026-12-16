import { useCallback, useEffect, useRef, useState } from 'react';
import {
  consumePrefetchedData,
  invalidateRouteData,
  prefetchRouteData,
} from '@/services/routePrefetchCache';
import { ROUTE_PREFETCH_KEYS } from '@/services/routePrefetch';
import { useRefreshStore } from '@/state/refreshStore';
import { fetchPharmaFeed, type PharmaFeed } from '../services/pharmaService';

const FEED_KEY = ROUTE_PREFETCH_KEYS.pharmaFeed;

export interface PharmaFeedState {
  feed: PharmaFeed | null;
  /** True while a manual pull-to-refresh is in flight (the initial load shows the skeleton). */
  refreshing: boolean;
  /** Re-fetch the feed (pull-to-refresh). No-op while one is in flight. */
  refresh: () => void;
}

/**
 * Pharma home feed. The service never rejects (a failed read degrades to an empty,
 * offline-labelled feed), so a failed pull keeps the previously loaded rails and just
 * stops the spinner — it never blanks or invents data.
 */
export function usePharmaFeed(): PharmaFeedState {
  // Seed from the tap-time prefetch so a warm route renders without a second read.
  const [feed, setFeed] = useState<PharmaFeed | null>(
    () => consumePrefetchedData<PharmaFeed>(FEED_KEY) ?? null,
  );
  const [refreshing, setRefreshing] = useState(false);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let active = true;
    if (nonce > 0) invalidateRouteData(FEED_KEY);
    prefetchRouteData(FEED_KEY, () => fetchPharmaFeed())
      .then((data) => {
        if (active) setFeed(data);
      })
      .catch(() => {
        // Keep the previous feed; a failed read never fabricates or blanks.
      })
      .finally(() => {
        if (active) setRefreshing(false);
      });
    return () => {
      active = false;
    };
  }, [nonce]);

  const refresh = useCallback(() => {
    if (refreshing) return;
    setRefreshing(true);
    setNonce((n) => n + 1);
  }, [refreshing]);

  // A usable fix (or a pull) bumps the shared `pharma` counter: re-read with the shopper's
  // coordinate so the 25 km radius applies the moment location access arrives.
  const pharmaTick = useRefreshStore((s) => s.pharma);
  const seenPharmaTick = useRef(pharmaTick);
  useEffect(() => {
    if (pharmaTick === seenPharmaTick.current) return;
    seenPharmaTick.current = pharmaTick;
    setNonce((n) => n + 1);
  }, [pharmaTick]);

  return { feed, refreshing, refresh };
}
