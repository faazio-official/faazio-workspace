"use client";
// MapLibre base map for the Super Admin zones console. Loads the India vector basemap from a
// Cloudflare R2 `.pmtiles` archive over HTTP range requests (no Google Maps, no tile server), then
// draws the live H3 zone polygons and missed-demand hotspots on top.
import { useEffect, useRef, useState } from "react";
import type {
  ExpressionSpecification,
  GeoJSONSource,
  Map as MaplibreMap,
  MapLayerMouseEvent,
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

let protocolRegistered = false;

function zoneFillColor(selectedZoneId: string | null, overlay: string): ExpressionSpecification {
  return [
    "case",
    ["==", ["get", "zoneId"], selectedZoneId ?? ""],
    SELECTED_LINE,
    ["==", overlay, "demand"],
    ["case", [">", ["get", "liveOrders"], 0], ZONE_LIVE, "#64748b"],
    STATUS_MATCH,
  ] as unknown as ExpressionSpecification;
}

function zoneLineColor(selectedZoneId: string | null): ExpressionSpecification {
  return [
    "case",
    ["==", ["get", "zoneId"], selectedZoneId ?? ""],
    SELECTED_LINE,
    STATUS_MATCH,
  ] as unknown as ExpressionSpecification;
}

function zoneFeatureCollection(zones: AdminZone[]) {
  return {
    type: "FeatureCollection" as const,
    features: zones.flatMap((z) => {
      const poly = z.polygon;
      if (!poly || poly.length < 3) return [];
      const ring = poly.map(([lat, lng]) => [lng, lat] as [number, number]);
      ring.push(ring[0]!);
      return [
        {
          type: "Feature" as const,
          properties: {
            zoneId: z.zoneId,
            zoneName: z.zoneName,
            status: z.status,
            liveOrders: z.liveOrders,
            freeRiders: z.freeRiders,
          },
          geometry: { type: "Polygon" as const, coordinates: [ring] },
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

interface ZoneBaseMapProps {
  pmtilesUrl: string;
  boundaryGeojsonUrl?: string;
  zones: AdminZone[];
  hotspots: UnservedHotspot[];
  selectedZoneId: string | null;
  overlay: "status" | "demand" | "cash";
  onSelect: (zoneId: string) => void;
}

export function ZoneBaseMap({
  pmtilesUrl,
  boundaryGeojsonUrl = "",
  zones,
  hotspots,
  selectedZoneId,
  overlay,
  onSelect,
}: ZoneBaseMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MaplibreMap | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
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
        const [maplibre, pmtiles] = await Promise.all([
          import("maplibre-gl"),
          import("pmtiles"),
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

        instance.on("load", () => {
          if (cancelled) return;
          instance.addSource("zones", { type: "geojson", data: EMPTY_FC });
          instance.addLayer({
            id: "zones-fill",
            type: "fill",
            source: "zones",
            paint: {
              "fill-color": zoneFillColor(selectedZoneId, overlay),
              "fill-opacity": 0.28,
            },
          });
          instance.addLayer({
            id: "zones-line",
            type: "line",
            source: "zones",
            paint: {
              "line-color": zoneLineColor(selectedZoneId),
              "line-width": [
                "case",
                ["==", ["get", "zoneId"], selectedZoneId ?? ""],
                3,
                1.5,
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
          instance.on("click", "zones-fill", (e: MapLayerMouseEvent) => {
            const id = e.features?.[0]?.properties?.["zoneId"];
            if (typeof id === "string") onSelectRef.current(id);
          });
          instance.on("mouseenter", "zones-fill", () => {
            instance.getCanvas().style.cursor = "pointer";
          });
          instance.on("mouseleave", "zones-fill", () => {
            instance.getCanvas().style.cursor = "";
          });
          if (!metadataFailed && !fatalError) setStatus("ready");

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
    }
    if (map.getLayer("zones-line")) {
      map.setPaintProperty("zones-line", "line-color", zoneLineColor(selectedZoneId));
      map.setPaintProperty("zones-line", "line-width", [
        "case",
        ["==", ["get", "zoneId"], selectedZoneId ?? ""],
        3,
        1.5,
      ]);
    }
  }, [selectedZoneId, overlay, status]);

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
          Base map unavailable ({message}). Check NEXT_PUBLIC_INDIA_PMTILES_URL and the R2 bucket CORS/range access.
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
