"use client";
// Leaflet 2D fallback for the Super Admin zones console. Mounted by ZoneBaseMap only when the
// browser has no WebGL2 (or MapLibre GL refuses to start), so operators never hit a dead
// "WebGL2 is required" wall. It renders the same zone polygons, hex partition, hotspots and
// progressive labels on keyless public raster tiles (CARTO dark/light, Esri World Imagery).
// Paint mode is view-only here: the draft cells render as outlines, with no press handlers.
import { useEffect, useRef, useState } from "react";
import type {
  LatLngExpression,
  LayerGroup,
  Map as LeafletMap,
  TileLayer,
} from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  HEX_DRAFT,
  HEX_MIN_ZOOM,
  HOTSPOT_FILL,
  PAINT_MIN_ZOOM,
  SATELLITE_TILE_URL,
  cellRing,
  collectLabelGroups,
  labelVisible,
  zoneColor,
  zoneFillColorFor,
  zoneLatLngPolygons,
  zoneLineColorFor,
  type BasemapMode,
  type H3Module,
  type MapLabel,
  type ZoneBaseMapProps,
} from "./zoneMapShared";

const CARTO_DARK_TILES =
  "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png";
const CARTO_STREET_TILES =
  "https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png";
const CARTO_ATTRIBUTION = "© OpenStreetMap contributors © CARTO";
const ESRI_ATTRIBUTION = "Tiles © Esri";

const ZONES_PANE = "zonesPolygonsPane";
const HEX_PANE = "zonesHexPane";
const HOTSPOT_PANE = "zonesHotspotsPane";
const DRAFT_PANE = "zonesDraftPane";
const LABEL_PANE = "zonesLabelsPane";

/** Leaflet module namespace (loaded dynamically — never statically on the WebGL2 path). */
type LeafletModule = typeof import("leaflet");

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch,
  );
}

/** Keyless public raster tiles matching the Dark | Street | Satellite console modes. */
function makeTileLayer(L: LeafletModule, mode: BasemapMode): TileLayer {
  if (mode === "street") {
    return L.tileLayer(CARTO_STREET_TILES, {
      subdomains: "abcd",
      maxZoom: 19,
      attribution: CARTO_ATTRIBUTION,
    });
  }
  if (mode === "satellite") {
    return L.tileLayer(SATELLITE_TILE_URL, {
      tileSize: 256,
      maxZoom: 19,
      attribution: ESRI_ATTRIBUTION,
    });
  }
  return L.tileLayer(CARTO_DARK_TILES, {
    subdomains: "abcd",
    maxZoom: 19,
    attribution: CARTO_ATTRIBUTION,
  });
}

/** One label element as inline-styled HTML, flipping contrast for Street vs Dark/Satellite. */
function labelHtml(kind: "state" | "district" | "zone", text: string, dark: boolean): string {
  const base =
    "position:absolute;pointer-events:none;user-select:none;white-space:nowrap;" +
    "transform:translate(-50%,-50%);font-family:inherit;";
  const color = dark ? "#e2e8f0" : "#0f172a";
  const shadow = dark
    ? "0 1px 3px rgba(2,6,23,.95),0 0 1px rgba(2,6,23,.95)"
    : "0 1px 2px rgba(255,255,255,.95),0 0 1px rgba(255,255,255,.95)";
  const font =
    kind === "state"
      ? "font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;"
      : kind === "district"
        ? "font-size:10px;font-weight:600;letter-spacing:.02em;"
        : "font-size:10px;font-weight:600;letter-spacing:.01em;";
  return `<span style="${base}color:${color};text-shadow:${shadow};${font}">${escapeHtml(text)}</span>`;
}

function zoneTooltipHtml(zone: {
  zoneName: string;
  districtName: string;
  status: string;
  h3CellCount: number;
  freeRiders: number;
  liveOrders: number;
  zoneId: string;
  zoneCode: string;
}): string {
  const color = zoneColor(zone.zoneId, zone.zoneCode);
  const district = zone.districtName
    ? `<span style="color:#94a3b8"> · ${escapeHtml(zone.districtName)}</span>`
    : "";
  return (
    `<div><span style="display:inline-block;width:8px;height:8px;border-radius:9999px;` +
    `background:${color};margin-right:6px"></span>` +
    `<span style="font-weight:600">${escapeHtml(zone.zoneName)}</span>${district}</div>` +
    `<div style="margin-top:2px;color:#94a3b8">${zone.h3CellCount} hex · ` +
    `${zone.freeRiders} free · ${zone.liveOrders} orders · ${escapeHtml(zone.status)}</div>`
  );
}

const TOOLTIP_OPTIONS = {
  sticky: true,
  direction: "top" as const,
  className: "zone-leaflet-tooltip",
  opacity: 1,
};

const FALLBACK_CSS = `
.zone-leaflet-label { background: transparent; border: 0; }
.zone-leaflet-tooltip {
  background: rgba(15, 23, 42, 0.95);
  color: #e2e8f0;
  border: 1px solid #475569;
  border-radius: 6px;
  padding: 6px 10px;
  font-size: 11px;
  line-height: 1.35;
  box-shadow: 0 8px 24px rgba(2, 6, 23, 0.45);
}
.zone-leaflet-tooltip.leaflet-tooltip-top::before { border-top-color: #475569; }
.zone-leaflet-tooltip.leaflet-tooltip-bottom::before { border-bottom-color: #475569; }
.zone-leaflet-tooltip.leaflet-tooltip-left::before { border-left-color: #475569; }
.zone-leaflet-tooltip.leaflet-tooltip-right::before { border-right-color: #475569; }
`;

export function ZoneLeafletFallback({
  zones,
  hotspots,
  selectedZoneId,
  overlay,
  onSelect,
  onZoomChange,
  hexGrid = true,
  paintMode = false,
  draftCells,
  basemap = "dark",
}: ZoneBaseMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const leafletRef = useRef<LeafletModule | null>(null);
  const h3Ref = useRef<H3Module | null>(null);
  const tileRef = useRef<TileLayer | null>(null);
  const zonesGroupRef = useRef<LayerGroup | null>(null);
  const hexGroupRef = useRef<LayerGroup | null>(null);
  const hotspotGroupRef = useRef<LayerGroup | null>(null);
  const draftGroupRef = useRef<LayerGroup | null>(null);
  const labelGroupRef = useRef<LayerGroup | null>(null);
  const labelsRef = useRef<MapLabel[]>([]);
  const hexShownRef = useRef(false);
  const draftShownRef = useRef(false);

  const zonesRef = useRef(zones);
  zonesRef.current = zones;
  const hotspotsRef = useRef(hotspots);
  hotspotsRef.current = hotspots;
  const selectedIdRef = useRef<string | null>(selectedZoneId);
  selectedIdRef.current = selectedZoneId;
  const overlayRef = useRef(overlay);
  overlayRef.current = overlay;
  const hexGridRef = useRef(hexGrid);
  hexGridRef.current = hexGrid;
  const paintModeRef = useRef(paintMode);
  paintModeRef.current = paintMode;
  const draftCellsRef = useRef<string[]>(draftCells ?? []);
  draftCellsRef.current = draftCells ?? [];
  const basemapRef = useRef<BasemapMode>(basemap);
  basemapRef.current = basemap;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;

  const syncZonesRef = useRef<() => void>(() => {});
  const syncHexRef = useRef<() => void>(() => {});
  const syncHotspotsRef = useRef<() => void>(() => {});
  const syncDraftRef = useRef<() => void>(() => {});
  const syncLabelsRef = useRef<() => void>(() => {});
  const applyZoomRef = useRef<() => void>(() => {});
  const applyBasemapRef = useRef<(mode: BasemapMode) => void>(() => {});

  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let cancelled = false;
    let resizeObserver: ResizeObserver | null = null;
    setStatus("loading");
    setMessage("");

    (async () => {
      try {
        const [leafletModule, h3] = await Promise.all([
          import("leaflet"),
          import("h3-js").catch(() => null),
        ]);
        if (cancelled || !containerRef.current) return;
        // leaflet is a UMD/CJS package: a bundler may expose it on default or the namespace.
        const L = (((leafletModule as unknown as { default?: LeafletModule }).default ??
          leafletModule) as unknown as LeafletModule);
        leafletRef.current = L;
        h3Ref.current = h3;

        const map = L.map(containerRef.current, {
          center: [22.5, 82.8],
          zoom: 5,
          minZoom: 3,
          maxZoom: 16,
          zoomSnap: 0.25,
          zoomDelta: 0.5,
          zoomControl: true,
          attributionControl: true,
        });
        mapRef.current = map;

        // Stable panes: zone fills under hex outlines, hotspots above them, draft hexes above
        // hotspots, labels on top. Rebuilding one group never reorders the others.
        for (const [name, zIndex] of [
          [ZONES_PANE, "410"],
          [HEX_PANE, "420"],
          [HOTSPOT_PANE, "430"],
          [DRAFT_PANE, "440"],
          [LABEL_PANE, "450"],
        ] as const) {
          const pane = map.createPane(name);
          if (pane) {
            pane.style.zIndex = zIndex;
          }
        }

        const tile = makeTileLayer(L, basemapRef.current);
        tile.addTo(map);
        tileRef.current = tile;

        zonesGroupRef.current = L.layerGroup().addTo(map);
        hexGroupRef.current = L.layerGroup().addTo(map);
        hotspotGroupRef.current = L.layerGroup().addTo(map);
        draftGroupRef.current = L.layerGroup().addTo(map);
        labelGroupRef.current = L.layerGroup().addTo(map);

        const syncZones = () => {
          if (cancelled) return;
          const Lm = leafletRef.current;
          const group = zonesGroupRef.current;
          if (!Lm || !group || !mapRef.current) return;
          group.clearLayers();
          const sel = selectedIdRef.current;
          const ov = overlayRef.current;
          const painting = paintModeRef.current;
          for (const zone of zonesRef.current) {
            const polygons = zoneLatLngPolygons(zone);
            if (polygons.length === 0) continue;
            const selected = zone.zoneId === sel;
            const fillColor = zoneFillColorFor(zone, sel, ov);
            const lineColor = zoneLineColorFor(zone, sel, ov);
            const baseFillOpacity = selected ? 0.34 : 0.22;
            const baseWeight = selected ? 3.5 : 2.5;
            const poly = Lm.polygon(polygons as unknown as LatLngExpression[][][], {
              pane: ZONES_PANE,
              color: lineColor,
              weight: baseWeight,
              opacity: 0.95,
              fillColor,
              fillOpacity: painting ? 0.16 : baseFillOpacity,
              className: "zone-polygon",
            });
            poly.on("click", () => {
              if (!paintModeRef.current) onSelectRef.current(zone.zoneId);
            });
            poly.bindTooltip(zoneTooltipHtml(zone), TOOLTIP_OPTIONS);
            poly.on("mouseover", () => {
              if (paintModeRef.current) return;
              poly.setStyle({
                fillOpacity: 0.32,
                weight: selected ? 3.5 : 3,
                opacity: 1,
              });
            });
            poly.on("mouseout", () => {
              poly.setStyle({
                fillOpacity: paintModeRef.current ? 0.16 : baseFillOpacity,
                weight: baseWeight,
                opacity: 0.95,
              });
            });
            poly.addTo(group);
          }
        };
        syncZonesRef.current = syncZones;

        const syncHex = () => {
          if (cancelled) return;
          const Lm = leafletRef.current;
          const group = hexGroupRef.current;
          const current = mapRef.current;
          if (!Lm || !group || !current) return;
          group.clearLayers();
          const visible = Boolean(hexGridRef.current && current.getZoom() >= HEX_MIN_ZOOM);
          hexShownRef.current = visible;
          if (!visible) return;
          const h3mod = h3Ref.current;
          if (!h3mod) return;
          const sel = selectedIdRef.current;
          const painting = paintModeRef.current;
          for (const zone of zonesRef.current) {
            if (!zone.h3Cells || zone.h3Cells.length === 0) continue;
            const color = zoneColor(zone.zoneId, zone.zoneCode);
            const selected = zone.zoneId === sel;
            const fillOpacity = painting ? 0.05 : selected ? 0.32 : 0.22;
            const lineOpacity = painting ? 0.35 : selected ? 0.95 : 0.65;
            for (const cell of zone.h3Cells) {
              // cellRing is [lng, lat]; Leaflet wants [lat, lng].
              const ring = cellRing(h3mod, cell).map(
                ([lng, lat]) => [lat, lng] as [number, number],
              );
              if (ring.length < 4) continue;
              Lm.polygon(ring, {
                pane: HEX_PANE,
                color,
                weight: 1,
                opacity: lineOpacity,
                fillColor: color,
                fillOpacity,
                interactive: false,
              }).addTo(group);
            }
          }
        };
        syncHexRef.current = syncHex;

        const syncHotspots = () => {
          if (cancelled) return;
          const Lm = leafletRef.current;
          const group = hotspotGroupRef.current;
          if (!Lm || !group) return;
          group.clearLayers();
          for (const h of hotspotsRef.current) {
            Lm.circleMarker([h.latitude, h.longitude], {
              pane: HOTSPOT_PANE,
              radius: 5,
              color: "#0f172a",
              weight: 1,
              fillColor: HOTSPOT_FILL,
              fillOpacity: 0.85,
            })
              .bindTooltip(`Missed demand · ${h.hitCount} hits`, TOOLTIP_OPTIONS)
              .addTo(group);
          }
        };
        syncHotspotsRef.current = syncHotspots;

        const syncDraft = () => {
          if (cancelled) return;
          const Lm = leafletRef.current;
          const group = draftGroupRef.current;
          const current = mapRef.current;
          if (!Lm || !group || !current) return;
          group.clearLayers();
          const visible = Boolean(paintModeRef.current && current.getZoom() >= PAINT_MIN_ZOOM);
          draftShownRef.current = visible;
          if (!visible) return;
          const h3mod = h3Ref.current;
          if (!h3mod) return;
          for (const cell of draftCellsRef.current) {
            const ring = cellRing(h3mod, cell).map(
              ([lng, lat]) => [lat, lng] as [number, number],
            );
            if (ring.length < 4) continue;
            Lm.polygon(ring, {
              pane: DRAFT_PANE,
              color: HEX_DRAFT,
              weight: 2,
              opacity: 0.95,
              fillColor: HEX_DRAFT,
              fillOpacity: 0.28,
              interactive: false,
            }).addTo(group);
          }
        };
        syncDraftRef.current = syncDraft;

        const applyLabelVisibility = () => {
          const current = mapRef.current;
          if (!current) return;
          const z = current.getZoom();
          const painting = paintModeRef.current;
          for (const label of labelsRef.current) {
            const show = labelVisible(label.kind, z, painting);
            label.el.style.display = show ? "block" : "none";
          }
        };

        const syncLabels = () => {
          if (cancelled) return;
          const Lm = leafletRef.current;
          const group = labelGroupRef.current;
          if (!Lm || !group) return;
          for (const label of labelsRef.current) label.marker.remove();
          labelsRef.current = [];
          group.clearLayers();
          const dark = basemapRef.current !== "street";
          const { states, districts, zoneLabels } = collectLabelGroups(zonesRef.current);
          for (const [groups, kind] of [
            [states, "state"],
            [districts, "district"],
            [zoneLabels, "zone"],
          ] as const) {
            for (const item of groups.values()) {
              const icon = Lm.divIcon({
                className: "zone-leaflet-label",
                html: labelHtml(kind, item.text, dark),
                iconSize: [0, 0],
              });
              const marker = Lm.marker([item.lat / item.count, item.lng / item.count], {
                icon,
                pane: LABEL_PANE,
                interactive: false,
                keyboard: false,
              }).addTo(group);
              const el = marker.getElement() ?? document.createElement("div");
              if (!marker.getElement()) el.style.display = "none";
              labelsRef.current.push({ kind, el, marker });
            }
          }
          applyLabelVisibility();
        };
        syncLabelsRef.current = syncLabels;

        const applyZoom = () => {
          if (cancelled) return;
          const current = mapRef.current;
          if (!current) return;
          const z = current.getZoom();
          const showHex = Boolean(hexGridRef.current && z >= HEX_MIN_ZOOM);
          if (showHex !== hexShownRef.current) syncHex();
          const showDraft = Boolean(paintModeRef.current && z >= PAINT_MIN_ZOOM);
          if (showDraft !== draftShownRef.current) syncDraft();
          applyLabelVisibility();
        };
        applyZoomRef.current = applyZoom;

        const applyBasemap = (mode: BasemapMode) => {
          if (cancelled) return;
          const Lm = leafletRef.current;
          const current = mapRef.current;
          if (!Lm || !current) return;
          if (tileRef.current) current.removeLayer(tileRef.current);
          const layer = makeTileLayer(Lm, mode);
          layer.addTo(current);
          tileRef.current = layer;
          syncLabels();
        };
        applyBasemapRef.current = applyBasemap;

        const onZoom = () => {
          if (cancelled) return;
          const current = mapRef.current;
          if (!current) return;
          onZoomChangeRef.current?.(current.getZoom());
          applyZoom();
        };
        map.on("zoom", onZoom);
        map.on("zoomend", onZoom);

        syncZones();
        syncHex();
        syncHotspots();
        syncDraft();
        syncLabels();
        applyZoom();

        if (typeof ResizeObserver !== "undefined" && containerRef.current) {
          resizeObserver = new ResizeObserver(() => {
            if (!cancelled) map.invalidateSize();
          });
          resizeObserver.observe(containerRef.current);
        }
        setStatus("ready");
        onZoomChangeRef.current?.(map.getZoom());
      } catch (err) {
        if (cancelled) return;
        const detail = err instanceof Error ? err.message : "Leaflet failed to load";
        setStatus("error");
        setMessage(detail);
        console.warn("Zone 2D fallback map unavailable:", err);
      }
    })();

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      syncZonesRef.current = () => {};
      syncHexRef.current = () => {};
      syncHotspotsRef.current = () => {};
      syncDraftRef.current = () => {};
      syncLabelsRef.current = () => {};
      applyZoomRef.current = () => {};
      applyBasemapRef.current = () => {};
      for (const label of labelsRef.current) label.marker.remove();
      labelsRef.current = [];
      h3Ref.current = null;
      leafletRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
      tileRef.current = null;
      zonesGroupRef.current = null;
      hexGroupRef.current = null;
      hotspotGroupRef.current = null;
      draftGroupRef.current = null;
      labelGroupRef.current = null;
    };
    // Map instance is created once per mount; zone data flows through the source effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Zone polygons, hex partition and labels rebuild when the zone data, selection or paint mode
  // changes; the map instance itself is never rebuilt.
  useEffect(() => {
    if (status !== "ready") return;
    syncZonesRef.current();
    syncHexRef.current();
    syncLabelsRef.current();
  }, [zones, selectedZoneId, overlay, paintMode, status]);

  useEffect(() => {
    if (status !== "ready") return;
    syncHexRef.current();
  }, [hexGrid, status]);

  useEffect(() => {
    if (status !== "ready") return;
    syncHotspotsRef.current();
  }, [hotspots, status]);

  useEffect(() => {
    if (status !== "ready") return;
    syncDraftRef.current();
    applyZoomRef.current();
  }, [paintMode, draftCells, status]);

  // Basemap swaps replace the raster tile layer in place; zones, hexes and listeners stay.
  useEffect(() => {
    if (status !== "ready") return;
    applyBasemapRef.current(basemap);
  }, [basemap, status]);

  return (
    <div className="relative h-[520px] w-full overflow-hidden bg-[#080d1a]">
      <style>{FALLBACK_CSS}</style>
      <div ref={containerRef} className="h-full w-full" />
      {status === "loading" ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[#080d1a]/70 text-[12px] text-slate-300">
          Loading 2D fallback map…
        </div>
      ) : null}
      {status === "error" ? (
        <div className="absolute inset-0 flex items-center justify-center bg-[#080d1a] px-6 text-center text-[12px] text-amber-300">
          2D fallback map unavailable ({message}).
        </div>
      ) : null}
      {paintMode && status === "ready" ? (
        <div className="pointer-events-none absolute bottom-3 left-3 rounded-full border border-amber-500/40 bg-slate-900/90 px-2.5 py-1 text-[11px] text-amber-200">
          Hex painting needs WebGL2 — the grid is view-only in this fallback
        </div>
      ) : null}
    </div>
  );
}
