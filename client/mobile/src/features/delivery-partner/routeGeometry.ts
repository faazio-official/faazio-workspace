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

/** "1.4 km" — decimal distance, never a rounded whole kilometre. */
export function formatKm(meters: number | undefined | null): string {
  const value = typeof meters === 'number' && Number.isFinite(meters) && meters > 0 ? meters : 0;
  return `${(value / 1000).toFixed(1)} km`;
}

/** "18 min" — rounded up, so 0 s never reads as "0 min" for a live trip. */
export function formatEta(seconds: number | undefined | null): string {
  const value = typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  return `${Math.max(1, Math.round(value / 60))} min`;
}