"use client";
// Super Admin Google Maps Platform India-SKU usage & cost API (migration 0257).
// Every number comes from the gateway; the console never invents a price or a sample.
import { remote } from "./http";

export interface MapsBillingSettings {
  usdToInrRate: number;
  gstPercent: number;
  monthlyBudgetAlertInr: number;
  hardCapEnabled: boolean;
  hardCapInr: number;
  updatedBy?: string;
  updatedAt?: string;
}

export interface MapsSkuPricing {
  skuKey: string;
  displayName: string;
  googleSkuId?: string;
  category: "essentials" | "pro" | "enterprise" | "zero_cost";
  billableUnit: string;
  freeCap: number;
  tier1Limit: number;
  tier1UsdPer1k: number;
  tier2UsdPer1k: number;
  sortOrder: number;
}

export interface MapsSkuSummary extends MapsSkuPricing {
  events: number;
  billedUnits: number;
  failedEvents: number;
  cacheHits: number;
  externalLinks: number;
  fallbacks: number;
  freeCapUsedPercent: number;
  cost: {
    billableUnits: number;
    tier1Units: number;
    tier2Units: number;
    costUsd: number;
    costInrPreTax: number;
    costInrWithGst: number;
  };
  projectedUsd: number;
  projectedInrWithGst: number;
  alert: boolean;
  alertText?: string;
}

export interface MapsFeatureRow {
  EventType: string;
  Events: number;
  Units: number;
  Failed: number;
}

export interface MapsZoneRow {
  ZoneID: string;
  Events: number;
  Units: number;
}

export interface MapsDailyRow {
  Day: string;
  Units: number;
  USD: number;
}

export interface MapsTopOrderRow {
  OrderID: string;
  Events: number;
  Units: number;
}

export interface MapsUsageSummary {
  month: string;
  periodLabel: string;
  resetAt: string;
  settings: MapsBillingSettings;
  totals: {
    accruedUsd: number;
    accruedInr: number;
    accruedInrWithGst: number;
    projectedUsd: number;
    projectedInrWithGst: number;
    billableEvents: number;
    billableUnits: number;
    failedEvents: number;
    savedInr: number;
    cacheHits: number;
    externalLinks: number;
    freeCapAlerts: number;
  };
  skus: MapsSkuSummary[];
  features: MapsFeatureRow[];
  zones: MapsZoneRow[];
  daily: MapsDailyRow[];
  topOrders: MapsTopOrderRow[];
  alerts: string[];
}

export function getMapsUsage(month: string) {
  return remote.get<MapsUsageSummary>("/admin/costs/maps", { query: { month } });
}

export function saveMapsBillingSettings(input: {
  usdToInrRate?: number;
  gstPercent?: number;
  monthlyBudgetAlertInr?: number;
  hardCapEnabled?: boolean;
  hardCapInr?: number;
}) {
  return remote.put<MapsBillingSettings>("/admin/costs/maps/settings", input);
}

export function updateMapsSkuGoogleId(skuKey: string, googleSkuId: string) {
  return remote.patch<MapsSkuPricing[]>(`/admin/costs/maps/sku/${encodeURIComponent(skuKey)}`, {
    googleSkuId,
  });
}

/** Downloads the reconciliation CSV through the same-origin gateway proxy (portal token attached). */
export async function downloadMapsUsageCsv(month: string): Promise<void> {
  const res = await fetch(
    `/api/gateway/admin/costs/maps/events.csv?month=${encodeURIComponent(month)}`,
    { credentials: "include" },
  );
  if (!res.ok) throw new Error(`CSV export failed (${res.status})`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `maps-usage-${month}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
