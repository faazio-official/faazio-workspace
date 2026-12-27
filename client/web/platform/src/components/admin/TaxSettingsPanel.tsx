"use client";

import { useEffect, useState } from "react";
import { Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DataShell } from "@/components/patterns/DataState";
import { SectionCard } from "@/components/patterns/SectionCard";
import {
  getPlatformTaxSettings,
  savePlatformTaxSettings,
  type PlatformTaxSettings,
} from "@/lib/api/pricingControl";

const EMPTY: PlatformTaxSettings = {
  platformGstPct: 18,
  tcsPct: 1,
  tdsPct: 0.1,
  deliveryFeePaisa: 5000,
  pharmaRxPaymentMode: "ONLINE_ONLY",
  minOrderValuePaisa: 0,
};

/** Platform-wide GST/TCS/TDS defaults stored in `tax.platform_settings`. */
export function TaxSettingsPanel() {
  const [initial, setInitial] = useState<PlatformTaxSettings | null>(null);
  const [form, setForm] = useState({
    platformGstPct: "18",
    tcsPct: "1",
    tdsPct: "0.1",
    deliveryFeeRupees: "50",
    pharmaRxPaymentMode: "ONLINE_ONLY",
    minOrderValueRupees: "0",
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const s = await getPlatformTaxSettings();
        if (!alive) return;
        setInitial(s);
        setForm({
          platformGstPct: String(s.platformGstPct),
          tcsPct: String(s.tcsPct),
          tdsPct: String(s.tdsPct),
          deliveryFeeRupees: String(Math.round(s.deliveryFeePaisa) / 100),
          pharmaRxPaymentMode: s.pharmaRxPaymentMode || "ONLINE_ONLY",
          minOrderValueRupees: String(Math.round(s.minOrderValuePaisa) / 100),
        });
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : "Could not load platform tax settings.");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  async function save() {
    const payload: PlatformTaxSettings = {
      platformGstPct: Number(form.platformGstPct),
      tcsPct: Number(form.tcsPct),
      tdsPct: Number(form.tdsPct),
      deliveryFeePaisa: Math.round(Number(form.deliveryFeeRupees) * 100),
      pharmaRxPaymentMode: form.pharmaRxPaymentMode,
      minOrderValuePaisa: Math.round(Number(form.minOrderValueRupees) * 100),
    };
    if (
      !Number.isFinite(payload.platformGstPct) ||
      !Number.isFinite(payload.tcsPct) ||
      !Number.isFinite(payload.tdsPct) ||
      !Number.isFinite(payload.deliveryFeePaisa) ||
      !Number.isFinite(payload.minOrderValuePaisa)
    ) {
      toast.error("Enter valid numbers for every field.");
      return;
    }
    setBusy(true);
    try {
      const saved = await savePlatformTaxSettings(payload);
      setInitial(saved);
      toast.success("Platform tax settings saved");
    } catch (err) {
      toast.error("Could not save platform tax settings", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <DataShell loading={loading} error={error ?? undefined}>
      <SectionCard title="Platform Tax Settings" bodyClassName="p-4">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="pt-gst">Platform GST %</Label>
            <Input
              id="pt-gst"
              type="number"
              inputMode="decimal"
              value={form.platformGstPct}
              onChange={(e) => setForm((f) => ({ ...f, platformGstPct: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pt-tcs">TCS %</Label>
            <Input
              id="pt-tcs"
              type="number"
              step="0.01"
              inputMode="decimal"
              value={form.tcsPct}
              onChange={(e) => setForm((f) => ({ ...f, tcsPct: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pt-tds">TDS %</Label>
            <Input
              id="pt-tds"
              type="number"
              step="0.01"
              inputMode="decimal"
              value={form.tdsPct}
              onChange={(e) => setForm((f) => ({ ...f, tdsPct: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pt-delivery">Default delivery fee (₹)</Label>
            <Input
              id="pt-delivery"
              type="number"
              inputMode="decimal"
              value={form.deliveryFeeRupees}
              onChange={(e) => setForm((f) => ({ ...f, deliveryFeeRupees: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pt-rx">Pharmacy Rx payment mode</Label>
            <select
              id="pt-rx"
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              value={form.pharmaRxPaymentMode}
              onChange={(e) => setForm((f) => ({ ...f, pharmaRxPaymentMode: e.target.value }))}
            >
              <option value="ONLINE_ONLY">Online only</option>
              <option value="COD_ALLOWED">COD allowed</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pt-min">Minimum order value (₹)</Label>
            <Input
              id="pt-min"
              type="number"
              inputMode="decimal"
              value={form.minOrderValueRupees}
              onChange={(e) => setForm((f) => ({ ...f, minOrderValueRupees: e.target.value }))}
            />
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between gap-3">
          <p className="text-xs text-statement-muted">
            {initial ? "Saved values are loaded from the server." : ""}
          </p>
          <Button size="sm" className="gap-2" onClick={() => void save()} disabled={busy}>
            <Save className="size-4" />
            {busy ? "Saving..." : "Save settings"}
          </Button>
        </div>
      </SectionCard>
    </DataShell>
  );
}
