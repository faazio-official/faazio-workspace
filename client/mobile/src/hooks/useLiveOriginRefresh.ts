import { useEffect, useRef } from 'react';
import { useLiveOrigin } from '@/hooks/useLiveLocation';
import { useRefreshStore, type RefreshKey } from '@/state/refreshStore';
import { movedEnough } from '@/utils/distance';

const FEED_KEYS: RefreshKey[] = ['home', 'mart', 'food', 'pharma'];

/**
 * Re-reads every item surface the moment a usable location fix lands.
 *
 * The feeds start under the splash before GPS resolves, so their first read carries no coordinate
 * and shows every district combined. This guard watches the live origin: the transition from "no
 * fix" to "fix" (or a move of at least `movedEnough`, or losing the fix again) bumps every feed
 * key so Home/Mart/Food/Pharma re-read right away — the 25 km radius applies on the next read
 * without a pull-to-refresh, and without a fix the unbounded all-districts feed returns.
 * Mount once at the app root, next to `useServiceability`.
 */
export function useLiveOriginRefresh(): void {
  const origin = useLiveOrigin();
  const latitude = origin?.latitude;
  const longitude = origin?.longitude;
  // undefined = not observed yet (the first run records the starting origin without bumping).
  const previous = useRef<{ latitude: number; longitude: number } | null | undefined>(undefined);

  useEffect(() => {
    const bumpAll = () => {
      const bump = useRefreshStore.getState().bump;
      for (const key of FEED_KEYS) bump(key);
    };
    const next =
      latitude !== undefined && longitude !== undefined
        ? { latitude, longitude }
        : null;
    if (previous.current === undefined) {
      // The app is mounting: its reads already use whatever origin exists at this moment.
      previous.current = next;
      return;
    }
    if (next === null) {
      // A fix that existed and is now gone: every surface returns to the all-districts combined
      // feed. A cold start with no fix yet bumps nothing (the feeds are reading unlocated anyway).
      if (previous.current !== null) {
        previous.current = null;
        bumpAll();
      }
      return;
    }
    if (previous.current && !movedEnough(previous.current, next)) return;
    previous.current = next;
    bumpAll();
  }, [latitude, longitude]);
}
