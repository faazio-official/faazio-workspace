"use client";
// H3 zone console API. Every call is role-gated server-side: a District Admin is scoped to their
// own district and only a Super Admin can move a zone across districts.
import { remote } from "./http";

export interface AdminZone {
  zoneId: string;
  zoneCode: string;
  zoneName: string;
  districtCode: string;
  districtName: string;
  stateCode: string;
  stateName: string;
  status: "DRAFT" | "SOFT_LAUNCH" | "LIVE" | "PAUSED" | "ARCHIVED";
  resolution: 7 | 8;
  boundaryVersion: number;
  isActive: boolean;
  verticalFoodLive: boolean;
  verticalMartLive: boolean;
  verticalPharmaLive: boolean;
  zoneCashHeadId?: string;
  zoneCashHeadName?: string;
  zoneCashHeadPhone?: string;
  zoneCashHeadUpi?: string;
  pricingOverride?: Record<string, unknown>;
  manualSurgeAmountPaisa: number;
  manualSurgeExpiresAt?: string;
  spilloverEnabled: boolean;
  spilloverWaitSeconds: number;
  neighborZoneIds: string[];
  softLaunchPhones: string[];
  centroidLat?: number;
  centroidLng?: number;
  areaSqKm?: number;
  h3Cells: string[];
  h3CellCount: number;
  /** Outer ring of the largest polygon as [lat, lng] pairs (kept for older payloads). */
  polygon?: [number, number][];
  /** Full multipolygon as [polygon][loop][lat, lng] — inner holes and islands included. */
  multiPolygon?: [number, number][][][];
  liveOrders: number;
  freeRiders: number;
  createdAt: string;
  updatedAt: string;
}

export interface ZoneAggregate {
  districtCode: string;
  districtName: string;
  stateCode: string;
  zoneCount: number;
  liveOrders: number;
}

export interface ZoneListResponse {
  zoom: number;
  mode: "district" | "polygon" | "cells";
  zones: AdminZone[];
  aggregates?: ZoneAggregate[];
}

export interface UnservedHotspot {
  h3Cell: string;
  hitCount: number;
  lastSeenAt: string;
  latitude: number;
  longitude: number;
}

export function listZones(query: {
  zoom?: number;
  districtCode?: string;
  stateCode?: string;
  vertical?: string;
  /** minLng,minLat,maxLng,maxLat — keeps only the zones whose H3 geometry overlaps the view. */
  bbox?: string;
} = {}) {
  return remote.get<ZoneListResponse>("/admin/zones", { query });
}

export function getZone(zoneId: string) {
  return remote.get<AdminZone>(`/admin/zones/${encodeURIComponent(zoneId)}`);
}

export function createZone(input: {
  zoneCode?: string;
  zoneName: string;
  districtCode: string;
  stateCode: string;
  h3Cells?: string[];
  cloneFromZoneId?: string;
  softLaunchOnly?: boolean;
  reason?: string;
}) {
  return remote.post<AdminZone>("/admin/zones", input);
}

export function updateZoneBoundary(
  zoneId: string,
  input: {
    cells: string[];
    expectedVersion?: number;
    allowDisconnected?: boolean;
    reason?: string;
  },
) {
  return remote.put<AdminZone>(`/admin/zones/${encodeURIComponent(zoneId)}/boundary`, input);
}

export function splitZone(
  zoneId: string,
  input: { cells: string[]; zoneName: string; zoneCode?: string; reason?: string },
) {
  return remote.post<{ source: AdminZone; zone: AdminZone }>(
    `/admin/zones/${encodeURIComponent(zoneId)}/split`,
    input,
  );
}

export function mergeZones(input: { fromZoneId: string; toZoneId: string; reason?: string }) {
  return remote.post<AdminZone>("/admin/zones/merge", input);
}

export function rollbackZone(zoneId: string, version: number) {
  return remote.post<AdminZone>(
    `/admin/zones/${encodeURIComponent(zoneId)}/rollback/${version}`,
  );
}

export function setZoneStatus(
  zoneId: string,
  input: { status: AdminZone["status"]; reason?: string },
) {
  return remote.patch<AdminZone>(`/admin/zones/${encodeURIComponent(zoneId)}/status`, input);
}

export function updateZoneControls(
  zoneId: string,
  input: {
    verticalFoodLive?: boolean;
    verticalMartLive?: boolean;
    verticalPharmaLive?: boolean;
    manualSurgeAmountPaisa?: number;
    autoRevertMinutes?: 60 | 120 | 180 | 1440;
    spilloverEnabled?: boolean;
    spilloverWaitSeconds?: number;
    zoneCashHeadId?: string;
    zoneCashHeadName?: string;
    zoneCashHeadPhone?: string;
    zoneCashHeadUpi?: string;
  },
) {
  return remote.patch<AdminZone>(`/admin/zones/${encodeURIComponent(zoneId)}/controls`, input);
}

export async function listUnservedHotspots(bbox = "") {
  return (
    (await remote.get<UnservedHotspot[]>("/admin/zones/unserved-hotspots", {
      query: bbox ? { bbox } : {},
    })) ?? []
  );
}

/** One district's idempotent H3 fill: the target zone and the cells inserted / skipped. */
export interface ZoneAutoGenerateResult {
  districtCode: string;
  zoneId: string;
  cellsCreated: number;
  skippedConflicts: number;
  resolution: number;
}

/** The one-click fill across every active district that still owns a zero-cell zone. */
export interface ZoneAutoGenerateAllResult {
  districtsProcessed: number;
  totalCellsCreated: number;
  skippedConflicts: number;
}

/**
 * POST /admin/districts/{code}/zones/auto-generate: fills the district's zero-cell zone from
 * the optional boundary polygon, else the clean GridDisk patch around the district centroid.
 * Never deletes a manually painted zone or overwrites a zone that has cells unless force=true.
 */
export function autoGenerateDistrictZones(
  districtCode: string,
  input: {
    polygon?: { outerRing: [number, number][]; holes?: [number, number][][] };
    resolution?: 7 | 8;
    k?: number;
    force?: boolean;
  } = {},
) {
  return remote.post<ZoneAutoGenerateResult>(
    `/admin/districts/${encodeURIComponent(districtCode)}/zones/auto-generate`,
    input,
  );
}

/** POST /admin/zones/auto-generate-active (SUPER_ADMIN): fills every district's zero-cell zone. */
export function autoGenerateActiveZones(input: { resolution?: 7 | 8; k?: number } = {}) {
  return remote.post<ZoneAutoGenerateAllResult>("/admin/zones/auto-generate-active", input);
}
