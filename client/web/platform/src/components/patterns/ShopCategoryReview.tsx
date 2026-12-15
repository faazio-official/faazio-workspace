"use client";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ApiError } from "@/lib/api/http";
import { useCategoryTree } from "@/lib/api/hooks";
import { updateSellerStoreApplication, type SellerLedgerStore } from "@/lib/api";
import type { Sector, SellerStatus } from "@/data/types";

/**
 * Super Admin review of the shops on one seller account (0192). Each Mart shop is bound to exactly
 * one root category and one of its sub-categories; the binding is editable here before the shop is
 * approved, because approval is what publishes the shop and opens its category for products.
 */
export function ShopCategoryReview({
  sellerId,
  stores,
  loading,
  error,
  onSaved,
}: {
  sellerId: string;
  stores: SellerLedgerStore[];
  loading?: boolean;
  error?: string | null;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState<SellerLedgerStore | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const pending = stores.filter((s) => s.approvalStatus === "PENDING_REVIEW").length;

  const setVerdict = async (store: SellerLedgerStore, status: SellerStatus) => {
    setBusyId(store.storeId);
    try {
      await updateSellerStoreApplication(sellerId, store.storeId, { approvalStatus: status });
      toast.success(status === "ACTIVE" ? "Shop approved and published" : "Shop review updated", {
        description: store.shopName,
      });
      onSaved();
    } catch (err) {
      toast.error("Could not update the shop", {
        description:
          err instanceof ApiError ? err.message : err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <SectionCard
      title="Shops and Mart category"
      description="Every shop on this account with the one Mart category it is bound to. A seller who wants a second category registers a second shop; approve it here once its binding is right."
      actions={
        <span className="num rounded-full border border-border bg-muted px-2.5 py-0.5 text-[12px] text-muted-foreground">
          {pending > 0 ? `${pending} awaiting review` : `${stores.length} shops`}
        </span>
      }
      bodyClassName="p-0"
    >
      <DataShell
        loading={Boolean(loading)}
        error={error ?? null}
        isEmpty={stores.length === 0}
        empty={
          <EmptyState
            title="No shops yet"
            description="This seller account has no shop rows. They appear here as soon as the seller submits a shop."
          />
        }
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Shop</TableHead>
              <TableHead>App</TableHead>
              <TableHead>Mart category</TableHead>
              <TableHead>Sub-category</TableHead>
              <TableHead>FSSAI</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Review</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {stores.map((store) => (
              <TableRow key={store.storeId}>
                <TableCell className="max-w-[220px]">
                  <span className="block truncate text-[13px] font-medium">{store.shopName}</span>
                </TableCell>
                <TableCell className="text-[12px] text-muted-foreground">{store.app || "—"}</TableCell>
                <TableCell className="text-[13px]">
                  {store.sellerCategoryName || (
                    <span className="text-muted-foreground">Not bound</span>
                  )}
                </TableCell>
                <TableCell className="text-[13px]">
                  {store.sellerSubCategoryName || (
                    <span className="text-muted-foreground">Not bound</span>
                  )}
                </TableCell>
                <TableCell>
                  <ShopFssaiCell store={store} />
                </TableCell>
                <TableCell>
                  <ShopStatusBadge status={store.approvalStatus} />
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex justify-end gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setEditing(store)}
                      className="h-8"
                    >
                      Adjust category
                    </Button>
                    {store.approvalStatus === "PENDING_REVIEW" ? (
                      <Button
                        size="sm"
                        onClick={() => setVerdict(store, "ACTIVE")}
                        disabled={busyId === store.storeId || !shopCanGoLive(store)}
                        title={
                          shopCanGoLive(store)
                            ? undefined
                            : "This Food shop has no valid 14-digit FSSAI licence, so it cannot be approved live."
                        }
                        className="h-8"
                      >
                        Approve
                      </Button>
                    ) : store.approvalStatus === "REJECTED" ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setVerdict(store, "PENDING_REVIEW")}
                        disabled={busyId === store.storeId}
                        className="h-8"
                      >
                        Reopen
                      </Button>
                    ) : null}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </DataShell>

      {editing ? (
        <AdjustCategoryDialog
          sellerId={sellerId}
          store={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onSaved();
          }}
        />
      ) : null}
    </SectionCard>
  );
}

function ShopStatusBadge({ status }: { status: string | null | undefined }) {
  if (status === "ACTIVE") return <Badge variant="secondary">Live</Badge>;
  if (status === "REJECTED") return <Badge variant="destructive">Rejected</Badge>;
  if (status === "PENDING_REVIEW") return <Badge>Under review</Badge>;
  return <span className="text-[12px] text-muted-foreground">—</span>;
}

/**
 * 0207: a Food shop can only be live with a valid 14-digit FSSAI number, so the verdict buttons
 * carry the same rule the server enforces instead of letting the approval fail on the round trip.
 */
function shopCanGoLive(store: SellerLedgerStore) {
  if (store.app !== "FOOD") return true;
  return /^[0-9]{14}$/.test((store.fssaiNumber ?? "").trim());
}

function ShopFssaiCell({ store }: { store: SellerLedgerStore }) {
  if (store.app !== "FOOD") return <span className="text-muted-foreground">—</span>;
  if (!shopCanGoLive(store)) {
    return <span className="text-destructive">Missing — required</span>;
  }
  return <span className="num">{store.fssaiNumber}</span>;
}

function AdjustCategoryDialog({
  sellerId,
  store,
  onClose,
  onSaved,
}: {
  sellerId: string;
  store: SellerLedgerStore;
  onClose: () => void;
  onSaved: () => void;
}) {
  const app = (store.app || "MART") as Sector;
  // The whole active tree, not the top-level list: `GET /categories?app=&top_level=true` returns the
  // roots alone, so filtering those for a parent left every sub-category picker empty and the dialog
  // claimed a root had no children even when it had them.
  const categories = useCategoryTree(app);
  const roots = useMemo(() => categories.filter((c) => !c.parentId && c.isActive), [categories]);
  const [rootId, setRootId] = useState(store.sellerCategoryId ?? "");
  const [subId, setSubId] = useState(store.sellerSubCategoryId ?? "");
  const [busy, setBusy] = useState(false);
  const subs = useMemo(
    () => categories.filter((c) => c.isActive && c.parentId && c.parentId === rootId),
    [categories, rootId],
  );
  const canSave = Boolean(rootId && subId);
  const isMart = app === "MART";

  const save = async () => {
    setBusy(true);
    try {
      await updateSellerStoreApplication(sellerId, store.storeId, {
        sellerCategoryId: rootId,
        sellerSubCategoryId: subId,
      });
      toast.success("Mart category updated", { description: store.shopName });
      onSaved();
    } catch (err) {
      toast.error("Could not update the category", {
        description:
          err instanceof ApiError ? err.message : err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>Adjust the Mart category</DialogTitle>
          <DialogDescription>
            {store.shopName} — one root category, one sub-category under it. Products can only use
            sub-categories of the root saved here.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Root category</Label>
            <Select
              value={rootId}
              onValueChange={(v) => {
                setRootId(v);
                setSubId("");
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="Pick a root category" />
              </SelectTrigger>
              <SelectContent>
                {roots.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Sub-category</Label>
            <Select value={subId} onValueChange={setSubId} disabled={!rootId}>
              <SelectTrigger>
                <SelectValue placeholder={rootId ? "Pick a sub-category" : "Pick a root first"} />
              </SelectTrigger>
              <SelectContent>
                {subs.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {rootId && subs.length === 0 ? (
              <p className="text-[12px] text-muted-foreground">
                This category has no sub-categories yet. Add them under Super Admin › Categories
                first.
              </p>
            ) : null}
          </div>
          {!isMart ? (
            <p className="text-[12px] text-muted-foreground">
              The hard Mart binding applies to MART shops only. This shop is {app}.
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!canSave || busy}>
            {busy ? "Saving…" : "Save category"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
