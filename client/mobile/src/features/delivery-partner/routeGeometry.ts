/**
 * Geo helpers for the rider cockpit. The gateway ships the routing engine's road polyline as a
 * Google-encoded string (`Order.polyline`, encoded by `delivery.EncodePolyline`), so the app decodes
 * it instead of drawing a straight line between stop centres.
 */

export interface LatLng {
  latitude: number;
  longitude: number;
}

/**
 * Decodes a Google polyline (precision 5) into coordinates. Malformed input yields `[]` rather than
 * throwing: a bad polyline must never take the route screen down.
 */
export function decodePolyline(encoded: string | undefined | null): LatLng[] {
  if (!encoded) return [];
  const points: LatLng[] = [];
  let index = 0;
  let latitude = 0;
  let longitude = 0;
  const length = encoded.length;
  while (index < length) {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      if (index >= length) return points;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    latitude += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0;
    result = 0;
    do {
      if (index >= length) return points;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    longitude += result & 1 ? ~(result >> 1) : result >> 1;
    points.push({ latitude: latitude / 1e5, longitude: longitude / 1e5 });
  }
  return points;
}

/** Decodes every job's polyline into one drawable set, skipping empty payloads. */
export function decodeRoutes(polylines: (string | undefined)[]): LatLng[][] {
  return polylines
    .map((encoded) => decodePolyline(encoded))
    .filter((points) => points.length > 1);
}

/** "450 m" under 1 km, "2.4 km" at/above 1 km — decimal distance, never rounded whole km. */
export function formatKm(meters: number | undefined | null): string {
  const value = typeof meters === 'number' && Number.isFinite(meters) && meters > 0 ? meters : 0;
  if (value > 0 && value < 1000) return `${Math.round(value)} m`;
  return `${(value / 1000).toFixed(1)} km`;
}

/** "18 min" — rounded up, so 0 s never reads as "0 min" for a live trip. */
export function formatEta(seconds: number | undefined | null): string {
  const value = typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  return `${Math.max(1, Math.round(value / 60))} min`;
}

/** One offer's leg split, shared by the push offer sheet and the dedicated offer screen. */
export interface OfferLegSplit {
  /** True when >2 stops (multi-order) or coordinates are missing: show only the trip total. */
  totalOnly: boolean;
  toShopMeters: number;
  toShopSeconds: number;
  toCustomerMeters: number;
  toCustomerSeconds: number;
}

/**
 * Splits a single-order offer into "To shop" (rider pickup approach) and "To customer" legs using
 * the server's authoritative total: the drop leg is the straight-line store→door distance × 1.3
 * urban road factor and the shop leg is the remainder, so the two legs always sum to the total.
 * A multi-stop route (>2 stops) or missing coordinates falls back to the total only — the card
 * never invents a leg for another rider's carried orders.
 */
export function offerLegSplit(
  stops: { stopType?: string; latitude?: number; longitude?: number }[] | undefined,
  totalMeters: number,
  totalSeconds: number,
): OfferLegSplit {
  const meters = Number.isFinite(totalMeters) && totalMeters > 0 ? totalMeters : 0;
  const seconds = Number.isFinite(totalSeconds) && totalSeconds > 0 ? totalSeconds : 0;
  const list = stops ?? [];
  const pickup = list.find((s) => s.stopType === 'PICKUP');
  const drop = list.find((s) => s.stopType === 'DROP');
  const hasCoords =
    typeof pickup?.latitude === 'number' &&
    typeof pickup?.longitude === 'number' &&
    typeof drop?.latitude === 'number' &&
    typeof drop?.longitude === 'number';
  if (list.length > 2 || !hasCoords || meters <= 0) {
    return {
      totalOnly: true,
      toShopMeters: meters,
      toShopSeconds: seconds,
      toCustomerMeters: 0,
      toCustomerSeconds: 0,
    };
  }
  const pLat = pickup!.latitude as number;
  const pLng = pickup!.longitude as number;
  const dLat = drop!.latitude as number;
  const dLng = drop!.longitude as number;
  const rad = Math.PI / 180;
  const dLatR = (dLat - pLat) * rad;
  const dLngR = (dLng - pLng) * rad;
  const a =
    Math.sin(dLatR / 2) * Math.sin(dLatR / 2) +
    Math.cos(pLat * rad) * Math.cos(dLat * rad) * Math.sin(dLngR / 2) * Math.sin(dLngR / 2);
  const straight = 2 * 6371000 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const toCustomerMeters = Math.min(meters, Math.round(straight * 1.3));
  const toShopMeters = Math.max(0, meters - toCustomerMeters);
  const toCustomerSeconds = meters > 0 ? Math.round((seconds * toCustomerMeters) / meters) : 0;
  const toShopSeconds = Math.max(0, seconds - toCustomerSeconds);
  return { totalOnly: false, toShopMeters, toShopSeconds, toCustomerMeters, toCustomerSeconds };
}