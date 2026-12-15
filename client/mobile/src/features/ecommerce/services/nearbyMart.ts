import type { StoreRecord } from '@data/directory/stores';
import type { StoreProfile } from '@data/types';
import {
  SERVICE_RADIUS_KM,
  formatDistanceKm,
  haversineKm,
  sortByDistance,
} from '@/utils/distance';

/** Straight-line radius the permanent Mart rail promises (its headline names it). */
export const NEARBY_MART_RADIUS_KM = SERVICE_RADIUS_KM;

export interface LatLngPair {
  latitude: number;
  longitude: number;
}

/**
 * Device-side half of the nearby Mart rail: recompute every shop's straight-line distance from the
 * shopper's current fix (the server's `distanceKm` was measured from the fix the read was made
 * with, so keeping it would freeze the label as they walk), drop anything outside `radiusKm`,
 * nearest-first.
 *
 * `LocalVendorCard` prints `store.distance`, so `formatDistanceKm` gets this rail's own radius: a
 * shop 22 km away is inside a 25 km list and must keep its label (the default 20 km cap would blank
 * it). No origin → no rows: a "within 25 km" claim needs a position to measure from.
 */
export function nearbyMartRows(
  records: StoreRecord[],
  origin: LatLngPair | null,
  radiusKm: number = NEARBY_MART_RADIUS_KM,
): StoreProfile[] {
  if (!origin) return [];
  const rows: StoreProfile[] = [];
  for (const record of records) {
    const km =
      typeof record.latitude === 'number' && typeof record.longitude === 'number'
        ? haversineKm(origin, { latitude: record.latitude, longitude: record.longitude })
        : record.distanceKm;
    if (km === undefined || !Number.isFinite(km) || km > radiusKm) continue;
    rows.push({ ...record, distanceKm: km, distance: formatDistanceKm(km, radiusKm) });
  }
  return sortByDistance(rows);
}
