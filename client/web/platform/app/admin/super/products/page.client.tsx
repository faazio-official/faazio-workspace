"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { SectionCard } from "@/components/patterns/SectionCard";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { StatusPill } from "@/components/patterns/Pills";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
import { formatDate, formatINR, formatNumber } from "@/lib/format";
import { ITEM_REVIEW_TABS } from "@/lib/labels";
import { cn } from "@/lib/utils";
import {
  deleteProduct,
  deleteProductGroup,
  fetchProductTrash,
  purgeDeletedProduct,
  restoreDeletedProduct,
  setProductStatus,
  type TrashProduct,
} from "@/lib/api";
import { useLiveProducts } from "@/lib/api/hooks";
import { useLiveJson } from "@/lib/api/live";
import { foldGroups, type VariantGroup } from "@/lib/variants/group";
import type { ProductRecord, ProductStatus, Sector } from "@/data/types";
import { ProductThumb } from "@/components/patterns/ProductThumb";
import { ProductReviewDialog } from "@/components/admin/ProductReviewDialog";

const SECTORS: (Sector | "ALL")[] = ["ALL", "MART", "FOOD", "PHARMA"];

type Tab =
  "PENDING_REVIEW" | "CHANGES_REQUESTED" | "ACTIVE" | "REJECTED" | "DELISTED" | "TRASH" | "ALL";

const TABS = ITEM_REVIEW_TABS as { id: Tab; label: string }[];

const PAGE_SIZES = [25, 50] as const;
type PageSize = (typeof PAGE_SIZES)[number];

type Group = VariantGroup<ProductRecord>;

interface TrashGroup {
  key: string;
  rows: TrashProduct[];
  primary: TrashProduct;
}

type NoteStatus = "CHANGES_REQUESTED" | "REJECTED" | "DELISTED";

const NOTE_COPY: Record<NoteStatus, { title: string; cta: string; verb: string }> = {
  CHANGES_REQUESTED: { title: "Request changes", cta: "Send request", verb: "Changes requested" },
  REJECTED: { title: "Reject listing", cta: "Reject", verb: "Rejected" },
  DELISTED: { title: "Delist listing", cta: "Delist", verb: "Delisted" },
};

function errorText(reason: unknown): string {
  return reason instanceof Error && reason.message
    ? reason.message
    : "The server rejected the change.";
}

/** Grouped truth for the row: a group is only as healthy as its worst option. */
function groupStatus(group: Group): ProductStatus {
  return group.status ?? "DRAFT";
}

function groupNote(group: Group): string | undefined {
  return group.options.find((o) => o.reviewReason)?.reviewReason;
}

function mrpIssue(group: Group): boolean {
  return group.options.some(
    (o) => o.mrpPaisa !== undefined && o.mrpPaisa > 0 && o.mrpPaisa <= o.pricePaisa,
  );
}

function foldTrash(rows: TrashProduct[]): TrashGroup[] {
  const buckets = new Map<string, TrashProduct[]>();
  for (const row of rows) {
    const key = row.variantGroupId || row.id;
    const at = buckets.get(key);
    if (at) at.push(row);
    else buckets.set(key, [row]);
  }
  return Array.from(buckets.entries())
    .map(([key, items]) => {
      const sorted = items.slice().sort((a, b) => (a.variantOrder ?? 0) - (b.variantOrder ?? 0));
      return { key, rows: sorted, primary: sorted[0] as TrashProduct };
    })
    .sort((a, b) => Date.parse(b.primary.deletedAt) - Date.parse(a.primary.deletedAt));
}

function SuperProducts() {
  const [tab, setTab] = useState<Tab>("PENDING_REVIEW");
  const [sector, setSector] = useState<Sector | "ALL">("ALL");
  const [query, setQuery] = useState("");
  const [storeId, setStoreId] = useState("ALL");
  const [pageSize, setPageSize] = useState<PageSize>(25);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [noteTarget, setNoteTarget] = useState<{ status: NoteStatus; groups: Group[] } | null>(
    null,
  );
  const [note, setNote] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Group[] | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [purgeTarget, setPurgeTarget] = useState<TrashGroup[] | null>(null);

  const [trash, setTrash] = useState<TrashProduct[]>([]);
  const [trashLoading, setTrashLoading] = useState(false);
  const [trashError, setTrashError] = useState<string | null>(null);

  const searchParams = useSearchParams();
  const router = useRouter();
  const linkedProductId = searchParams.get("productId");

  // The super-admin board is the seller pricing projection with an empty scope, so it sees every
  // seller. Filtering happens on the folded groups below, which keeps each option group whole.
  const all = useLiveProducts({});
  const visits = useLiveJson<{ totals?: { views?: number } }>("/admin/product-views?days=30", {
    intervalMs: 60_000,
    idleIntervalMs: 180_000,
  });
  const visits30d = visits.data?.totals?.views;

  useEffect(() => {
    if (!linkedProductId) return;
    setReviewId(linkedProductId);
    router.replace("/admin/super/products");
  }, [linkedProductId, router]);

  const loadTrash = useCallback(async () => {
    setTrashLoading(true);
    setTrashError(null);
    try {
      setTrash(await fetchProductTrash());
    } catch (err) {
      setTrashError(errorText(err));
    } finally {
      setTrashLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === "TRASH") void loadTrash();
  }, [tab, loadTrash]);

  useEffect(() => {
    setPage(1);
    setSelected([]);
  }, [tab, sector, storeId, query, pageSize]);

  const liveGroups = useMemo(() => foldGroups(all.data, (p) => p), [all.data]);
  const trashGroups = useMemo(() => foldTrash(trash), [trash]);

  const counts = useMemo(() => {
    const next: Record<Tab, number> = {
      PENDING_REVIEW: 0,
      CHANGES_REQUESTED: 0,
      ACTIVE: 0,
      REJECTED: 0,
      DELISTED: 0,
      TRASH: trashGroups.length,
      ALL: liveGroups.length,
    };
    for (const group of liveGroups) {
      if (group.status === "PENDING_REVIEW") next.PENDING_REVIEW += 1;
      else if (group.status === "CHANGES_REQUESTED") next.CHANGES_REQUESTED += 1;
      else if (group.status === "ACTIVE") next.ACTIVE += 1;
      else if (group.status === "REJECTED") next.REJECTED += 1;
      else if (group.status === "DELISTED") next.DELISTED += 1;
    }
    return next;
  }, [liveGroups, trashGroups.length]);

  const storeOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const product of all.data) {
      if (product.storeId) byId.set(product.storeId, product.storeName || product.storeId);
    }
    for (const row of trash) {
      if (row.storeId) byId.set(row.storeId, row.storeName || row.storeId);
    }
    return Array.from(byId.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [all.data, trash]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return liveGroups.filter((group) => {
      if (sector !== "ALL" && group.primary.sector !== sector) return false;
      if (storeId !== "ALL" && !group.options.some((o) => o.storeId === storeId)) return false;
      if (!q) return true;
      return group.options.some(
        (o) =>
          o.name.toLowerCase().includes(q) ||
          o.productId.toLowerCase().includes(q) ||
          o.storeId.toLowerCase().includes(q) ||
          (o.storeName ?? "").toLowerCase().includes(q) ||
          (o.sellerName ?? "").toLowerCase().includes(q) ||
          o.sellerId.toLowerCase().includes(q) ||
          o.category.toLowerCase().includes(q) ||
          (o.variantLabel ?? "").toLowerCase().includes(q),
      );
    });
  }, [liveGroups, sector, storeId, query]);

  const filteredTrash = useMemo(() => {
    const q = query.trim().toLowerCase();
    return trashGroups.filter((group) => {
      if (sector !== "ALL" && group.primary.app !== sector) return false;
      if (storeId !== "ALL" && group.primary.storeId !== storeId) return false;
      if (!q) return true;
      return group.rows.some(
        (o) =>
          o.name.toLowerCase().includes(q) ||
          o.id.toLowerCase().includes(q) ||
          (o.storeName ?? "").toLowerCase().includes(q) ||
          (o.sellerName ?? "").toLowerCase().includes(q) ||
          (o.sellerId ?? "").toLowerCase().includes(q) ||
          (o.variantLabel ?? "").toLowerCase().includes(q),
      );
    });
  }, [trashGroups, sector, storeId, query]);

  const sortedGroups = useMemo(() => {
    const list = filteredGroups.filter((group) => tab === "ALL" || group.status === tab);
    const stamp = (group: Group) =>
      Date.parse(
        tab === "PENDING_REVIEW"
          ? (group.primary.submittedAt ?? group.primary.createdAt)
          : group.primary.createdAt,
      ) || 0;
    list.sort((a, b) => (tab === "PENDING_REVIEW" ? stamp(a) - stamp(b) : stamp(b) - stamp(a)));
    return list;
  }, [filteredGroups, tab]);

  const totalRows = tab === "TRASH" ? filteredTrash.length : sortedGroups.length;
  const pageCount = Math.max(1, Math.ceil(totalRows / pageSize));
  const safePage = Math.min(page, pageCount);
  const groupPage =
    tab === "TRASH" ? [] : sortedGroups.slice((safePage - 1) * pageSize, safePage * pageSize);
  const trashPage =
    tab === "TRASH" ? filteredTrash.slice((safePage - 1) * pageSize, safePage * pageSize) : [];
  const pageKeys = tab === "TRASH" ? trashPage.map((g) => g.key) : groupPage.map((g) => g.key);
  const pageSelected = pageKeys.filter((key) => selected.includes(key)).length;
  const allPageSelected = pageKeys.length > 0 && pageSelected === pageKeys.length;

  const selectedGroups = sortedGroups.filter((group) => selected.includes(group.key));
  const selectedTrash = filteredTrash.filter((group) => selected.includes(group.key));

  function toggleSelected(key: string) {
    setSelected((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    );
  }

  function toggleAllOnPage() {
    setSelected((current) => {
      if (allPageSelected) return current.filter((key) => !pageKeys.includes(key));
      return Array.from(new Set([...current, ...pageKeys]));
    });
  }

  function toggleExpanded(key: string) {
    setExpanded((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    );
  }

  function openNote(groups: Group[], status: NoteStatus) {
    setNote("");
    setNoteTarget({ status, groups });
  }

  async function approveGroups(groups: Group[]) {
    if (groups.length === 0 || busy) return;
    setBusy(true);
    const results = await Promise.allSettled(
      groups.map((group) => setProductStatus(group.primary.productId, "ACTIVE")),
    );
    const ok = results.filter((result) => result.status === "fulfilled").length;
    const failed = results.length - ok;
    if (failed > 0) {
      toast.error(`Approved ${ok} of ${results.length}`, {
        description: `${failed} group${failed === 1 ? "" : "s"} could not be approved.`,
      });
    } else {
      toast.success(`Approved ${ok} group${ok === 1 ? "" : "s"}`);
    }
    setSelected([]);
    setBusy(false);
    all.refresh();
  }

  async function applyNote() {
    if (!noteTarget || busy) return;
    const text = note.trim();
    if (!text) {
      toast.error("Add a note so the seller knows what to fix");
      return;
    }
    setBusy(true);
    const results = await Promise.allSettled(
      noteTarget.groups.map((group) =>
        setProductStatus(group.primary.productId, noteTarget.status, text),
      ),
    );
    const ok = results.filter((result) => result.status === "fulfilled").length;
    const failed = results.length - ok;
    if (failed > 0) {
      toast.error(`${NOTE_COPY[noteTarget.status].verb} ${ok} of ${results.length}`, {
        description: `${failed} group${failed === 1 ? "" : "s"} did not save.`,
      });
    } else {
      toast.success(`${NOTE_COPY[noteTarget.status].verb} ${ok} group${ok === 1 ? "" : "s"}`, {
        description: "The seller will see your note.",
      });
    }
    setNoteTarget(null);
    setNote("");
    setSelected([]);
    setBusy(false);
    all.refresh();
  }

  async function deleteLiveGroup(group: Group, reason: string): Promise<void> {
    const groupId = group.primary.variantGroupId || "";
    if (groupId) {
      await deleteProductGroup(groupId, reason);
      return;
    }
    // Legacy rows without a group id have no group endpoint to cascade through.
    const results = await Promise.allSettled(
      group.options.map((option) => deleteProduct(option.productId, reason)),
    );
    const failure = results.find((result) => result.status === "rejected");
    if (failure && failure.status === "rejected") throw failure.reason;
  }

  async function deleteGroups(groups: Group[]) {
    if (groups.length === 0 || busy) return;
    setBusy(true);
    const reason = deleteReason.trim() || "Removed by super admin";
    const results = await Promise.allSettled(groups.map((group) => deleteLiveGroup(group, reason)));
    const ok = results.filter((result) => result.status === "fulfilled").length;
    const failed = results.length - ok;
    if (failed > 0) {
      toast.error(`Deleted ${ok} of ${results.length}`, {
        description: `${failed} group${failed === 1 ? "" : "s"} could not be deleted.`,
      });
    } else {
      toast.success(`Deleted ${ok} group${ok === 1 ? "" : "s"}`, {
        description: "Every option moved to Trash for 7 days.",
      });
    }
    setDeleteTarget(null);
    setDeleteReason("");
    setSelected([]);
    setBusy(false);
    all.refresh();
  }

  async function restoreTrash(groups: TrashGroup[]) {
    if (groups.length === 0 || busy) return;
    setBusy(true);
    const results = await Promise.allSettled(
      groups.flatMap((group) => group.rows.map((row) => restoreDeletedProduct(row.id))),
    );
    const ok = results.filter((result) => result.status === "fulfilled").length;
    const failed = results.length - ok;
    if (failed > 0) toast.error(`Restored ${ok} of ${results.length} options`);
    else toast.success(`Restored ${ok} option${ok === 1 ? "" : "s"}`);
    setSelected([]);
    setBusy(false);
    await loadTrash();
    all.refresh();
  }

  async function purgeTrash() {
    if (!purgeTarget || busy) return;
    setBusy(true);
    const groups = purgeTarget;
    const results = await Promise.allSettled(
      groups.flatMap((group) => group.rows.map((row) => purgeDeletedProduct(row.id))),
    );
    const ok = results.filter((result) => result.status === "fulfilled").length;
    const failed = results.length - ok;
    if (failed > 0) toast.error(`Deleted ${ok} of ${results.length} options forever`);
    else toast.success(`Deleted ${ok} option${ok === 1 ? "" : "s"} forever`);
    setPurgeTarget(null);
    setSelected([]);
    setBusy(false);
    await loadTrash();
  }

  function quickActions(group: Group) {
    const status = groupStatus(group);
    const pending = status === "PENDING_REVIEW" || status === "CHANGES_REQUESTED";
    const returned = status === "REJECTED" || status === "DELISTED";
    return (
      <div className="flex items-center justify-end gap-1">
        {pending ? (
          <>
            <Button size="sm" disabled={busy} onClick={() => void approveGroups([group])}>
              Approve
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => openNote([group], "CHANGES_REQUESTED")}
            >
              Request changes
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive"
              disabled={busy}
              onClick={() => openNote([group], "REJECTED")}
            >
              Reject
            </Button>
          </>
        ) : null}
        {returned ? (
          <>
            <Button size="sm" disabled={busy} onClick={() => void approveGroups([group])}>
              Re-Approve
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive"
              disabled={busy}
              onClick={() => setDeleteTarget([group])}
            >
              Delete
            </Button>
          </>
        ) : null}
        {status === "ACTIVE" ? (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => openNote([group], "DELISTED")}
            >
              Delist
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive"
              disabled={busy}
              onClick={() => setDeleteTarget([group])}
            >
              Delete
            </Button>
          </>
        ) : null}
        {!pending && !returned && status !== "ACTIVE" ? (
          <Button
            size="sm"
            variant="ghost"
            className="text-destructive"
            disabled={busy}
            onClick={() => setDeleteTarget([group])}
          >
            Delete
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={() => setReviewId(group.primary.productId)}>
          Inspect
        </Button>
      </div>
    );
  }

  const isTrash = tab === "TRASH";
  const bulkCount = isTrash ? selectedTrash.length : selectedGroups.length;

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="items" />

      <PageHeader title="Items to Review" description="Approve, price and moderate every listing." />

      <KpiStrip
        items={[
          {
            label: "Pending review",
            value: all.loading ? "…" : formatNumber(counts.PENDING_REVIEW),
            info: "Listing groups with a new or edited option waiting for a moderation decision.",
          },
          {
            label: "Live",
            value: all.loading ? "…" : formatNumber(counts.ACTIVE),
            info: "Listing groups whose options are all active and visible to customers.",
          },
          {
            label: "Changes requested",
            value: all.loading ? "…" : formatNumber(counts.CHANGES_REQUESTED),
            info: "Listing groups sent back to the seller with a review note.",
          },
          {
            label: "Rejected",
            value: all.loading ? "…" : formatNumber(counts.REJECTED),
            info: "Listing groups rejected after review; the seller can resubmit.",
          },
          {
            label: "Delisted",
            value: all.loading ? "…" : formatNumber(counts.DELISTED),
            info: "Previously live listing groups taken down by moderation.",
          },
          {
            label: "Visits (30d)",
            value: visits.data === undefined ? (visits.error ? "—" : "…") : formatNumber(visits30d ?? 0),
            info: "Product visits recorded by the customer app in the last 30 days (catalog.product_views). Per-store conversion is on Views.",
          },
        ]}
      />

      <SectionCard bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border p-3">
          {TABS.map((item) => (
            <FilterChip
              key={item.id}
              label={`${item.label} · ${counts[item.id]}`}
              active={tab === item.id}
              onClick={() => setTab(item.id)}
            />
          ))}
          <ComponentHelp id="view-mode-toggle" label="About the moderation tabs" />
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search product, store, seller or ID"
            className="h-[36px] w-64"
          />
          <ComponentHelp id="product-search" label="About searching the catalog" />
          <div className="flex items-center gap-1.5">
            {SECTORS.map((option) => (
              <FilterChip
                key={option}
                label={option === "ALL" ? "All sectors" : option}
                active={sector === option}
                onClick={() => setSector(option)}
              />
            ))}
          </div>
          <ComponentHelp id="sector-filter" label="About the sector filter" />
          <select
            value={storeId}
            onChange={(e) => setStoreId(e.target.value)}
            aria-label="Filter by store"
            className="h-[36px] max-w-52 rounded-md border border-border bg-card px-2 text-[12px] text-foreground focus-ringed"
          >
            <option value="ALL">All stores</option>
            {storeOptions.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <div className="ml-auto flex items-center gap-2">
            <select
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value) as PageSize)}
              aria-label="Groups per page"
              className="h-[36px] rounded-md border border-border bg-card px-2 text-[12px] text-foreground focus-ringed"
            >
              {PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size} / page
                </option>
              ))}
            </select>
          </div>
        </div>

        {bulkCount > 0 ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/40 px-3 py-2">
            <span className="text-[12px] font-medium">{bulkCount} selected</span>
            {isTrash ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void restoreTrash(selectedTrash)}
                >
                  Restore
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => setPurgeTarget(selectedTrash)}
                >
                  Delete forever
                </Button>
              </>
            ) : (
              <>
                {tab !== "ACTIVE" ? (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => void approveGroups(selectedGroups)}
                  >
                    Approve
                  </Button>
                ) : null}
                {tab === "PENDING_REVIEW" || tab === "CHANGES_REQUESTED" || tab === "ALL" ? (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => openNote(selectedGroups, "CHANGES_REQUESTED")}
                    >
                      Request changes
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => openNote(selectedGroups, "REJECTED")}
                    >
                      Reject
                    </Button>
                  </>
                ) : null}
                {tab === "ACTIVE" || tab === "ALL" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => openNote(selectedGroups, "DELISTED")}
                  >
                    Delist
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => setDeleteTarget(selectedGroups)}
                >
                  Delete
                </Button>
              </>
            )}
          </div>
        ) : null}

        <DataShell
          loading={isTrash ? trashLoading : all.loading}
          error={isTrash ? trashError : all.error}
          isEmpty={totalRows === 0}
          skeletonRows={8}
          empty={
            <EmptyState
              title={isTrash ? "Trash is empty" : "Nothing in this tab"}
              description={
                isTrash
                  ? "Deleted listings stay here for 7 days before they are purged."
                  : "No listing matches the current tab and filters."
              }
            />
          }
        >
          {isTrash ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8">
                    <Checkbox
                      checked={allPageSelected ? true : pageSelected > 0 ? "indeterminate" : false}
                      onCheckedChange={toggleAllOnPage}
                      aria-label="Select all groups on this page"
                    />
                  </TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead>Store & seller</TableHead>
                  <TableHead>Price</TableHead>
                  <TableHead>Deleted</TableHead>
                  <TableHead>Purge at</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {trashPage.map((group) => {
                  const open = expanded.includes(group.key);
                  return (
                    <Fragment key={group.key}>
                      <TableRow>
                        <TableCell>
                          <Checkbox
                            checked={selected.includes(group.key)}
                            onCheckedChange={() => toggleSelected(group.key)}
                            aria-label={`Select ${group.primary.name}`}
                          />
                        </TableCell>
                        <TableCell>
                          <div className="flex min-w-0 items-center gap-2">
                            <ProductThumb
                              product={{
                                productId: group.primary.id,
                                imageUrl: group.primary.imageUrl,
                                name: group.primary.name,
                              }}
                            />
                            <div className="min-w-0">
                              <p className="min-w-0 truncate text-[13px] font-medium">
                                {group.primary.name}
                              </p>
                              <button
                                type="button"
                                onClick={() => toggleExpanded(group.key)}
                                className="focus-ringed inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                              >
                                <ChevronRight
                                  className={cn("size-3 transition-transform", open && "rotate-90")}
                                />
                                {group.rows.length} option{group.rows.length === 1 ? "" : "s"}
                              </button>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <p className="max-w-52 truncate text-[12px]">
                            {group.primary.storeName || group.primary.storeId || "—"}
                          </p>
                          <p className="max-w-52 truncate text-[11px] text-muted-foreground">
                            {group.primary.sellerName || group.primary.sellerId || "—"}
                          </p>
                        </TableCell>
                        <TableCell className="num text-[12px]">
                          {formatINR(
                            group.primary.pricePaisa ?? Math.round(group.primary.price * 100),
                          )}
                        </TableCell>
                        <TableCell className="num whitespace-nowrap text-[12px] text-muted-foreground">
                          {formatDate(group.primary.deletedAt)}
                        </TableCell>
                        <TableCell className="num whitespace-nowrap text-[12px] text-muted-foreground">
                          {formatDate(group.primary.purgeAt)}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => void restoreTrash([group])}
                            >
                              Restore
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-destructive"
                              disabled={busy}
                              onClick={() => setPurgeTarget([group])}
                            >
                              Delete forever
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                      {open ? (
                        <TableRow className="bg-muted/20 hover:bg-muted/20">
                          <TableCell colSpan={7} className="p-0">
                            <div className="px-4 py-2">
                              <Table>
                                <TableHeader>
                                  <TableRow>
                                    <TableHead>Option</TableHead>
                                    <TableHead>Status before delete</TableHead>
                                    <TableHead>Price</TableHead>
                                    <TableHead>Delete reason</TableHead>
                                  </TableRow>
                                </TableHeader>
                                <TableBody>
                                  {group.rows.map((option) => (
                                    <TableRow key={option.id}>
                                      <TableCell className="text-[12px]">
                                        {option.variantLabel || "—"}
                                      </TableCell>
                                      <TableCell>
                                        <StatusPill status={option.status} />
                                      </TableCell>
                                      <TableCell className="num text-[12px]">
                                        {formatINR(
                                          option.pricePaisa ?? Math.round(option.price * 100),
                                        )}
                                      </TableCell>
                                      <TableCell className="max-w-72 truncate text-[12px] text-muted-foreground">
                                        {option.deleteReason || "—"}
                                      </TableCell>
                                    </TableRow>
                                  ))}
                                </TableBody>
                              </Table>
                            </div>
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8">
                    <Checkbox
                      checked={allPageSelected ? true : pageSelected > 0 ? "indeterminate" : false}
                      onCheckedChange={toggleAllOnPage}
                      aria-label="Select all groups on this page"
                    />
                  </TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead>Store & seller</TableHead>
                  <TableHead>Pricing</TableHead>
                  <TableHead>Status & note</TableHead>
                  <TableHead>{tab === "PENDING_REVIEW" ? "Submitted" : "Updated"}</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {groupPage.map((group) => {
                  const open = expanded.includes(group.key);
                  const note = groupNote(group);
                  const status = groupStatus(group);
                  const prices = group.options.map((option) => option.pricePaisa);
                  const lowest = Math.min(...prices);
                  return (
                    <Fragment key={group.key}>
                      <TableRow>
                        <TableCell>
                          <Checkbox
                            checked={selected.includes(group.key)}
                            onCheckedChange={() => toggleSelected(group.key)}
                            aria-label={`Select ${group.primary.name}`}
                          />
                        </TableCell>
                        <TableCell>
                          <div className="flex min-w-0 items-center gap-2">
                            <ProductThumb product={group.primary} />
                            <div className="min-w-0">
                              <p className="min-w-0 truncate text-[13px] font-medium">
                                {group.primary.name}
                              </p>
                              <p className="truncate text-[11px] text-muted-foreground">
                                {group.primary.category || "No category"}
                              </p>
                              <button
                                type="button"
                                onClick={() => toggleExpanded(group.key)}
                                aria-expanded={open}
                                className="focus-ringed inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                              >
                                <ChevronRight
                                  className={cn("size-3 transition-transform", open && "rotate-90")}
                                />
                                {group.options.length} option{group.options.length === 1 ? "" : "s"}
                              </button>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <p className="max-w-52 truncate text-[12px]">
                            {group.primary.storeName || group.primary.storeId || "—"}
                          </p>
                          <p className="max-w-52 truncate text-[11px] text-muted-foreground">
                            {group.primary.sellerName || group.primary.sellerId || "—"}
                          </p>
                        </TableCell>
                        <TableCell>
                          <span className="num text-[12px] font-medium">
                            {formatINR(group.primary.pricePaisa)}
                          </span>
                          {group.primary.mrpPaisa &&
                          group.primary.mrpPaisa > group.primary.pricePaisa ? (
                            <s className="num ml-1.5 text-[11px] text-muted-foreground">
                              {formatINR(group.primary.mrpPaisa)}
                            </s>
                          ) : null}
                          {group.multi && lowest < group.primary.pricePaisa ? (
                            <p className="num text-[11px] text-muted-foreground">
                              from {formatINR(lowest)}
                            </p>
                          ) : null}
                          {mrpIssue(group) ? (
                            <p className="text-[11px] font-medium text-warning">
                              MRP ≤ selling price
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <StatusPill status={status} />
                          {note ? (
                            <p
                              title={note}
                              className="mt-0.5 max-w-52 truncate text-[11px] text-muted-foreground"
                            >
                              {note}
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell className="num whitespace-nowrap text-[12px] text-muted-foreground">
                          {formatDate(
                            tab === "PENDING_REVIEW"
                              ? (group.primary.submittedAt ?? group.primary.createdAt)
                              : group.primary.createdAt,
                          )}
                        </TableCell>
                        <TableCell className="text-right">{quickActions(group)}</TableCell>
                      </TableRow>
                      {open ? (
                        <TableRow className="bg-muted/20 hover:bg-muted/20">
                          <TableCell colSpan={7} className="p-0">
                            <div className="px-4 py-2">
                              <Table>
                                <TableHeader>
                                  <TableRow>
                                    <TableHead>Option</TableHead>
                                    <TableHead>Status</TableHead>
                                    <TableHead>Selling price</TableHead>
                                    <TableHead>MRP</TableHead>
                                    <TableHead>Stock</TableHead>
                                    <TableHead>Submitted</TableHead>
                                    <TableHead className="text-right">Open</TableHead>
                                  </TableRow>
                                </TableHeader>
                                <TableBody>
                                  {group.options.map((option) => (
                                    <TableRow key={option.productId}>
                                      <TableCell className="text-[12px]">
                                        {option.variantLabel || "—"}
                                      </TableCell>
                                      <TableCell>
                                        <StatusPill status={option.status} />
                                      </TableCell>
                                      <TableCell className="num text-[12px]">
                                        {formatINR(option.pricePaisa)}
                                      </TableCell>
                                      <TableCell className="num text-[12px] text-muted-foreground">
                                        {option.mrpPaisa && option.mrpPaisa > 0 ? (
                                          option.mrpPaisa > option.pricePaisa ? (
                                            <s>{formatINR(option.mrpPaisa)}</s>
                                          ) : (
                                            <span className="text-warning">
                                              {formatINR(option.mrpPaisa)}
                                            </span>
                                          )
                                        ) : (
                                          "—"
                                        )}
                                      </TableCell>
                                      <TableCell className="text-[12px]">
                                        {option.inStock ? "In stock" : "Out of stock"}
                                      </TableCell>
                                      <TableCell className="num whitespace-nowrap text-[12px] text-muted-foreground">
                                        {formatDate(option.submittedAt ?? option.createdAt)}
                                      </TableCell>
                                      <TableCell className="text-right">
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          onClick={() => setReviewId(option.productId)}
                                        >
                                          Inspect
                                        </Button>
                                      </TableCell>
                                    </TableRow>
                                  ))}
                                </TableBody>
                              </Table>
                            </div>
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </DataShell>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2 text-[12px] text-muted-foreground">
          <span className="num">
            {totalRows === 0
              ? "0"
              : `${(safePage - 1) * pageSize + 1}–${Math.min(safePage * pageSize, totalRows)}`}{" "}
            of {formatNumber(totalRows)} groups
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              disabled={safePage <= 1}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
            >
              Previous
            </Button>
            <span className="num px-1.5">
              Page {safePage} / {pageCount}
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={safePage >= pageCount}
              onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
            >
              Next
            </Button>
          </div>
        </div>
      </SectionCard>

      <Dialog
        open={noteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setNoteTarget(null);
            setNote("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{noteTarget ? NOTE_COPY[noteTarget.status].title : ""}</DialogTitle>
            <DialogDescription>
              {noteTarget
                ? `Applies to ${noteTarget.groups.length} group${noteTarget.groups.length === 1 ? "" : "s"}. The seller sees this note and can fix and resubmit.`
                : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="super-review-note">Note to the seller</Label>
            <Textarea
              id="super-review-note"
              value={note}
              onChange={(e) => setNote(e.target.value.slice(0, 500))}
              rows={4}
              placeholder="e.g. The 500 ml pack price is above the MRP shown on the pack."
            />
            <p className="text-right text-[11px] text-muted-foreground">{note.length}/500</p>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setNoteTarget(null);
                setNote("");
              }}
            >
              Cancel
            </Button>
            <Button
              variant={noteTarget?.status === "REJECTED" ? "destructive" : "default"}
              disabled={busy || note.trim().length === 0}
              onClick={() => void applyNote()}
            >
              {busy ? "Saving…" : noteTarget ? NOTE_COPY[noteTarget.status].cta : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
            setDeleteReason("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Delete {deleteTarget?.length ?? 0} group{(deleteTarget?.length ?? 0) === 1 ? "" : "s"}
            </DialogTitle>
            <DialogDescription>
              Every option in the group moves to Trash for 7 days. Restore it from the Trash tab if
              needed.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="super-delete-reason">Reason (optional)</Label>
            <Textarea
              id="super-delete-reason"
              value={deleteReason}
              onChange={(e) => setDeleteReason(e.target.value.slice(0, 500))}
              rows={2}
              placeholder="Recorded in the audit log."
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setDeleteTarget(null);
                setDeleteReason("");
              }}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy || !deleteTarget}
              onClick={() => deleteTarget && void deleteGroups(deleteTarget)}
            >
              {busy ? "Deleting…" : "Delete group"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={purgeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setPurgeTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete forever</DialogTitle>
            <DialogDescription>
              Permanently removes{" "}
              {purgeTarget?.reduce((sum, group) => sum + group.rows.length, 0) ?? 0} option
              {(purgeTarget?.reduce((sum, group) => sum + group.rows.length, 0) ?? 0) === 1
                ? ""
                : "s"}
              . Order history is preserved; this cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setPurgeTarget(null)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => void purgeTrash()}>
              {busy ? "Deleting…" : "Delete forever"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ProductReviewDialog
        productId={reviewId}
        onClose={() => setReviewId(null)}
        onDecided={() => {
          all.refresh();
          if (tab === "TRASH") void loadTrash();
        }}
      />
    </div>
  );
}

export default function PageClient() {
  return <SuperProducts />;
}
