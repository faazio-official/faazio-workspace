"use client";

import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { SectionCard } from "@/components/patterns/SectionCard";
import {
  createFestivalEnvelope,
  deleteFestivalEnvelope,
  listFestivalCalendar,
  updateFestivalEnvelope,
  type FestivalEnvelope,
} from "@/lib/api/pricingControl";

interface EnvelopeForm {
  name: string;
  startDate: string;
  endDate: string;
  surgeRupees: string;
  platformFeeOverrideRupees: string;
  districtCode: string;
  verticals: string;
  phase: string;
  autoRevertAt: string;
  sduiCampaignId: string;
}

const EMPTY: EnvelopeForm = {
  name: "",
  startDate: "",
  endDate: "",
  surgeRupees: "0",
  platformFeeOverrideRupees: "",
  districtCode: "",
  verticals: "",
  phase: "PRE_HEAT",
  autoRevertAt: "",
  sduiCampaignId: "",
};

/** CRUD for `ops.festival_calendar` surge envelopes (Phase 1B extensions). */
export function FestivalCalendarPanel() {
  const [rows, setRows] = useState<FestivalEnvelope[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<EnvelopeForm>(EMPTY);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows((await listFestivalCalendar()) ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the festival calendar.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function save() {
    if (!form.name.trim() || !form.startDate || !form.endDate) {
      toast.error("Name, start and end dates are required.");
      return;
    }
    const start = new Date(form.startDate);
    const end = new Date(form.endDate);
    if (start >= end) {
      toast.error("The end date must be after the start date.");
      return;
    }
    if (!form.autoRevertAt) {
      toast.error("Auto-revert time is required so a surge window cannot stay on forever.");
      return;
    }
    const payload = {
      name: form.name.trim(),
      startDate: form.startDate.slice(0, 10),
      endDate: form.endDate.slice(0, 10),
      surgePaisa: Math.round(Number(form.surgeRupees) * 100) || 0,
      ...(form.platformFeeOverrideRupees
        ? { platformFeeOverridePaisa: Math.round(Number(form.platformFeeOverrideRupees) * 100) }
        : {}),
      ...(form.districtCode.trim() ? { districtCode: form.districtCode.trim().toUpperCase() } : {}),
      ...(form.verticals.trim()
        ? { verticals: form.verticals.split(",").map((v) => v.trim().toUpperCase()).filter(Boolean) }
        : {}),
      phase: form.phase,
      ...(form.autoRevertAt ? { autoRevertAt: new Date(form.autoRevertAt).toISOString() } : {}),
      ...(form.sduiCampaignId.trim() ? { sduiCampaignId: form.sduiCampaignId.trim() } : {}),
    };
    setBusy(true);
    try {
      await createFestivalEnvelope(payload);
      toast.success("Festival window created");
      setForm(EMPTY);
      await reload();
    } catch (err) {
      toast.error("Could not save the festival window", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(row: FestivalEnvelope, active: boolean) {
    try {
      await updateFestivalEnvelope(row.id, { active });
      toast.success(active ? "Window activated" : "Window deactivated");
      await reload();
    } catch (err) {
      toast.error("Could not update the window", {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  }

  async function remove(row: FestivalEnvelope) {
    try {
      await deleteFestivalEnvelope(row.id);
      toast.success("Window deleted");
      await reload();
    } catch (err) {
      toast.error("Could not delete the window", {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  }

  return (
    <div className="space-y-4">
      <SectionCard title="New festival window" bodyClassName="p-4">
        <form
          className="grid grid-cols-1 gap-3 md:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="fc-name">Window name</Label>
            <Input
              id="fc-name"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="e.g. Diwali Peak Week"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fc-start">Starts</Label>
            <Input
              id="fc-start"
              type="datetime-local"
              value={form.startDate}
              onChange={(e) => setForm((f) => ({ ...f, startDate: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fc-end">Ends</Label>
            <Input
              id="fc-end"
              type="datetime-local"
              value={form.endDate}
              onChange={(e) => setForm((f) => ({ ...f, endDate: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fc-surge">Festival surge (₹)</Label>
            <Input
              id="fc-surge"
              type="number"
              value={form.surgeRupees}
              onChange={(e) => setForm((f) => ({ ...f, surgeRupees: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fc-fee">Platform fee override (₹)</Label>
            <Input
              id="fc-fee"
              type="number"
              value={form.platformFeeOverrideRupees}
              onChange={(e) => setForm((f) => ({ ...f, platformFeeOverrideRupees: e.target.value }))}
              placeholder="blank = keep normal fee"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fc-phase">Phase</Label>
            <select
              id="fc-phase"
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              value={form.phase}
              onChange={(e) => setForm((f) => ({ ...f, phase: e.target.value }))}
            >
              {["PRE_HEAT", "EARLY_ACCESS", "PEAK", "COOLDOWN"].map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fc-district">District code (optional)</Label>
            <Input
              id="fc-district"
              value={form.districtCode}
              onChange={(e) => setForm((f) => ({ ...f, districtCode: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fc-verticals">Verticals (comma separated)</Label>
            <Input
              id="fc-verticals"
              value={form.verticals}
              onChange={(e) => setForm((f) => ({ ...f, verticals: e.target.value }))}
              placeholder="FOOD, MART"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fc-revert">Auto-revert at</Label>
            <Input
              id="fc-revert"
              type="datetime-local"
              value={form.autoRevertAt}
              onChange={(e) => setForm((f) => ({ ...f, autoRevertAt: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5 md:col-span-2">
            <Label htmlFor="fc-sdui">SDUI campaign ID (optional)</Label>
            <Input
              id="fc-sdui"
              value={form.sduiCampaignId}
              onChange={(e) => setForm((f) => ({ ...f, sduiCampaignId: e.target.value }))}
            />
          </div>
          <div className="flex items-end">
            <Button type="submit" size="sm" disabled={busy} className="gap-2">
              <Plus className="size-4" aria-hidden /> Create window
            </Button>
          </div>
        </form>
      </SectionCard>

      <SectionCard title="Calendar windows" bodyClassName="p-0">
        <DataShell
          loading={loading}
          error={error ?? undefined}
          isEmpty={rows.length === 0}
          empty={
            <EmptyState
              title="No festival windows"
              description="Create a surge window above — checkout reads the active one live."
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Window</TableHead>
                <TableHead>Runs</TableHead>
                <TableHead className="text-right">Surge</TableHead>
                <TableHead>Scope</TableHead>
                <TableHead>Auto-revert</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} className="h-12">
                  <TableCell className="text-[13px]">
                    <span className="font-medium">{row.name}</span>
                    <span className="block text-[11px] text-muted-foreground">
                      {row.phase || "—"} {row.sduiCampaignId ? `· ${row.sduiCampaignId}` : ""}
                    </span>
                  </TableCell>
                  <TableCell className="text-[12px]">
                    {row.startDate?.slice(0, 16).replace("T", " ")} → {row.endDate?.slice(0, 16).replace("T", " ")}
                  </TableCell>
                  <TableCell className="num text-right text-[13px]">
                    ₹{(row.surgePaisa ?? 0) / 100}
                    {row.platformFeeOverridePaisa != null && (
                      <span className="block text-[11px] text-muted-foreground">
                        fee ₹{row.platformFeeOverridePaisa / 100}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-[12px]">
                    {row.districtCode || "ALL districts"}
                    {row.verticals?.length ? ` · ${row.verticals.join(", ")}` : ""}
                  </TableCell>
                  <TableCell className="text-[12px]">
                    {row.autoRevertAt ? new Date(row.autoRevertAt).toLocaleString("en-IN") : "manual"}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-3">
                      <div className="flex items-center gap-1.5">
                        <Switch
                          id={`fc-active-${row.id}`}
                          checked={row.active}
                          onCheckedChange={(checked) => void toggleActive(row, checked)}
                          aria-label={`${row.active ? "Deactivate" : "Activate"} ${row.name}`}
                        />
                        <Label htmlFor={`fc-active-${row.id}`} className="text-[11px]">
                          {row.active ? "Active" : "Off"}
                        </Label>
                      </div>
                      <Button size="sm" variant="outline" onClick={() => void remove(row)}>
                        <Trash2 className="size-3.5" /> Delete
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>
    </div>
  );
}
