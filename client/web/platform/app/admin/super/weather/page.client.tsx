"use client";

import { useCallback, useEffect, useState } from "react";
import { CloudRain, PauseCircle, Plus, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell } from "@/components/patterns/DataState";
import { formatINR } from "@/lib/api/pricingControl";
import {
  createWeatherOverride,
  getWeatherUsage,
  listWeatherOverrides,
  revertWeatherOverride,
  setLegacyWeatherOverride,
  type WeatherOverride,
  type WeatherUsage,
} from "@/lib/api/pricingControl";

const MODES = ["SAFETY_PAUSE", "MANUAL_OVERRIDE", "AUTO_RULE", "OFF"] as const;

interface OverrideForm {
  districtCode: string;
  h3Cell: string;
  vertical: string;
  mode: (typeof MODES)[number];
  rainFeeRupees: string;
  riderShareBps: string;
  etaPadMinutes: string;
  expiresAt: string;
  reason: string;
}

const EMPTY_FORM: OverrideForm = {
  districtCode: "",
  h3Cell: "",
  vertical: "",
  mode: "MANUAL_OVERRIDE",
  rainFeeRupees: "20",
  riderShareBps: "10000",
  etaPadMinutes: "10",
  expiresAt: "",
  reason: "",
};

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <p className="text-xs text-statement-muted">{label}</p>
      <p className="text-lg font-semibold tabular-nums text-statement-foreground">{value}</p>
    </div>
  );
}

export default function WeatherControlPage() {
  const [usage, setUsage] = useState<WeatherUsage | null>(null);
  const [overrides, setOverrides] = useState<WeatherOverride[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<OverrideForm>(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [legacyOpen, setLegacyOpen] = useState(false);
  const [legacy, setLegacy] = useState({ districtCode: "", raining: true, ttlMinutes: 30 });
  const [revertTarget, setRevertTarget] = useState<WeatherOverride | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [u, rows] = await Promise.all([getWeatherUsage(), listWeatherOverrides()]);
      setUsage(u);
      setOverrides(rows ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load weather control data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const active = overrides.filter((o) => o.active);
  const paused = active.some((o) => o.mode === "SAFETY_PAUSE");

  async function createOverride() {
    if (!form.districtCode.trim() && !form.h3Cell.trim()) {
      toast.error("Enter a district code or an H3 cell.");
      return;
    }
    const payload = {
      districtCode: form.districtCode.trim(),
      ...(form.h3Cell.trim() ? { h3Cell: form.h3Cell.trim() } : {}),
      ...(form.vertical.trim() ? { vertical: form.vertical.trim().toUpperCase() } : {}),
      mode: form.mode,
      rainFeePaisa: Math.round(Number(form.rainFeeRupees) * 100) || 0,
      riderShareBps: Math.round(Number(form.riderShareBps)) || 0,
      etaPadMinutes: Math.round(Number(form.etaPadMinutes)) || 0,
      ...(form.expiresAt ? { expiresAt: new Date(form.expiresAt).toISOString() } : {}),
      reason: form.reason.trim() || "admin weather override",
    };
    setBusy(true);
    try {
      await createWeatherOverride(payload);
      toast.success("Weather override saved");
      setForm(EMPTY_FORM);
      await reload();
    } catch (err) {
      toast.error("Could not save the weather override", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function confirmRevert() {
    if (!revertTarget) return;
    setBusy(true);
    try {
      await revertWeatherOverride(revertTarget.id);
      toast.success("Override reverted");
      setRevertTarget(null);
      await reload();
    } catch (err) {
      toast.error("Could not revert the override", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function saveLegacy() {
    if (!legacy.districtCode.trim()) {
      toast.error("Enter a district code for the manual override.");
      return;
    }
    setBusy(true);
    try {
      await setLegacyWeatherOverride({
        districtCode: legacy.districtCode.trim(),
        raining: legacy.raining,
        ttlMinutes: legacy.ttlMinutes,
      });
      toast.success("Manual rain override set");
      setLegacyOpen(false);
      await reload();
    } catch (err) {
      toast.error("Could not set the manual override", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  const budgetUsedPct = usage && usage.limit > 0 ? Math.round((usage.used / usage.limit) * 100) : 0;

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="fees" />

      <PageHeader
        title="Weather Control"
        description="Annual API budget, live surge overrides and the customer-facing safety pause."
        actions={
          <Button size="sm" variant="outline" onClick={() => setLegacyOpen(true)}>
            <CloudRain className="mr-1.5 size-4" aria-hidden /> Manual rain override
          </Button>
        }
      />

      <DataShell loading={loading} error={error ?? undefined}>
        {paused && (
          <div role="alert" className="mb-4 flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
            <PauseCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              A SAFETY_PAUSE override is active — checkout is paused for the affected area until it
              expires or is reverted.
            </span>
          </div>
        )}

        {usage && (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5" aria-live="polite">
            <Kpi label={`Calls this FY (${usage.fy})`} value={`${usage.used.toLocaleString("en-IN")} / ${usage.limit.toLocaleString("en-IN")}`} />
            <Kpi label="Calls remaining" value={usage.remaining.toLocaleString("en-IN")} />
            <Kpi label="Staleness" value={`${usage.stalenessSeconds}s`} />
            <Kpi label="Station coverage" value={usage.stationCoverage || "—"} />
            <Kpi label="Orders impacted (24h)" value={usage.ordersImpacted24h.toLocaleString("en-IN")} />
          </div>
        )}

        {usage?.warning && (
          <p role="alert" className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
            Weather API budget is {budgetUsedPct}% used. The checker pauses external calls once the
            annual limit is exhausted.
          </p>
        )}

        <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
          <SectionCard title="New surge override" bodyClassName="p-4">
            <form
              className="grid grid-cols-1 gap-3 md:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                void createOverride();
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor="wo-district">District code</Label>
                <Input
                  id="wo-district"
                  value={form.districtCode}
                  onChange={(e) => setForm((f) => ({ ...f, districtCode: e.target.value }))}
                  placeholder="e.g. BLR"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wo-cell">H3 cell (optional)</Label>
                <Input
                  id="wo-cell"
                  value={form.h3Cell}
                  onChange={(e) => setForm((f) => ({ ...f, h3Cell: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wo-vertical">Vertical (optional)</Label>
                <Input
                  id="wo-vertical"
                  value={form.vertical}
                  onChange={(e) => setForm((f) => ({ ...f, vertical: e.target.value }))}
                  placeholder="FOOD / MART / PHARMA"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wo-mode">Mode</Label>
                <select
                  id="wo-mode"
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                  value={form.mode}
                  onChange={(e) => setForm((f) => ({ ...f, mode: e.target.value as OverrideForm["mode"] }))}
                >
                  {MODES.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wo-fee">Rain fee (₹)</Label>
                <Input
                  id="wo-fee"
                  type="number"
                  inputMode="decimal"
                  value={form.rainFeeRupees}
                  onChange={(e) => setForm((f) => ({ ...f, rainFeeRupees: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wo-share">Rider share (bps)</Label>
                <Input
                  id="wo-share"
                  type="number"
                  value={form.riderShareBps}
                  onChange={(e) => setForm((f) => ({ ...f, riderShareBps: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wo-eta">ETA padding (min)</Label>
                <Input
                  id="wo-eta"
                  type="number"
                  value={form.etaPadMinutes}
                  onChange={(e) => setForm((f) => ({ ...f, etaPadMinutes: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wo-exp">Expires at {form.mode === "MANUAL_OVERRIDE" || form.mode === "SAFETY_PAUSE" ? "(required)" : "(optional)"}</Label>
                <Input
                  id="wo-exp"
                  type="datetime-local"
                  value={form.expiresAt}
                  onChange={(e) => setForm((f) => ({ ...f, expiresAt: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5 md:col-span-2">
                <Label htmlFor="wo-reason">Reason</Label>
                <Input
                  id="wo-reason"
                  value={form.reason}
                  onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
                  placeholder="Why this override is needed"
                />
              </div>
              <div className="md:col-span-2">
                <Button type="submit" size="sm" disabled={busy} className="gap-2">
                  <Plus className="size-4" aria-hidden /> Save override
                </Button>
              </div>
            </form>
          </SectionCard>

          <SectionCard title="Active & past overrides" bodyClassName="p-0">
            {overrides.length === 0 ? (
              <p className="p-4 text-sm text-statement-muted">
                No overrides recorded. Surge follows the automatic weather checker.
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {overrides.map((o) => (
                  <li key={o.id} className="flex items-start justify-between gap-3 p-4">
                    <div className="min-w-0 text-sm">
                      <p className="font-medium">
                        {o.mode} · {o.districtCode}
                        {o.h3Cell ? ` · ${o.h3Cell}` : ""}
                        {o.vertical ? ` · ${o.vertical}` : ""}
                      </p>
                      <p className="text-[12px] text-statement-muted">
                        {o.active ? "Active" : "Ended"} · fee {formatINR(o.rainFeePaisa)} · rider{" "}
                        {Math.round(o.riderShareBps / 100)}% · +{o.etaPadMinutes} min
                        {o.expiresAt ? ` · until ${new Date(o.expiresAt).toLocaleString("en-IN")}` : ""}
                      </p>
                      {o.reason && <p className="mt-0.5 text-[12px] text-statement-muted">{o.reason}</p>}
                    </div>
                    {o.active && (
                      <Button size="sm" variant="outline" onClick={() => setRevertTarget(o)}>
                        <RotateCcw className="mr-1 size-3.5" aria-hidden /> Revert
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
        </div>
      </DataShell>

      <Dialog open={legacyOpen} onOpenChange={setLegacyOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Manual rain override</DialogTitle>
            <DialogDescription>
              Legacy per-zone switch: force the rain surge on or off when the radar is wrong.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="wl-district">District code</Label>
              <Input
                id="wl-district"
                value={legacy.districtCode}
                onChange={(e) => setLegacy((l) => ({ ...l, districtCode: e.target.value }))}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2.5">
              <Label htmlFor="wl-raining">Force rain surge on</Label>
              <Switch
                id="wl-raining"
                checked={legacy.raining}
                onCheckedChange={(checked) => setLegacy((l) => ({ ...l, raining: checked }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="wl-ttl">Valid for (minutes)</Label>
              <Input
                id="wl-ttl"
                type="number"
                value={legacy.ttlMinutes}
                onChange={(e) => setLegacy((l) => ({ ...l, ttlMinutes: Number(e.target.value) || 30 }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLegacyOpen(false)}>Cancel</Button>
            <Button disabled={busy} onClick={() => void saveLegacy()}>Apply</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(revertTarget)} onOpenChange={(open) => !open && setRevertTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Revert this override?</DialogTitle>
            <DialogDescription>
              Surge immediately falls back to the automatic weather checker for{" "}
              {revertTarget?.districtCode}.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRevertTarget(null)}>Cancel</Button>
            <Button disabled={busy} onClick={() => void confirmRevert()}>Revert</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
