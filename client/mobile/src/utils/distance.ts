/**
 * Distance helpers for live-location ordering. All math is device-local; the
 * origin coordinates are never logged or sent anywhere except as the two
 * `lat`/`lng` query params of a nearby read.
 */

export interface LatLng {
  latitude: number;
  longitude: number;
}

export interface MaybeGeo {
  latitude?: number;
  longitude?: number;
  distance?: string;
  distanceKm?: number;
}

const EARTH_RADIUS_KM = 6371.0088;
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in kilometres. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Beyond this radius a distance label stops meaning anything: a shop 600 km away is not "near you",
 * it is a coverage gap. We hide the label instead of printing a number nobody can act on (the value
 * is still kept for ordering, so genuinely nearer shops still sort first).
 */
export const MAX_DISPLAY_KM = 20;

/**
 * The straight-line service radius every vertical promises: a shop or item farther than this from
 * the shopper is outside the delivery area and never listed. Shared with the Mart nearby rail
 * (`NEARBY_MART_RADIUS_KM`), whose headline names the same number.
 */
export const SERVICE_RADIUS_KM = 25;

/**
 * True when a distance is known and inside the service radius. With a live fix, an unknown distance
 * (`undefined` / `NaN`) is outside: a shop with no coordinates, a store id the directory cannot
 * place, or a failed read is not "probably close enough" — the row is dropped. With no fix there is
 * no filter at all: the caller skips this predicate and shows the all-districts combined feed until
 * location access arrives.
 */
export function withinServiceRadius(
  km: number | undefined,
  radiusKm: number = SERVICE_RADIUS_KM,
): boolean {
  if (km === undefined || !Number.isFinite(km)) return false;
  return km <= radiusKm;
}

/**
 * Distance from a live origin to one store row. The device's own fix wins (the server's `distanceKm`
 * was measured from the fix that read was made with, so keeping it would freeze as the shopper
 * walks); the row's carried `distanceKm` is the fallback when either point is unknown. A `0,0`
 * coordinate is a missing projection, never a real shop.
 */
export function liveDistanceKm(
  store: { latitude?: number; longitude?: number; distanceKm?: number },
  origin: LatLng | null,
): number | undefined {
  const hasGeo =
    typeof store.latitude === 'number' &&
    typeof store.longitude === 'number' &&
    (store.latitude !== 0 || store.longitude !== 0);
  if (origin && hasGeo) {
    return haversineKm(origin, {
      latitude: store.latitude as number,
      longitude: store.longitude as number,
    });
  }
  if (typeof store.distanceKm === 'number' && Number.isFinite(store.distanceKm)) {
    return store.distanceKm;
  }
  return undefined;
}

/**
 * Short, human label: "450 m", "1.8 km". Unknown or beyond `maxKm` (defaults to
 * {@link MAX_DISPLAY_KM}) → empty string. A rail that promises a wider radius passes its own, so a
 * shop 22 km away still reads on a "25 km" list instead of losing its label.
 */
export function formatDistanceKm(km: number | undefined, maxKm: number = MAX_DISPLAY_KM): string {
  if (km === undefined || !Number.isFinite(km) || km < 0 || km > maxKm) return '';
  if (km < 1) return `${Math.max(10, Math.round((km * 1000) / 10) * 10)} m`;
  return `${km.toFixed(1)} km`;
}

/** Fill `distanceKm` / `distance` from a live origin, preserving server values. */
export function withLiveDistance<T extends MaybeGeo>(
  item: T,
  origin: LatLng | null,
): T & { distanceKm?: number; distance?: string } {
  if (
    item.distanceKm !== undefined ||
    !origin ||
    typeof item.latitude !== 'number' ||
    typeof item.longitude !== 'number'
  ) {
    return item;
  }
  const km = haversineKm(origin, {
    latitude: item.latitude,
    longitude: item.longitude,
  });
  return { ...item, distanceKm: km, distance: formatDistanceKm(km) };
}

/** Nearest-first; items without a distance keep their relative order at the end. */
export function sortByDistance<T extends MaybeGeo>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const da = a.distanceKm;
    const db = b.distanceKm;
    if (da === undefined && db === undefined) return 0;
    if (da === undefined) return 1;
    if (db === undefined) return -1;
    return da - db;
  });
}

/** True when the next fix moved far enough to justify a reverse geocode. */
export function movedEnough(
  previous: LatLng | null,
  next: LatLng,
  thresholdMeters = 50,
): boolean {
  if (!previous) return true;
  return haversineKm(previous, next) * 1000 >= thresholdMeters;
}
