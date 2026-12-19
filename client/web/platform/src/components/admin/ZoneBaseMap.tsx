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
  StyleSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { MAPLIBRE_WORKER_URL } from "@/lib/maplibreWorkerUrl";
import type { AdminZone, UnservedHotspot } from "@/lib/api/zones";
import { ZoneLeafletFallback } from "./ZoneLeafletFallback";
import {
  BASEMAP_PALETTE,
  BOUNDARY_LINE,
  DISTRICT_DOT,
  EMPTY_FC,
  HEX_DRAFT,
  HEX_HOVER,
  HEX_MIN_ZOOM,
  HOTSPOT_FILL,
  LAND_FILL,
  MAP_BG,
  PAINT_MIN_ZOOM,
  PLACE_DOT,
  ROAD_LINE,
  SATELLITE_TILE_URL,
  SELECTED_LINE,
  WATER_FILL,
  ZONE_ARCHIVED,
  ZONE_BORDER_LINE,
  ZONE_DRAFT,
  ZONE_LIVE,
  ZONE_MIN_ZOOM,
  ZONE_PAUSED,
  ZONE_SOFT_LAUNCH,
  ZONE_PALETTE,
  activeDistrictDotFeatures,
  cellRing,
  collectLabelGroups,
  hexFeature,
  hotspotFeatureCollection,
  labelVisible,
  makeLabelElement,
  statusColor,
  styleLabelElement,
  zoneColor,
  zoneFeatureCollection,
  zoneHexFeatureCollection,
  zoneStatusLabel,
  type BasemapMode,
  type H3Module,
  type HoverInfo,
  type MapLabel,
  type ZoneBaseMapProps,
  type ZoneOverlay,
} from "./zoneMapShared";

/**
 * WebGL2 pre-flight: the primary MapLibre GL map needs WebGL2, so the zones console checks
 * before importing it and renders the Leaflet 2D fallback when it is missing. SSR reports
 * true (there is no canvas on the server) and the client check decides after hydration.
 */
function isWebGL2Supported(): boolean {
  if (typeof document === "undefined") return true;
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2"));
  } catch {
    return false;
  }
}

// Re-exported so every existing import from ZoneBaseMap keeps working after the shared split.
export { HEX_MIN_ZOOM, PAINT_MIN_ZOOM, ZONE_PALETTE, zoneColor };
export type { BasemapMode };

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

/**
 * Zone paint expressions. "status" is the default: every zone takes its lifecycle colour
 * (Open green, Testing amber, Paused grey, Not Ready dim slate). "demand" highlights the
 * zones carrying live orders, and "borders" draws only quiet muted outlines with no fills.
 */
function zoneFillColor(
  selectedZoneId: string | null,
  overlay: ZoneOverlay,
): ExpressionSpecification {
  if (overlay === "borders") {
    return [
      "case",
      ["==", ["get", "zoneId"], selectedZoneId ?? ""],
      SELECTED_LINE,
      ZONE_BORDER_LINE,
    ] as unknown as ExpressionSpecification;
  }
  if (overlay === "demand") {
    return [
      "case",
      ["==", ["get", "zoneId"], selectedZoneId ?? ""],
      SELECTED_LINE,
      [">", ["get", "liveOrders"], 0],
      ZONE_LIVE,
      "#64748b",
    ] as unknown as ExpressionSpecification;
  }
  return [
    "case",
    ["==", ["get", "zoneId"], selectedZoneId ?? ""],
    SELECTED_LINE,
    STATUS_MATCH,
  ] as unknown as ExpressionSpecification;
}

function zoneLineColor(
  selectedZoneId: string | null,
  overlay: ZoneOverlay,
): ExpressionSpecification {
  if (overlay === "borders") {
    return [
      "case",
      ["==", ["get", "zoneId"], selectedZoneId ?? ""],
      SELECTED_LINE,
      ZONE_BORDER_LINE,
    ] as unknown as ExpressionSpecification;
  }
  return [
    "case",
    ["==", ["get", "zoneId"], selectedZoneId ?? ""],
    SELECTED_LINE,
    STATUS_MATCH,
  ] as unknown as ExpressionSpecification;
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
  hexGrid = false,
  hexResolution,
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
  // Pre-flight WebGL2 check before importing MapLibre GL. When the browser has no WebGL2 (or
  // MapLibre throws "WebGL2 is required"), the Leaflet 2D fallback renders instead of the dead
  // "Base map unavailable" wall.
  const [webglAvailable] = useState(isWebGL2Supported);
  const [webglFallback, setWebglFallback] = useState(false);

  useEffect(() => {
    if (!webglAvailable || webglFallback) return;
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

        const hexVisible = () =>
          (hexGridRef.current || paintModeRef.current) && instance.getZoom() >= HEX_MIN_ZOOM;

        const applyZonePaint = () => {
          if (cancelled || !map || !map.getStyle()) return;
          const sel = selectedIdRef.current ?? "";
          const hov = hoverIdRef.current ?? "";
          const ov = overlayRef.current;
          const painting = paintModeRef.current;
          const zoom = map.getZoom();

          // Far out (z < 7): state names and active-district dots only, no zone polygons.
          const showZones = zoom >= ZONE_MIN_ZOOM;
          for (const id of ["zones-fill", "zones-line"]) {
            if (map.getLayer(id)) {
              map.setLayoutProperty(id, "visibility", showZones ? "visible" : "none");
            }
          }
          if (map.getLayer("district-dots")) {
            map.setLayoutProperty("district-dots", "visibility", showZones ? "none" : "visible");
          }

          // The hex partition is drawn once the map shows zone polygons (z9+), and always while
          // Edit Area is active so the operator sees the exact cells being edited.
          const showHex = (hexGridRef.current || painting) && zoom >= HEX_MIN_ZOOM;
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
            // Borders mode draws quiet outlines only; Status / Demand keep a translucent fill
            // and lift the selected / hovered zone slightly (0.22 → 0.34) so it stays the focus.
            map.setPaintProperty(
              "zones-fill",
              "fill-opacity",
              (ov === "borders"
                ? 0
                : [
                    "case",
                    ["==", ["get", "zoneId"], sel],
                    0.34,
                    ["==", ["get", "zoneId"], hov],
                    0.30,
                    0.22,
                  ]) as unknown as ExpressionSpecification,
            );
          }
          if (map.getLayer("zones-line")) {
            map.setPaintProperty(
              "zones-line",
              "line-color",
              zoneLineColor(selectedIdRef.current, ov),
            );
            // Zone borders mode stays a distinct muted 1.5 px outline with no loud fills.
            map.setPaintProperty(
              "zones-line",
              "line-width",
              (ov === "borders"
                ? [
                    "case",
                    ["==", ["get", "zoneId"], sel],
                    3,
                    ["==", ["get", "zoneId"], hov],
                    2,
                    1.5,
                  ]
                : [
                    "case",
                    ["==", ["get", "zoneId"], sel],
                    3.5,
                    ["==", ["get", "zoneId"], hov],
                    3,
                    2.5,
                  ]) as unknown as ExpressionSpecification,
            );
          }
        };
        applyPaintRef.current = applyZonePaint;

        // Progressive labels: State names in the far-out band (z4–6), District names with their
        // compact live counts at the mid band (z7–9), and the human zone display name inside
        // each zone from z10. Each band hides the one below/above, and every label steps aside
        // while painting hexes.
        const syncLabels = () => {
          const current = mapRef.current;
          if (cancelled || !current) return;
          const z = current.getZoom();
          const dark = basemapRef.current !== "street";
          const painting = paintModeRef.current;
          for (const label of labelsRef.current) {
            const show = labelVisible(label.kind, z, painting);
            label.el.style.display = show ? "block" : "none";
            styleLabelElement(label.el, dark);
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

          // Subtle active-district dots, shown only in the far-out band (z < 7) where the zone
          // polygons are hidden so operators still see which districts are live.
          instance.addSource("district-dots", { type: "geojson", data: EMPTY_FC });
          instance.addLayer({
            id: "district-dots",
            type: "circle",
            source: "district-dots",
            paint: {
              "circle-radius": 3,
              "circle-color": DISTRICT_DOT,
              "circle-opacity": 0.5,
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
          applyZonePaint();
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
          const zoneStatus = String(props?.["status"] ?? "");
          const liveOrders = Number(props?.["liveOrders"] ?? 0);
          const ordersProp = props?.["ordersPerHour"];
          const ridersProp = props?.["ridersOnline"];
          setHover({
            x: e.point.x,
            y: e.point.y,
            zoneId: id,
            zoneName: String(props?.["zoneName"] ?? ""),
            zoneCode: String(props?.["zoneCode"] ?? ""),
            districtName: String(props?.["districtName"] ?? ""),
            status: zoneStatus,
            statusLabel: zoneStatusLabel(zoneStatus),
            h3CellCount: Number(props?.["h3CellCount"] ?? 0),
            areaSqKm: Number(props?.["areaSqKm"] ?? 0),
            freeRiders: Number(props?.["freeRiders"] ?? 0),
            ridersOnline: typeof ridersProp === "number" ? ridersProp : null,
            ordersPerHour: typeof ordersProp === "number" ? ordersProp : liveOrders,
            liveOrders,
            color: statusColor(zoneStatus),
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
          // MapLibre GL refuses to start without WebGL2 — hand the console to the Leaflet 2D
          // fallback instead of the dead "Base map unavailable" wall.
          if (/webgl2/.test(detail)) {
            fatalError = true;
            if (!cancelled) setWebglFallback(true);
            return;
          }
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
        const detail = err instanceof Error ? err.message : "Base map failed to load";
        if (/webgl2/i.test(detail)) {
          // MapLibre GL needs WebGL2: let the Leaflet 2D fallback take over seamlessly.
          setWebglFallback(true);
          console.warn("Zone base map requires WebGL2 — using the Leaflet 2D fallback:", err);
          return;
        }
        setStatus("error");
        setMessage(detail);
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
  }, [pmtilesUrl, boundaryGeojsonUrl, webglAvailable, webglFallback]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || status !== "ready") return;
    const source = map.getSource("zones") as GeoJSONSource | undefined;
    if (source) source.setData(zoneFeatureCollection(zones));
    const hexSource = map.getSource("zones-hex") as GeoJSONSource | undefined;
    if (hexSource) hexSource.setData(zoneHexFeatureCollection(zones, h3Ref.current, hexResolution));
    const dotsSource = map.getSource("district-dots") as GeoJSONSource | undefined;
    if (dotsSource) dotsSource.setData(activeDistrictDotFeatures(zones));
  }, [zones, hexResolution, status]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || status !== "ready") return;
    const source = map.getSource("hotspots") as GeoJSONSource | undefined;
    if (source) source.setData(hotspotFeatureCollection(hotspots));
  }, [hotspots, status]);

  // State, district and zone name labels as DOM markers anchored on each group's centroid: no
  // glyph PBFs are needed, and `pointer-events: none` lets clicks fall through to the zones.
  useEffect(() => {
    const map = mapRef.current;
    const maplibre = maplibreRef.current;
    if (!map || !maplibre || status !== "ready") return;

    for (const label of labelsRef.current) label.marker.remove();
    labelsRef.current = [];

    const { states, districts, zoneLabels } = collectLabelGroups(zones);
    for (const [groups, kind] of [
      [states, "state"],
      [districts, "district"],
      [zoneLabels, "zone"],
    ] as const) {
      for (const group of groups.values()) {
        // Districts carry their compact live counts, hidden when the district has no open zone.
        const subtext =
          kind === "district" && group.open > 0 ? `${group.open} open · ${group.off} off` : "";
        const el = makeLabelElement(kind, group.text, subtext);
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

  // No WebGL2 (or MapLibre refused to start): render the Leaflet 2D fallback with the exact
  // same props, so the console stays fully usable instead of the dead "WebGL2 is required" wall.
  if (webglFallback || !webglAvailable) {
    return (
      <ZoneLeafletFallback
        pmtilesUrl={pmtilesUrl}
        boundaryGeojsonUrl={boundaryGeojsonUrl}
        zones={zones}
        hotspots={hotspots}
        selectedZoneId={selectedZoneId}
        overlay={overlay}
        onSelect={onSelect}
        {...(onZoomChange ? { onZoomChange } : {})}
        hexGrid={hexGrid}
        {...(hexResolution !== undefined ? { hexResolution } : {})}
        paintMode={paintMode}
        paintErase={paintErase}
        paintResolution={paintResolution}
        {...(draftCells !== undefined ? { draftCells } : {})}
        {...(onPaintCell ? { onPaintCell } : {})}
        basemap={basemap}
      />
    );
  }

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
          {/* 1. Display name plus the small muted zone code. */}
          <span className="flex items-center gap-1.5">
            <span
              className="inline-block size-2 shrink-0 rounded-full"
              style={{ backgroundColor: hover.color }}
            />
            <span className="font-medium">{hover.zoneName}</span>
            {hover.zoneCode ? (
              <span className="font-mono text-[10px] text-slate-400">{hover.zoneCode}</span>
            ) : null}
          </span>
          {/* 2. Status pill (Open / Testing / Paused / Not Ready). */}
          <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-slate-600 px-1.5 py-0.5 text-[10px] text-slate-300">
            <span
              className="inline-block size-1.5 rounded-full"
              style={{ backgroundColor: hover.color }}
            />
            {hover.statusLabel}
          </span>
          {/* 3. Orders per hour — the live count until the 60-minute rolling field lands. */}
          <span className="num mt-0.5 block text-slate-400">
            {hover.ordersPerHour} orders/hr
          </span>
          {/* 4. Free riders out of the riders online. */}
          <span className="num block text-slate-400">
            {hover.freeRiders} free
            {hover.ridersOnline !== null ? ` · ${hover.ridersOnline} online` : ""}
          </span>
          {/* 5. Hex count and the approximate area (~0.74 km² Res 8, ~5.16 km² Res 7). */}
          <span className="num block text-slate-400">
            {hover.h3CellCount} hex · ~{Math.round(hover.areaSqKm)} km²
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
