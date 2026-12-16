"use client";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SectionCard } from "@/components/patterns/SectionCard";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  cancelSellerDeletion,
  deleteSeller,
  fetchSellerDeletionPreview,
  type SellerDeleteResult,
  type SellerDeletionPreview,
} from "@/lib/api";
import { ApiError } from "@/lib/api/http";

function rupees(paisa: number): string {
  return `₹${(paisa / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

/**
 * Super Admin "Drain & Purge" control for one seller (0193). The confirmation always shows the live
 * preview, so the admin sees exactly which catalogue, ads, media and money rows the purge would
 * erase — and which in-flight orders still hold it back — before confirming.
 */
export function SellerDeletionCard({
  sellerId,
  onChanged,
  onDeleted,
  initialOpen = false,
}: {
  sellerId: string;
  onChanged: () => void;
  /** Called once the removal actually landed, so a detail page can leave the retired seller. */
  onDeleted?: (() => void) | undefined;
  /** Open the confirmation dialog as soon as the preview lands (the list page's Delete Seller action). */
  initialOpen?: boolean;
}) {
  const [preview, setPreview] = useState<SellerDeletionPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SellerDeleteResult | null>(null);
  const [autoOpened, setAutoOpened] = useState(false);

  const loadPreview = useCallback(async () => {
    setPreviewError(null);
    try {
      setPreview(await fetchSellerDeletionPreview(sellerId));
    } catch (err) {
      setPreviewError(err instanceof ApiError ? err.message : "Could not load the deletion preview");
    }
  }, [sellerId]);

  useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  // The list page opens this card from a "Delete seller" button: show the same preview-backed
  // confirmation straight away, and keep the queued state as a card instead of a dialog.
  useEffect(() => {
    if (autoOpened || !initialOpen || !preview) return;
    if (preview.status === "PENDING_DELETION") return;
    setAutoOpened(true);
    setOpen(true);
  }, [autoOpened, initialOpen, preview]);

  async function confirmDelete() {
    setBusy(true);
    try {
      const res = await deleteSeller(sellerId);
      setResult(res);
      setPreview(res.preview);
      toast.success(
        res.purged
          ? "Seller removed and all their data purged"
          : "Seller hidden; removal completes when the last live order ends",
      );
      // A detail page leaves the retired seller at once; only a list page re-reads in place.
      if (onDeleted) onDeleted();
      else onChanged();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not remove the seller");
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    setBusy(true);
    try {
      await cancelSellerDeletion(sellerId);
      toast.success("Removal cancelled — the seller is restored to its previous status");
      await loadPreview();
      onChanged();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not cancel the removal");
    } finally {
      setBusy(false);
    }
  }

  const queued = preview?.status === "PENDING_DELETION";
  const blocked = (preview?.activeOrderCount ?? 0) > 0;

  return (
    <SectionCard
      title="Remove seller"
      description="Two-phase removal: the shop is hidden immediately, then purged now if it has no live orders — or the moment its last delivery finishes."
      className="border-destructive/40"
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-start gap-3 rounded-md bg-destructive/5 p-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
          <p className="text-muted-foreground">
            Removal is permanent once purged: stores, catalogue, menus, inventory, ads and uploaded
            media are hard-deleted. Completed orders, GST/TCS/TDS ledger rows and payouts are kept
            and detached, so receipts, tax audits and customer history stay intact.
          </p>
        </div>

        {previewError ? (
          <p className="text-sm text-destructive">{previewError}</p>
        ) : !preview ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Checking live orders and
            attached data…
          </div>
        ) : queued ? (
          <div className="flex flex-col gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3">
            <p className="text-sm font-medium text-destructive">
              Scheduled for removal — hidden from customers and unable to take new orders. It is
              purged automatically once every live order reaches a terminal state.
            </p>
            <p className="text-sm text-muted-foreground">
              {blocked
                ? `${preview.activeOrderCount} live order${preview.activeOrderCount === 1 ? "" : "s"} still in delivery.`
                : "No live orders remain — the purge runs on the next sweep."}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => void undo()} disabled={busy}>
                {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                Cancel removal
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setOpen(true)} disabled={busy}>
                View what will be purged
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <Button variant="destructive" size="sm" onClick={() => setOpen(true)}>
              Remove seller
            </Button>
          </div>
        )}
      </div>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setResult(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{result ? "Removal submitted" : "Remove this seller?"}</DialogTitle>
            <DialogDescription>
              {result?.purged
                ? "The seller and all of their operational data were purged. Orders and financial ledger rows were detached and kept."
                : result
                  ? "The seller is hidden and will be purged when the last live order ends."
                  : "This cannot be undone once the purge runs. Live deliveries are never cut off."}
            </DialogDescription>
          </DialogHeader>

          {!result && preview ? (
            <div className="flex flex-col gap-3 text-sm">
              <p>
                <span className="font-medium">{preview.shopName || preview.sellerId}</span>
                <span className="text-muted-foreground"> — status {preview.status}</span>
              </p>

              {blocked ? (
                <div className="rounded-md bg-destructive/5 p-3">
                  <p className="font-medium">
                    {preview.activeOrderCount} live order
                    {preview.activeOrderCount === 1 ? "" : "s"} still in delivery
                  </p>
                  <p className="text-muted-foreground">
                    The shop is hidden immediately; the purge waits for these to finish.
                  </p>
                  <ul className="mt-2 flex flex-col gap-1">
                    {preview.activeOrders.slice(0, 6).map((order) => (
                      <li key={order.orderId} className="text-xs text-muted-foreground">
                        {order.orderNumber} · {order.status}
                        {order.items.length ? ` · ${order.items.slice(0, 3).join(", ")}` : ""}
                      </li>
                    ))}
                  </ul>
                  {preview.activeOrderCount > 6 ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      +{preview.activeOrderCount - 6} more
                    </p>
                  ) : null}
                </div>
              ) : (
                <p className="text-muted-foreground">
                  No live orders — the purge runs immediately.
                </p>
              )}

              <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
                <dt className="text-muted-foreground">Stores</dt>
                <dd>{preview.storeCount}</dd>
                <dt className="text-muted-foreground">Catalogue items</dt>
                <dd>
                  {preview.itemCounts.total}
                  {preview.itemCounts.total > 0 ? (
                    <span className="text-muted-foreground">
                      {" "}
                      (mart {preview.itemCounts.mart} · food {preview.itemCounts.food} · pharma{" "}
                      {preview.itemCounts.pharma})
                    </span>
                  ) : null}
                </dd>
                <dt className="text-muted-foreground">Unsettled payouts</dt>
                <dd>{rupees(preview.unsettledPayoutPaisa)}</dd>
                <dt className="text-muted-foreground">Ad wallet</dt>
                <dd>{rupees(preview.adWalletPaisa)}</dd>
              </dl>
            </div>
          ) : null}

          <DialogFooter>
            {result ? (
              <Button onClick={() => setOpen(false)}>Done</Button>
            ) : (
              <>
                <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  onClick={() => void confirmDelete()}
                  disabled={busy || !preview}
                >
                  {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                  {blocked ? "Hide now, purge after deliveries" : "Remove permanently"}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SectionCard>
  );
}
