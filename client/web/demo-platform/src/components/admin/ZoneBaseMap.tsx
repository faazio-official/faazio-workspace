"use client";
// The Super Admin zones console map: a plain Leaflet 2D map on keyless OpenStreetMap raster
// tiles. No WebGL anywhere — it used to be a MapLibre GL vector map with the Leaflet map as a
// fallback for browsers without WebGL2; the Leaflet map is now the only renderer, so the
// console behaves the same everywhere, including Edit Area hex painting.
import { ZoneLeafletFallback } from "./ZoneLeafletFallback";
import {
  HEX_MIN_ZOOM,
  PAINT_MIN_ZOOM,
  ZONE_PALETTE,
  zoneColor,
  type BasemapMode,
  type ZoneBaseMapProps,
} from "./zoneMapShared";

// Re-exported so every existing import from ZoneBaseMap keeps working after the shared split.
export { HEX_MIN_ZOOM, PAINT_MIN_ZOOM, ZONE_PALETTE, zoneColor };
export type { BasemapMode };

/**
 * The zones console map. The component name and its props are unchanged, so the console
 * (`app/admin/super/zones/page.client.tsx`) needs no edits.
 */
export function ZoneBaseMap(props: ZoneBaseMapProps) {
  return <ZoneLeafletFallback {...props} />;
}
