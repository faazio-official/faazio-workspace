// Shared geometry, palette and label helpers for the Super Admin zones map. ZoneBaseMap renders
// them through the Leaflet 2D map (ZoneLeafletFallback), so a zone keeps one colour, polygon and
// label band in every view.
import polylabel from "polylabel";
import type { AdminZone, UnservedHotspot } from "@/lib/api/zones";

export const MAP_BG = "#080d1a";
export const LAND_FILL = "#111a2e";
export const WATER_FILL = "#0b2239";
export const BOUNDARY_LINE = "#475569";
export const ROAD_LINE = "#1e293b";
export const PLACE_DOT = "#94a3b8";
// Lifecycle palette in plain English: Open is green, Testing amber, Paused grey, Not Ready a
// dim slate and Archived a muted red. The Status overlay, the legend and the tooltip share it.
export const ZONE_DRAFT = "#64748b";
export const ZONE_SOFT_LAUNCH = "#f59e0b";
export const ZONE_LIVE = "#10b981";
export const ZONE_PAUSED = "#94a3b8";
export const ZONE_ARCHIVED = "#f87171";
export const SELECTED_LINE = "#22d3ee";
// Zone borders mode: one quiet outline colour for every zone, never a loud rainbow fill.
export const ZONE_BORDER_LINE = "#94a3b8";
// Subtle district dots shown at the far-out zoom band (no zone polygons there).
export const DISTRICT_DOT = "#94a3b8";
export const HOTSPOT_FILL = "#f59e0b";
export const HEX_DRAFT = "#10b981";
export const HEX_HOVER = "#64748b";

/** Paint hexes only make sense once a resolution-7 cell is smaller than the viewport. */
export const PAINT_MIN_ZOOM = 10;
/** Individual H3 hexagons are drawn once the map shows zone polygons (z9+). */
export const HEX_MIN_ZOOM = 9;
/** Zone polygons start at z7: below that the map shows states and active-district dots. */
export const ZONE_MIN_ZOOM = 7;
/**
 * Zoom bands for the progressive labels: States at z4–6, Districts with their live counts at
 * z7–9, and the human zone name inside each zone from z10.
 */
export const STATE_LABEL_MAX_ZOOM = 7;
export const DISTRICT_LABEL_MAX_ZOOM = 10;

/** Approximate area of one H3 cell: Res 8 ≈ 0.74 km², Res 7 ≈ 5.16 km². */
export const CELL_AREA_KM2: Record<number, number> = { 7: 5.16, 8: 0.74 };

/** Precision (degrees) for the pole-of-inaccessibility label anchor — about 11 m. */
const POLE_PRECISION = 0.0001;

/** Basemap chooser: the navy Dark tiles, a light Street variant, or Esri satellite tiles. */
export type BasemapMode = "dark" | "street" | "satellite";

/** Esri World Imagery raster tiles (public, no key): the Satellite basemap's tile source. */
export const SATELLITE_TILE_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";

/**
 * Per-basemap colours kept for the console palette. Dark is the console's original navy and
 * Street is its light variant; on the Leaflet map both are OpenStreetMap raster tiles, Dark
 * through a filter on the tile pane (the zone overlays keep their own true colours), and
 * Satellite is the Esri raster with the zone overlays on top of it.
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

/**
 * Plain-English lifecycle label: LIVE is Open, DRAFT is Not Ready. The raw database value
 * stays in the API and in tooltips; the map, the legend and the inspector speak this one.
 */
export function zoneStatusLabel(status: string): string {
  switch (status) {
    case "LIVE":
      return "Open";
    case "SOFT_LAUNCH":
      return "Testing";
    case "PAUSED":
      return "Paused";
    case "ARCHIVED":
      return "Archived";
    default:
      return "Not Ready";
  }
}

/** Approximate zone area: hex count times the per-cell area for the zone's resolution. */
export function zoneAreaSqKm(zone: Pick<AdminZone, "h3CellCount" | "resolution">): number {
  const perCell = CELL_AREA_KM2[zone.resolution] ?? CELL_AREA_KM2[8] ?? 0.74;
  return zone.h3CellCount * perCell;
}

/**
 * The three map modes: Status is the default (Open green, Testing amber, Paused grey, Not
 * Ready dim slate), Demand heat highlights zones carrying live orders, and Zone borders draws
 * quiet muted outlines with no fills.
 */
export type ZoneOverlay = "status" | "demand" | "borders";

/**
 * Fill colour of one zone for the current overlay: the selected zone lifts to the selected
 * line colour, "borders" leaves the fill empty, "demand" highlights live orders, and the
 * default "status" mode colours by lifecycle state.
 */
export function zoneFillColorFor(
  zone: AdminZone,
  selectedZoneId: string | null,
  overlay: ZoneOverlay,
): string {
  if (zone.zoneId === selectedZoneId) return SELECTED_LINE;
  if (overlay === "borders") return ZONE_BORDER_LINE;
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
  if (overlay === "borders") return ZONE_BORDER_LINE;
  return statusColor(zone.status);
}

/** Only the hex geometry of h3-js is used here, so a load failure still leaves a readable map. */
export type H3Module = typeof import("h3-js");

/** A stored zone ring is [lat, lng]; the GeoJSON ring helpers emit [lng, lat], closed. */
export function toMapRing(loop: [number, number][]): [number, number][] {
  const ring = loop.map(([lat, lng]) => [lng, lat] as [number, number]);
  if (ring.length > 0) ring.push(ring[0]!);
  return ring;
}

/** One H3 cell as a closed [lng, lat] ring, or [] when h3-js is unavailable or rejects it. */
export function cellRing(h3: H3Module | null, cell: string): [number, number][] {
  if (!h3) return [];
  try {
    // cellToBoundary is [lat, lng]; the ring helpers want [lng, lat] in a closed ring.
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
            resolution: z.resolution,
            areaSqKm: zoneAreaSqKm(z),
            ...(typeof z.ridersOnline === "number" ? { ridersOnline: z.ridersOnline } : {}),
            ...(typeof z.ordersPerHour === "number" ? { ordersPerHour: z.ordersPerHour } : {}),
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
 *
 * `resolution` re-cuts the partition for the edit view: a Res 8 zone shows Res 8 hex outlines
 * even when its stored cells are Res 7 (each Res 7 cell becomes its seven Res 8 children).
 */
export function zoneHexFeatureCollection(
  zones: AdminZone[],
  h3: H3Module | null,
  resolution?: number,
) {
  if (!h3) return EMPTY_FC;
  return {
    type: "FeatureCollection" as const,
    features: zones.flatMap((z) => {
      if (!z.h3Cells || z.h3Cells.length === 0) return [];
      const color = zoneColor(z.zoneId, z.zoneCode);
      const cells =
        resolution === undefined || resolution === z.resolution
          ? z.h3Cells
          : cellsAtResolution(h3, z.h3Cells, resolution);
      return cells.flatMap((cell) => {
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

/**
 * Re-cut a zone's stored cells to another resolution: coarser cells expand to their children
 * (Res 7 → seven Res 8 cells) and finer cells fold to their parent. Used by the Res 8 hex
 * outlines in Edit Area; a rejected cell is skipped rather than crashing the layer.
 */
export function cellsAtResolution(
  h3: H3Module,
  cells: string[],
  resolution: number,
): string[] {
  const out = new Set<string>();
  for (const cell of cells) {
    try {
      const current = h3.getResolution(cell);
      if (current < 0) continue;
      if (current === resolution) {
        out.add(cell);
      } else if (current > resolution) {
        out.add(h3.cellToParent(cell, resolution));
      } else {
        for (const child of h3.cellToChildren(cell, resolution)) out.add(child);
      }
    } catch {
      /* an invalid or unreadable cell is skipped */
    }
  }
  return Array.from(out);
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

/**
 * The 5-field hover tooltip: display name (plus the muted zone code), status pill,
 * orders/hr, free / online riders, and hex count with the approximate area in km².
 */
export interface HoverInfo {
  x: number;
  y: number;
  zoneId: string;
  zoneName: string;
  zoneCode: string;
  districtName: string;
  status: string;
  statusLabel: string;
  h3CellCount: number;
  areaSqKm: number;
  freeRiders: number;
  /** Total online riders when the API sends them; null until then. */
  ridersOnline: number | null;
  /** Rolling orders/hr when the API sends it; the live order count until then. */
  ordersPerHour: number;
  liveOrders: number;
  color: string;
}

export interface MapLabel {
  kind: "state" | "district" | "zone";
  el: HTMLElement;
  marker: {
    remove: () => void;
    getLatLng?: () => { lat: number; lng: number };
  };
  /** The label's text, used for duplicate-name culling on the live map. */
  text?: string;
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

/** Signed area of a closed [lat, lng] ring (shoelace), used to pick the largest polygon. */
function ringArea(ring: [number, number][]): number {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [lat1, lng1] = ring[j]!;
    const [lat2, lng2] = ring[i]!;
    area += lng1 * lat2 - lng2 * lat1;
  }
  return Math.abs(area) / 2;
}

/** The polygon with the biggest usable area (outer ring minus its holes), or null. */
function largestPolygon(polygons: [number, number][][][]): [number, number][][] | null {
  let best: [number, number][][] | null = null;
  let bestArea = -Infinity;
  for (const loops of polygons) {
    const outer = loops[0];
    if (!outer || outer.length < 4) continue;
    let area = ringArea(outer);
    for (const hole of loops.slice(1)) area -= ringArea(hole);
    if (area > bestArea) {
      bestArea = area;
      best = loops;
    }
  }
  return best;
}

/** One polylabel run per zone row object: the maps rebuild labels on every data change. */
const poleCache = new WeakMap<AdminZone, [number, number] | null>();

/**
 * Pole of inaccessibility of a zone polygon (the most distant internal point from the
 * outline), so curved and riverfront zones keep their label cleanly inside the shape. Falls
 * back to the stored centroid only when the zone has no drawable geometry.
 */
export function zonePolePoint(zone: AdminZone): [number, number] | null {
  if (poleCache.has(zone)) return poleCache.get(zone) ?? null;
  let result: [number, number] | null = null;
  const largest = largestPolygon(zoneLatLngPolygons(zone));
  if (largest) {
    try {
      const pole = polylabel(
        largest.map((ring) => ring.map(([lat, lng]) => [lat, lng] as [number, number])),
        POLE_PRECISION,
      );
      const [lat, lng] = pole;
      if (Number.isFinite(lat) && Number.isFinite(lng)) result = [lat, lng];
    } catch {
      /* the geometry was rejected by polylabel — read the stored centroid instead */
    }
  }
  if (!result) {
    const lat = zone.centroidLat;
    const lng = zone.centroidLng;
    if (
      typeof lat === "number" &&
      typeof lng === "number" &&
      Number.isFinite(lat) &&
      Number.isFinite(lng)
    ) {
      result = [lat, lng];
    }
  }
  poleCache.set(zone, result);
  return result;
}

/**
 * Where a zone's label sits: the pole of inaccessibility of its largest polygon, or its
 * stored centroid when the row carries no polygon. A zone with neither gets no label.
 */
export function zoneLabelPoint(zone: AdminZone): [number, number] | null {
  return zonePolePoint(zone);
}

export interface LabelGroup {
  text: string;
  lat: number;
  lng: number;
  count: number;
  /** Zones that are Open (LIVE) or Testing (SOFT_LAUNCH). */
  open: number;
  /** Zones that are Paused, Not Ready or Archived. */
  off: number;
}

/** One district with its averaged label point and its open / off zone counts. */
export interface DistrictPoint {
  districtCode: string;
  districtName: string;
  stateCode: string;
  lat: number;
  lng: number;
  open: number;
  off: number;
  zoneCount: number;
}

interface ZonePoint {
  zone: AdminZone;
  lat: number;
  lng: number;
  open: boolean;
}

/** One label point per zone that has geometry or a stored centroid; zones without are skipped. */
function zonePoints(zones: AdminZone[]): ZonePoint[] {
  const points: ZonePoint[] = [];
  for (const zone of zones) {
    const point = zonePolePoint(zone);
    if (!point) continue;
    points.push({
      zone,
      lat: point[0],
      lng: point[1],
      open: zone.status === "LIVE" || zone.status === "SOFT_LAUNCH",
    });
  }
  return points;
}

/**
 * State, district and zone label groups, each averaged on its zones' label points. A zone
 * without any label point contributes nothing (never a guessed position). District groups
 * carry the open / off zone counts the mid-zoom labels read.
 */
export function collectLabelGroups(zones: AdminZone[]): {
  states: Map<string, LabelGroup>;
  districts: Map<string, LabelGroup>;
  zoneLabels: Map<string, LabelGroup>;
} {
  const states = new Map<string, LabelGroup>();
  const districts = new Map<string, LabelGroup>();
  const zoneLabels = new Map<string, LabelGroup>();
  const add = (
    groups: Map<string, LabelGroup>,
    key: string,
    text: string,
    lat: number,
    lng: number,
    open: boolean,
  ) => {
    if (!key || !text) return;
    const current = groups.get(key);
    if (current) {
      current.lat += lat;
      current.lng += lng;
      current.count += 1;
      if (open) current.open += 1;
      else current.off += 1;
    } else {
      groups.set(key, {
        text,
        lat,
        lng,
        count: 1,
        open: open ? 1 : 0,
        off: open ? 0 : 1,
      });
    }
  };
  for (const { zone, lat, lng, open } of zonePoints(zones)) {
    add(states, zone.stateCode || zone.stateName, zone.stateName || zone.stateCode, lat, lng, open);
    add(
      districts,
      `${zone.stateCode}|${zone.districtCode}`,
      zone.districtName || zone.districtCode,
      lat,
      lng,
      open,
    );
    // The zone label is the human display name only — the zone code stays out of map labels.
    add(zoneLabels, zone.zoneId, (zone.zoneName ?? "").trim(), lat, lng, open);
  }
  return { states, districts, zoneLabels };
}

/** One averaged point per district with its open / off zone counts. */
export function districtPoints(zones: AdminZone[]): DistrictPoint[] {
  const byKey = new Map<
    string,
    DistrictPoint & { sumLat: number; sumLng: number; count: number }
  >();
  for (const { zone, lat, lng, open } of zonePoints(zones)) {
    const key = `${zone.stateCode}|${zone.districtCode}`;
    const current = byKey.get(key);
    if (current) {
      current.sumLat += lat;
      current.sumLng += lng;
      current.count += 1;
      current.zoneCount += 1;
      if (open) current.open += 1;
      else current.off += 1;
      continue;
    }
    byKey.set(key, {
      districtCode: zone.districtCode,
      districtName: zone.districtName || zone.districtCode,
      stateCode: zone.stateCode,
      lat: 0,
      lng: 0,
      open: open ? 1 : 0,
      off: open ? 0 : 1,
      zoneCount: 1,
      sumLat: lat,
      sumLng: lng,
      count: 1,
    });
  }
  return Array.from(byKey.values()).map((d) => ({
    districtCode: d.districtCode,
    districtName: d.districtName,
    stateCode: d.stateCode,
    lat: d.sumLat / d.count,
    lng: d.sumLng / d.count,
    open: d.open,
    off: d.off,
    zoneCount: d.zoneCount,
  }));
}

/** Subtle dots for districts that still have at least one open (LIVE / Testing) zone. */
export function activeDistrictDotFeatures(zones: AdminZone[]) {
  return {
    type: "FeatureCollection" as const,
    features: districtPoints(zones)
      .filter((d) => d.open > 0)
      .map((d) => ({
        type: "Feature" as const,
        properties: { districtCode: d.districtCode, districtName: d.districtName },
        geometry: { type: "Point" as const, coordinates: [d.lng, d.lat] },
      })),
  };
}

/** Progressive label bands: States at z4–6, Districts at z7–9, Zones from z10. */
export function labelVisible(kind: "state" | "district" | "zone", zoom: number, painting: boolean): boolean {
  if (painting) return false;
  if (kind === "state") return zoom < STATE_LABEL_MAX_ZOOM;
  if (kind === "district") return zoom >= STATE_LABEL_MAX_ZOOM && zoom < DISTRICT_LABEL_MAX_ZOOM;
  return zoom >= DISTRICT_LABEL_MAX_ZOOM;
}

/**
 * One state / district / zone name label element (styling only; the map places it). The
 * district label carries its compact live counts underneath, and only when the district has
 * at least one open zone so unlaunched districts stay quiet.
 */
export function makeLabelElement(
  kind: "state" | "district" | "zone",
  text: string,
  subtext = "",
): HTMLDivElement {
  const el = document.createElement("div");
  el.style.pointerEvents = "none";
  el.style.userSelect = "none";
  el.style.whiteSpace = "nowrap";
  el.style.fontFamily = "inherit";
  el.style.zIndex = kind === "state" ? "1" : kind === "district" ? "2" : "3";
  el.style.textAlign = "center";
  const name = document.createElement("span");
  name.textContent = text;
  name.style.display = "block";
  if (kind === "state") {
    name.style.fontSize = "11px";
    name.style.fontWeight = "700";
    name.style.letterSpacing = "0.14em";
    name.style.textTransform = "uppercase";
  } else if (kind === "district") {
    name.style.fontSize = "10px";
    name.style.fontWeight = "600";
    name.style.letterSpacing = "0.02em";
  } else {
    name.style.fontSize = "10px";
    name.style.fontWeight = "600";
    name.style.letterSpacing = "0.01em";
  }
  el.appendChild(name);
  if (kind === "district" && subtext) {
    const counts = document.createElement("span");
    counts.textContent = subtext;
    counts.style.display = "block";
    counts.style.marginTop = "1px";
    counts.style.fontSize = "9px";
    counts.style.fontWeight = "500";
    counts.style.letterSpacing = "0.02em";
    counts.style.opacity = "0.85";
    el.appendChild(counts);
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
  /** Kept for the console's existing wiring: the Leaflet OpenStreetMap map needs no archive URL. */
  pmtilesUrl?: string;
  boundaryGeojsonUrl?: string;
  zones: AdminZone[];
  hotspots: UnservedHotspot[];
  selectedZoneId: string | null;
  /**
   * What the zone paint means: "status" (default) is the lifecycle state — Open green,
   * Testing amber, Paused grey, Not Ready dim slate — "demand" highlights the live-order
   * heat, and "borders" draws quiet muted outlines with no fills. The legend and the
   * inspector always carry the status, so switching the paint never hides it.
   */
  overlay: ZoneOverlay;
  onSelect: (zoneId: string) => void;
  /** The live map zoom level, so the console header describes what is actually drawn. */
  onZoomChange?: (zoom: number) => void;
  /**
   * Draw each zone's individual H3 hexagon partition. Off by default during normal
   * monitoring; the Edit Area view turns the outlines on for the operator automatically.
   */
  hexGrid?: boolean;
  /**
   * Re-cut the hex outlines to this resolution for the edit view (Res 8 zone → Res 8
   * outlines, expanding any Res 7 stored cell into its seven Res 8 children).
   */
  hexResolution?: number;
  /**
   * Paint mode (Edit Area): the draft hex layer is visible and a pointer press (then hold +
   * drag) adds or removes the H3 cell under the cursor from the draft boundary.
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
