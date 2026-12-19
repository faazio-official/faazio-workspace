"use client";
// MapLibre base map for the Super Admin zones console. Loads the India vector basemap from a
// Cloudflare R2 `.pmtiles` archive over HTTP range requests (no Google Maps, no tile server), then
// draws:
//   1. the live H3 zone polygons (zone fill + thick outer border),
//   2. every zone's individual H3 hexagon partition (h3-js cellToBoundary) so the operator can
//      see the real grid inside a zone, not just its merged outer ring,
//   3. the missed-demand hotspots, and
//   4. the Map Area paint layer — click or hold-and-drag to add/remove hexes from the draft
//      boundary, with the hovered cell previewed.
import { useEffect, useRef, useState } from "react";
import type {
  ExpressionSpecification,
  GeoJSONSource,
  Map as MaplibreMap,
  MapLayerMouseEvent,
  MapMouseEvent,
  Marker,
  StyleSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { MAPLIBRE_WORKER_URL } from "@/lib/maplibreWorkerUrl";
import type { AdminZone, UnservedHotspot } from "@/lib/api/zones";

const MAP_BG = "#080d1a";
const LAND_FILL = "#111a2e";
const WATER_FILL = "#0b2239";
const BOUNDARY_LINE = "#475569";
const ROAD_LINE = "#1e293b";
const PLACE_DOT = "#94a3b8";
const ZONE_DRAFT = "#94a3b8";
const ZONE_SOFT_LAUNCH = "#f59e0b";
const ZONE_LIVE = "#34d399";
const ZONE_PAUSED = "#38bdf8";
const ZONE_ARCHIVED = "#f87171";
const SELECTED_LINE = "#22d3ee";
const HOTSPOT_FILL = "#f59e0b";
const HEX_DRAFT = "#10b981";
const HEX_HOVER = "#64748b";
/** Paint hexes only make sense once a resolution-7 cell is smaller than the viewport. */
export const PAINT_MIN_ZOOM = 10;
/** Individual H3 hexagons are drawn once the map shows zone polygons (z9+). */
export const HEX_MIN_ZOOM = 9;
/** Zoom bands for the progressive labels: State below, District between, Zone above. */
const STATE_LABEL_MAX_ZOOM = 6.3;
const DISTRICT_LABEL_MAX_ZOOM = 9.3;

/** Basemap chooser: the navy vector style, a light street variant, or Esri satellite tiles. */
export type BasemapMode = "dark" | "street" | "satellite";

/** Esri World Imagery raster tiles (public, no key): the Satellite basemap's tile source. */
const SATELLITE_TILE_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";

/**
 * Per-basemap colours for the vector base layers. Dark is the console's original navy; Street
 * is a light palette over the same R2 PMTiles layers; Satellite hides the vector base layers
 * under the Esri raster (the zone overlays stay on top of it).
 */
const BASEMAP_PALETTE: Record<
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

/** Centroid of a closed [lat, lng] ring; falls back to its vertex average when degenerate. */
function ringCentroid(ring: [number, number][]): [number, number] | null {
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
function zoneLabelPoint(zone: AdminZone): [number, number] | null {
  const lat = zone.centroidLat;
  const lng = zone.centroidLng;
  if (typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng)) {
    return [lat, lng];
  }
  const outer = zone.multiPolygon?.[0]?.[0] ?? zone.polygon;
  return outer ? ringCentroid(outer) : null;
}

/** Status colour per lifecycle state: the legend and the Status overlay both read this table. */
const STATUS_MATCH: unknown[] = [
  "match",
  ["get", "status"],
  "LIVE",
  ZONE_LIVE,
  "SOFT_LAUNCH",
  ZONE_SOFT_LAUNCH,
  "PAUSED",
  ZONE_PAUSED,
  "ARCHIVED",
  ZONE_ARCHIVED,
  ZONE_DRAFT,
];

const HEX_STATE_MATCH: unknown[] = ["match", ["get", "state"], "draft", HEX_DRAFT, HEX_HOVER];

let protocolRegistered = false;

type ZoneOverlay = "colors" | "status" | "demand" | "cash";

/** Only the hex geometry of h3-js is used here, so a load failure still leaves a readable map. */
type H3Module = typeof import("h3-js");

/**
 * Zone paint. "colors" is the default: every zone keeps its own deterministic boundary colour
 * (the map the console is opened on), painted translucently so the basemap still reads through.
 * "status" colours by lifecycle state, and "demand" highlights the zones carrying live orders.
 */
function zoneFillColor(
  selectedZoneId: string | null,
  overlay: ZoneOverlay,
): ExpressionSpecification {
  if (overlay === "colors") {
    return [
      "case",
      ["==", ["get", "zoneId"], selectedZoneId ?? ""],
      SELECTED_LINE,
      ["coalesce", ["get", "zoneColor"], HEX_HOVER],
    ] as unknown as ExpressionSpecification;
  }
  return [
    "case",
    ["==", ["get", "zoneId"], selectedZoneId ?? ""],
    SELECTED_LINE,
    ["==", overlay, "demand"],
    ["case", [">", ["get", "liveOrders"], 0], ZONE_LIVE, "#64748b"],
    STATUS_MATCH,
  ] as unknown as ExpressionSpecification;
}

function zoneLineColor(
  selectedZoneId: string | null,
  overlay: ZoneOverlay,
): ExpressionSpecification {
  if (overlay === "colors") {
    return [
      "case",
      ["==", ["get", "zoneId"], selectedZoneId ?? ""],
      SELECTED_LINE,
      ["coalesce", ["get", "zoneColor"], ZONE_DRAFT],
    ] as unknown as ExpressionSpecification;
  }
  return [
    "case",
    ["==", ["get", "zoneId"], selectedZoneId ?? ""],
    SELECTED_LINE,
    STATUS_MATCH,
  ] as unknown as ExpressionSpecification;
}

// A stored zone ring is [lat, lng]; MapLibre wants [lng, lat], closed.
function toMapRing(loop: [number, number][]): [number, number][] {
  const ring = loop.map(([lat, lng]) => [lng, lat] as [number, number]);
  if (ring.length > 0) ring.push(ring[0]!);
  return ring;
}

/** One H3 cell as a closed MapLibre ring, or [] when h3-js is unavailable or rejects the cell. */
function cellRing(h3: H3Module | null, cell: string): [number, number][] {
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

function zoneFeatureCollection(zones: AdminZone[]) {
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
function zoneHexFeatureCollection(zones: AdminZone[], h3: H3Module | null) {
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

function hotspotFeatureCollection(hotspots: UnservedHotspot[]) {
  return {
    type: "FeatureCollection" as const,
    features: hotspots.map((h) => ({
      type: "Feature" as const,
      properties: { h3Cell: h.h3Cell, hitCount: h.hitCount },
      geometry: { type: "Point" as const, coordinates: [h.longitude, h.latitude] },
    })),
  };
}

const EMPTY_FC = { type: "FeatureCollection" as const, features: [] };

// A painted hex: `state` is "draft" (added, emerald outline) or "hover" (neighbour preview,
// dim grey) — the paint expression colours both from that property.
function hexFeature(cell: string, ring: [number, number][], state: "draft" | "hover") {
  if (ring.length < 4) return [];
  return [
    {
      type: "Feature" as const,
      properties: { h3Cell: cell, state },
      geometry: { type: "Polygon" as const, coordinates: [ring] },
    },
  ];
}

interface HoverInfo {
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

/**
 * One state / district / zone name label: an HTML marker anchored on the group's centroid. No
 * glyph PBFs are served by the basemap, so a MapLibre symbol layer could not render text; DOM
 * markers avoid the glyph dependency and keep pointer-events off so clicks reach the zones beneath.
 */
interface MapLabel {
  kind: "state" | "district" | "zone";
  el: HTMLDivElement;
  marker: Marker;
}

interface ZoneBaseMapProps {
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
  /** The live MapLibre zoom level, so the console header describes what is actually drawn. */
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

export function ZoneBaseMap({
  pmtilesUrl,
  boundaryGeojsonUrl = "",
  zones,
  hotspots,
  selectedZoneId,
  overlay,
  onSelect,
  onZoomChange,
  hexGrid = true,
  paintMode = false,
  paintErase = false,
  paintResolution = 7,
  draftCells,
  onPaintCell,
  basemap = "dark",
}: ZoneBaseMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MaplibreMap | null>(null);
  const h3Ref = useRef<H3Module | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;
  const onPaintCellRef = useRef(onPaintCell);
  onPaintCellRef.current = onPaintCell;
  const paintModeRef = useRef(paintMode);
  paintModeRef.current = paintMode;
  const paintEraseRef = useRef(paintErase);
  paintEraseRef.current = paintErase;
  const paintResolutionRef = useRef(paintResolution);
  paintResolutionRef.current = paintResolution;
  const draftCellsRef = useRef<string[]>(draftCells ?? []);
  draftCellsRef.current = draftCells ?? [];
  const selectedIdRef = useRef<string | null>(selectedZoneId);
  selectedIdRef.current = selectedZoneId;
  const overlayRef = useRef<ZoneOverlay>(overlay);
  overlayRef.current = overlay;
  const hexGridRef = useRef(hexGrid);
  hexGridRef.current = hexGrid;
  const hoverIdRef = useRef<string | null>(null);
  const syncPaintRef = useRef<() => void>(() => {});
  const applyPaintRef = useRef<() => void>(() => {});
  const basemapRef = useRef<BasemapMode>(basemap);
  basemapRef.current = basemap;
  const maplibreRef = useRef<typeof import("maplibre-gl") | null>(null);
  const labelsRef = useRef<MapLabel[]>([]);
  const syncLabelsRef = useRef<() => void>(() => {});
  const applyBasemapRef = useRef<(mode: BasemapMode) => void>(() => {});
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [message, setMessage] = useState<string>("");
  const [boundaryWarning, setBoundaryWarning] = useState<string | null>(null);
  const [hover, setHover] = useState<HoverInfo | null>(null);

  useEffect(() => {
    let cancelled = false;
    let map: MaplibreMap | null = null;
    let releaseDrag: (() => void) | null = null;
    // The zone layers are only added inside the map's "load" callback, so a pointer move
    // before the style is ready must not query them (MapLibre throws "layer does not exist").
    let layersReady = false;
    setStatus("loading");
    setMessage("");
    setBoundaryWarning(null);
    setHover(null);

    (async () => {
      try {
        // h3-js is only needed for the hex layers; a load failure leaves the map readable.
        const [maplibre, pmtiles, h3] = await Promise.all([
          import("maplibre-gl"),
          import("pmtiles"),
          import("h3-js").catch(() => null),
        ]);
        if (cancelled || !containerRef.current) return;
        h3Ref.current = h3;
        maplibreRef.current = maplibre;

        // MapLibre's default worker URL resolves next to its bundled chunk, which Next never serves
        // (the request gets the HTML 404 page). Point it at the copy in public/maplibre/ instead.
        maplibre.setWorkerUrl(MAPLIBRE_WORKER_URL);

        if (!protocolRegistered) {
          const protocol = new pmtiles.Protocol();
          maplibre.addProtocol("pmtiles", protocol.tile);
          protocolRegistered = true;
        }

        // Read the archive metadata so we only add layers for vector layers it actually carries.
        let vectorLayers = new Set<string>();
        let metadataFailed = false;
        let fatalError = false;
        try {
          const archive = new pmtiles.PMTiles(pmtilesUrl);
          const meta = (await archive.getMetadata()) as { vector_layers?: { id?: string }[] };
          vectorLayers = new Set(
            (meta.vector_layers ?? []).map((l) => l.id).filter((id): id is string => !!id),
          );
        } catch (err) {
          // A failed probe means the archive is unreachable (usually CORS or missing range support).
          // Surface it in the operator-facing overlay instead of leaving a blank navy canvas.
          metadataFailed = true;
          setStatus("error");
          setMessage("Base map couldn't load — check map file access.");
          console.warn("Zone base map metadata probe failed:", err);
        }

        const layers: NonNullable<StyleSpecification["layers"]> = [
          { id: "bg", type: "background", paint: { "background-color": MAP_BG } },
          // Satellite raster sits directly above the background, below every vector base layer
          // and below the zone overlays. Hidden until the operator picks Satellite.
          {
            id: "basemap-satellite",
            type: "raster",
            source: "satellite",
            layout: { visibility: "none" },
          },
        ];
        const landLayer = vectorLayers.has("earth") ? "earth" : vectorLayers.has("land") ? "land" : "";
        if (landLayer) {
          layers.push({
            id: "land",
            type: "fill",
            source: "india",
            "source-layer": landLayer,
            paint: { "fill-color": LAND_FILL },
          });
        }
        if (vectorLayers.has("water")) {
          layers.push({
            id: "water",
            type: "fill",
            source: "india",
            "source-layer": "water",
            paint: { "fill-color": WATER_FILL },
          });
        }
        if (vectorLayers.has("roads")) {
          layers.push({
            id: "roads",
            type: "line",
            source: "india",
            "source-layer": "roads",
            paint: { "line-color": ROAD_LINE, "line-width": 0.6 },
          });
        }
        if (vectorLayers.has("boundaries")) {
          layers.push({
            id: "boundaries",
            type: "line",
            source: "india",
            "source-layer": "boundaries",
            paint: { "line-color": BOUNDARY_LINE, "line-width": 0.8 },
          });
        }
        if (vectorLayers.has("places")) {
          layers.push({
            id: "places",
            type: "circle",
            source: "india",
            "source-layer": "places",
            paint: {
              "circle-radius": 2,
              "circle-color": PLACE_DOT,
              "circle-opacity": 0.7,
            },
          });
        }

        const instance = new maplibre.Map({
          container: containerRef.current,
          style: {
            version: 8,
            sources: {
              india: {
                type: "vector",
                url: `pmtiles://${pmtilesUrl}`,
                attribution: "PMTiles · OpenStreetMap",
              },
              satellite: {
                type: "raster",
                tiles: [SATELLITE_TILE_URL],
                tileSize: 256,
                maxzoom: 19,
                attribution: "Tiles © Esri",
              },
            },
            layers,
          },
          center: [82.8, 22.5],
          zoom: 4.2,
          minZoom: 3,
          maxZoom: 15,
          attributionControl: false,
        });
        map = instance;
        mapRef.current = instance;
        instance.addControl(new maplibre.NavigationControl({ showCompass: false }), "top-right");

        // The hex under the cursor in paint mode, so its neighbour outline can be previewed, and
        // the press-and-drag state so holding the button paints a whole strip of cells.
        let hoverCell: string | null = null;
        let dragging = false;
        let draggingAdd = false;
        let lastPainted: string | null = null;

        const syncPaint = () => {
          if (cancelled || !map) return;
          const source = map.getSource("zones-hex-draft") as GeoJSONSource | undefined;
          if (!source) return;
          // The hovered cell is drawn once, as the preview of the next press: emerald when that
          // press will add it, grey when it will remove it (already drafted, or Erase mode).
          const hoverNextAdd =
            hoverCell !== null &&
            !paintEraseRef.current &&
            !draftCellsRef.current.includes(hoverCell);
          const features = [
            ...draftCellsRef.current
              .filter((cell) => !(paintModeRef.current && cell === hoverCell))
              .flatMap((cell) => hexFeature(cell, cellRing(h3, cell), "draft")),
            ...(paintModeRef.current && hoverCell
              ? hexFeature(hoverCell, cellRing(h3, hoverCell), hoverNextAdd ? "draft" : "hover")
              : []),
          ];
          source.setData({ type: "FeatureCollection" as const, features });
          const visible =
            paintModeRef.current && map.getZoom() >= PAINT_MIN_ZOOM ? "visible" : "none";
          for (const id of ["zones-hex-draft-fill", "zones-hex-draft-line"]) {
            if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible);
          }
        };
        syncPaintRef.current = syncPaint;

        const hexVisible = () => hexGridRef.current && instance.getZoom() >= HEX_MIN_ZOOM;

        const applyZonePaint = () => {
          if (cancelled || !map || !map.getStyle()) return;
          const sel = selectedIdRef.current ?? "";
          const hov = hoverIdRef.current ?? "";
          const ov = overlayRef.current;
          const painting = paintModeRef.current;

          // The hex partition is drawn once the map shows zone polygons (z9+) and the operator
          // hasn't switched to Borders Only.
          const showHex = hexGridRef.current && map.getZoom() >= HEX_MIN_ZOOM;
          for (const id of ["zones-hex-fill", "zones-hex-line"]) {
            if (map.getLayer(id)) {
              map.setLayoutProperty(id, "visibility", showHex ? "visible" : "none");
            }
          }

          // Individual H3 hexagon partition: translucent per-zone colour, crisp hex borders. In
          // paint mode the partition fades to a read-only guide so the draft hexes stand out.
          if (map.getLayer("zones-hex-fill")) {
            map.setPaintProperty(
              "zones-hex-fill",
              "fill-opacity",
              (painting
                ? 0.05
                : [
                    "case",
                    ["==", ["get", "zoneId"], sel],
                    0.32,
                    ["==", ["get", "zoneId"], hov],
                    0.32,
                    0.22,
                  ]) as unknown as ExpressionSpecification,
            );
          }
          if (map.getLayer("zones-hex-line")) {
            map.setPaintProperty(
              "zones-hex-line",
              "line-opacity",
              (painting
                ? 0.35
                : [
                    "case",
                    ["==", ["get", "zoneId"], sel],
                    0.95,
                    ["==", ["get", "zoneId"], hov],
                    0.85,
                    0.65,
                  ]) as unknown as ExpressionSpecification,
            );
            map.setPaintProperty(
              "zones-hex-line",
              "line-dasharray",
              painting ? [2, 2] : [1, 0],
            );
          }

          if (map.getLayer("zones-fill")) {
            map.setPaintProperty(
              "zones-fill",
              "fill-color",
              zoneFillColor(selectedIdRef.current, ov),
            );
            // A selected / hovered zone lifts slightly (0.22 → 0.34) so its boundary stays the focus.
            map.setPaintProperty(
              "zones-fill",
              "fill-opacity",
              [
                "case",
                ["==", ["get", "zoneId"], sel],
                0.34,
                ["==", ["get", "zoneId"], hov],
                0.30,
                0.22,
              ] as unknown as ExpressionSpecification,
            );
          }
          if (map.getLayer("zones-line")) {
            map.setPaintProperty(
              "zones-line",
              "line-color",
              zoneLineColor(selectedIdRef.current, ov),
            );
            map.setPaintProperty(
              "zones-line",
              "line-width",
              [
                "case",
                ["==", ["get", "zoneId"], sel],
                3.5,
                ["==", ["get", "zoneId"], hov],
                3,
                2.5,
              ] as unknown as ExpressionSpecification,
            );
          }
        };
        applyPaintRef.current = applyZonePaint;

        // Progressive labels: State names at the country overview (z < 6.3), District names once
        // the map is close enough to read districts (6.3 ≤ z < 9.3), and Zone names on the H3
        // partitions (z ≥ 9.3). Each band hides the one below/above, and every label steps aside
        // while painting hexes.
        const syncLabels = () => {
          const current = mapRef.current;
          if (cancelled || !current) return;
          const z = current.getZoom();
          const dark = basemapRef.current !== "street";
          const painting = paintModeRef.current;
          const showState = !painting && z < STATE_LABEL_MAX_ZOOM;
          const showDistrict = !painting && z >= STATE_LABEL_MAX_ZOOM && z < DISTRICT_LABEL_MAX_ZOOM;
          const showZone = !painting && z >= DISTRICT_LABEL_MAX_ZOOM;
          for (const label of labelsRef.current) {
            const show =
              label.kind === "state"
                ? showState
                : label.kind === "district"
                  ? showDistrict
                  : showZone;
            label.el.style.display = show ? "block" : "none";
            label.el.style.color = dark ? "#e2e8f0" : "#0f172a";
            label.el.style.textShadow = dark
              ? "0 1px 3px rgba(2, 6, 23, 0.95), 0 0 1px rgba(2, 6, 23, 0.95)"
              : "0 1px 2px rgba(255, 255, 255, 0.95), 0 0 1px rgba(255, 255, 255, 0.95)";
          }
        };
        syncLabelsRef.current = syncLabels;

        // Basemap swap without setStyle: repaint the existing vector layers in place, or
        // hide them and show the Esri raster layer. Every zone / hex / hotspot layer and its
        // click + paint handlers stay attached.
        const applyBasemap = (mode: BasemapMode) => {
          const current = mapRef.current;
          if (cancelled || !current || !current.getStyle()) return;
          const satellite = mode === "satellite";
          const palette = BASEMAP_PALETTE[mode === "street" ? "street" : "dark"];
          const setVis = (id: string, visible: boolean) => {
            if (current.getLayer(id)) {
              current.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
            }
          };
          if (current.getLayer("basemap-satellite")) {
            current.setLayoutProperty(
              "basemap-satellite",
              "visibility",
              satellite ? "visible" : "none",
            );
          }
          if (!satellite) {
            if (current.getLayer("bg")) {
              current.setPaintProperty("bg", "background-color", palette.bg);
            }
            if (current.getLayer("land")) {
              current.setPaintProperty("land", "fill-color", palette.land);
            }
            if (current.getLayer("water")) {
              current.setPaintProperty("water", "fill-color", palette.water);
            }
            if (current.getLayer("roads")) {
              current.setPaintProperty("roads", "line-color", palette.road);
              current.setPaintProperty("roads", "line-width", mode === "street" ? 1.1 : 0.6);
            }
            if (current.getLayer("boundaries")) {
              current.setPaintProperty("boundaries", "line-color", palette.boundary);
              current.setPaintProperty("boundaries", "line-opacity", 1);
            }
            if (current.getLayer("places")) {
              current.setPaintProperty("places", "circle-color", palette.place);
              current.setPaintProperty("places", "circle-opacity", mode === "street" ? 0.85 : 0.7);
            }
            if (current.getLayer("india-boundary")) {
              current.setPaintProperty(
                "india-boundary",
                "line-color",
                mode === "street" ? "#64748b" : "#e2e8f0",
              );
            }
          } else {
            if (current.getLayer("boundaries")) {
              current.setPaintProperty("boundaries", "line-color", "#e2e8f0");
              current.setPaintProperty("boundaries", "line-opacity", 0.35);
            }
            if (current.getLayer("india-boundary")) {
              current.setPaintProperty("india-boundary", "line-color", "#e2e8f0");
            }
          }
          // bg stays visible as the fallback colour behind the (opaque) satellite raster.
          setVis("land", !satellite);
          setVis("water", !satellite);
          setVis("roads", !satellite);
          setVis("places", !satellite);
          syncLabels();
        };
        applyBasemapRef.current = applyBasemap;

        instance.on("load", () => {
          if (cancelled) return;
          instance.addSource("zones", { type: "geojson", data: EMPTY_FC });

          // Individual H3 hexagons per zone, drawn under the merged outer zone border so the
          // operator sees the real partition inside every zone.
          instance.addSource("zones-hex", { type: "geojson", data: EMPTY_FC });
          instance.addLayer({
            id: "zones-hex-fill",
            type: "fill",
            source: "zones-hex",
            layout: { visibility: hexVisible() ? "visible" : "none" },
            paint: {
              "fill-color": ["coalesce", ["get", "zoneColor"], HEX_HOVER] as unknown as ExpressionSpecification,
              "fill-opacity": 0.22,
            },
          });
          instance.addLayer({
            id: "zones-hex-line",
            type: "line",
            source: "zones-hex",
            layout: { visibility: hexVisible() ? "visible" : "none" },
            paint: {
              "line-color": ["coalesce", ["get", "zoneColor"], HEX_HOVER] as unknown as ExpressionSpecification,
              "line-width": 1,
              "line-opacity": 0.65,
            },
          });

          instance.addLayer({
            id: "zones-fill",
            type: "fill",
            source: "zones",
            paint: {
              "fill-color": zoneFillColor(selectedZoneId, overlay),
              "fill-opacity": 0.22,
            },
          });
          instance.addLayer({
            id: "zones-line",
            type: "line",
            source: "zones",
            paint: {
              "line-color": zoneLineColor(selectedZoneId, overlay),
              "line-width": [
                "case",
                ["==", ["get", "zoneId"], selectedZoneId ?? ""],
                3.5,
                2.5,
              ],
            },
          });
          instance.addSource("hotspots", { type: "geojson", data: EMPTY_FC });
          instance.addLayer({
            id: "hotspots",
            type: "circle",
            source: "hotspots",
            paint: {
              "circle-radius": 5,
              "circle-color": HOTSPOT_FILL,
              "circle-opacity": 0.85,
              "circle-stroke-color": "#0f172a",
              "circle-stroke-width": 1,
            },
          });

          // Interactive H3 paint layer. Hidden until the Map Area tab is painting, so the view
          // mode keeps the clean zone borders.
          instance.addSource("zones-hex-draft", { type: "geojson", data: EMPTY_FC });
          instance.addLayer({
            id: "zones-hex-draft-fill",
            type: "fill",
            source: "zones-hex-draft",
            layout: { visibility: "none" },
            paint: {
              "fill-color": HEX_STATE_MATCH as unknown as ExpressionSpecification,
              "fill-opacity": [
                "match",
                ["get", "state"],
                "draft",
                0.28,
                0.16,
              ] as unknown as ExpressionSpecification,
            },
          });
          instance.addLayer({
            id: "zones-hex-draft-line",
            type: "line",
            source: "zones-hex-draft",
            layout: { visibility: "none" },
            paint: {
              "line-color": HEX_STATE_MATCH as unknown as ExpressionSpecification,
              "line-width": [
                "match",
                ["get", "state"],
                "draft",
                2,
                1,
              ] as unknown as ExpressionSpecification,
            },
          });

          // View mode: clicking a zone's fill, its border or one of its hexagons selects the zone.
          // Paint mode owns the press instead (the same press toggles the hex under the cursor).
          const selectZone = (e: MapLayerMouseEvent) => {
            if (paintModeRef.current) return;
            const id = e.features?.[0]?.properties?.["zoneId"];
            if (typeof id === "string") onSelectRef.current(id);
          };
          instance.on("click", "zones-fill", selectZone);
          instance.on("click", "zones-line", selectZone);
          instance.on("click", "zones-hex-fill", selectZone);

          applyZonePaint();
          syncPaint();
          applyBasemap(basemapRef.current);
          layersReady = true;

          if (!metadataFailed && !fatalError) setStatus("ready");
          onZoomChangeRef.current?.(instance.getZoom());

          if (boundaryGeojsonUrl) {
            fetch(boundaryGeojsonUrl)
              .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
              .then((geojson) => {
                if (cancelled || !instance.getStyle()) return;
                if (!instance.getSource("india-boundary")) {
                  instance.addSource("india-boundary", { type: "geojson", data: geojson });
                  instance.addLayer({
                    id: "india-boundary",
                    type: "line",
                    source: "india-boundary",
                    paint: { "line-color": "#e2e8f0", "line-width": 1.2 },
                  });
                }
                setBoundaryWarning(null);
              })
              .catch((err) => {
                if (!cancelled) {
                  console.warn("India boundary overlay unavailable:", boundaryGeojsonUrl, err);
                  setBoundaryWarning("Boundary overlay unavailable — zone paint still loads.");
                }
              });
          }
        });

        // The console header follows the live zoom, so it never claims a zoom the map isn't at.
        instance.on("zoom", () => {
          const z = instance.getZoom();
          onZoomChangeRef.current?.(z);
          const show = hexGridRef.current && z >= HEX_MIN_ZOOM;
          for (const id of ["zones-hex-fill", "zones-hex-line"]) {
            if (instance.getLayer(id)) {
              instance.setLayoutProperty(id, "visibility", show ? "visible" : "none");
            }
          }
          syncPaint();
          syncLabels();
        });

        const paintCellAt = (e: MapMouseEvent): string | null => {
          if (!paintModeRef.current || !h3 || !map) return null;
          if (map.getZoom() < PAINT_MIN_ZOOM) return null;
          return h3.latLngToCell(e.lngLat.lat, e.lngLat.lng, paintResolutionRef.current);
        };

        // Press starts a paint stroke: add the cell, or remove it if it is already in the draft
        // (or Erase mode is on). Holding the button and dragging paints a strip of neighbours.
        // Shift + drag pans the map instead, so the operator can still move around while painting.
        let shiftDown = false;
        const trackShift = (e: KeyboardEvent) => {
          shiftDown = e.shiftKey;
        };
        window.addEventListener("keydown", trackShift);
        window.addEventListener("keyup", trackShift);

        instance.on("mousedown", (e: MapMouseEvent) => {
          if (shiftDown) return;
          const cell = paintCellAt(e);
          if (!cell) return;
          dragging = true;
          draggingAdd = !paintEraseRef.current && !draftCellsRef.current.includes(cell);
          lastPainted = cell;
          try {
            instance.dragPan.disable();
          } catch {
            /* dragPan is not essential here */
          }
          onPaintCellRef.current?.(cell, draggingAdd);
        });

        const onWindowUp = () => {
          if (!dragging) return;
          dragging = false;
          lastPainted = null;
          if (map) {
            try {
              map.dragPan.enable();
            } catch {
              /* nothing to re-enable */
            }
          }
        };
        window.addEventListener("mouseup", onWindowUp);
        releaseDrag = () => {
          window.removeEventListener("mouseup", onWindowUp);
          window.removeEventListener("keydown", trackShift);
          window.removeEventListener("keyup", trackShift);
          dragging = false;
        };

        instance.on("mousemove", (e: MapMouseEvent) => {
          if (paintModeRef.current) {
            const cell = paintCellAt(e);
            if (!cell) return;
            if (dragging && cell !== lastPainted) {
              lastPainted = cell;
              onPaintCellRef.current?.(cell, draggingAdd);
            }
            if (cell === hoverCell) return;
            hoverCell = cell;
            instance.getCanvas().style.cursor = "crosshair";
            syncPaint();
            return;
          }

          // View mode: hover highlights the zone under the cursor and shows its summary pill.
          // Before the style has loaded the zone layers do not exist yet, so skip the query
          // (MapLibre throws "layer ... does not exist" on an early mousemove).
          if (!layersReady) return;
          let queryLayers: string[] = [];
          try {
            if (!instance.getStyle()) return;
            queryLayers = ["zones-fill", "zones-line", "zones-hex-fill"].filter((id) =>
              Boolean(instance.getLayer(id)),
            );
          } catch {
            return;
          }
          if (queryLayers.length === 0) return;
          let props: Record<string, unknown> | undefined;
          try {
            const features = instance.queryRenderedFeatures(e.point, { layers: queryLayers });
            props = features[0]?.properties as Record<string, unknown> | undefined;
          } catch {
            props = undefined;
          }
          const id = typeof props?.["zoneId"] === "string" ? (props["zoneId"] as string) : "";
          if (!id) {
            if (hoverIdRef.current !== null) {
              hoverIdRef.current = null;
              applyZonePaint();
            }
            setHover(null);
            instance.getCanvas().style.cursor = "";
            return;
          }
          if (hoverIdRef.current !== id) {
            hoverIdRef.current = id;
            applyZonePaint();
          }
          instance.getCanvas().style.cursor = "pointer";
          setHover({
            x: e.point.x,
            y: e.point.y,
            zoneId: id,
            zoneName: String(props?.["zoneName"] ?? ""),
            zoneCode: String(props?.["zoneCode"] ?? ""),
            districtName: String(props?.["districtName"] ?? ""),
            status: String(props?.["status"] ?? ""),
            h3CellCount: Number(props?.["h3CellCount"] ?? 0),
            freeRiders: Number(props?.["freeRiders"] ?? 0),
            liveOrders: Number(props?.["liveOrders"] ?? 0),
            color: String(props?.["zoneColor"] ?? ZONE_PALETTE[0]),
          });
        });

        instance.on("mouseout", () => {
          if (paintModeRef.current) {
            if (hoverCell !== null) {
              hoverCell = null;
              syncPaint();
            }
            if (map) map.getCanvas().style.cursor = "";
            return;
          }
          if (hoverIdRef.current !== null) {
            hoverIdRef.current = null;
            applyZonePaint();
          }
          setHover(null);
          if (map) map.getCanvas().style.cursor = "";
        });

        instance.on("error", (e) => {
          const detail = e.error?.message?.toLowerCase() ?? "";
          // A failed satellite raster tile leaves the vector basemap readable; a failed vector
          // sprite/glyph lookup is cosmetic; a failed pmtiles tile or range read is fatal.
          const satelliteTile = /arcgisonline|world_imagery/.test(detail);
          const cosmetic =
            satelliteTile || (/sprite|glyph|image/.test(detail) && !/pmtiles|tile|range/.test(detail));
          const fatal =
            !cosmetic &&
            /pmtiles|tile|range|ajax|network|fetch|cors|blocked|40[34]|41[36]|206/.test(detail);
          console.warn("Zone base map tile error:", e.error);
          if (fatal) {
            fatalError = true;
            if (!cancelled) {
              setStatus("error");
              setMessage("Base map couldn't load — check map file access.");
            }
          }
        });
      } catch (err) {
        if (cancelled) return;
        setStatus("error");
        setMessage(err instanceof Error ? err.message : "Base map failed to load");
        console.warn("Zone base map unavailable, falling back to grid:", err);
      }
    })();

    return () => {
      cancelled = true;
      syncPaintRef.current = () => {};
      applyPaintRef.current = () => {};
      syncLabelsRef.current = () => {};
      applyBasemapRef.current = () => {};
      releaseDrag?.();
      for (const label of labelsRef.current) label.marker.remove();
      labelsRef.current = [];
      h3Ref.current = null;
      maplibreRef.current = null;
      map?.remove();
      mapRef.current = null;
    };
    // Map instance is created per archive URL; zone data flows through the source effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pmtilesUrl, boundaryGeojsonUrl]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || status !== "ready") return;
    const source = map.getSource("zones") as GeoJSONSource | undefined;
    if (source) source.setData(zoneFeatureCollection(zones));
    const hexSource = map.getSource("zones-hex") as GeoJSONSource | undefined;
    if (hexSource) hexSource.setData(zoneHexFeatureCollection(zones, h3Ref.current));
  }, [zones, status]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || status !== "ready") return;
    const source = map.getSource("hotspots") as GeoJSONSource | undefined;
    if (source) source.setData(hotspotFeatureCollection(hotspots));
  }, [hotspots, status]);

  // State and district name labels as DOM markers anchored on each group's centroid: no glyph
  // PBFs are needed, and `pointer-events: none` lets clicks fall through to the zones below.
  useEffect(() => {
    const map = mapRef.current;
    const maplibre = maplibreRef.current;
    if (!map || !maplibre || status !== "ready") return;

    for (const label of labelsRef.current) label.marker.remove();
    labelsRef.current = [];

    type Group = { text: string; lat: number; lng: number; count: number };
    const states = new Map<string, Group>();
    const districts = new Map<string, Group>();
    const zoneLabels = new Map<string, Group>();
    const add = (groups: Map<string, Group>, key: string, text: string, lat: number, lng: number) => {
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

    const makeLabel = (kind: "state" | "district" | "zone", text: string): HTMLDivElement => {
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
    };

    for (const [groups, kind] of [
      [states, "state"],
      [districts, "district"],
      [zoneLabels, "zone"],
    ] as const) {
      for (const group of groups.values()) {
        const el = makeLabel(kind, group.text);
        const marker = new maplibre.Marker({ element: el, anchor: "center" })
          .setLngLat([group.lng / group.count, group.lat / group.count])
          .addTo(map);
        labelsRef.current.push({ kind, el, marker });
      }
    }
    syncLabelsRef.current();

    return () => {
      for (const label of labelsRef.current) label.marker.remove();
      labelsRef.current = [];
    };
  }, [zones, status]);

  // Basemap swaps repaint the existing vector layers or show the Esri raster underneath the
  // zone overlays — the map style is never rebuilt, so zones, hexes and paint handlers stay.
  useEffect(() => {
    if (status !== "ready") return;
    applyBasemapRef.current(basemap);
  }, [basemap, status]);

  // District labels step aside while the operator paints hexes so the draft cells own the view.
  useEffect(() => {
    if (status !== "ready") return;
    syncLabelsRef.current();
  }, [paintMode, status]);

  // Selection, overlay mode, hover highlight, hex-grid toggle and paint mode all flow into the
  // already-built layers through the same paint sync, so nothing rebuilds the map.
  useEffect(() => {
    if (status !== "ready") return;
    if (paintMode) setHover(null);
    applyPaintRef.current();
  }, [selectedZoneId, overlay, paintMode, hexGrid, status]);

  // Paint state flows into the already-built map: toggling paint mode, adding/removing a hex or
  // changing the resolution re-renders the draft hex source immediately.
  useEffect(() => {
    if (status !== "ready") return;
    syncPaintRef.current();
  }, [paintMode, paintErase, draftCells, paintResolution, status]);

  return (
    <div className="relative h-[520px] w-full">
      <div ref={containerRef} className="h-full w-full" />
      {status === "loading" ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[#080d1a]/70 text-[12px] text-slate-300">
          Loading India base map…
        </div>
      ) : null}
      {status === "error" ? (
        <div className="absolute inset-0 flex items-center justify-center bg-[#080d1a] px-6 text-center text-[12px] text-amber-300">
          Base map unavailable ({message}). Check NEXT_PUBLIC_INDIA_PMTILES_URL and the R2 bucket
          CORS/range access.
        </div>
      ) : null}
      {hover && status === "ready" ? (
        <div
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md border border-slate-600 bg-slate-900/95 px-2.5 py-1.5 text-[11px] text-slate-200 shadow-lg"
          style={{ left: hover.x, top: hover.y - 10 }}
        >
          <span className="flex items-center gap-1.5">
            <span
              className="inline-block size-2 shrink-0 rounded-full"
              style={{ backgroundColor: hover.color }}
            />
            <span className="font-medium">{hover.zoneName}</span>
            {hover.districtName ? (
              <span className="text-slate-400">· {hover.districtName}</span>
            ) : null}
          </span>
          <span className="num mt-0.5 block text-slate-400">
            {hover.h3CellCount} hex · {hover.freeRiders} free · {hover.liveOrders} orders ·{" "}
            {hover.status}
          </span>
        </div>
      ) : null}
      {boundaryWarning && status !== "error" ? (
        <div className="pointer-events-none absolute bottom-3 left-3 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-200">
          {boundaryWarning}
        </div>
      ) : null}
    </div>
  );
}
