"use client";
// Keyless 2D OpenStreetMap pin map: Leaflet on direct OSM raster tiles. It never touches WebGL,
// so it renders in every browser (the old iframe embed failed wherever WebGL was unavailable).
// to display this map"). Omit `onChange` for a read-only pin (order tracking / rider location);
// pass it and the pin drags and clicks move it — both call back with the rounded pair.
import { useEffect, useRef, useState } from "react";
import "leaflet/dist/leaflet.css";

const OSM_TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

/** Shop pin detail matches the 17-zoom OpenStreetMap link the console already offers. */
const DEFAULT_ZOOM = 16;
/** The gateway stores six decimals; round every drag / click so the fields never get noisy. */
const COORDINATE_DECIMALS = 6;

type LeafletModule = typeof import("leaflet");
type LeafletMap = import("leaflet").Map;
type LeafletMarker = import("leaflet").Marker;
type LeafletMouseEvent = import("leaflet").LeafletMouseEvent;

function roundCoordinate(value: number): number {
  return Number(value.toFixed(COORDINATE_DECIMALS));
}

/** Inline-SVG pin: a divIcon needs no image asset, so no broken marker sprite can ever show. */
function pinIcon(L: LeafletModule): import("leaflet").DivIcon {
  return L.divIcon({
    className: "osm-leaflet-pin text-primary",
    html:
      '<svg width="26" height="36" viewBox="0 0 26 36" fill="none" aria-hidden="true">' +
      '<path d="M13 0C5.82 0 0 5.82 0 13c0 9.1 11.06 21.5 12.14 22.72a1.15 1.15 0 0 0 ' +
      '1.72 0C14.94 34.5 26 22.1 26 13 26 5.82 20.18 0 13 0Z" fill="currentColor"/>' +
      '<circle cx="13" cy="13" r="5" fill="white"/></svg>',
    iconSize: [26, 36],
    iconAnchor: [13, 34],
  });
}

export interface OsmLeafletPinMapProps {
  latitude: number;
  longitude: number;
  /** Drag / click-to-move; omitted renders a read-only pin. */
  onChange?: (latitude: number, longitude: number) => void;
  zoom?: number;
  /** Wrapper classes — must carry a height (h-48, h-64, …) so Leaflet can size the map. */
  className?: string;
  /** Accessible name for the map region. */
  label?: string;
}

export function OsmLeafletPinMap({
  latitude,
  longitude,
  onChange,
  zoom = DEFAULT_ZOOM,
  className = "h-48 w-full",
  label = "Location map",
}: OsmLeafletPinMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const markerRef = useRef<LeafletMarker | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const draggingRef = useRef(false);
  // The map is created once per mount from the first pair; later pairs flow through the effect.
  const initialRef = useRef({ latitude, longitude, zoom });
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let cancelled = false;
    let resizeObserver: ResizeObserver | null = null;
    (async () => {
      try {
        const imported = await import("leaflet");
        // leaflet is a UMD/CJS package: a bundler may expose it on default or the namespace.
        const L = (((imported as unknown as { default?: LeafletModule }).default ??
          imported) as unknown as LeafletModule);
        const container = containerRef.current;
        if (cancelled || !container) return;
        const start = initialRef.current;
        const map = L.map(container, {
          center: [start.latitude, start.longitude],
          zoom: start.zoom,
          minZoom: 2,
          maxZoom: 19,
          zoomSnap: 0.5,
          zoomDelta: 0.5,
          zoomControl: true,
          attributionControl: true,
          // Small embedded map: the page keeps its scroll, the +/- control zooms.
          scrollWheelZoom: false,
        });
        mapRef.current = map;
        L.tileLayer(OSM_TILES, { maxZoom: 19, attribution: OSM_ATTRIBUTION }).addTo(map);

        const marker = L.marker([start.latitude, start.longitude], {
          icon: pinIcon(L),
          draggable: Boolean(onChangeRef.current),
          keyboard: false,
        }).addTo(map);
        markerRef.current = marker;

        marker.on("dragstart", () => {
          draggingRef.current = true;
        });
        marker.on("dragend", () => {
          draggingRef.current = false;
          const next = marker.getLatLng();
          const lat = roundCoordinate(next.lat);
          const lng = roundCoordinate(next.lng);
          marker.setLatLng([lat, lng]);
          onChangeRef.current?.(lat, lng);
        });
        map.on("click", (raw) => {
          if (!onChangeRef.current) return;
          const e = raw as LeafletMouseEvent;
          const lat = roundCoordinate(e.latlng.lat);
          const lng = roundCoordinate(e.latlng.lng);
          marker.setLatLng([lat, lng]);
          onChangeRef.current(lat, lng);
        });

        if (typeof ResizeObserver !== "undefined") {
          resizeObserver = new ResizeObserver(() => {
            if (!cancelled) map.invalidateSize();
          });
          resizeObserver.observe(container);
        }
        setStatus("ready");
      } catch (err) {
        if (cancelled) return;
        setStatus("error");
        setMessage(err instanceof Error ? err.message : "Leaflet failed to load");
        console.warn("OSM pin map unavailable:", err);
      }
    })();

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      markerRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, []);

  // Pairs typed into the latitude / longitude fields (or read from this device) move the pin;
  // a drag never fights the fields because the drag already committed the same rounded pair.
  useEffect(() => {
    const map = mapRef.current;
    const marker = markerRef.current;
    if (!map || !marker || draggingRef.current) return;
    const current = marker.getLatLng();
    if (Math.abs(current.lat - latitude) < 1e-7 && Math.abs(current.lng - longitude) < 1e-7) {
      return;
    }
    marker.setLatLng([latitude, longitude]);
    // Follow the pin only when it left the view — never pan the map on every keystroke.
    if (!map.getBounds().contains([latitude, longitude])) map.panTo([latitude, longitude]);
  }, [latitude, longitude, status]);

  // Read-only maps (order tracking) keep the pin fixed; editable ones drag it.
  useEffect(() => {
    const marker = markerRef.current;
    if (!marker) return;
    if (onChange) marker.dragging?.enable();
    else marker.dragging?.disable();
  }, [onChange, status]);

  return (
    <div className={`relative overflow-hidden ${className}`}>
      <div
        ref={containerRef}
        className="h-full w-full"
        role="region"
        aria-label={label}
      />
      {status === "loading" ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-muted/60 text-[11px] text-muted-foreground">
          Loading map…
        </div>
      ) : null}
      {status === "error" ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-muted px-4 text-center text-[11px] text-muted-foreground">
          Map unavailable ({message}) — the coordinates above are still correct.
        </div>
      ) : null}
    </div>
  );
}
