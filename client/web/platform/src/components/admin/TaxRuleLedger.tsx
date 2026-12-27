"use client";

import { useCallback, useEffect, useState } from "react";
import { Plus, Rocket, Pencil } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
  SimulationDiffDialog,
} from "@/components/admin/PricingSimulator";
import {
  createTaxRuleVersion,
  listTaxRuleVersions,
  publishTaxRuleVersion,
  simulatePricing,
  updateTaxRuleVersion,
  type SimulateDiff,
  type TaxRuleVersion,
  type TaxRuleVersionInput,
} from "@/lib/api/pricingControl";

const VERTICALS = ["ALL", "FOOD", "MART", "GROCERY", "PHARMA"];
const CHARGE_TYPES = [
  "GOODS",
  "RESTAURANT_FOOD",
  "DELIVERY_FEE",
  "PLATFORM_FEE",
  "COMMISSION",
  "PG_FEE",
];
const REGIMES = ["SEC_9_5_DEEMED_SUPPLIER", "MARKETPLACE_TCS"];
const DISPLAY_MODES = ["INCLUSIVE", "EXCLUSIVE"];

interface RuleForm {
  id?: string;
  version: string;
  vertical: string;
  chargeType: string;
  taxRegime: string;
  ratePct: string;
  noPanRatePct: string;
  hsnOrSac: string;
  displayMode: string;
  legalRef: string;
  effectiveFrom: string;
  effectiveTo: string;
  reason: string;
  caConfirmed: boolean;
}

const EMPTY_FORM: RuleForm = {
  version: "1",
  vertical: "ALL",
  chargeType: "GOODS",
  taxRegime: "SEC_9_5_DEEMED_SUPPLIER",
  ratePct: "5",
  noPanRatePct: "18",
  hsnOrSac: "",
  displayMode: "INCLUSIVE",
  legalRef: "",
  effectiveFrom: "",
  effectiveTo: "",
  reason: "",
  caConfirmed: false,
};

function toInput(f: RuleForm): TaxRuleVersionInput {
  return {
    version: Number(f.version) || 1,
    vertical: f.vertical,
    chargeType: f.chargeType,
    taxRegime: f.taxRegime,
    rateBps: Math.round(Number(f.ratePct) * 100),
    noPanRateBps: Math.round(Number(f.noPanRatePct) * 100),
    hsnOrSac: f.hsnOrSac.trim(),
    displayMode: f.displayMode,
    legalRef: f.legalRef.trim(),
    caConfirmed: f.caConfirmed,
    reason: f.reason.trim(),
    ...(f.effectiveFrom ? { effectiveFrom: new Date(f.effectiveFrom).toISOString() } : {}),
    ...(f.effectiveTo ? { effectiveTo: new Date(f.effectiveTo).toISOString() } : {}),
  } as TaxRuleVersionInput;
}

/** Versioned tax-rule ledger (`tax.tax_rule_versions`): edit drafts, publish with CA confirmation. */
export function TaxRuleLedger() {
  const [rows, setRows] = useState<TaxRuleVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<RuleForm>(EMPTY_FORM);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // Publish confirmation with live before/after diff from the Go engine.
  const [publishTarget, setPublishTarget] = useState<TaxRuleVersion | null>(null);
  const [publishReason, setPublishReason] = useState("");
  const [publishDiff, setPublishDiff] = useState<SimulateDiff | null>(null);
  const [publishing, setPublishing] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await listTaxRuleVersions());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load tax rule versions.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  function openCreate() {
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  }

  function openEdit(row: TaxRuleVersion) {
    setForm({
      id: row.id,
      version: String(row.version),
      vertical: row.vertical,
      chargeType: row.chargeType,
      taxRegime: row.taxRegime,
      ratePct: String(row.rateBps / 100),
      noPanRatePct: String(row.noPanRateBps / 100),
      hsnOrSac: row.hsnOrSac || "",
      displayMode: row.displayMode,
      legalRef: row.legalRef || "",
      effectiveFrom: row.effectiveFrom ? row.effectiveFrom.slice(0, 16) : "",
      effectiveTo: row.effectiveTo ? row.effectiveTo.slice(0, 16) : "",
      reason: row.reason || "",
      caConfirmed: row.caConfirmed,
    });
    setDialogOpen(true);
  }

  async function save() {
    const input = toInput(form);
    if (form.chargeType === "GOODS" && !form.hsnOrSac.trim()) {
      toast.error("Enter the HSN or SAC code for a goods rule.");
      return;
    }
    setBusy(true);
    try {
      if (form.id) {
        await updateTaxRuleVersion(form.id, input);
        toast.success("Draft rule updated");
      } else {
        await createTaxRuleVersion(input);
        toast.success("Draft rule created");
      }
      setDialogOpen(false);
      await reload();
    } catch (err) {
      toast.error("Could not save the tax rule", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function openPublish(row: TaxRuleVersion) {
    if (!row.caConfirmed) {
      toast.error("CA confirmation is required before publishing a legal tax rate.");
      return;
    }
    setPublishTarget(row);
    setPublishReason("");
    setPublishDiff(null);
    try {
      const diff = await simulatePricing({
        input: { vertical: row.vertical === "ALL" ? "FOOD" : row.vertical, itemGrossPaisa: 50000 },
        candidate: {
          taxRules: [
            {
              id: row.id,
              status: "PUBLISHED",
              vertical: row.vertical,
              chargeType: row.chargeType,
              taxRegime: row.taxRegime,
              rateBps: row.rateBps,
              noPanRateBps: row.noPanRateBps,
              displayMode: row.displayMode,
              legalRef: row.legalRef,
              caConfirmed: row.caConfirmed,
              effectiveFrom: row.effectiveFrom,
            },
          ],
        },
      });
      setPublishDiff(diff);
    } catch (err) {
      toast.error("Could not compute the before/after preview", {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  }

  async function confirmPublish() {
    if (!publishTarget) return;
    setPublishing(true);
    try {
      await publishTaxRuleVersion(publishTarget.id, publishReason.trim());
      toast.success(`Rule ${publishTarget.id} published`);
      setPublishTarget(null);
      await reload();
    } catch (err) {
      toast.error("Could not publish the tax rule", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setPublishing(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-statement-muted">
          Published versions are immutable. Edit only drafts, then publish with CA confirmation.
        </p>
        <Button size="sm" className="gap-2" onClick={openCreate}>
          <Plus className="size-4" /> New draft rule
        </Button>
      </div>

      <DataShell
        loading={loading}
        error={error ?? undefined}
        isEmpty={rows.length === 0}
        empty={
          <EmptyState
            title="No tax rule versions yet"
            description="Create a draft rule to begin the versioned ledger."
          />
        }
      >
        <SectionCard title="Tax Rule Ledger" bodyClassName="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Rule</TableHead>
                <TableHead>Applies to</TableHead>
                <TableHead className="text-right">Rate</TableHead>
                <TableHead>Effective</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} className="h-12">
                  <TableCell className="text-[13px]">
                    <span className="font-medium">
                      {row.vertical} · {row.chargeType}
                    </span>
                    <span className="num block text-[11px] text-muted-foreground">
                      {row.id} · v{row.version}
                    </span>
                  </TableCell>
                  <TableCell className="text-[13px]">
                    {row.taxRegime}
                    <span className="block text-[11px] text-muted-foreground">
                      {row.hsnOrSac || "—"} · {row.displayMode}
                    </span>
                  </TableCell>
                  <TableCell className="num text-right text-[13px]">
                    {row.rateBps / 100}%
                    <span className="block text-[11px] text-muted-foreground">
                      no-PAN {row.noPanRateBps / 100}%
                    </span>
                  </TableCell>
                  <TableCell className="text-[12px]">
                    {row.effectiveFrom?.slice(0, 10) || "—"}
                    {row.effectiveTo ? ` → ${row.effectiveTo.slice(0, 10)}` : ""}
                  </TableCell>
                  <TableCell>
                    <span
                      className={
                        row.status === "PUBLISHED"
                          ? "rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300"
                          : "rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
                      }
                    >
                      {row.status}
                    </span>
                    {row.status === "PUBLISHED" && (
                      <span className="mt-0.5 block text-[11px] text-muted-foreground">
                        {row.caConfirmed ? "CA confirmed" : "CA pending"}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-2">
                      {row.status === "DRAFT" ? (
                        <>
                          <Button size="sm" variant="outline" onClick={() => openEdit(row)}>
                            <Pencil className="size-3.5" /> Edit
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={!row.caConfirmed}
                            onClick={() => void openPublish(row)}
                          >
                            <Rocket className="size-3.5" /> Publish
                          </Button>
                        </>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">Immutable</span>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </SectionCard>
      </DataShell>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{form.id ? "Edit draft rule" : "New draft rule"}</DialogTitle>
            <DialogDescription>
              Each version is an immutable snapshot once published.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="tr-vertical">Vertical</Label>
              <select
                id="tr-vertical"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={form.vertical}
                onChange={(e) => setForm((f) => ({ ...f, vertical: e.target.value }))}
              >
                {VERTICALS.map((v) => (
                  <option key={v} value={v}>{v}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tr-charge">Charge type</Label>
              <select
                id="tr-charge"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={form.chargeType}
                onChange={(e) => setForm((f) => ({ ...f, chargeType: e.target.value }))}
              >
                {CHARGE_TYPES.map((v) => (
                  <option key={v} value={v}>{v}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tr-regime">Tax regime</Label>
              <select
                id="tr-regime"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={form.taxRegime}
                onChange={(e) => setForm((f) => ({ ...f, taxRegime: e.target.value }))}
              >
                {REGIMES.map((v) => (
                  <option key={v} value={v}>{v}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tr-mode">Display mode</Label>
              <select
                id="tr-mode"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={form.displayMode}
                onChange={(e) => setForm((f) => ({ ...f, displayMode: e.target.value }))}
              >
                {DISPLAY_MODES.map((v) => (
                  <option key={v} value={v}>{v}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tr-rate">Rate %</Label>
              <Input
                id="tr-rate"
                type="number"
                step="0.01"
                value={form.ratePct}
                onChange={(e) => setForm((f) => ({ ...f, ratePct: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tr-nopan">No-PAN rate %</Label>
              <Input
                id="tr-nopan"
                type="number"
                step="0.01"
                value={form.noPanRatePct}
                onChange={(e) => setForm((f) => ({ ...f, noPanRatePct: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tr-hsn">HSN / SAC</Label>
              <Input
                id="tr-hsn"
                value={form.hsnOrSac}
                onChange={(e) => setForm((f) => ({ ...f, hsnOrSac: e.target.value }))}
                placeholder="e.g. 996331"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tr-legal">Legal reference</Label>
              <Input
                id="tr-legal"
                value={form.legalRef}
                onChange={(e) => setForm((f) => ({ ...f, legalRef: e.target.value }))}
                placeholder="Circular / notification"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tr-from">Effective from</Label>
              <Input
                id="tr-from"
                type="datetime-local"
                value={form.effectiveFrom}
                onChange={(e) => setForm((f) => ({ ...f, effectiveFrom: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tr-to">Effective to (optional)</Label>
              <Input
                id="tr-to"
                type="datetime-local"
                value={form.effectiveTo}
                onChange={(e) => setForm((f) => ({ ...f, effectiveTo: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="tr-reason">Reason</Label>
              <Input
                id="tr-reason"
                value={form.reason}
                onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
                placeholder="Why this rule is being introduced"
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2.5 sm:col-span-2">
              <Label htmlFor="tr-ca">CA confirmed the legal rate</Label>
              <Switch
                id="tr-ca"
                checked={form.caConfirmed}
                onCheckedChange={(checked) => setForm((f) => ({ ...f, caConfirmed: checked }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={() => void save()}>
              {busy ? "Saving..." : form.id ? "Save draft" : "Create draft"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SimulationDiffDialog
        open={Boolean(publishTarget)}
        title="Publish tax rule — before and after"
        description={
          publishTarget
            ? `${publishTarget.vertical} · ${publishTarget.chargeType} at ${publishTarget.rateBps / 100}%. Example order ₹500.`
            : undefined
        }
        diff={publishDiff}
        busy={publishing}
        confirmLabel="Publish rule"
        reason={publishReason}
        onReasonChange={setPublishReason}
        confirmDisabled={!publishReason.trim()}
        reasonPlaceholder="e.g. CBIC notification 12/2026"
        onConfirm={() => void confirmPublish()}
        onCancel={() => setPublishTarget(null)}
      />
    </div>
  );
}
