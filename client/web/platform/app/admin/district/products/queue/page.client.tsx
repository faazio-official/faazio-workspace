"use client";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { SectorPill } from "@/components/patterns/Pills";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDate, formatINR } from "@/lib/format";
import { setProductStatus } from "@/lib/api";
import { usePortalLoading, useProducts } from "@/lib/api/hooks";
import { ProductThumb } from "@/components/patterns/ProductThumb";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";

const MAX_REASON = 500;

type QueueProduct = ReturnType<typeof useProducts>[number];

function ListingQueue() {
  const loading = usePortalLoading();
  const pending = useProducts({ status: "PENDING_REVIEW" });
  const [rejecting, setRejecting] = useState<{
    id: string;
    name: string;
    options: number;
  } | null>(null);
  // mode "REJECTED" is terminal-for-the-draft; "CHANGES_REQUESTED" keeps the listing editable so the
  // seller can fix the flagged details and resubmit without re-entering everything.
  const [mode, setMode] = useState<"REJECTED" | "CHANGES_REQUESTED">("REJECTED");
  const [reason, setReason] = useState("");

  // One row per product: every pack of a multi-option submission (its sibling catalog.products rows)
  // is reviewed together, because the decision moves the whole variant group server-side.
  const groups = useMemo(() => {
    const buckets = new Map<string, QueueProduct[]>();
    for (const product of pending) {
      const key = product.variantGroupId || product.productId;
      const rows = buckets.get(key);
      if (rows) rows.push(product);
      else buckets.set(key, [product]);
    }
    return [...buckets.values()].map((rows) =>
      rows.sort((a, b) => (a.variantOrder ?? 0) - (b.variantOrder ?? 0)),
    );
  }, [pending]);

  function openReview(
    product: { productId: string; name: string },
    options: number,
    next: "REJECTED" | "CHANGES_REQUESTED",
  ) {
    setMode(next);
    setRejecting({ id: product.productId, name: product.name, options });
    setReason("");
  }

  async function approve(product: QueueProduct, options: number) {
    try {
      await setProductStatus(product.productId, "ACTIVE");
      toast.success(`Approved ${options} option${options === 1 ? "" : "s"}`);
    } catch {
      toast.error("Could not approve the listing");
    }
  }

  async function confirmReview() {
    if (!rejecting) return;
    const message = reason.trim();
    if (!message) {
      toast.error("Add a reason so the seller knows what to fix");
      return;
    }
    try {
      await setProductStatus(rejecting.id, mode, message);
      toast.success(
        mode === "REJECTED"
          ? `Listing rejected (${rejecting.options} option${rejecting.options === 1 ? "" : "s"})`
          : `Changes requested (${rejecting.options} option${rejecting.options === 1 ? "" : "s"})`,
        { description: "The seller will see your note." },
      );
      setRejecting(null);
      setReason("");
    } catch {
      toast.error("Could not save the review");
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Listing queue"
        description="Approved listings become visible in the consumer app immediately."
      />

      {/* Item approval pipeline audit (read-only reference: schema, seller writes, customer reads, queues) */}
      <div className="flex justify-end">
        <a
          href="/docs/item-approval-pipeline-forensics.md"
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-[44px] items-center rounded-full border border-border bg-card px-3 py-1.5 text-[11px] font-semibold text-info hover:bg-muted sm:min-h-0"
        >
          Architecture report
        </a>
      </div>

      <SectionCard bodyClassName="p-0">
        <DataShell
          loading={loading}
          isEmpty={pending.length === 0}
          empty={
            <EmptyState
              title="Queue is clear"
              description="No listings from your district are waiting for approval."
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Product</TableHead>
                <TableHead>Sector</TableHead>
                <TableHead>Seller</TableHead>
                <TableHead className="text-right">Price</TableHead>
                <TableHead>Submitted</TableHead>
                <TableHead className="text-right">
                  <span className="inline-flex items-center gap-1.5">
                    Decision
                    <ComponentHelp id="approve-button" label="About approving a listing" />
                    <ComponentHelp id="reject-button" label="About rejecting a listing" />
                  </span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.map((group) => {
                const lead = group[0];
                if (!lead) return null;
                return (
                  <TableRow key={lead.variantGroupId || lead.productId} className="h-12">
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <ProductThumb product={lead} />
                        <span className="min-w-0">
                          <span className="block text-[13px] font-medium">{lead.name}</span>
                          <span className="block text-[10px] text-muted-foreground">
                            {group.length} option{group.length === 1 ? "" : "s"} ·{" "}
                            {group
                              .map(
                                (p) =>
                                  `${p.variantLabel || p.unit || "unit"} ${formatINR(p.pricePaisa)}`,
                              )
                              .join(" · ")}
                          </span>
                          {!lead.mrpPaisa ? (
                            <span className="block text-[10px] font-semibold text-warning">
                              Missing MRP
                            </span>
                          ) : null}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell>
                      <SectorPill sector={lead.sector} />
                    </TableCell>
                    <TableCell className="num text-[12px] text-muted-foreground">
                      {lead.sellerId}
                    </TableCell>
                    <TableCell className="num text-right">{formatINR(lead.pricePaisa)}</TableCell>
                    <TableCell className="num text-[12px]">{formatDate(lead.createdAt)}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        <Button size="sm" onClick={() => approve(lead, group.length)}>
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openReview(lead, group.length, "CHANGES_REQUESTED")}
                        >
                          Request changes
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openReview(lead, group.length, "REJECTED")}
                        >
                          Reject
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <Dialog open={rejecting !== null} onOpenChange={(open) => !open && setRejecting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {mode === "REJECTED" ? "Reject this listing?" : "Request changes on this listing?"}
            </DialogTitle>
            <DialogDescription>
              {rejecting?.name}{" "}
              {mode === "REJECTED"
                ? "will stay hidden from shoppers. Tell the seller what to fix so they can submit it again."
                : "stays hidden from shoppers and goes back to the seller to edit. Your note tells them exactly what to fix before resubmitting."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="reject-reason">Reason</Label>
            <Textarea
              id="reject-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value.slice(0, MAX_REASON))}
              placeholder="e.g. Product photo is blurred and the name is missing the pack size."
              rows={4}
            />
            <p className="text-right text-[11px] text-muted-foreground">
              {reason.length}/{MAX_REASON}
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={confirmReview} disabled={reason.trim().length === 0}>
              {mode === "REJECTED" ? "Reject listing" : "Send back with changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default ListingQueue;
