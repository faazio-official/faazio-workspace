import { useEffect, useRef, useState } from 'react';
import type { LatLng } from '@/features/delivery-partner/routeGeometry';

/**
 * Marker interpolation for a moving bike.
 *
 * The rider app pings its position every ~7 s while an order is active (0258), so a map that simply
 * re-renders the latest fix makes the marker jump from one point to the next. This eases the drawn
 * coordinate from wherever the marker is now to the new fix across the ping window, so the bike glides
 * instead of snapping. A missing, non-finite or `(0, 0)` fix is ignored: the marker stays where it is
 * rather than flying to the Gulf of Guinea.
 */
export const MARKER_EASE_MS = 7_000;
const STEP_MS = 200;

/** A usable fix: two finite numbers, and never the empty `(0, 0)` placeholder. */
function usable(p: LatLng | null | undefined): p is LatLng {
  return (
    !!p &&
    typeof p.latitude === 'number' &&
    typeof p.longitude === 'number' &&
    Number.isFinite(p.latitude) &&
    Number.isFinite(p.longitude) &&
    !(p.latitude === 0 && p.longitude === 0)
  );
}

/** Ease-out cubic: it leaves immediately and settles gently, so the marker never snaps at the end. */
function easeOut(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/** The coordinate to draw for the latest fix, eased across `durationMs` (the ping window). */
export function useSmoothedCoordinate(
  target: LatLng | null | undefined,
  durationMs: number = MARKER_EASE_MS,
): LatLng | null {
  const lat = usable(target) ? target.latitude : null;
  const lng = usable(target) ? target.longitude : null;
  const initial = usable(target)
    ? { latitude: target.latitude, longitude: target.longitude }
    : null;
  const [current, setCurrent] = useState<LatLng | null>(initial);
  const from = useRef<LatLng | null>(initial);

  useEffect(() => {
    if (lat === null || lng === null) return undefined;
    const goal: LatLng = { latitude: lat, longitude: lng };
    const start = from.current ?? goal;
    if (start.latitude === goal.latitude && start.longitude === goal.longitude) {
      from.current = goal;
      setCurrent(goal);
      return undefined;
    }
    if (durationMs <= 0) {
      from.current = goal;
      setCurrent(goal);
      return undefined;
    }
    const beganAt = Date.now();
    const timer = setInterval(() => {
      const t = Math.min(1, (Date.now() - beganAt) / durationMs);
      const k = easeOut(t);
      const next: LatLng = {
        latitude: start.latitude + (goal.latitude - start.latitude) * k,
        longitude: start.longitude + (goal.longitude - start.longitude) * k,
      };
      from.current = next;
      setCurrent(next);
      if (t >= 1) clearInterval(timer);
    }, STEP_MS);
    return () => clearInterval(timer);
  }, [durationMs, lat, lng]);

  return current;
}

/** Great-circle heading from `from` to `to`, or null when the bike moved less than 3 m. */
function headingDegrees(from: LatLng, to: LatLng): number | null {
  const rad = Math.PI / 180;
  const dLat = (to.latitude - from.latitude) * rad;
  const dLng = (to.longitude - from.longitude) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(from.latitude * rad) * Math.cos(to.latitude * rad) * Math.sin(dLng / 2) ** 2;
  const meters = 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(a)));
  if (meters < 3) return null;
  const y = Math.sin(dLng) * Math.cos(to.latitude * rad);
  const x =
    Math.cos(from.latitude * rad) * Math.sin(to.latitude * rad) -
    Math.sin(from.latitude * rad) * Math.cos(to.latitude * rad) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/**
 * Heading of the bike marker, derived from movement between accepted fixes (0 = north). The last
 * fix that carried real movement is kept as the origin, so a stationary ping does not reset it.
 */
export function useRiderBearing(target: LatLng | null | undefined): number | null {
  const lat = usable(target) ? target.latitude : null;
  const lng = usable(target) ? target.longitude : null;
  const [bearing, setBearing] = useState<number | null>(null);
  const last = useRef<LatLng | null>(usable(target) ? target : null);

  useEffect(() => {
    if (lat === null || lng === null) return;
    const goal: LatLng = { latitude: lat, longitude: lng };
    const prev = last.current;
    last.current = goal;
    if (!prev) return;
    const next = headingDegrees(prev, goal);
    if (next !== null) setBearing(next);
  }, [lat, lng]);

  return bearing;
}
