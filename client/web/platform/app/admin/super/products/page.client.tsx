"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { RotateCcw, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import { SectorPill, StatusPill } from "@/components/patterns/Pills";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDate, formatINR, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  deleteProduct,
  fetchProductTrash,
  purgeDeletedProduct,
  restoreDeletedProduct,
  setProductStatus,
  setProductStatusNow,
  type TrashProduct,
} from "@/lib/api";
import { useLiveProducts } from "@/lib/api/hooks";
import type { ProductRecord, Sector } from "@/data/types";
import { ProductThumb } from "@/components/patterns/ProductThumb";
import { ProductReviewDialog } from "@/components/admin/ProductReviewDialog";

const SECTORS: (Sector | "ALL")[] = ["ALL", "MART", "FOOD", "PHARMA"];

type ViewMode = "LISTED" | "REQUESTED" | "DELETED";

const VIEW_LABEL: Record<ViewMode, string> = {
  LISTED: "Listed products",
  REQUESTED: "Requested products",
  DELETED: "Deleted",
};

/** One review card per pack group: a multi-pack submission never splits into disconnected rows. */
function RequestCard({
  group,
  selected,
  onToggle,
  onReview,
  onApprove,
}: {
  group: ProductRecord[];
  selected: boolean;
  onToggle: () => void;
  onReview: () => void;
  onApprove: () => void;
}) {
  const lead = group[0];
  if (!lead) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 p-3">
      <Checkbox checked={selected} onCheckedChange={onToggle} aria-label="Select group" />
      <ProductThumb product={lead} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 truncate text-sm font-medium">{lead.name}</p>
          <StatusPill status={lead.status} />
          <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-bold uppercase text-muted-foreground">
            {group.length} option{group.length === 1 ? "" : "s"}
          </span>
        </div>
        <p className="text-[11px] text-muted-foreground">
          {lead.sellerId} · {lead.sector} · {lead.category || "No category"} ·{" "}
          {lead.submittedAt ? formatDate(lead.submittedAt) : formatDate(lead.createdAt)}
        </p>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {group.map((pack) => (
            <span
              key={pack.productId}
              className="num rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
            >
              {pack.variantLabel || pack.unit || "unit"} · {formatINR(pack.pricePaisa)}
              {pack.mrpPaisa && pack.mrpPaisa > pack.pricePaisa
                ? ` · MRP ${formatINR(pack.mrpPaisa)}`
                : ""}
            </span>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        {lead.status !== "ACTIVE" && (
          <Button size="sm" variant="outline" onClick={onApprove}>
            Approve {group.length > 1 ? `all ${group.length}` : ""}
          </Button>
        )}
        <Button size="sm" onClick={onReview}>
          Review
        </Button>
      </div>
    </div>
  );
}

function SuperProducts() {
  const [sector, setSector] = useState<Sector | "ALL">("ALL");
  const [query, setQuery] = useState("");
  const [viewMode, setViewMode] = useState<ViewMode>("LISTED");
  const [selected, setSelected] = useState<string[]>([]);
  const [reviewId, setReviewId] = useState<string | null>(null);
  // A notification deep link (`/admin/super/products?productId=…`) opens that request's review form.
  const searchParams = useSearchParams();
  const router = useRouter();
  const linkedProductId = searchParams.get("productId");
  useEffect(() => {
    if (linkedProductId) {
      setViewMode("REQUESTED");
      setReviewId(linkedProductId);
    }
  }, [linkedProductId]);

  const [trashed, setTrashed] = useState<TrashProduct[]>([]);
  const [trashLoading, setTrashLoading] = useState(false);
  const [purgeIds, setPurgeIds] = useState<string[] | null>(null);

  // Authoritative read: the hydration slice is written once per login and persisted, so a newly
  // submitted request (or another admin's decision) would never show here without a fresh fetch.
  const all = useLiveProducts({ sector, query });
  const loading = all.loading && all.data.length === 0;
  const activeCount = all.data.filter((p) => p.status === "ACTIVE").length;
  const pendingCount = all.data.filter((p) => p.status === "PENDING_REVIEW").length;
  // A submission is one product, however many packs it carries: the queue shows products, and the
  // option count is what the reviewer needs to see (approving moves every pack of the group).
  const pendingGroups = useMemo(
    () =>
      new Set(
        all.data
          .filter((p) => p.status === "PENDING_REVIEW")
          .map((p) => p.variantGroupId || p.productId),
      ).size,
    [all.data],
  );
  const needsChangesCount = all.data.filter((p) => p.status === "CHANGES_REQUESTED").length;
  const products = useMemo(
    () =>
      all.data.filter((p) =>
        viewMode === "REQUESTED"
          ? p.status === "PENDING_REVIEW" || p.status === "CHANGES_REQUESTED"
          : p.status === "ACTIVE",
      ),
    [all.data, viewMode],
  );

  // One card per pack group: every sibling row a multi-pack submission created stays together.
  const requestGroups = useMemo(() => {
    const buckets = new Map<string, ProductRecord[]>();
    for (const p of products) {
      const key = p.variantGroupId || p.productId;
      const rows = buckets.get(key);
      if (rows) rows.push(p);
      else buckets.set(key, [p]);
    }
    return [...buckets.values()]
      .map((rows) => rows.sort((a, b) => (a.variantOrder ?? 0) - (b.variantOrder ?? 0)))
      .sort((a, b) => (b[0]?.createdAt ?? "").localeCompare(a[0]?.createdAt ?? ""));
  }, [products]);

  const loadTrash = useCallback(() => {
    setTrashLoading(true);
    fetchProductTrash()
      .then((rows) => setTrashed(rows))
      .catch(() => setTrashed([]))
      .finally(() => setTrashLoading(false));
  }, []);

  useEffect(() => {
    if (viewMode === "DELETED") loadTrash();
  }, [viewMode, loadTrash]);

  const deletedRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return trashed.filter((p) => {
      if (sector !== "ALL" && p.app !== sector) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        (p.sellerId ?? "").toLowerCase().includes(q)
      );
    });
  }, [trashed, sector, query]);

  function toggle(id: string) {
    setSelected((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  }

  function toggleGroup(ids: string[]) {
    const allOn = ids.every((id) => selected.includes(id));
    setSelected((list) =>
      allOn ? list.filter((x) => !ids.includes(x)) : [...new Set([...list, ...ids])],
    );
  }

  // Approving any option of a product approves the whole variant group server-side, so one call per
  // product is enough; the toast reports the option rows the reviewer actually approved.
  function approveGroup(group: ProductRecord[]) {
    const lead = group[0];
    if (!lead) return;
    setProductStatusNow(lead.productId, "ACTIVE", "Approved from review card")
      .then(() => {
        toast.success(`Approved ${group.length} option${group.length === 1 ? "" : "s"}`);
        all.refresh();
      })
      .catch((err) => {
        toast.error("Could not approve the product", {
          description: err instanceof Error ? err.message : undefined,
        });
      });
  }

  const selectedGroups = useCallback(() => {
    const byGroup = new Map<string, ProductRecord[]>();
    for (const p of all.data) {
      if (!selected.includes(p.productId)) continue;
      const key = p.variantGroupId || p.productId;
      const rows = byGroup.get(key);
      if (rows) rows.push(p);
      else byGroup.set(key, [p]);
    }
    return [...byGroup.values()];
  }, [all.data, selected]);

  function deleteMany(ids: string[]) {
    ids.forEach((id) => deleteProduct(id, "Bulk removal by super admin"));
    setSelected([]);
    all.refresh();
  }

  async function restoreOne(id: string) {
    try {
      await restoreDeletedProduct(id);
      toast.success("Listing restored", { description: "It returns to its previous status." });
      setSelected((list) => list.filter((x) => x !== id));
      loadTrash();
      all.refresh();
    } catch (err) {
      toast.error("Could not restore the listing", {
        description: err instanceof Error ? err.message : undefined,
      });
      loadTrash();
    }
  }

  async function confirmPurge(ids: string[]) {
    if (ids.length === 0) return;
    try {
      for (const id of ids) {
        await purgeDeletedProduct(id);
      }
      toast.success(
        ids.length === 1 ? "Listing permanently deleted" : `${ids.length} listings permanently deleted`,
      );
      setPurgeIds(null);
      setSelected([]);
      loadTrash();
    } catch (err) {
      toast.error("Could not permanently delete the listing", {
        description: err instanceof Error ? err.message : undefined,
      });
      loadTrash();
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Global catalog"
        description="Every listing across every state and seller. Switch between listed and requested products."
      />

      <KpiStrip
        items={[
          { label: "Active listings", value: formatNumber(activeCount) },
          { label: "Pending review", value: formatNumber(pendingGroups) },
          { label: "Pending options", value: formatNumber(pendingCount) },
          { label: "Needs changes", value: formatNumber(needsChangesCount) },
          {
            label: "Showing",
            value: formatNumber(viewMode === "DELETED" ? deletedRows.length : products.length),
          },
          { label: "Selected", value: formatNumber(selected.length) },
        ]}
      />

      <SectionCard bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <div className="flex items-center gap-1.5">
            <FilterChip
              label={VIEW_LABEL.LISTED}
              active={viewMode === "LISTED"}
              onClick={() => {
                setViewMode("LISTED");
                setSelected([]);
              }}
            />
            <FilterChip
              label={VIEW_LABEL.REQUESTED}
              active={viewMode === "REQUESTED"}
              onClick={() => {
                setViewMode("REQUESTED");
                setSelected([]);
              }}
            />
            <FilterChip
              label={`${VIEW_LABEL.DELETED}${trashed.length ? ` · ${trashed.length}` : ""}`}
              active={viewMode === "DELETED"}
              onClick={() => {
                setViewMode("DELETED");
                setSelected([]);
              }}
            />
            <ComponentHelp id="view-mode-toggle" label="About the listed/requested/deleted switch" />
          </div>
          <div className="flex items-center gap-1.5">
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search product or id"
              className="h-9 w-56"
            />
            <ComponentHelp id="product-search" label="About searching the catalog" />
          </div>
          {SECTORS.map((option) => (
            <FilterChip
              key={option}
              label={option === "ALL" ? "All sectors" : option}
              active={sector === option}
              onClick={() => setSector(option)}
            />
          ))}
          <ComponentHelp id="sector-filter" label="About the sector filter" />
          {selected.length > 0 ? (
            <div className="ml-auto flex items-center gap-1.5">
              {viewMode === "DELETED" ? (
                <Button
                  size="sm"
                  variant="destructive"
                  className="gap-1.5"
                  onClick={() => setPurgeIds([...selected])}
                >
                  <Trash2 className="size-3.5" /> Delete forever ({selected.length})
                </Button>
              ) : (
                <>
                  <ComponentHelp id="approve-selected" label="About bulk approving" />
                  <Button
                    size="sm"
                    onClick={() => {
                      const groups = selectedGroups();
                      const options = groups.reduce((n, rows) => n + rows.length, 0);
                      groups.forEach((rows) => {
                        const lead = rows[0];
                        if (lead) setProductStatus(lead.productId, "ACTIVE", "Bulk approved");
                      });
                      toast.success(
                        `Approved ${options} option${options === 1 ? "" : "s"} across ${groups.length} product${groups.length === 1 ? "" : "s"}`,
                      );
                      setSelected([]);
                      all.refresh();
                    }}
                  >
                    Approve selected
                  </Button>
                  <ComponentHelp id="delete-selected" label="About bulk deleting" />
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button size="sm" variant="destructive">
                        Delete selected
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Delete {selected.length} listings?</AlertDialogTitle>
                        <AlertDialogDescription>
                          They disappear from the consumer app immediately and move to Deleted for 7
                          days, where they can be restored or permanently removed.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction
                          onClick={() => {
                            const ids = [...selected];
                            deleteMany(ids);
                            toast.success(`${ids.length} listings moved to Deleted`);
                          }}
                        >
                          Delete listings
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </>
              )}
            </div>
          ) : null}
        </div>
        <DataShell
          loading={viewMode === "DELETED" ? trashLoading : loading}
          isEmpty={
            viewMode === "DELETED"
              ? deletedRows.length === 0
              : viewMode === "REQUESTED"
                ? requestGroups.length === 0
                : products.length === 0
          }
          empty={
            <EmptyState
              title={
                viewMode === "LISTED"
                  ? "No listed products match"
                  : viewMode === "REQUESTED"
                    ? "No pending requests match"
                    : "Nothing deleted"
              }
              description={
                viewMode === "LISTED"
                  ? "Clear the filters to see the full catalog."
                  : viewMode === "REQUESTED"
                    ? "No seller requests are waiting for a decision right now."
                    : "Deleted listings appear here for 7 days, then they are purged."
              }
            />
          }
        >
          {viewMode === "DELETED" ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      checked={deletedRows.length > 0 && selected.length === deletedRows.length}
                      onCheckedChange={(checked) =>
                        setSelected(checked === true ? deletedRows.map((p) => p.id) : [])
                      }
                      aria-label="Select all deleted listings"
                    />
                  </TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead>Sector</TableHead>
                  <TableHead>Seller</TableHead>
                  <TableHead className="text-right">Price</TableHead>
                  <TableHead>Deleted</TableHead>
                  <TableHead>Purge at</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {deletedRows.map((p) => (
                  <TableRow key={p.id} className="h-12">
                    <TableCell>
                      <Checkbox
                        checked={selected.includes(p.id)}
                        onCheckedChange={() => toggle(p.id)}
                        aria-label={`Select ${p.name}`}
                      />
                    </TableCell>
                    <TableCell className="text-[13px] font-medium">{p.name}</TableCell>
                    <TableCell>
                      <SectorPill sector={p.app} />
                    </TableCell>
                    <TableCell className="num text-[12px] text-muted-foreground">
                      {p.sellerId ?? "—"}
                    </TableCell>
                    <TableCell className="num text-right">
                      {formatINR(Math.round(p.price * 100))}
                    </TableCell>
                    <TableCell className="num text-[12px] text-muted-foreground">
                      {p.deletedAt ? formatDate(p.deletedAt) : "—"}
                    </TableCell>
                    <TableCell className="num text-[12px] text-muted-foreground">
                      {p.purgeAt ? formatDate(p.purgeAt) : "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          className="gap-1.5"
                          onClick={() => void restoreOne(p.id)}
                        >
                          <RotateCcw className="size-3.5" /> Restore
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="gap-1.5 text-destructive hover:text-destructive"
                          onClick={() => setPurgeIds([p.id])}
                        >
                          <Trash2 className="size-3.5" /> Delete forever
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : viewMode === "REQUESTED" ? (
            <div className="divide-y divide-border">
              {requestGroups.map((group) => {
                const first = group[0];
                if (!first) return null;
                return (
                  <RequestCard
                    key={first.productId}
                    group={group}
                    selected={group.every((p) => selected.includes(p.productId))}
                    onToggle={() => toggleGroup(group.map((p) => p.productId))}
                    onReview={() => setReviewId(first.productId)}
                    onApprove={() => approveGroup(group)}
                  />
                );
              })}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <ComponentHelp id="bulk-select" label="About bulk selection" />
                  </TableHead>
                <TableHead>Product</TableHead>
                <TableHead>Sector</TableHead>
                <TableHead>Seller</TableHead>
                <TableHead className="text-right">Price</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">
                  <span className="inline-flex items-center gap-1.5">
                    Actions
                    <ComponentHelp id="view-details" label="About viewing details" />
                  </span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {products.map((product) => (
                <TableRow key={product.productId} className="h-12">
                  <TableCell>
                    <Checkbox
                      checked={selected.includes(product.productId)}
                      onCheckedChange={() => toggle(product.productId)}
                      aria-label={`Select ${product.name}`}
                    />
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <ProductThumb product={product} />
                      <span className="text-[13px] font-medium">{product.name}</span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <SectorPill sector={product.sector} />
                  </TableCell>
                  <TableCell className="num text-[12px] text-muted-foreground">
                    {product.sellerId}
                  </TableCell>
                  <TableCell className="num text-right">{formatINR(product.pricePaisa)}</TableCell>
                  <TableCell>
                    <StatusPill status={product.status} />
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button size="sm" onClick={() => setReviewId(product.productId)}>
                        {product.status === "PENDING_REVIEW" ? "Review" : "Open"}
                      </Button>
                      {product.status === "PENDING_REVIEW" ||
                      product.status === "CHANGES_REQUESTED" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setProductStatus(product.productId, "ACTIVE");
                            toast.success("Listing approved", {
                              description: "It is visible to shoppers immediately.",
                            });
                            all.refresh();
                          }}
                        >
                          Approve
                        </Button>
                      ) : null}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          )}
        </DataShell>
      </SectionCard>

      <ProductReviewDialog
        productId={reviewId}
        onClose={() => {
          setReviewId(null);
          if (linkedProductId) router.replace("/admin/super/products");
        }}
        onDecided={() => all.refresh()}
      />

      <AlertDialog
        open={purgeIds !== null}
        onOpenChange={(open) => !open && setPurgeIds(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Permanently delete {purgeIds?.length ?? 0} listing
              {purgeIds?.length === 1 ? "" : "s"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This removes the row and its stock from the database now. It cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(e) => {
                e.preventDefault();
                void confirmPurge(purgeIds ?? []);
              }}
            >
              Delete forever
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export default SuperProducts;
