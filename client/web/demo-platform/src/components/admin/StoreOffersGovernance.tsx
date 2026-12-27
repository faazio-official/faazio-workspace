"use client";

import { useCallback, useEffect, useState } from "react";
import { Ban, Check, Save, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
  formatINR,
  getOfferGovernance,
  killStoreOffer,
  saveOfferPolicy,
  setOfferApproval,
  type OfferGovernanceItem,
  type OfferPolicy,
} from "@/lib/api/pricingControl";

/** Super Admin store-offer approvals, co-funded splits, budget caps and kill switch. */
export function StoreOffersGovernance() {
  const [items, setItems] = useState<OfferGovernanceItem[]>([]);
  const [policy, setPolicy] = useState<OfferPolicy | null>(null);
  const [policyDraft, setPolicyDraft] = useState({ maxDiscountPct: "90", maxCombinedDiscountPct: "100" });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getOfferGovernance();
      setItems(data.items ?? []);
      setPolicy(data.policy ?? null);
      if (data.policy) {
        setPolicyDraft({
          maxDiscountPct: String(data.policy.maxDiscountPct),
          maxCombinedDiscountPct: String(data.policy.maxCombinedDiscountPct),
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load store offer governance.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function approve(item: OfferGovernanceItem, status: "ACTIVE" | "REJECTED") {
    setBusyId(item.couponId);
    try {
      await setOfferApproval(item.couponId, { status, sellerShareBps: item.sellerShareBps });
      toast.success(status === "ACTIVE" ? "Offer approved" : "Offer rejected");
      await reload();
    } catch (err) {
      toast.error("Could not update the offer", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusyId(null);
    }
  }

  async function kill(item: OfferGovernanceItem) {
    setBusyId(item.couponId);
    try {
      await killStoreOffer(item.couponId, "Killed from store-offers governance");
      toast.success("Offer killed");
      await reload();
    } catch (err) {
      toast.error("Could not kill the offer", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusyId(null);
    }
  }

  async function savePolicy() {
    const next: OfferPolicy = {
      maxDiscountPct: Number(policyDraft.maxDiscountPct),
      maxCombinedDiscountPct: Number(policyDraft.maxCombinedDiscountPct),
    };
    if (
      !Number.isFinite(next.maxDiscountPct) ||
      !Number.isFinite(next.maxCombinedDiscountPct) ||
      next.maxDiscountPct <= 0 ||
      next.maxCombinedDiscountPct < next.maxDiscountPct
    ) {
      toast.error("Enter caps where the combined cap is at least the single-offer cap.");
      return;
    }
    setBusyId("policy");
    try {
      const saved = await saveOfferPolicy(next);
      setPolicy(saved);
      toast.success("Offer policy saved");
    } catch (err) {
      toast.error("Could not save the offer policy", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-4">
      <SectionCard title="Global discount caps" bodyClassName="p-4">
        <div className="flex flex-wrap items-end gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="og-single">Max single-offer discount %</Label>
            <Input
              id="og-single"
              type="number"
              className="w-40"
              value={policyDraft.maxDiscountPct}
              onChange={(e) => setPolicyDraft((p) => ({ ...p, maxDiscountPct: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="og-combined">Max combined discount %</Label>
            <Input
              id="og-combined"
              type="number"
              className="w-40"
              value={policyDraft.maxCombinedDiscountPct}
              onChange={(e) => setPolicyDraft((p) => ({ ...p, maxCombinedDiscountPct: e.target.value }))}
            />
          </div>
          <Button size="sm" className="gap-2" disabled={busyId === "policy"} onClick={() => void savePolicy()}>
            <Save className="size-4" aria-hidden /> Save caps
          </Button>
        </div>
        {policy?.updatedAt && (
          <p className="mt-2 text-xs text-statement-muted">
            Last updated by {policy.updatedBy || "system"} on{" "}
            {new Date(policy.updatedAt).toLocaleString("en-IN")}
          </p>
        )}
      </SectionCard>

      <DataShell
        loading={loading}
        error={error ?? undefined}
        isEmpty={items.length === 0}
        empty={<EmptyState title="No store offers yet" description="Seller offers appear here for approval." />}
      >
        <SectionCard title="Seller offers" bodyClassName="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Offer</TableHead>
                <TableHead className="text-right">Discount</TableHead>
                <TableHead>Funding split</TableHead>
                <TableHead>Budget cap</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => {
                const usedPct =
                  item.budgetCapPaisa > 0
                    ? Math.min(100, Math.round((item.spentPaisa / item.budgetCapPaisa) * 100))
                    : 0;
                return (
                  <TableRow key={item.couponId} className="h-14">
                    <TableCell className="text-[13px]">
                      <span className="font-medium">{item.title}</span>
                      <span className="num block text-[11px] text-muted-foreground">
                        {item.code || item.couponId} · {item.stackingPolicy}
                      </span>
                    </TableCell>
                    <TableCell className="num text-right text-[13px]">
                      {item.valuePercent}%
                      <span className="block text-[11px] text-muted-foreground">
                        max {formatINR(item.maxDiscountPaisa)}
                      </span>
                    </TableCell>
                    <TableCell className="num text-[12px]">
                      seller {Math.round((item.sellerShareBps ?? 0) / 100)}% · platform{" "}
                      {Math.round((item.platformShareBps ?? 0) / 100)}%
                    </TableCell>
                    <TableCell className="w-40">
                      <div className="text-[11px] tabular-nums text-muted-foreground">
                        {formatINR(item.spentPaisa)} / {formatINR(item.budgetCapPaisa)}
                      </div>
                      <div className="mt-1 h-1.5 rounded-full bg-muted" aria-hidden>
                        <div
                          className={usedPct >= 100 ? "h-1.5 rounded-full bg-destructive" : "h-1.5 rounded-full bg-primary"}
                          style={{ width: `${usedPct}%` }}
                        />
                      </div>
                    </TableCell>
                    <TableCell>
                      <span
                        className={
                          item.active && item.approvalStatus === "ACTIVE"
                            ? "rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300"
                            : item.approvalStatus === "KILLED"
                              ? "rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive"
                              : "rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
                        }
                      >
                        {item.approvalStatus || (item.active ? "ACTIVE" : "INACTIVE")}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1.5">
                        {item.approvalStatus !== "ACTIVE" && item.approvalStatus !== "KILLED" && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busyId === item.couponId}
                            onClick={() => void approve(item, "ACTIVE")}
                          >
                            <Check className="size-3.5" /> Approve
                          </Button>
                        )}
                        {item.approvalStatus === "PENDING_REVIEW" && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busyId === item.couponId}
                            onClick={() => void approve(item, "REJECTED")}
                          >
                            <X className="size-3.5" /> Reject
                          </Button>
                        )}
                        {item.approvalStatus !== "KILLED" && item.active && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busyId === item.couponId}
                            onClick={() => void kill(item)}
                          >
                            <Ban className="size-3.5" /> Kill
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </SectionCard>
      </DataShell>
    </div>
  );
}
