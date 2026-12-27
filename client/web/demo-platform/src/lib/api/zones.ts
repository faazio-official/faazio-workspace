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
  slotCapacity?: number;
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
  /** Rolling 60-minute orders placed in this zone (cancelled excluded) — the orders/hr rate. */
  ordersPerHour: number;
  /** Riders online in this zone (status ACTIVE), free or carrying a job. */
  ridersOnline: number;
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
    slotCapacity?: number;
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

/** One district the one-click fill could not complete (no centroid, a DB error or a timeout). */
export interface ZoneAutoGenerateFailure {
  districtCode: string;
  reason: string;
}

/** The one-click fill across every active district that still owns a zero-cell zone. */
export interface ZoneAutoGenerateAllResult {
  districtsProcessed: number;
  totalCellsCreated: number;
  skippedConflicts: number;
  /** How many districts failed; the same districts are listed in `failedDistricts`. */
  failedCount: number;
  /** The districts that still need a manual polygon, each with why it failed. */
  failedDistricts: ZoneAutoGenerateFailure[];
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


/* ------------------------ zone operations (real data only) ------------------------ */

/** One rider of the zone: live load, the job they carry, GPS fix age and COD cash collected. */
export interface ZoneRiderHealth {
  riderId: string;
  fullName: string;
  status: string;
  isAvailable: boolean;
  currentLoad: number;
  maxCapacity: number;
  hubZone?: string;
  activeOrderId?: string;
  /** Age of the last GPS fix in seconds; null when the rider has never pinged. */
  gpsAgeSeconds?: number | null;
  codCollectedPaisa: number;
}

/** One rider's collected COD cash in the zone (no handover ledger exists yet). */
export interface ZoneCODRow {
  riderId: string;
  fullName: string;
  codCollectedPaisa: number;
}

/** One zone edit from the audit trail: status, surge/controls, boundary, create. */
export interface ZoneAuditRow {
  action: string;
  actorId?: string;
  actorRole?: string;
  detail?: string;
  createdAt?: string;
}

/**
 * GET /admin/zones/{zoneId}/health — the zone's live operations read. Every figure comes from a
 * column that already exists: a stage average with no sample in the last two hours is null (the
 * inspector renders "—"), and a count with no rows is a real 0. Guarded by districts.read OR
 * delivery.dispatch.
 */
export interface ZoneHealth {
  zoneId: string;
  zoneCode: string;
  zoneName: string;
  status: AdminZone["status"];
  districtCode: string;
  stateCode: string;
  windowMinutes: number;
  liveOrders: number;
  /** Rolling 60-minute orders placed in this zone (cancelled excluded) — the orders/hr rate. */
  ordersPerHour: number;
  unassignedOrders: number;
  freeRiders: number;
  busyRiders: number;
  /** accepted_at − placed_at, in minutes; null when no sample in the window. */
  o2aMinutes: number | null;
  /** status_date − accepted_at while the order is PACKED; approximate until packed_at exists. */
  kptMinutes: number | null;
  /** pickup arrived_at − delivery_orders.accepted_at, in minutes; null when no sample. */
  fmMinutes: number | null;
  /** delivery_orders.completed_at − pickup completed_at, in minutes; null when no sample. */
  lmMinutes: number | null;
  kptApproximate: boolean;
  cancellations: number;
  cancellationBucketMinutes: number;
  /** Cancellation counts per bucket, oldest first (the last slot is now). */
  cancellationTrend: number[];
  codCollectedPaisa: number;
  codHandoverLedgerPending: boolean;
  codByRider: ZoneCODRow[];
  riders: ZoneRiderHealth[];
  history: ZoneAuditRow[];
  generatedAt: string;
}

export function getZoneHealth(zoneId: string, windowMinutes?: number) {
  return remote.get<ZoneHealth>(
    `/admin/zones/${encodeURIComponent(zoneId)}/health`,
    windowMinutes ? { query: { windowMinutes } } : {},
  );
}
