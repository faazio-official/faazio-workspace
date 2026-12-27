"use client";

import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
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
import { SimulationDiffDialog } from "@/components/admin/PricingSimulator";
import {
  createContractAssignment,
  createContractTier,
  listContractAssignments,
  listContractTiers,
  simulatePricing,
  updateContractTier,
  type ContractAssignment,
  type ContractTier,
  type SimulateDiff,
} from "@/lib/api/pricingControl";

const TIER_STEPS = [1, 1.5, 2, 3] as const;

interface TierForm {
  tierCode: string;
  name: string;
  description: string;
  commissionPct: string;
  settlementDays: string;
  settlementTerms: string;
  rateCardVersion: string;
  vertical: string;
  commissionBps: string;
  zeroCommBelowRupees: string;
  closingFeeRupees: string;
  pgFeeBps: string;
  exclusivityDiscountBps: string;
  payoutCycleDays: string;
  isActive: boolean;
  notes: string;
}

const EMPTY_TIER: TierForm = {
  tierCode: "",
  name: "",
  description: "",
  commissionPct: "12",
  settlementDays: "7",
  settlementTerms: "",
  rateCardVersion: "2026.1",
  vertical: "FOOD",
  commissionBps: "1200",
  zeroCommBelowRupees: "0",
  closingFeeRupees: "0",
  pgFeeBps: "200",
  exclusivityDiscountBps: "0",
  payoutCycleDays: "7",
  isActive: true,
  notes: "",
};

interface AssignmentForm {
  sellerId: string;
  tierId: string;
  customCommissionBps: string;
  customClosingFeeRupees: string;
  customPayoutCycleDays: string;
  effectiveFrom: string;
  expiresAt: string;
  reason: string;
}

const EMPTY_ASSIGNMENT: AssignmentForm = {
  sellerId: "",
  tierId: "",
  customCommissionBps: "",
  customClosingFeeRupees: "",
  customPayoutCycleDays: "",
  effectiveFrom: "",
  expiresAt: "",
  reason: "",
};

export default function ContractTiersPage() {
  const [tiers, setTiers] = useState<ContractTier[]>([]);
  const [assignments, setAssignments] = useState<ContractAssignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [tierDialog, setTierDialog] = useState(false);
  const [tierForm, setTierForm] = useState<TierForm>(EMPTY_TIER);
  const [tierDiff, setTierDiff] = useState<SimulateDiff | null>(null);

  const [assignDialog, setAssignDialog] = useState(false);
  const [assignForm, setAssignForm] = useState<AssignmentForm>(EMPTY_ASSIGNMENT);
  const [assignDiff, setAssignDiff] = useState<SimulateDiff | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [t, a] = await Promise.all([listContractTiers(), listContractAssignments()]);
      setTiers(t ?? []);
      setAssignments(a ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load contract tiers.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  function openTier(tier?: ContractTier) {
    if (tier) {
      setTierForm({
        tierCode: tier.tierCode,
        name: tier.name,
        description: tier.description || "",
        commissionPct: String(tier.commissionPct ?? tier.commissionBps / 100),
        settlementDays: String(tier.settlementDays ?? ""),
        settlementTerms: tier.settlementTerms || "",
        rateCardVersion: tier.rateCardVersion || "",
        vertical: tier.vertical || "FOOD",
        commissionBps: String(tier.commissionBps ?? 0),
        zeroCommBelowRupees: String((tier.zeroCommBelowPaisa ?? 0) / 100),
        closingFeeRupees: String((tier.closingFeeFixedPaisa ?? 0) / 100),
        pgFeeBps: String(tier.pgFeeBps ?? 0),
        exclusivityDiscountBps: String(tier.exclusivityDiscountBps ?? 0),
        payoutCycleDays: String(tier.payoutCycleDays ?? 7),
        isActive: tier.isActive,
        notes: tier.notes || "",
      });
    } else {
      setTierForm(EMPTY_TIER);
    }
    setTierDiff(null);
    setTierDialog(true);
  }

  /** Example ₹500 order, no offers — the live preview shown before any tier change. */
  const tierCandidate = (bps: number, closingFeePaisa: number, cycle: number) => ({
    contract: {
      commissionBps: bps,
      zeroCommBelowPaisa: 0,
      closingFeeFixedPaisa: closingFeePaisa,
      pgFeeBps: 200,
      exclusivityDiscountBps: 0,
      payoutCycleDays: cycle,
    },
    itemGrossPaisa: 50000,
    vertical: "FOOD",
    offers: [],
  });

  const computeTierDiff = async (bps: number, closingFeePaisa: number, cycle: number) => {
    try {
      const diff = await simulatePricing({
        input: { vertical: "FOOD", itemGrossPaisa: 50000, offers: [] },
        candidate: tierCandidate(bps, closingFeePaisa, cycle),
      });
      return diff;
    } catch (err) {
      toast.error("Could not compute the before/after preview", {
        description: err instanceof Error ? err.message : undefined,
      });
      return null;
    }
  };

  async function previewTier() {
    const bps = Math.round(Number(tierForm.commissionBps)) || 0;
    const closing = Math.round(Number(tierForm.closingFeeRupees) * 100) || 0;
    setBusy(true);
    setTierDiff(await computeTierDiff(bps, closing, Math.round(Number(tierForm.payoutCycleDays)) || 7));
    setBusy(false);
  }

  async function saveTier() {
    if (!tierForm.tierCode.trim() || !tierForm.name.trim()) {
      toast.error("Tier code and name are required.");
      return;
    }
    const payload: ContractTier = {
      tierCode: tierForm.tierCode.trim(),
      name: tierForm.name.trim(),
      description: tierForm.description.trim(),
      commissionPct: Number(tierForm.commissionPct) || 0,
      settlementDays: Math.round(Number(tierForm.settlementDays)) || 7,
      settlementTerms: tierForm.settlementTerms.trim(),
      rateCardVersion: tierForm.rateCardVersion.trim(),
      vertical: tierForm.vertical.trim().toUpperCase() || "FOOD",
      commissionBps: Math.round(Number(tierForm.commissionBps)) || 0,
      zeroCommBelowPaisa: Math.round(Number(tierForm.zeroCommBelowRupees) * 100) || 0,
      closingFeeFixedPaisa: Math.round(Number(tierForm.closingFeeRupees) * 100) || 0,
      pgFeeBps: Math.round(Number(tierForm.pgFeeBps)) || 0,
      exclusivityDiscountBps: Math.round(Number(tierForm.exclusivityDiscountBps)) || 0,
      payoutCycleDays: Math.round(Number(tierForm.payoutCycleDays)) || 7,
      isActive: tierForm.isActive,
      notes: tierForm.notes.trim(),
    };
    setBusy(true);
    try {
      const existing = tiers.some((t) => t.tierCode === payload.tierCode);
      if (existing) {
        await updateContractTier(payload.tierCode, payload);
      } else {
        await createContractTier(payload);
      }
      toast.success("Contract tier saved");
      setTierDialog(false);
      await reload();
    } catch (err) {
      toast.error("Could not save the contract tier", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  function openAssign() {
    setAssignForm(EMPTY_ASSIGNMENT);
    setAssignDiff(null);
    setAssignDialog(true);
  }

  async function previewAssignment() {
    if (!assignForm.tierId) {
      toast.error("Pick a tier for the assignment.");
      return;
    }
    const tier = tiers.find((t) => t.tierCode === assignForm.tierId);
    const bps = assignForm.customCommissionBps
      ? Math.round(Number(assignForm.customCommissionBps))
      : tier?.commissionBps ?? 0;
    const closing = assignForm.customClosingFeeRupees
      ? Math.round(Number(assignForm.customClosingFeeRupees) * 100)
      : tier?.closingFeeFixedPaisa ?? 0;
    const cycle = assignForm.customPayoutCycleDays
      ? Math.round(Number(assignForm.customPayoutCycleDays))
      : tier?.payoutCycleDays ?? 7;
    setBusy(true);
    setAssignDiff(await computeTierDiff(bps, closing, cycle));
    setBusy(false);
  }

  async function saveAssignment() {
    if (!assignForm.sellerId.trim() || !assignForm.tierId) {
      toast.error("Seller and tier are required.");
      return;
    }
    const payload = {
      sellerId: assignForm.sellerId.trim(),
      tierId: assignForm.tierId,
      ...(assignForm.customCommissionBps
        ? { customCommissionBps: Math.round(Number(assignForm.customCommissionBps)) }
        : {}),
      ...(assignForm.customClosingFeeRupees
        ? { customClosingFeePaisa: Math.round(Number(assignForm.customClosingFeeRupees) * 100) }
        : {}),
      ...(assignForm.customPayoutCycleDays
        ? { customPayoutCycleDays: Math.round(Number(assignForm.customPayoutCycleDays)) }
        : {}),
      ...(assignForm.effectiveFrom
        ? { effectiveFrom: new Date(assignForm.effectiveFrom).toISOString() }
        : {}),
      // backend defaults effectiveFrom to now when omitted
      ...(assignForm.expiresAt
        ? { expiresAt: new Date(assignForm.expiresAt).toISOString() }
        : {}),
      reason: assignForm.reason.trim() || "contract assignment",
    };
    setBusy(true);
    try {
      await createContractAssignment(payload);
      toast.success("Contract assignment saved — it reverts automatically when it expires.");
      setAssignDialog(false);
      await reload();
    } catch (err) {
      toast.error("Could not save the assignment", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="sellers" />

      <PageHeader
        title="Contract Tiers"
        description="Standard commercial tiers plus time-boxed overrides that auto-revert to base."
        actions={
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => openAssign()}>
              <Plus className="mr-1.5 size-4" aria-hidden /> Assign seller
            </Button>
            <Button size="sm" onClick={() => openTier()}>
              <Plus className="mr-1.5 size-4" aria-hidden /> New tier
            </Button>
          </div>
        }
      />

      <DataShell
        loading={loading}
        error={error ?? undefined}
        isEmpty={tiers.length === 0}
        empty={
          <EmptyState
            title="No contract tiers yet"
            description="Create the first standard tier before assigning sellers."
          />
        }
      >
        <div className="space-y-4">
          <SectionCard title="Tiers" bodyClassName="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tier</TableHead>
                  <TableHead className="text-right">Commission</TableHead>
                  <TableHead className="text-right">Closing fee</TableHead>
                  <TableHead className="text-right">Payout cycle</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tiers.map((t) => (
                  <TableRow key={t.tierCode} className="h-12">
                    <TableCell className="text-[13px]">
                      <span className="font-medium">{t.name}</span>
                      <span className="num block text-[11px] text-muted-foreground">
                        {t.tierCode} · {t.vertical} · v{t.rateCardVersion || "—"}
                      </span>
                    </TableCell>
                    <TableCell className="num text-right text-[13px]">
                      {t.commissionBps / 100}%
                      <span className="block text-[11px] text-muted-foreground">
                        zero below ₹{(t.zeroCommBelowPaisa ?? 0) / 100}
                      </span>
                    </TableCell>
                    <TableCell className="num text-right text-[13px]">₹{(t.closingFeeFixedPaisa ?? 0) / 100}</TableCell>
                    <TableCell className="num text-right text-[13px]">{t.payoutCycleDays}d</TableCell>
                    <TableCell>
                      <span
                        className={
                          t.isActive
                            ? "rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300"
                            : "rounded-full bg-zinc-200 px-2 py-0.5 text-[11px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                        }
                      >
                        {t.isActive ? "Active" : "Retired"}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button size="sm" variant="outline" onClick={() => openTier(t)}>
                        <Pencil className="size-3.5" /> Edit
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </SectionCard>

          <SectionCard title="Seller assignments" bodyClassName="p-0">
            {assignments.length === 0 ? (
              <p className="p-4 text-sm text-statement-muted">
                No assignments — every seller trades on their tier's standard rate card.
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Seller</TableHead>
                    <TableHead>Tier</TableHead>
                    <TableHead>Overrides</TableHead>
                    <TableHead>Window</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {assignments.map((a) => (
                    <TableRow key={a.id} className="h-12">
                      <TableCell className="num text-[13px]">{a.sellerId}</TableCell>
                      <TableCell className="text-[13px]">{a.tierId}</TableCell>
                      <TableCell className="text-[12px]">
                        {a.customCommissionBps != null ? `commission ${a.customCommissionBps / 100}%` : ""}
                        {a.customClosingFeePaisa != null ? ` · closing ₹${a.customClosingFeePaisa / 100}` : ""}
                        {a.customPayoutCycleDays != null ? ` · payout ${a.customPayoutCycleDays}d` : ""}
                      </TableCell>
                      <TableCell className="text-[12px]">
                        {a.effectiveFrom?.slice(0, 10) || "—"} → {a.expiresAt?.slice(0, 10) || "open"}
                      </TableCell>
                      <TableCell>
                        <span
                          className={
                            a.active
                              ? "rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-medium text-sky-800 dark:bg-sky-900/40 dark:text-sky-300"
                              : "rounded-full bg-zinc-200 px-2 py-0.5 text-[11px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                          }
                        >
                          {a.active ? "Active · auto-reverts" : "Reverted"}
                        </span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </SectionCard>
        </div>
      </DataShell>

      <Dialog open={tierDialog} onOpenChange={setTierDialog}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Contract tier</DialogTitle>
            <DialogDescription>
              All money math runs through the Go pricing engine — preview before saving.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ct-code">Tier code</Label>
              <Input
                id="ct-code"
                value={tierForm.tierCode}
                onChange={(e) => setTierForm((f) => ({ ...f, tierCode: e.target.value }))}
                disabled={tiers.some((t) => t.tierCode === tierForm.tierCode)}
                placeholder="e.g. FOOD_GOLD"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ct-name">Name</Label>
              <Input
                id="ct-name"
                value={tierForm.name}
                onChange={(e) => setTierForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ct-comm">Commission (bps)</Label>
              <Input
                id="ct-comm"
                type="number"
                value={tierForm.commissionBps}
                onChange={(e) => setTierForm((f) => ({ ...f, commissionBps: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ct-zerobelow">Zero commission below (₹)</Label>
              <Input
                id="ct-zerobelow"
                type="number"
                value={tierForm.zeroCommBelowRupees}
                onChange={(e) => setTierForm((f) => ({ ...f, zeroCommBelowRupees: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ct-closing">Closing fee (₹)</Label>
              <Input
                id="ct-closing"
                type="number"
                value={tierForm.closingFeeRupees}
                onChange={(e) => setTierForm((f) => ({ ...f, closingFeeRupees: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ct-pg">Payment gateway fee (bps)</Label>
              <Input
                id="ct-pg"
                type="number"
                value={tierForm.pgFeeBps}
                onChange={(e) => setTierForm((f) => ({ ...f, pgFeeBps: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ct-cycle">Payout cycle (days)</Label>
              <Input
                id="ct-cycle"
                type="number"
                value={tierForm.payoutCycleDays}
                onChange={(e) => setTierForm((f) => ({ ...f, payoutCycleDays: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ct-vertical">Vertical</Label>
              <Input
                id="ct-vertical"
                value={tierForm.vertical}
                onChange={(e) => setTierForm((f) => ({ ...f, vertical: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="ct-desc">Description</Label>
              <Input
                id="ct-desc"
                value={tierForm.description}
                onChange={(e) => setTierForm((f) => ({ ...f, description: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ct-ratecard">Rate card version</Label>
              <Input
                id="ct-ratecard"
                value={tierForm.rateCardVersion}
                onChange={(e) => setTierForm((f) => ({ ...f, rateCardVersion: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ct-terms">Settlement terms</Label>
              <Input
                id="ct-terms"
                value={tierForm.settlementTerms}
                onChange={(e) => setTierForm((f) => ({ ...f, settlementTerms: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter className="items-center gap-2 sm:justify-between">
            <div className="flex gap-2">
              {TIER_STEPS.map((step) => (
                <Button
                  key={step}
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setTierForm((f) => ({ ...f, commissionBps: String(Math.round(step * 100)) }))}
                >
                  {step}%
                </Button>
              ))}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => void previewTier()} disabled={busy}>
                Preview diff
              </Button>
              <Button disabled={busy} onClick={() => void saveTier()}>
                Save tier
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={assignDialog} onOpenChange={setAssignDialog}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Assign a seller to a tier</DialogTitle>
            <DialogDescription>
              Time-boxed: when it expires the seller automatically returns to the base tier.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ca-seller">Seller ID</Label>
              <Input
                id="ca-seller"
                value={assignForm.sellerId}
                onChange={(e) => setAssignForm((f) => ({ ...f, sellerId: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ca-tier">Tier</Label>
              <select
                id="ca-tier"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={assignForm.tierId}
                onChange={(e) => setAssignForm((f) => ({ ...f, tierId: e.target.value }))}
              >
                <option value="">Select a tier…</option>
                {tiers.map((t) => (
                  <option key={t.tierCode} value={t.tierCode}>
                    {t.name} ({t.commissionBps / 100}%)
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ca-comm">Custom commission (bps)</Label>
              <Input
                id="ca-comm"
                type="number"
                value={assignForm.customCommissionBps}
                onChange={(e) => setAssignForm((f) => ({ ...f, customCommissionBps: e.target.value }))}
                placeholder="leave blank for tier default"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ca-closing">Custom closing fee (₹)</Label>
              <Input
                id="ca-closing"
                type="number"
                value={assignForm.customClosingFeeRupees}
                onChange={(e) => setAssignForm((f) => ({ ...f, customClosingFeeRupees: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ca-from">Effective from</Label>
              <Input
                id="ca-from"
                type="datetime-local"
                value={assignForm.effectiveFrom}
                onChange={(e) => setAssignForm((f) => ({ ...f, effectiveFrom: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ca-exp">Expires at (auto-revert)</Label>
              <Input
                id="ca-exp"
                type="datetime-local"
                value={assignForm.expiresAt}
                onChange={(e) => setAssignForm((f) => ({ ...f, expiresAt: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="ca-reason">Reason</Label>
              <Input
                id="ca-reason"
                value={assignForm.reason}
                onChange={(e) => setAssignForm((f) => ({ ...f, reason: e.target.value }))}
                placeholder="Why this seller gets an override"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => void previewAssignment()} disabled={busy}>
              Preview diff
            </Button>
            <Button disabled={busy} onClick={() => void saveAssignment()}>
              Save assignment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SimulationDiffDialog
        open={Boolean(tierDiff)}
        title="Tier change — before and after"
        description="Example ₹500 order with no offers, run by the Go pricing engine."
        diff={tierDiff}
        busy={busy}
        confirmLabel="Looks right"
        onConfirm={() => setTierDiff(null)}
        onCancel={() => setTierDiff(null)}
      />

      <SimulationDiffDialog
        open={Boolean(assignDiff)}
        title="Assignment change — before and after"
        description="Example ₹500 order with no offers, run by the Go pricing engine."
        diff={assignDiff}
        busy={busy}
        confirmLabel="Looks right"
        onConfirm={() => setAssignDiff(null)}
        onCancel={() => setAssignDiff(null)}
      />
    </div>
  );
}
