"use client";
// MapLibre base map for the Super Admin zones console. Loads the India vector basemap from a
// Cloudflare R2 `.pmtiles` archive over HTTP range requests (no Google Maps, no tile server), then
// draws the live H3 zone polygons, the missed-demand hotspots and — in the Map Area tab — an
// interactive H3 paint layer (h3-js latLngToCell + cellToBoundary) the operator clicks to add or
// remove a hex from the draft boundary before saving it.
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

/**
 * One colour per zone, so adjacent zones never share a border colour and every outline reads as
 * its own boundary at a glance. Hashed (never assigned by status) so a zone keeps its colour as
 * it moves between DRAFT / LIVE / PAUSED, and the legend + inspector still carry the status.
 */
const ZONE_PALETTE = [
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

/**
 * Zone paint. "colors" is the default: every zone keeps its own deterministic boundary colour
 * (the map the console is opened on), painted translucently so the basemap still reads through.
 * "status" colours by lifecycle state, and "demand" highlights the zones carrying live orders.
 */
function zoneFillColor(selectedZoneId: string | null, overlay: ZoneOverlay): ExpressionSpecification {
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

function zoneLineColor(selectedZoneId: string | null, overlay: ZoneOverlay): ExpressionSpecification {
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
            zoneName: z.zoneName,
            status: z.status,
            liveOrders: z.liveOrders,
            freeRiders: z.freeRiders,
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
   * Paint mode: the hex layer is visible and a map click adds/removes the H3 cell under the
   * cursor from the draft boundary. The console turns it on for the Map Area tab at z10+ or
   * when the operator flips the "Paint on map" toggle.
   */
  paintMode?: boolean;
  /** H3 resolution painted (the selected zone's resolution, 7 or 8). */
  paintResolution?: number;
  /** The draft H3 cells added so far — emerald outline; the hovered neighbour is grey. */
  draftCells?: string[];
  onToggleCell?: (cell: string) => void;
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
  paintMode = false,
  paintResolution = 7,
  draftCells,
  onToggleCell,
}: ZoneBaseMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MaplibreMap | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;
  const onToggleCellRef = useRef(onToggleCell);
  onToggleCellRef.current = onToggleCell;
  const paintModeRef = useRef(paintMode);
  paintModeRef.current = paintMode;
  const paintResolutionRef = useRef(paintResolution);
  paintResolutionRef.current = paintResolution;
  const draftCellsRef = useRef<string[]>(draftCells ?? []);
  draftCellsRef.current = draftCells ?? [];
  const syncPaintRef = useRef<() => void>(() => {});
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [message, setMessage] = useState<string>("");
  const [boundaryWarning, setBoundaryWarning] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let map: MaplibreMap | null = null;
    setStatus("loading");
    setMessage("");
    setBoundaryWarning(null);

    (async () => {
      try {
        // h3-js is only needed for the paint layer; a load failure leaves the map readable.
        const [maplibre, pmtiles, h3] = await Promise.all([
          import("maplibre-gl"),
          import("pmtiles"),
          import("h3-js").catch(() => null),
        ]);
        if (cancelled || !containerRef.current) return;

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

        // The hex under the cursor in paint mode, so its neighbour outline can be previewed.
        let hoverCell: string | null = null;

        const hexRing = (cell: string): [number, number][] => {
          if (!h3) return [];
          // cellToBoundary is [lat, lng]; MapLibre wants [lng, lat] in a closed ring.
          const ring = h3.cellToBoundary(cell).map(([lat, lng]) => [lng, lat] as [number, number]);
          if (ring.length > 0) ring.push(ring[0]!);
          return ring;
        };

        const syncPaint = () => {
          if (cancelled || !map) return;
          const source = map.getSource("zones-hex-draft") as GeoJSONSource | undefined;
          if (!source) return;
          const features = [
            ...draftCellsRef.current.flatMap((cell) => hexFeature(cell, hexRing(cell), "draft")),
            ...(paintModeRef.current && hoverCell && !draftCellsRef.current.includes(hoverCell)
              ? hexFeature(hoverCell, hexRing(hoverCell), "hover")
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

        instance.on("load", () => {
          if (cancelled) return;
          instance.addSource("zones", { type: "geojson", data: EMPTY_FC });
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
                3,
                2,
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

          // View mode: clicking a zone's fill or its border selects the zone. Paint mode owns the
          // click instead (the same click toggles the hex under the cursor).
          const selectZone = (e: MapLayerMouseEvent) => {
            if (paintModeRef.current) return;
            const id = e.features?.[0]?.properties?.["zoneId"];
            if (typeof id === "string") onSelectRef.current(id);
          };
          instance.on("click", "zones-fill", selectZone);
          instance.on("click", "zones-line", selectZone);
          instance.on("mouseenter", "zones-fill", () => {
            if (!paintModeRef.current) instance.getCanvas().style.cursor = "pointer";
          });
          instance.on("mouseleave", "zones-fill", () => {
            if (!paintModeRef.current) instance.getCanvas().style.cursor = "";
          });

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
          onZoomChangeRef.current?.(instance.getZoom());
        });

        instance.on("click", (e: MapMouseEvent) => {
          if (!paintModeRef.current || !h3 || !map) return;
          if (map.getZoom() < PAINT_MIN_ZOOM) return;
          const cell = h3.latLngToCell(e.lngLat.lat, e.lngLat.lng, paintResolutionRef.current);
          if (cell) onToggleCellRef.current?.(cell);
        });

        instance.on("mousemove", (e: MapMouseEvent) => {
          if (!paintModeRef.current || !h3 || !map) return;
          if (map.getZoom() < PAINT_MIN_ZOOM) return;
          const cell = h3.latLngToCell(e.lngLat.lat, e.lngLat.lng, paintResolutionRef.current);
          if (cell === hoverCell) return;
          hoverCell = cell;
          map.getCanvas().style.cursor = "crosshair";
          syncPaint();
        });

        instance.on("mouseout", () => {
          if (!paintModeRef.current) return;
          if (hoverCell !== null) {
            hoverCell = null;
            syncPaint();
          }
          if (map) map.getCanvas().style.cursor = "";
        });

        instance.on("error", (e) => {
          const detail = e.error?.message?.toLowerCase() ?? "";
          // Sprite/glyph lookups are cosmetic; a failed basemap tile or range read is fatal.
          const cosmetic =
            /sprite|glyph|image/.test(detail) && !/pmtiles|tile|range/.test(detail);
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
  }, [zones, status]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || status !== "ready") return;
    const source = map.getSource("hotspots") as GeoJSONSource | undefined;
    if (source) source.setData(hotspotFeatureCollection(hotspots));
  }, [hotspots, status]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || status !== "ready" || !map.getStyle()) return;
    if (map.getLayer("zones-fill")) {
      map.setPaintProperty("zones-fill", "fill-color", zoneFillColor(selectedZoneId, overlay));
      // A selected / hovered zone lifts slightly (0.22 → 0.34) so its boundary stays the focus.
      map.setPaintProperty(
        "zones-fill",
        "fill-opacity",
        [
          "case",
          ["==", ["get", "zoneId"], selectedZoneId ?? ""],
          0.34,
          0.22,
        ] as unknown as ExpressionSpecification,
      );
    }
    if (map.getLayer("zones-line")) {
      map.setPaintProperty("zones-line", "line-color", zoneLineColor(selectedZoneId, overlay));
      map.setPaintProperty("zones-line", "line-width", [
        "case",
        ["==", ["get", "zoneId"], selectedZoneId ?? ""],
        3,
        2,
      ]);
    }
  }, [selectedZoneId, overlay, status]);

  // Paint state flows into the already-built map: toggling paint mode, adding/removing a hex or
  // changing the resolution re-renders the draft hex source immediately.
  useEffect(() => {
    if (status !== "ready") return;
    syncPaintRef.current();
  }, [paintMode, draftCells, paintResolution, status]);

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
      {boundaryWarning && status !== "error" ? (
        <div className="pointer-events-none absolute bottom-3 left-3 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-200">
          {boundaryWarning}
        </div>
      ) : null}
    </div>
  );
}
