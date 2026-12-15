import type { StoreRecord } from '@data/directory/stores';
import { formatDistanceKm } from '@/utils/distance';
import { NEARBY_MART_RADIUS_KM, nearbyMartRows } from '../nearbyMart';

const HERE = { latitude: 17.44, longitude: 78.38 };

/** A Mart directory row at `latitude` (one degree of latitude ≈ 111.2 km from HERE). */
function shop(
  id: string,
  latitude?: number,
  longitude?: number,
  extra: Partial<StoreRecord> = {},
): StoreRecord {
  return {
    id,
    app: 'MART',
    name: id,
    categories: ['Groceries'],
    rating: 4.2,
    deliveryTime: '25 min',
    distance: '',
    coverImage: '',
    emoji: '',
    desc: '',
    ...(latitude !== undefined ? { latitude } : {}),
    ...(longitude !== undefined ? { longitude } : {}),
    ...extra,
  };
}

describe('nearbyMartRows', () => {
  it('keeps only shops inside the 25 km radius, nearest first', () => {
    const rows = nearbyMartRows(
      [shop('far', 17.69, 78.38), shop('mid', 17.64, 78.38), shop('near', 17.46, 78.38)],
      HERE,
    );
    expect(NEARBY_MART_RADIUS_KM).toBe(25);
    expect(rows.map((r) => r.id)).toEqual(['near', 'mid']);
  });

  it('labels distance from the live fix and keeps 20–25 km shops readable', () => {
    const [mid] = nearbyMartRows([shop('mid', 17.64, 78.38)], HERE);
    expect(mid.distance).toBe('22.2 km');
    expect(mid.distanceKm).toBeCloseTo(22.24, 1);
    // The shared helper's default 20 km cap is untouched for every other surface.
    expect(formatDistanceKm(22.24)).toBe('');
  });

  it('replaces a stale server distance with the device-side one', () => {
    const [row] = nearbyMartRows(
      [shop('mid', 17.64, 78.38, { distanceKm: 1, distance: '1.0 km' })],
      HERE,
    );
    expect(row.distance).toBe('22.2 km');
    expect(row.distanceKm).toBeCloseTo(22.24, 1);
  });

  it('drops a shop once the shopper walks outside its radius', () => {
    const records = [shop('mid', 17.64, 78.38)];
    expect(nearbyMartRows(records, HERE)).toHaveLength(1);
    // 0.24° south of the shop (~26.7 km away): no longer nearby.
    expect(nearbyMartRows(records, { latitude: 17.4, longitude: 78.38 })).toHaveLength(0);
  });

  it('has no rows without a location fix', () => {
    expect(nearbyMartRows([shop('mid', 17.64, 78.38)], null)).toEqual([]);
  });

  it('falls back to the server distance only for a shop without coordinates', () => {
    const rows = nearbyMartRows(
      [
        shop('located', 17.46, 78.38, { distanceKm: 0.1 }),
        shop('no-coords', undefined, undefined, { distanceKm: 4 }),
        shop('too-far', undefined, undefined, { distanceKm: 30 }),
      ],
      HERE,
    );
    expect(rows.map((r) => r.id)).toEqual(['located', 'no-coords']);
    expect(rows[1].distance).toBe('4.0 km');
  });
});
