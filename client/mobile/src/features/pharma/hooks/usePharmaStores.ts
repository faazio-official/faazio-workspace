import { useEffect, useMemo, useState } from 'react';
import type { StoreProfile } from '@data/types';
import { sortByDistance, withLiveDistance } from '@/utils/distance';
import { useLiveOrigin } from '@/hooks/useLiveLocation';
import { useStoreDistanceMap } from '@/hooks/useStoreDistanceMap';
import { gateway, type ReadSource } from '@/services/api/GatewayClient';

/** The pharmacy outlets plus provenance so the rails can label a fixture/offline view. */
export interface PharmaStoresFeed {
  stores: StoreProfile[];
  source: ReadSource;
}

/**
 * The pharmacy outlets for the Pharma home rails and the vendor picker.
 *
 * Remote-first through the no-fallback `GatewayClient.fetchStores('PHARMA')` (`directory.stores`):
 *  - live rows       → `source: 'live'`
 *  - server `200 []` → `empty-authoritative` (honest empty; no fixture substitute)
 *  - fetch failure   → empty + `offline-fallback` (the screen renders its own offline state)
 */
export function usePharmaStores(): PharmaStoresFeed {
  const [feed, setFeed] = useState<PharmaStoresFeed>({ stores: [], source: 'offline-fallback' });
  const origin = useLiveOrigin();
  const storeDistances = useStoreDistanceMap('PHARMA');

  useEffect(() => {
    let active = true;
    gateway
      .fetchStores('PHARMA')
      .then((remote) => {
        if (!active) return;
        if (remote.length > 0) setFeed({ stores: remote, source: 'live' });
        else setFeed({ stores: [], source: 'empty-authoritative' });
      })
      .catch(() => {
        if (active) setFeed({ stores: [], source: 'offline-fallback' });
      });
    return () => {
      active = false;
    };
  }, []);

  // Nearest pharmacy first, recomputed as the live fix moves (no re-fetch). With a live fix only
  // pharmacies inside the 25 km service radius list (an unknown distance is outside); with no fix
  // every district combined is shown.
  return useMemo(
    () => ({
      ...feed,
      stores: sortByDistance(
        feed.stores
          .map((store) => withLiveDistance(store, origin))
          .filter((store) => storeDistances.isWithinRadius(store.id)),
      ),
    }),
    [feed, origin, storeDistances],
  );
}
