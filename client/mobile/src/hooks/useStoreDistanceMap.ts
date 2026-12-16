import { useEffect, useMemo, useState } from 'react';
import type { AppBrand } from '@data/types';
import type { StoreRecord } from '@data/directory/stores';
import { useLiveOrigin } from '@/hooks/useLiveLocation';
import { gateway } from '@/services/api/GatewayClient';
import { SERVICE_RADIUS_KM, liveDistanceKm, withinServiceRadius } from '@/utils/distance';

/**
 * One surface's store-distance lookup: the live stores within the 25 km service radius of the
 * shopper's current fix, keyed by store id. It answers two questions — how far one store is, and
 * whether an item sold by it is inside the radius — without a per-row read.
 *
 * Rule for a page that filters with it: with a live fix, only a store the nearby read verified
 * inside 25 km counts as inside — an unknown store id, a store without coordinates, a failed read
 * or an unanswered read is outside and hides. With no fix nothing is filtered at all: the page
 * shows every district combined until location access arrives.
 */
export interface StoreDistanceMap {
  /** True when the nearby read answered with rows. */
  ready: boolean;
  /** True when a live origin exists; false means no radius filter is applied. */
  located: boolean;
  /** Live distance in km to one store, or `undefined` when it is unknown. */
  kmOf: (storeId: string | undefined) => number | undefined;
  /** True when the store is within the 25 km radius, or when there is no fix to filter by. */
  isWithinRadius: (storeId: string | undefined) => boolean;
}

/**
 * Reads the live stores within 25 km of the shopper's fix once per origin (`GET /stores/nearby`
 * — nearest first, every district, live rows only, carrying real coordinates) and uses that set as
 * the device-side half of the service radius. The server read is the authority: it is not capped
 * by the directory's page size, and a shop in a neighbouring district inside the radius is still
 * inside. A move re-reads; no fix skips the read and hides nothing.
 */
export function useStoreDistanceMap(app?: AppBrand): StoreDistanceMap {
  const origin = useLiveOrigin();
  const latitude = origin?.latitude;
  const longitude = origin?.longitude;
  const [records, setRecords] = useState<StoreRecord[] | null>(null);

  useEffect(() => {
    if (latitude === undefined || longitude === undefined) {
      // No fix → no radius filter: every district combined is shown until location access
      // arrives. The guard re-reads the feeds (and this hook) the moment it does.
      setRecords(null);
      return;
    }
    let active = true;
    gateway
      .getStoresNearby(
        { latitude, longitude },
        { ...(app ? { app } : {}), radiusKm: SERVICE_RADIUS_KM, limit: 200 },
      )
      .then((rows) => {
        if (active) setRecords(rows);
      })
      .catch(() => {
        // With a live fix a failed read leaves every distance unknown → nothing is verified
        // inside the radius (the strict rule: unknown is outside, never guessed).
        if (active) setRecords(null);
      });
    return () => {
      active = false;
    };
  }, [app, latitude, longitude]);

  return useMemo(() => {
    const distances = new Map<string, number | undefined>();
    const live =
      latitude !== undefined && longitude !== undefined
        ? { latitude, longitude }
        : null;
    if (records) {
      for (const store of records) {
        distances.set(store.id, liveDistanceKm(store, live));
      }
    }
    const kmOf = (storeId: string | undefined) =>
      storeId ? distances.get(storeId) : undefined;
    return {
      ready: Boolean(records && records.length > 0),
      located: live !== null,
      kmOf,
      isWithinRadius: (storeId: string | undefined) => {
        // No fix → no radius filter: every district combined is shown until location access
        // arrives, and the feed guard re-reads the moment it does.
        if (!live) return true;
        // With a fix, only a store the nearby read verified inside 25 km is inside: unknown or
        // failed reads are outside, never a fallback.
        if (!storeId || !distances.has(storeId)) return false;
        return withinServiceRadius(distances.get(storeId));
      },
    };
  }, [records, latitude, longitude]);
}
