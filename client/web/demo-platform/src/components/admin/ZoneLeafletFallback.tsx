"use client";
// The Super Admin zones console map: plain Leaflet 2D on keyless public raster tiles —
// OpenStreetMap (dark mode via a CSS filter on the tile pane only, so zone overlays keep their
// true colours) and Esri World Imagery for Satellite. ZoneBaseMap renders this unconditionally,
// so no WebGL2 is ever needed, and Edit Area painting works natively here: a press (then hold +
// drag) adds or removes the H3 cell under the cursor, exactly as the console asks.
import { useEffect, useRef, useState } from "react";
import type {
  LatLngExpression,
  LayerGroup,
  LeafletMouseEvent,
  Map as LeafletMap,
  TileLayer,
} from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  HEX_DRAFT,
  HEX_HOVER,
  HEX_MIN_ZOOM,
  HOTSPOT_FILL,
  PAINT_MIN_ZOOM,
  SATELLITE_TILE_URL,
  ZONE_MIN_ZOOM,
  cellRing,
  cellsAtResolution,
  collectLabelGroups,
  districtPoints,
  labelVisible,
  statusColor,
  zoneAreaSqKm,
  zoneColor,
  zoneFillColorFor,
  zoneLatLngPolygons,
  zoneLineColorFor,
  zoneStatusLabel,
  type BasemapMode,
  type H3Module,
  type MapLabel,
  type ZoneBaseMapProps,
} from "./zoneMapShared";

/** Keyless OpenStreetMap raster tiles: the Street basemap, and Dark via a tile-pane filter. */
const OSM_TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const OSM_ATTRIBUTION = "© OpenStreetMap contributors";
const ESRI_ATTRIBUTION = "Tiles © Esri";
/** Dark mode filter applied to the tile pane only — overlays and labels keep true colours. */
const DARK_TILE_FILTER = "invert(100%) hue-rotate(180deg) brightness(92%) contrast(90%)";

const ZONES_PANE = "zonesPolygonsPane";
const HEX_PANE = "zonesHexPane";
const HOTSPOT_PANE = "zonesHotspotsPane";
const DRAFT_PANE = "zonesDraftPane";
const LABEL_PANE = "zonesLabelsPane";
const DOT_PANE = "zonesDistrictDotsPane";

/** Leaflet module namespace (loaded dynamically so Leaflet never runs during SSR). */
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
  if (mode === "satellite") {
    return L.tileLayer(SATELLITE_TILE_URL, {
      tileSize: 256,
      maxZoom: 19,
      attribution: ESRI_ATTRIBUTION,
    });
  }
  // Dark and Street share the OpenStreetMap tile source; Dark is filtered in CSS below.
  return L.tileLayer(OSM_TILES, {
    maxZoom: 19,
    attribution: OSM_ATTRIBUTION,
  });
}

/**
 * Dark mode is a CSS filter on `.leaflet-tile-pane` only — never the map container — so the
 * translucent zone fills, hex outlines, hotspot dots and labels keep their true colours.
 */
function applyTileFilter(container: HTMLElement | null, mode: BasemapMode): void {
  const pane = container?.querySelector<HTMLElement>(".leaflet-tile-pane");
  if (!pane) return;
  pane.style.filter = mode === "dark" ? DARK_TILE_FILTER : "none";
}

/** One label element as inline-styled HTML, flipping contrast for Street vs Dark/Satellite. */
function labelHtml(
  kind: "state" | "district" | "zone",
  text: string,
  dark: boolean,
  subtext = "",
): string {
  const base =
    "position:absolute;pointer-events:none;user-select:none;white-space:nowrap;" +
    "transform:translate(-50%,-50%);font-family:inherit;text-align:center;";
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
  const counts =
    kind === "district" && subtext
      ? `<span style="display:block;margin-top:1px;font-size:9px;font-weight:500;` +
        `letter-spacing:.02em;opacity:.85;">${escapeHtml(subtext)}</span>`
      : "";
  return (
    `<span style="${base}color:${color};text-shadow:${shadow};${font}">` +
    `<span style="display:block">${escapeHtml(text)}</span>${counts}</span>`
  );
}

/** The 5-field hover tooltip: name + code, status, orders/hr, riders, hex count + km². */
function zoneTooltipHtml(zone: {
  zoneName: string;
  zoneCode: string;
  status: string;
  h3CellCount: number;
  freeRiders: number;
  ridersOnline: number | null;
  ordersPerHour: number;
  resolution: 7 | 8;
}): string {
  const color = statusColor(zone.status);
  const online =
    zone.ridersOnline !== null ? ` · ${zone.ridersOnline} online` : "";
  const area = Math.round(zoneAreaSqKm(zone));
  const code = zone.zoneCode
    ? `<span style="font-family:ui-monospace,monospace;font-size:10px;color:#94a3b8;margin-left:6px">` +
      `${escapeHtml(zone.zoneCode)}</span>`
    : "";
  return (
    `<div><span style="display:inline-block;width:8px;height:8px;border-radius:9999px;` +
    `background:${color};margin-right:6px"></span>` +
    `<span style="font-weight:600">${escapeHtml(zone.zoneName)}</span>${code}</div>` +
    `<div style="margin-top:3px"><span style="display:inline-flex;align-items:center;gap:4px;` +
    `border:1px solid #475569;border-radius:9999px;padding:1px 6px;font-size:10px;color:#e2e8f0">` +
    `<span style="display:inline-block;width:6px;height:6px;border-radius:9999px;` +
    `background:${color}"></span>${escapeHtml(zoneStatusLabel(zone.status))}</span></div>` +
    `<div style="color:#94a3b8">${zone.ordersPerHour} orders/hr</div>` +
    `<div style="color:#94a3b8">${zone.freeRiders} free${online}</div>` +
    `<div style="color:#94a3b8">${zone.h3CellCount} hex · ~${area} km²</div>`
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
/* Leaflet focuses an interactive SVG path on click (tabindex=0) and browsers then draw the
   default focus outline as a stray rectangle over the polygon (the "white box around Lalgudi").
   Drop the outline and any default divIcon box so only the zone fill and boundary remain. */
.leaflet-container .leaflet-interactive:focus,
.leaflet-container .leaflet-interactive:focus-visible,
.leaflet-container .zone-polygon:focus,
.leaflet-container .zone-polygon:focus-visible { outline: none; }
.leaflet-container .leaflet-div-icon,
.leaflet-container .zone-leaflet-label {
  background: transparent !important;
  border: 0 !important;
  box-shadow: none !important;
}
.leaflet-container .leaflet-tooltip.zone-leaflet-tooltip { background: rgba(15, 23, 42, 0.95); }
`;

export function ZoneLeafletFallback({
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
  const mapRef = useRef<LeafletMap | null>(null);
  const leafletRef = useRef<LeafletModule | null>(null);
  const h3Ref = useRef<H3Module | null>(null);
  const tileRef = useRef<TileLayer | null>(null);
  const zonesGroupRef = useRef<LayerGroup | null>(null);
  const hexGroupRef = useRef<LayerGroup | null>(null);
  const hotspotGroupRef = useRef<LayerGroup | null>(null);
  const dotGroupRef = useRef<LayerGroup | null>(null);
  const draftGroupRef = useRef<LayerGroup | null>(null);
  const labelGroupRef = useRef<LayerGroup | null>(null);
  const labelsRef = useRef<MapLabel[]>([]);
  const zonesShownRef = useRef(false);
  const dotsShownRef = useRef(false);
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
  const hexResolutionRef = useRef<number | undefined>(hexResolution);
  hexResolutionRef.current = hexResolution;
  const paintModeRef = useRef(paintMode);
  paintModeRef.current = paintMode;
  const paintEraseRef = useRef(paintErase);
  paintEraseRef.current = paintErase;
  const paintResolutionRef = useRef(paintResolution);
  paintResolutionRef.current = paintResolution;
  const draftCellsRef = useRef<string[]>(draftCells ?? []);
  draftCellsRef.current = draftCells ?? [];
  const onPaintCellRef = useRef(onPaintCell);
  onPaintCellRef.current = onPaintCell;
  /** The H3 cell under the cursor while painting: the next-press preview (emerald or grey). */
  const hoverCellRef = useRef<string | null>(null);
  const basemapRef = useRef<BasemapMode>(basemap);
  basemapRef.current = basemap;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;

  const syncZonesRef = useRef<() => void>(() => {});
  const syncDotsRef = useRef<() => void>(() => {});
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
    let releaseDrag: (() => void) | null = null;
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
          zoomControl: false,
          attributionControl: true,
        });
        L.control.zoom({ position: "bottomright" }).addTo(map);
        mapRef.current = map;

        // Stable panes: district dots under zone fills, zone fills under hex outlines,
        // hotspots above them, draft hexes above hotspots, labels on top. Rebuilding one group
        // never reorders the others.
        for (const [name, zIndex] of [
          [DOT_PANE, "405"],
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
        applyTileFilter(containerRef.current, basemapRef.current);

        dotGroupRef.current = L.layerGroup().addTo(map);
        zonesGroupRef.current = L.layerGroup().addTo(map);
        hexGroupRef.current = L.layerGroup().addTo(map);
        hotspotGroupRef.current = L.layerGroup().addTo(map);
        draftGroupRef.current = L.layerGroup().addTo(map);
        labelGroupRef.current = L.layerGroup().addTo(map);

        const syncZones = () => {
          if (cancelled) return;
          const Lm = leafletRef.current;
          const group = zonesGroupRef.current;
          const current = mapRef.current;
          if (!Lm || !group || !current) return;
          group.clearLayers();
          // Far out (z < 7): no zone polygons — state names and active-district dots only.
          const visible = current.getZoom() >= ZONE_MIN_ZOOM;
          zonesShownRef.current = visible;
          if (!visible) return;
          const sel = selectedIdRef.current;
          const ov = overlayRef.current;
          const painting = paintModeRef.current;
          const borders = ov === "borders";
          for (const zone of zonesRef.current) {
            const polygons = zoneLatLngPolygons(zone);
            if (polygons.length === 0) continue;
            const selected = zone.zoneId === sel;
            const fillColor = zoneFillColorFor(zone, sel, ov);
            const lineColor = zoneLineColorFor(zone, sel, ov);
            const baseFillOpacity = selected ? 0.34 : 0.22;
            const baseWeight = borders ? (selected ? 3 : 1.5) : selected ? 3.5 : 2.5;
            const baseFill = borders ? 0 : painting ? 0.16 : baseFillOpacity;
            const poly = Lm.polygon(polygons as unknown as LatLngExpression[][][], {
              pane: ZONES_PANE,
              color: lineColor,
              weight: baseWeight,
              opacity: 0.95,
              fillColor,
              fillOpacity: baseFill,
              className: "zone-polygon",
              bubblingMouseEvents: false,
            });
            poly.on("click", () => {
              if (paintModeRef.current) return;
              // Blur the SVG path so the browser never leaves a focus outline box over it.
              (poly.getElement() as SVGElement | undefined)?.blur();
              onSelectRef.current(zone.zoneId);
            });
            poly.bindTooltip(
              zoneTooltipHtml({
                zoneName: zone.zoneName,
                zoneCode: zone.zoneCode,
                status: zone.status,
                h3CellCount: zone.h3CellCount,
                freeRiders: zone.freeRiders,
                ridersOnline:
                  typeof zone.ridersOnline === "number" ? zone.ridersOnline : null,
                ordersPerHour:
                  typeof zone.ordersPerHour === "number"
                    ? zone.ordersPerHour
                    : zone.liveOrders,
                resolution: zone.resolution,
              }),
              TOOLTIP_OPTIONS,
            );
            poly.on("mouseover", () => {
              if (paintModeRef.current) return;
              poly.setStyle({
                fillOpacity: borders ? 0 : 0.32,
                weight: borders ? (selected ? 3 : 2) : selected ? 3.5 : 3,
                opacity: 1,
              });
            });
            poly.on("mouseout", () => {
              poly.setStyle({
                fillOpacity: borders ? 0 : paintModeRef.current ? 0.16 : baseFillOpacity,
                weight: baseWeight,
                opacity: 0.95,
              });
            });
            poly.addTo(group);
          }
        };
        syncZonesRef.current = syncZones;

        // Subtle dots for active districts, shown only in the far-out band (z < 7).
        const syncDots = () => {
          if (cancelled) return;
          const Lm = leafletRef.current;
          const group = dotGroupRef.current;
          const current = mapRef.current;
          if (!Lm || !group || !current) return;
          group.clearLayers();
          const visible = current.getZoom() < ZONE_MIN_ZOOM;
          dotsShownRef.current = visible;
          if (!visible) return;
          for (const district of districtPoints(zonesRef.current)) {
            if (district.open <= 0) continue;
            Lm.circleMarker([district.lat, district.lng], {
              pane: DOT_PANE,
              radius: 3,
              color: "#94a3b8",
              weight: 0,
              fillColor: "#94a3b8",
              fillOpacity: 0.5,
              interactive: false,
            }).addTo(group);
          }
        };
        syncDotsRef.current = syncDots;

        const syncHex = () => {
          if (cancelled) return;
          const Lm = leafletRef.current;
          const group = hexGroupRef.current;
          const current = mapRef.current;
          if (!Lm || !group || !current) return;
          group.clearLayers();
          // Hex outlines stay on while Edit Area is painting, even with the hex grid toggled off.
          const visible = Boolean(
            (hexGridRef.current || paintModeRef.current) &&
              current.getZoom() >= HEX_MIN_ZOOM,
          );
          hexShownRef.current = visible;
          if (!visible) return;
          const h3mod = h3Ref.current;
          if (!h3mod) return;
          const sel = selectedIdRef.current;
          const painting = paintModeRef.current;
          const cut = hexResolutionRef.current;
          for (const zone of zonesRef.current) {
            if (!zone.h3Cells || zone.h3Cells.length === 0) continue;
            const color = zoneColor(zone.zoneId, zone.zoneCode);
            const selected = zone.zoneId === sel;
            const fillOpacity = painting ? 0.05 : selected ? 0.32 : 0.22;
            const lineOpacity = painting ? 0.35 : selected ? 0.95 : 0.65;
            const cells =
              cut === undefined || cut === zone.resolution
                ? zone.h3Cells
                : cellsAtResolution(h3mod, zone.h3Cells, cut);
            for (const cell of cells) {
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
          if (!visible) {
            hoverCellRef.current = null;
            return;
          }
          const h3mod = h3Ref.current;
          if (!h3mod) return;
          const drafting = draftCellsRef.current;
          const hover = hoverCellRef.current;
          // The hovered cell is drawn once, as the preview of the next press: emerald when that
          // press will add it, grey when it will remove it (already drafted, or Erase mode).
          const hoverNextAdd =
            hover !== null && !paintEraseRef.current && !drafting.includes(hover);
          const drawCell = (
            cell: string,
            color: string,
            fillOpacity: number,
            weight: number,
          ) => {
            const ring = cellRing(h3mod, cell).map(
              ([lng, lat]) => [lat, lng] as [number, number],
            );
            if (ring.length < 4) return;
            Lm.polygon(ring, {
              pane: DRAFT_PANE,
              color,
              weight,
              opacity: 0.95,
              fillColor: color,
              fillOpacity,
              interactive: false,
            }).addTo(group);
          };
          for (const cell of drafting) {
            if (paintModeRef.current && hover !== null && cell === hover) continue;
            drawCell(cell, HEX_DRAFT, 0.28, 2);
          }
          if (paintModeRef.current && hover !== null) {
            drawCell(
              hover,
              hoverNextAdd ? HEX_DRAFT : HEX_HOVER,
              hoverNextAdd ? 0.28 : 0.16,
              hoverNextAdd ? 2 : 1,
            );
          }
        };
        syncDraftRef.current = syncDraft;

        // Edit Area painting: a press adds / removes the H3 cell under the cursor, and holding the
        // button while dragging paints a strip of neighbours. Shift + drag pans the map instead,
        // so the operator can still move around while painting.
        let dragging = false;
        let draggingAdd = false;
        let lastPainted: string | null = null;

        const paintCellAt = (latlng: { lat: number; lng: number }): string | null => {
          if (!paintModeRef.current) return null;
          const current = mapRef.current;
          const h3mod = h3Ref.current;
          if (!current || !h3mod || current.getZoom() < PAINT_MIN_ZOOM) return null;
          try {
            return h3mod.latLngToCell(latlng.lat, latlng.lng, paintResolutionRef.current);
          } catch {
            return null;
          }
        };

        const setCursor = (value: string) => {
          const current = mapRef.current;
          if (current) current.getContainer().style.cursor = value;
        };

        map.on("mousedown", (raw) => {
          if (!paintModeRef.current) return;
          const e = raw as LeafletMouseEvent;
          const original = e.originalEvent;
          if (original instanceof MouseEvent && original.shiftKey) return;
          const cell = paintCellAt(e.latlng);
          if (!cell) return;
          dragging = true;
          draggingAdd = !paintEraseRef.current && !draftCellsRef.current.includes(cell);
          lastPainted = cell;
          hoverCellRef.current = cell;
          try {
            map.dragging.disable();
          } catch {
            /* dragPan is not essential here */
          }
          syncDraft();
          onPaintCellRef.current?.(cell, draggingAdd);
        });

        const onWindowMouseUp = () => {
          if (!dragging) return;
          dragging = false;
          lastPainted = null;
          try {
            map.dragging.enable();
          } catch {
            /* nothing to re-enable */
          }
        };
        window.addEventListener("mouseup", onWindowMouseUp);
        releaseDrag = () => {
          window.removeEventListener("mouseup", onWindowMouseUp);
          dragging = false;
          lastPainted = null;
        };

        map.on("mousemove", (raw) => {
          if (!paintModeRef.current) return;
          const cell = paintCellAt((raw as LeafletMouseEvent).latlng);
          if (!cell) {
            if (hoverCellRef.current !== null) {
              hoverCellRef.current = null;
              syncDraft();
            }
            return;
          }
          if (dragging && cell !== lastPainted) {
            lastPainted = cell;
            onPaintCellRef.current?.(cell, draggingAdd);
          }
          if (cell === hoverCellRef.current) return;
          hoverCellRef.current = cell;
          setCursor("crosshair");
          syncDraft();
        });

        map.on("mouseout", () => {
          if (!paintModeRef.current) return;
          if (hoverCellRef.current !== null) {
            hoverCellRef.current = null;
            syncDraft();
          }
          setCursor("");
        });

        const applyLabelVisibility = () => {
          const current = mapRef.current;
          if (!current) return;
          const z = current.getZoom();
          const painting = paintModeRef.current;
          // Zoom-tiered collision culling: the same town name is never drawn twice and two
          // labels never overlap (Lalgudi / Thanjavur / Tiruchirappalli at z8–10). Higher
          // priority labels (state > district > zone) keep their slot; the lower one hides
          // until the operator zooms in enough to separate them.
          const priority = { state: 0, district: 1, zone: 2 } as const;
          const placed: { l: number; t: number; r: number; b: number; text: string }[] = [];
          const ordered = [...labelsRef.current].sort((a, b) => {
            const pa = priority[a.kind] - priority[b.kind];
            return pa !== 0 ? pa : (a.text ?? "").localeCompare(b.text ?? "");
          });
          for (const label of ordered) {
            const show = labelVisible(label.kind, z, painting);
            if (!show) {
              label.el.style.display = "none";
              continue;
            }
            const latlng = label.marker.getLatLng?.();
            if (!latlng) {
              label.el.style.display = "block";
              continue;
            }
            const point = current.latLngToContainerPoint([latlng.lat, latlng.lng]);
            const text = (label.text ?? label.el.textContent ?? "").trim();
            const width = Math.max(36, text.length * 6.2 + 8);
            const height = label.kind === "district" ? 24 : 14;
            const rect = {
              l: point.x - width / 2,
              t: point.y - height / 2,
              r: point.x + width / 2,
              b: point.y + height / 2,
              text,
            };
            const collides = placed.some((p) => {
              const overlaps =
                rect.l < p.r && rect.r > p.l && rect.t < p.b && rect.b > p.t;
              if (!overlaps) return false;
              // Exact duplicate town names are culled even slightly farther apart; two
              // different names only yield when their label boxes overlap.
              return p.text === rect.text || overlaps;
            });
            if (collides) {
              label.el.style.display = "none";
              continue;
            }
            label.el.style.display = "block";
            placed.push(rect);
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
              // Districts carry their compact live counts, hidden when the district has no open zone.
              const subtext =
                kind === "district" && item.open > 0
                  ? `${item.open} open · ${item.off} off`
                  : "";
              const icon = Lm.divIcon({
                className: "zone-leaflet-label",
                html: labelHtml(kind, item.text, dark, subtext),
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
              labelsRef.current.push({ kind, el, marker, text: item.text });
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
          const showZones = z >= ZONE_MIN_ZOOM;
          const showDots = !showZones;
          if (showZones !== zonesShownRef.current) syncZones();
          if (showDots !== dotsShownRef.current) syncDots();
          const showHex = Boolean(
            (hexGridRef.current || paintModeRef.current) && z >= HEX_MIN_ZOOM,
          );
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
          // Dark mode filters the tile pane only, so overlays and labels keep true colours.
          applyTileFilter(containerRef.current, mode);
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
        syncDots();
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
        console.warn("Zone map unavailable:", err);
      }
    })();

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      syncZonesRef.current = () => {};
      syncDotsRef.current = () => {};
      syncHexRef.current = () => {};
      syncHotspotsRef.current = () => {};
      syncDraftRef.current = () => {};
      syncLabelsRef.current = () => {};
      applyZoomRef.current = () => {};
      applyBasemapRef.current = () => {};
      releaseDrag?.();
      hoverCellRef.current = null;
      for (const label of labelsRef.current) label.marker.remove();
      labelsRef.current = [];
      h3Ref.current = null;
      leafletRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
      tileRef.current = null;
      zonesGroupRef.current = null;
      dotGroupRef.current = null;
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
    syncDotsRef.current();
    syncHexRef.current();
    syncLabelsRef.current();
  }, [zones, selectedZoneId, overlay, paintMode, status]);

  useEffect(() => {
    if (status !== "ready") return;
    syncHexRef.current();
  }, [hexGrid, hexResolution, status]);

  useEffect(() => {
    if (status !== "ready") return;
    syncHotspotsRef.current();
  }, [hotspots, status]);

  useEffect(() => {
    if (status !== "ready") return;
    // Leaving paint mode drops the hover preview and the crosshair cursor it painted on the map.
    if (!paintMode) {
      hoverCellRef.current = null;
      const current = mapRef.current;
      if (current) current.getContainer().style.cursor = "";
    }
    syncDraftRef.current();
    applyZoomRef.current();
  }, [paintMode, paintErase, draftCells, status]);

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
          Loading map…
        </div>
      ) : null}
      {status === "error" ? (
        <div className="absolute inset-0 flex items-center justify-center bg-[#080d1a] px-6 text-center text-[12px] text-amber-300">
          Map unavailable ({message}).
        </div>
      ) : null}
    </div>
  );
}
