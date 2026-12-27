"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Download, RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/lib/api/http";
import { formatINR, formatNumber } from "@/lib/format";
import {
  downloadMapsUsageCsv,
  getMapsUsage,
  saveMapsBillingSettings,
  updateMapsSkuGoogleId,
  type MapsSkuSummary,
  type MapsUsageSummary,
} from "@/lib/api/mapsBilling";

/** Current billing month in Google's US Pacific calendar (YYYY-MM). */
function pacificMonth(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "2-digit",
    })
      .format(new Date())
      .slice(0, 7);
  } catch {
    return new Date().toISOString().slice(0, 7);
  }
}

function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.message || err.code;
  return err instanceof Error ? err.message : "Could not load Maps usage";
}

function usd(value: number): string {
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
}

const CATEGORY_LABEL: Record<string, string> = {
  essentials: "Essentials",
  pro: "Pro",
  enterprise: "Enterprise",
  zero_cost: "₹0 bucket",
};

export default function MapsCostsPage() {
  const [month, setMonth] = useState(pacificMonth);
  const [data, setData] = useState<MapsUsageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [form, setForm] = useState({
    usdToInrRate: "92.39",
    gstPercent: "18",
    monthlyBudgetAlertInr: "0",
    hardCapEnabled: false,
    hardCapInr: "0",
  });
  const [skuDrafts, setSkuDrafts] = useState<Record<string, string>>({});

  const load = useCallback(
    async (nextMonth = month) => {
      setLoading(true);
      setError(null);
      try {
        const res = await getMapsUsage(nextMonth);
        setData(res);
        setForm({
          usdToInrRate: String(res.settings.usdToInrRate),
          gstPercent: String(res.settings.gstPercent),
          monthlyBudgetAlertInr: String(res.settings.monthlyBudgetAlertInr),
          hardCapEnabled: res.settings.hardCapEnabled,
          hardCapInr: String(res.settings.hardCapInr),
        });
      } catch (err) {
        setData(null);
        setError(errorText(err));
      } finally {
        setLoading(false);
      }
    },
    [month],
  );

  useEffect(() => {
    void load(month);
  }, [load, month]);

  const maxDaily = useMemo(
    () => Math.max(1, ...(data?.daily ?? []).map((d) => d.Units)),
    [data],
  );

  async function saveSettings() {
    setSaving(true);
    try {
      await saveMapsBillingSettings({
        usdToInrRate: Number(form.usdToInrRate),
        gstPercent: Number(form.gstPercent),
        monthlyBudgetAlertInr: Number(form.monthlyBudgetAlertInr),
        hardCapEnabled: form.hardCapEnabled,
        hardCapInr: Number(form.hardCapInr),
      });
      toast.success("Maps billing settings saved");
      await load(month);
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  async function exportCsv() {
    setExporting(true);
    try {
      await downloadMapsUsageCsv(month);
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setExporting(false);
    }
  }

  async function saveSkuId(sku: MapsSkuSummary) {
    const value = skuDrafts[sku.skuKey] ?? sku.googleSkuId ?? "";
    try {
      await updateMapsSkuGoogleId(sku.skuKey, value);
      toast.success(`${sku.displayName} SKU id saved`);
      await load(month);
    } catch (err) {
      toast.error(errorText(err));
    }
  }

  return (
    <div className="space-y-4 p-4 md:p-6">
      <PageHeader
        title="Maps usage & cost"
        description="Google Maps Platform India-SKU calls, free-cap burn and projected month-end spend."
      />

      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-card p-3">
        <div>
          <Label htmlFor="maps-month" className="text-[11px] text-muted-foreground">
            Billing month (US Pacific)
          </Label>
          <Input
            id="maps-month"
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="mt-1 w-[160px]"
          />
        </div>
        <Button variant="outline" size="sm" onClick={() => void load(month)} disabled={loading}>
          <RefreshCw className="mr-1.5 size-3.5" /> Refresh
        </Button>
        <Button variant="outline" size="sm" onClick={() => void exportCsv()} disabled={exporting}>
          <Download className="mr-1.5 size-3.5" /> {exporting ? "Exporting…" : "Export CSV"}
        </Button>
        <p className="max-w-md text-[11px] leading-snug text-muted-foreground">
          Google resets free caps on the 1st at midnight US Pacific Time (~12:30–13:30 IST).{" "}
          {data?.resetAt ? `Next reset: ${new Date(data.resetAt).toLocaleString()}.` : ""}
        </p>
      </div>

      {data && data.alerts.length > 0 ? (
        <ul className="space-y-1 rounded-lg border border-warning/40 bg-warning/10 p-3 text-[12px]">
          {data.alerts.map((alert) => (
            <li key={alert}>{alert}</li>
          ))}
        </ul>
      ) : null}

      <DataShell
        loading={loading}
        error={error}
        isEmpty={!loading && !error && (data?.skus.length ?? 0) === 0}
        empty={
          <EmptyState
            title="No usage recorded this month"
            description="Google Maps calls appear here as soon as the gateway or an app records one."
          />
        }
      >
        {data ? (
          <>
            <KpiStrip
              items={[
                {
                  label: "Projected month-end (incl. GST)",
                  value: formatINR(Math.round(data.totals.projectedInrWithGst * 100)),
                  info: "Month-to-date spend scaled to month end at the current US Pacific billing day.",
                },
                {
                  label: "Projected month-end (USD)",
                  value: usd(data.totals.projectedUsd),
                  info: "Google Cloud invoice currency (pre-GST).",
                },
                {
                  label: "Accrued now (incl. GST)",
                  value: formatINR(Math.round(data.totals.accruedInrWithGst * 100)),
                  info: "Billable usage priced with the tiered India SKU rates.",
                },
                {
                  label: "Billable events",
                  value: formatNumber(data.totals.billableEvents),
                  info: "Successful billable calls (failed/timeouts are ₹0).",
                },
                {
                  label: "Est. saved",
                  value: formatINR(Math.round(data.totals.savedInr * 100)),
                  info: "Valkey cache hits, Haversine fallbacks and free external Google Maps deep-links.",
                },
                {
                  label: "Free-tier burn alerts",
                  value: formatNumber(data.totals.freeCapAlerts),
                  info: "SKUs that have exhausted or are about to exhaust their monthly free cap.",
                },
              ]}
            />

            <SectionCard title="Per-SKU breakdown" description={data.periodLabel} bodyClassName="p-0">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[980px] border-collapse text-[12px]">
                  <thead>
                    <tr className="border-b border-border text-left text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
                      <th className="px-3 py-2 font-medium">SKU</th>
                      <th className="px-3 py-2 font-medium">Category</th>
                      <th className="px-3 py-2 font-medium">Free cap (used / cap)</th>
                      <th className="px-3 py-2 font-medium text-right">Billable over cap</th>
                      <th className="px-3 py-2 font-medium text-right">Failed</th>
                      <th className="px-3 py-2 font-medium text-right">USD</th>
                      <th className="px-3 py-2 font-medium text-right">INR incl. GST</th>
                      <th className="px-3 py-2 font-medium text-right">Projected</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.skus.map((sku) => {
                      const editableSku = !sku.googleSkuId;
                      const pct = Math.min(100, Math.max(0, sku.freeCapUsedPercent));
                      return (
                        <tr key={sku.skuKey} className="border-b border-border/60 align-top">
                          <td className="px-3 py-2">
                            <p className="font-medium">{sku.displayName}</p>
                            <p className="font-mono text-[10px] text-muted-foreground">{sku.skuKey}</p>
                            {editableSku ? (
                              <div className="mt-1 flex items-center gap-1">
                                <Input
                                  aria-label={`${sku.displayName} Google SKU id`}
                                  placeholder="Google SKU id (e.g. A1B2-C3D4-E5F6)"
                                  value={skuDrafts[sku.skuKey] ?? sku.googleSkuId ?? ""}
                                  onChange={(e) =>
                                    setSkuDrafts((prev) => ({
                                      ...prev,
                                      [sku.skuKey]: e.target.value,
                                    }))
                                  }
                                  className="h-7 w-[180px] text-[11px]"
                                />
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => void saveSkuId(sku)}
                                >
                                  Save
                                </Button>
                              </div>
                            ) : (
                              <p className="font-mono text-[10px] text-muted-foreground">
                                {sku.googleSkuId}
                              </p>
                            )}
                          </td>
                          <td className="px-3 py-2">{CATEGORY_LABEL[sku.category] ?? sku.category}</td>
                          <td className="px-3 py-2">
                            {sku.freeCap > 0 ? (
                              <>
                                <div className="h-1.5 w-40 overflow-hidden rounded-full bg-muted">
                                  <div
                                    className={
                                      sku.alert
                                        ? "h-full rounded-full bg-warning"
                                        : "h-full rounded-full bg-primary"
                                    }
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                                <p className="num mt-1 text-[11px] text-muted-foreground">
                                  {formatNumber(sku.billedUnits)} / {formatNumber(sku.freeCap)} units
                                  {sku.events > 0 ? ` · ${formatNumber(sku.events)} calls` : ""}
                                </p>
                              </>
                            ) : (
                              <span className="text-muted-foreground">
                                ₹0 bucket · {formatNumber(sku.cacheHits + sku.externalLinks + sku.fallbacks)} events
                              </span>
                            )}
                          </td>
                          <td className="num px-3 py-2 text-right">
                            {formatNumber(sku.cost.billableUnits)}
                          </td>
                          <td className="num px-3 py-2 text-right">{formatNumber(sku.failedEvents)}</td>
                          <td className="num px-3 py-2 text-right">{usd(sku.cost.costUsd)}</td>
                          <td className="num px-3 py-2 text-right">
                            {formatINR(Math.round(sku.cost.costInrWithGst * 100))}
                          </td>
                          <td className="num px-3 py-2 text-right">
                            {formatINR(Math.round(sku.projectedInrWithGst * 100))}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </SectionCard>

            <div className="grid gap-4 lg:grid-cols-2">
              <SectionCard title="Billing settings" bodyClassName="p-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="usd-inr">USD → INR rate</Label>
                    <Input
                      id="usd-inr"
                      type="number"
                      step="0.01"
                      value={form.usdToInrRate}
                      onChange={(e) => setForm((f) => ({ ...f, usdToInrRate: e.target.value }))}
                    />
                  </div>
                  <div>
                    <Label htmlFor="gst">GST %</Label>
                    <Input
                      id="gst"
                      type="number"
                      step="0.01"
                      value={form.gstPercent}
                      onChange={(e) => setForm((f) => ({ ...f, gstPercent: e.target.value }))}
                    />
                  </div>
                  <div>
                    <Label htmlFor="budget">Monthly alert budget (₹)</Label>
                    <Input
                      id="budget"
                      type="number"
                      value={form.monthlyBudgetAlertInr}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, monthlyBudgetAlertInr: e.target.value }))
                      }
                    />
                  </div>
                  <div>
                    <Label htmlFor="cap">Hard cap (₹ incl. GST)</Label>
                    <Input
                      id="cap"
                      type="number"
                      value={form.hardCapInr}
                      onChange={(e) => setForm((f) => ({ ...f, hardCapInr: e.target.value }))}
                    />
                  </div>
                </div>
                <div className="mt-3 flex items-center justify-between">
                  <Label htmlFor="hard-cap">Enable hard cap (skip Google calls above cap)</Label>
                  <Switch
                    id="hard-cap"
                    checked={form.hardCapEnabled}
                    onCheckedChange={(v) => setForm((f) => ({ ...f, hardCapEnabled: v }))}
                  />
                </div>
                <Button className="mt-3" size="sm" onClick={() => void saveSettings()} disabled={saving}>
                  {saving ? "Saving…" : "Save settings"}
                </Button>
              </SectionCard>

              <SectionCard title="Daily usage (billable units)" bodyClassName="p-3">
                {data.daily.length === 0 ? (
                  <p className="text-[12px] text-muted-foreground">No billable calls recorded yet.</p>
                ) : (
                  <div className="flex h-36 items-end gap-1">
                    {data.daily.map((d) => (
                      <div key={d.Day} className="flex flex-1 flex-col items-center gap-1">
                        <div
                          title={`${d.Day}: ${formatNumber(d.Units)} units · ${usd(d.USD)}`}
                          className="w-full rounded-t bg-primary/70"
                          style={{ height: `${Math.max(2, (d.Units / maxDaily) * 120)}px` }}
                        />
                        <span className="num text-[9px] text-muted-foreground">
                          {d.Day.slice(8)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </SectionCard>
            </div>

            <div className="grid gap-4 lg:grid-cols-3">
              <SectionCard title="By feature (event type)" bodyClassName="p-3">
                {data.features.length === 0 ? (
                  <p className="text-[12px] text-muted-foreground">No events yet.</p>
                ) : (
                  <ul className="space-y-1 text-[12px]">
                    {data.features.map((f) => (
                      <li key={f.EventType} className="flex justify-between gap-2">
                        <span className="truncate font-mono text-[11px]">{f.EventType}</span>
                        <span className="num shrink-0">
                          {formatNumber(f.Units)} units
                          {f.Failed > 0 ? ` · ${formatNumber(f.Failed)} failed` : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </SectionCard>
              <SectionCard title="Top zones" bodyClassName="p-3">
                {data.zones.length === 0 ? (
                  <p className="text-[12px] text-muted-foreground">No zoned usage yet.</p>
                ) : (
                  <ul className="space-y-1 text-[12px]">
                    {data.zones.map((z) => (
                      <li key={z.ZoneID || "unzoned"} className="flex justify-between gap-2">
                        <span className="truncate">{z.ZoneID || "Unzoned"}</span>
                        <span className="num shrink-0">{formatNumber(z.Units)} units</span>
                      </li>
                    ))}
                  </ul>
                )}
              </SectionCard>
              <SectionCard title="Top orders (retry/double-dispatch watch)" bodyClassName="p-3">
                {data.topOrders.length === 0 ? (
                  <p className="text-[12px] text-muted-foreground">No order-attributed usage yet.</p>
                ) : (
                  <ul className="space-y-1 text-[12px]">
                    {data.topOrders.map((o) => (
                      <li key={o.OrderID} className="flex justify-between gap-2">
                        <span className="truncate font-mono text-[11px]">{o.OrderID}</span>
                        <span className="num shrink-0">
                          {formatNumber(o.Units)} units · {formatNumber(o.Events)} calls
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </SectionCard>
            </div>
          </>
        ) : null}
      </DataShell>
    </div>
  );
}
