import { useEffect, useMemo, useState } from 'react';
import type { StoreRecord } from '@data/directory/stores';
import type { StoreProfile } from '@data/types';
import { useLiveOrigin } from '@/hooks/useLiveLocation';
import { gateway } from '@/services/api/GatewayClient';
import { NEARBY_MART_RADIUS_KM, nearbyMartRows } from '../services/nearbyMart';

/** Rows the rail asks for. The gateway answers nearest-first, so the head is the closest shops. */
const NEARBY_MART_LIMIT = 10;

/** Why the rail holds the rows it holds — never a fixture mask. */
export type NearbyMartSource = 'loading' | 'live' | 'empty' | 'offline' | 'no-fix';

export interface NearbyMartStores {
  /** Mart shops within {@link NEARBY_MART_RADIUS_KM}, nearest first, with a live distance label. */
  stores: StoreProfile[];
  source: NearbyMartSource;
}

/**
 * Live Mart shops within 25 km of the shopper, for Mart home's permanent footer rail.
 *
 * One server read per fix (`GET /stores/nearby?app=MART&radius=25` — live stores, PII-free
 * projection, server-computed distance). Every row is a real store id, so a tap opens the real
 * vendor profile and its real products. No fix → no read and no rows; a failed read keeps the rail
 * hidden rather than substituting a fixture.
 */
export function useNearbyMartStores(): NearbyMartStores {
  const origin = useLiveOrigin();
  const latitude = origin?.latitude;
  const longitude = origin?.longitude;

  const [records, setRecords] = useState<StoreRecord[]>([]);
  const [source, setSource] = useState<NearbyMartSource>('loading');

  useEffect(() => {
    if (latitude === undefined || longitude === undefined) {
      setRecords([]);
      setSource('no-fix');
      return;
    }
    let active = true;
    // Moving re-reads the tile; keep the rows already on screen so the rail does not blink.
    setSource((prev) => (prev === 'live' ? prev : 'loading'));
    gateway
      .getStoresNearby(
        { latitude, longitude },
        { app: 'MART', radiusKm: NEARBY_MART_RADIUS_KM, limit: NEARBY_MART_LIMIT },
      )
      .then((rows) => {
        if (!active) return;
        setRecords(rows);
        setSource(rows.length > 0 ? 'live' : 'empty');
      })
      .catch(() => {
        if (!active) return;
        setRecords([]);
        setSource('offline');
      });
    return () => {
      active = false;
    };
  }, [latitude, longitude]);

  return useMemo(() => {
    if (latitude === undefined || longitude === undefined) {
      return { stores: [], source: 'no-fix' as const };
    }
    const stores = nearbyMartRows(records, { latitude, longitude });
    return {
      stores,
      // The server answered with rows but none of them survived the live 25 km check.
      source: source === 'live' && stores.length === 0 ? ('empty' as const) : source,
    };
  }, [records, latitude, longitude, source]);
}
