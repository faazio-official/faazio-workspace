import { useEffect, useMemo, useState } from 'react';
import type { AppBrand } from '@data/types';
import type { StoreRecord } from '@data/directory/stores';
import { useLiveOrigin } from '@/hooks/useLiveLocation';
import { gateway } from '@/services/api/GatewayClient';
import { liveDistanceKm, withinServiceRadius } from '@/utils/distance';

/**
 * One surface's store-distance lookup: every store's straight-line distance from the shopper's live
 * fix, keyed by store id. It answers two questions for the 25 km service radius — how far one store
 * is, and whether an item sold by it is inside the radius — without a per-row read.
 *
 * Safety rule for a page that filters with it: a row hides only when a real distance exists and is
 * outside the radius. An unknown store id, a store without coordinates, a failed directory read or
 * no location fix all stay visible — a filter is never allowed to blank a whole page.
 */
export interface StoreDistanceMap {
  /** True when the directory read answered with rows (an empty/failed read hides nothing). */
  ready: boolean;
  /** Live distance in km to one store, or `undefined` when it is unknown. */
  kmOf: (storeId: string | undefined) => number | undefined;
  /** True when the store is unknown or within the 25 km radius. */
  isWithinRadius: (storeId: string | undefined) => boolean;
}

/**
 * Reads the store directory once per surface (`GET /stores` for the whole directory, or one app's
 * slice when `app` is given) and measures every row against the live origin — the device-side half
 * of the service radius, matching `nearbyMartRows`. Moving re-measures from the cached rows; the
 * directory is never re-read on a fix.
 */
export function useStoreDistanceMap(app?: AppBrand): StoreDistanceMap {
  const origin = useLiveOrigin();
  const latitude = origin?.latitude;
  const longitude = origin?.longitude;
  const [records, setRecords] = useState<StoreRecord[] | null>(null);

  useEffect(() => {
    let active = true;
    gateway
      .getStores(app)
      .then((rows) => {
        if (active) setRecords(rows);
      })
      .catch(() => {
        // A failed directory read leaves every distance unknown → nothing is hidden.
        if (active) setRecords(null);
      });
    return () => {
      active = false;
    };
  }, [app]);

  return useMemo(() => {
    const distances = new Map<string, number | undefined>();
    if (records) {
      const live = latitude !== undefined && longitude !== undefined
        ? { latitude, longitude }
        : null;
      for (const store of records) {
        distances.set(store.id, liveDistanceKm(store, live));
      }
    }
    const kmOf = (storeId: string | undefined) =>
      storeId ? distances.get(storeId) : undefined;
    return {
      ready: Boolean(records && records.length > 0),
      kmOf,
      isWithinRadius: (storeId: string | undefined) => {
        if (!storeId || !distances.has(storeId)) return true;
        return withinServiceRadius(distances.get(storeId));
      },
    };
  }, [records, latitude, longitude]);
}
