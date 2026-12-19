// Shared geometry, palette and label helpers for the Super Admin zones map. Both renderers use
// them: the primary MapLibre GL + R2 PMTiles map (ZoneBaseMap) and the Leaflet 2D fallback used
// when the browser has no WebGL2 (ZoneLeafletFallback). Keeping one copy means a zone gets the
// same colour, polygon and label band in both maps.
import type { AdminZone, UnservedHotspot } from "@/lib/api/zones";

export const MAP_BG = "#080d1a";
export const LAND_FILL = "#111a2e";
export const WATER_FILL = "#0b2239";
export const BOUNDARY_LINE = "#475569";
export const ROAD_LINE = "#1e293b";
export const PLACE_DOT = "#94a3b8";
export const ZONE_DRAFT = "#94a3b8";
export const ZONE_SOFT_LAUNCH = "#f59e0b";
export const ZONE_LIVE = "#34d399";
export const ZONE_PAUSED = "#38bdf8";
export const ZONE_ARCHIVED = "#f87171";
export const SELECTED_LINE = "#22d3ee";
export const HOTSPOT_FILL = "#f59e0b";
export const HEX_DRAFT = "#10b981";
export const HEX_HOVER = "#64748b";

/** Paint hexes only make sense once a resolution-7 cell is smaller than the viewport. */
export const PAINT_MIN_ZOOM = 10;
/** Individual H3 hexagons are drawn once the map shows zone polygons (z9+). */
export const HEX_MIN_ZOOM = 9;
/** Zoom bands for the progressive labels: State below, District between, Zone above. */
export const STATE_LABEL_MAX_ZOOM = 6.3;
export const DISTRICT_LABEL_MAX_ZOOM = 9.3;

/** Basemap chooser: the navy vector style, a light street variant, or Esri satellite tiles. */
export type BasemapMode = "dark" | "street" | "satellite";

/** Esri World Imagery raster tiles (public, no key): the Satellite basemap's tile source. */
export const SATELLITE_TILE_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";

/**
 * Per-basemap colours for the vector base layers. Dark is the console's original navy; Street
 * is a light palette over the same R2 PMTiles layers; Satellite hides the vector base layers
 * under the Esri raster (the zone overlays stay on top of it).
 */
export const BASEMAP_PALETTE: Record<
  "dark" | "street",
  { bg: string; land: string; water: string; road: string; boundary: string; place: string }
> = {
  dark: {
    bg: MAP_BG,
    land: LAND_FILL,
    water: WATER_FILL,
    road: ROAD_LINE,
    boundary: BOUNDARY_LINE,
    place: PLACE_DOT,
  },
  street: {
    bg: "#f1f5f9",
    land: "#f8fafc",
    water: "#bae6fd",
    road: "#cbd5e1",
    boundary: "#64748b",
    place: "#334155",
  },
};

/**
 * One colour per zone, so adjacent zones never share a border colour and every outline reads as
 * its own boundary at a glance. Hashed (never assigned by status) so a zone keeps its colour as
 * it moves between DRAFT / LIVE / PAUSED, and the legend + inspector still carry the status.
 */
export const ZONE_PALETTE = [
  "#10b981",
  "#f59e0b",
  "#06b6d4",
  "#8b5cf6",
  "#f43f5e",
  "#84cc16",
  "#38bdf8",
  "#fb923c",
] as const;

/** The deterministic palette colour for one zone, hashed by its id then its code. */
export function zoneColor(zoneId: string, zoneCode = ""): string {
  const seed = `${zoneId}|${zoneCode}`;
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) % 100_000;
  }
  return ZONE_PALETTE[Math.abs(hash) % ZONE_PALETTE.length]!;
}

/** Status colour per lifecycle state: the legend and the Status overlay both read this table. */
export function statusColor(status: string): string {
  switch (status) {
    case "LIVE":
      return ZONE_LIVE;
    case "SOFT_LAUNCH":
      return ZONE_SOFT_LAUNCH;
    case "PAUSED":
      return ZONE_PAUSED;
    case "ARCHIVED":
      return ZONE_ARCHIVED;
    default:
      return ZONE_DRAFT;
  }
}

export type ZoneOverlay = "colors" | "status" | "demand" | "cash";

/**
 * Fill colour of one zone for the current overlay: the same rule as the MapLibre paint
 * expressions (selected zone lifts to the selected line colour, "demand" highlights live orders,
 * the remaining modes colour by lifecycle status).
 */
export function zoneFillColorFor(
  zone: AdminZone,
  selectedZoneId: string | null,
  overlay: ZoneOverlay,
): string {
  if (zone.zoneId === selectedZoneId) return SELECTED_LINE;
  if (overlay === "colors") return zoneColor(zone.zoneId, zone.zoneCode);
  if (overlay === "demand") return zone.liveOrders > 0 ? ZONE_LIVE : "#64748b";
  return statusColor(zone.status);
}

/** Boundary stroke colour of one zone for the current overlay. */
export function zoneLineColorFor(
  zone: AdminZone,
  selectedZoneId: string | null,
  overlay: ZoneOverlay,
): string {
  if (zone.zoneId === selectedZoneId) return SELECTED_LINE;
  if (overlay === "colors") return zoneColor(zone.zoneId, zone.zoneCode);
  return statusColor(zone.status);
}

/** Only the hex geometry of h3-js is used here, so a load failure still leaves a readable map. */
export type H3Module = typeof import("h3-js");

/** A stored zone ring is [lat, lng]; MapLibre wants [lng, lat], closed. */
export function toMapRing(loop: [number, number][]): [number, number][] {
  const ring = loop.map(([lat, lng]) => [lng, lat] as [number, number]);
  if (ring.length > 0) ring.push(ring[0]!);
  return ring;
}

/** One H3 cell as a closed MapLibre ring, or [] when h3-js is unavailable or rejects the cell. */
export function cellRing(h3: H3Module | null, cell: string): [number, number][] {
  if (!h3) return [];
  try {
    // cellToBoundary is [lat, lng]; MapLibre wants [lng, lat] in a closed ring.
    const ring = h3.cellToBoundary(cell).map(([lat, lng]) => [lng, lat] as [number, number]);
    if (ring.length > 0) ring.push(ring[0]!);
    return ring;
  } catch {
    return [];
  }
}

/**
 * One zone's polygons in [polygon][loop][latitude, longitude]: the full multipolygon (holes and
 * disjoint islands) when the row carries it, else the single outer ring older payloads carry.
 */
export function zoneLatLngPolygons(zone: AdminZone): [number, number][][][] {
  const closedLatLng = (loop: [number, number][]): [number, number][] => {
    const ring = loop.map(([lat, lng]) => [lat, lng] as [number, number]);
    if (ring.length > 0) ring.push(ring[0]!);
    return ring;
  };
  if (zone.multiPolygon?.length) {
    return zone.multiPolygon
      .map((loops) => loops.map(closedLatLng).filter((ring) => ring.length >= 4))
      .filter((loops) => loops.length > 0);
  }
  if (zone.polygon && zone.polygon.length >= 3) {
    return [[closedLatLng(zone.polygon)]];
  }
  return [];
}

export function zoneFeatureCollection(zones: AdminZone[]) {
  return {
    type: "FeatureCollection" as const,
    features: zones.flatMap((z) => {
      // Prefer the full multipolygon (holes + disjoint islands); fall back to the single outer
      // ring older payloads carry.
      const polygons: [number, number][][][] = z.multiPolygon?.length
        ? z.multiPolygon
            .map((loops) => loops.map(toMapRing).filter((ring) => ring.length >= 4))
            .filter((loops) => loops.length > 0)
        : z.polygon && z.polygon.length >= 3
          ? [[toMapRing(z.polygon)]]
          : [];
      if (polygons.length === 0) return [];
      const geometry =
        polygons.length === 1
          ? { type: "Polygon" as const, coordinates: polygons[0]! }
          : { type: "MultiPolygon" as const, coordinates: polygons };
      return [
        {
          type: "Feature" as const,
          properties: {
            zoneId: z.zoneId,
            zoneCode: z.zoneCode,
            zoneName: z.zoneName,
            districtCode: z.districtCode,
            districtName: z.districtName,
            stateCode: z.stateCode,
            status: z.status,
            liveOrders: z.liveOrders,
            freeRiders: z.freeRiders,
            h3CellCount: z.h3CellCount,
            // The zone's own boundary colour: hashed once here so every paint expression and the
            // legend read the same value without recomputing it per frame.
            zoneColor: zoneColor(z.zoneId, z.zoneCode),
          },
          geometry,
        },
      ];
    }),
  };
}

/**
 * One feature per H3 cell, per zone, so the map draws the real hexagon partition instead of
 * only the merged outer ring. A zone with no stored cells contributes nothing.
 */
export function zoneHexFeatureCollection(zones: AdminZone[], h3: H3Module | null) {
  if (!h3) return EMPTY_FC;
  return {
    type: "FeatureCollection" as const,
    features: zones.flatMap((z) => {
      if (!z.h3Cells || z.h3Cells.length === 0) return [];
      const color = zoneColor(z.zoneId, z.zoneCode);
      return z.h3Cells.flatMap((cell) => {
        const ring = cellRing(h3, cell);
        if (ring.length < 4) return [];
        return [
          {
            type: "Feature" as const,
            properties: {
              zoneId: z.zoneId,
              zoneCode: z.zoneCode,
              zoneName: z.zoneName,
              districtCode: z.districtCode,
              districtName: z.districtName,
              stateCode: z.stateCode,
              status: z.status,
              liveOrders: z.liveOrders,
              freeRiders: z.freeRiders,
              h3CellCount: z.h3CellCount,
              h3Cell: cell,
              zoneColor: color,
            },
            geometry: { type: "Polygon" as const, coordinates: [ring] },
          },
        ];
      });
    }),
  };
}

export function hotspotFeatureCollection(hotspots: UnservedHotspot[]) {
  return {
    type: "FeatureCollection" as const,
    features: hotspots.map((h) => ({
      type: "Feature" as const,
      properties: { h3Cell: h.h3Cell, hitCount: h.hitCount },
      geometry: { type: "Point" as const, coordinates: [h.longitude, h.latitude] },
    })),
  };
}

export const EMPTY_FC = { type: "FeatureCollection" as const, features: [] };

// A painted hex: `state` is "draft" (added, emerald outline) or "hover" (neighbour preview,
// dim grey) — the paint expression colours both from that property.
export function hexFeature(cell: string, ring: [number, number][], state: "draft" | "hover") {
  if (ring.length < 4) return [];
  return [
    {
      type: "Feature" as const,
      properties: { h3Cell: cell, state },
      geometry: { type: "Polygon" as const, coordinates: [ring] },
    },
  ];
}

export interface HoverInfo {
  x: number;
  y: number;
  zoneId: string;
  zoneName: string;
  zoneCode: string;
  districtName: string;
  status: string;
  h3CellCount: number;
  freeRiders: number;
  liveOrders: number;
  color: string;
}

export interface MapLabel {
  kind: "state" | "district" | "zone";
  el: HTMLElement;
  marker: { remove: () => void };
}

/** Centroid of a closed [lat, lng] ring; falls back to its vertex average when degenerate. */
export function ringCentroid(ring: [number, number][]): [number, number] | null {
  if (ring.length === 0) return null;
  let cross = 0;
  let cx = 0;
  let cy = 0;
  let sumLat = 0;
  let sumLng = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [lat1, lng1] = ring[j]!;
    const [lat2, lng2] = ring[i]!;
    sumLat += lat2;
    sumLng += lng2;
    const f = lng1 * lat2 - lng2 * lat1;
    cross += f;
    cx += (lng1 + lng2) * f;
    cy += (lat1 + lat2) * f;
  }
  if (Math.abs(cross) < 1e-12) {
    return [sumLat / ring.length, sumLng / ring.length];
  }
  return [cy / (3 * cross), cx / (3 * cross)];
}

/**
 * Where a zone's label sits: its stored centroid, or the centroid of its largest polygon's
 * outer ring when the row carries no centroid. A zone with neither gets no label.
 */
export function zoneLabelPoint(zone: AdminZone): [number, number] | null {
  const lat = zone.centroidLat;
  const lng = zone.centroidLng;
  if (typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng)) {
    return [lat, lng];
  }
  const outer = zone.multiPolygon?.[0]?.[0] ?? zone.polygon;
  return outer ? ringCentroid(outer) : null;
}

export type LabelGroup = { text: string; lat: number; lng: number; count: number };

/**
 * State, district and zone label groups, each averaged on the centroids of its zones. A zone
 * without any centroid contributes nothing (never a guessed position).
 */
export function collectLabelGroups(zones: AdminZone[]): {
  states: Map<string, LabelGroup>;
  districts: Map<string, LabelGroup>;
  zoneLabels: Map<string, LabelGroup>;
} {
  const states = new Map<string, LabelGroup>();
  const districts = new Map<string, LabelGroup>();
  const zoneLabels = new Map<string, LabelGroup>();
  const add = (groups: Map<string, LabelGroup>, key: string, text: string, lat: number, lng: number) => {
    if (!key || !text) return;
    const current = groups.get(key);
    if (current) {
      current.lat += lat;
      current.lng += lng;
      current.count += 1;
    } else {
      groups.set(key, { text, lat, lng, count: 1 });
    }
  };
  for (const zone of zones) {
    const point = zoneLabelPoint(zone);
    if (!point) continue;
    const [lat, lng] = point;
    add(states, zone.stateCode || zone.stateName, zone.stateName || zone.stateCode, lat, lng);
    add(
      districts,
      `${zone.stateCode}|${zone.districtCode}`,
      zone.districtName || zone.districtCode,
      lat,
      lng,
    );
    add(zoneLabels, zone.zoneId, zone.zoneName || zone.zoneCode, lat, lng);
  }
  return { states, districts, zoneLabels };
}

/** Progressive label bands: State below 6.3, District 6.3–9.3, Zone at 9.3+. */
export function labelVisible(kind: "state" | "district" | "zone", zoom: number, painting: boolean): boolean {
  if (painting) return false;
  if (kind === "state") return zoom < STATE_LABEL_MAX_ZOOM;
  if (kind === "district") return zoom >= STATE_LABEL_MAX_ZOOM && zoom < DISTRICT_LABEL_MAX_ZOOM;
  return zoom >= DISTRICT_LABEL_MAX_ZOOM;
}

/** One state / district / zone name label element (styling only; the map places it). */
export function makeLabelElement(kind: "state" | "district" | "zone", text: string): HTMLDivElement {
  const el = document.createElement("div");
  el.textContent = text;
  el.style.pointerEvents = "none";
  el.style.userSelect = "none";
  el.style.whiteSpace = "nowrap";
  el.style.fontFamily = "inherit";
  el.style.zIndex = kind === "state" ? "1" : kind === "district" ? "2" : "3";
  if (kind === "state") {
    el.style.fontSize = "11px";
    el.style.fontWeight = "700";
    el.style.letterSpacing = "0.14em";
    el.style.textTransform = "uppercase";
  } else if (kind === "district") {
    el.style.fontSize = "10px";
    el.style.fontWeight = "600";
    el.style.letterSpacing = "0.02em";
  } else {
    el.style.fontSize = "10px";
    el.style.fontWeight = "600";
    el.style.letterSpacing = "0.01em";
  }
  return el;
}

/** Label contrast per basemap: light text on dark/satellite, dark text on the street map. */
export function styleLabelElement(el: HTMLElement, dark: boolean): void {
  el.style.color = dark ? "#e2e8f0" : "#0f172a";
  el.style.textShadow = dark
    ? "0 1px 3px rgba(2, 6, 23, 0.95), 0 0 1px rgba(2, 6, 23, 0.95)"
    : "0 1px 2px rgba(255, 255, 255, 0.95), 0 0 1px rgba(255, 255, 255, 0.95)";
}

export interface ZoneBaseMapProps {
  pmtilesUrl: string;
  boundaryGeojsonUrl?: string;
  zones: AdminZone[];
  hotspots: UnservedHotspot[];
  selectedZoneId: string | null;
  /**
   * What the zone paint means: "colors" (default) is the per-zone boundary colour, "status" the
   * lifecycle state, "demand" the live-order heat. The legend and the inspector always carry the
   * status, so switching the paint never hides it.
   */
  overlay: "colors" | "status" | "demand" | "cash";
  onSelect: (zoneId: string) => void;
  /** The live map zoom level, so the console header describes what is actually drawn. */
  onZoomChange?: (zoom: number) => void;
  /**
   * Draw each zone's individual H3 hexagon partition (default on). Off leaves only the merged
   * outer zone borders.
   */
  hexGrid?: boolean;
  /**
   * Paint mode: the draft hex layer is visible and a pointer press (then hold + drag) adds or
   * removes the H3 cell under the cursor from the draft boundary. The console turns it on for the
   * Map Area tab at z10+ or when the operator flips the "Paint on map" toggle.
   */
  paintMode?: boolean;
  /** Erase mode: a press removes the hovered cell instead of adding it. */
  paintErase?: boolean;
  /** H3 resolution painted (the selected zone's resolution, 7 or 8). */
  paintResolution?: number;
  /** The draft H3 cells added so far — emerald outline; the hovered neighbour is grey. */
  draftCells?: string[];
  /** One press (or one dragged-over cell): `add` true adds it to the draft, false removes it. */
  onPaintCell?: (cell: string, add: boolean) => void;
  /**
   * Basemap chosen by the console: "dark" (default navy vector), "street" (light vector) or
   * "satellite" (Esri World Imagery raster). Swapped in place — the map style is never rebuilt.
   */
  basemap?: BasemapMode;
}
