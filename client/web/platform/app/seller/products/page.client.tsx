"use client";
import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ImageOff,
  Loader2,
  Package,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { PageHeader, Card, EmptyState, Sheet } from "@/components/sellers/kit";
import { formatINR } from "@/lib/format";
import { remoteConfigured } from "@/lib/config";
import { refreshSellerProducts } from "@/lib/api/sync";
import { usePortalLoading, useProducts, useSellerScope } from "@/lib/api/hooks";
import { deleteProduct, deleteProductGroup } from "@/lib/api";
import { sectorLabel } from "@/lib/sector";
import { productImage } from "@/lib/media/productImages";
import { foldGroups, packLabelOf, type VariantGroup } from "@/lib/variants/group";
import { cn } from "@/lib/utils";
import type { ProductRecord, ProductStatus, Sector } from "@/data/types";

const SECTORS: (Sector | "ALL")[] = ["ALL", "MART", "FOOD", "PHARMA"];
const STATUSES: (ProductStatus | "ALL")[] = [
  "ALL",
  "ACTIVE",
  "PENDING_REVIEW",
  "REJECTED",
  "CHANGES_REQUESTED",
  "DELISTED",
];

const STATUS_PILL: Record<ProductStatus, string> = {
  DRAFT: "bg-muted text-muted-foreground",
  PENDING_REVIEW: "bg-warning-soft text-warning",
  ACTIVE: "bg-success-soft text-success",
  CHANGES_REQUESTED: "bg-warning-soft text-warning",
  REJECTED: "bg-brand-soft text-brand",
  DELISTED: "bg-muted text-muted-foreground",
};

function SellerProducts() {
  const { sellerId, storeId, activeStore } = useSellerScope();
  const loading = usePortalLoading();
  const [query, setQuery] = useState("");
  const [sector, setSector] = useState<Sector | "ALL">(activeStore?.sector ?? "ALL");
  const [status, setStatus] = useState<ProductStatus | "ALL">("ALL");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [limit, setLimit] = useState(10);

  // The page stays mounted across a StoreSwitcher change, so a Mart → Food switch would otherwise
  // leave the dropdown stuck on the previous sector. Re-derive it from the newly active shop.
  useEffect(() => {
    setSector(activeStore?.sector ?? "ALL");
  }, [activeStore?.storeId, activeStore?.sector]);

  const products = useProducts({ sellerId, storeId, query, sector, status });
  // One product = one listing with N options sharing a variant_group_id. Fold first, then page by
  // product so "Ghee" counts once even though the server returns a row per pack.
  const groups = useMemo(() => foldGroups(products, (p) => p), [products]);
  const rows = groups.slice(0, limit);
  // The active store's own sector is the default, not a user-applied filter.
  const filtersActive = (sector !== "ALL" && sector !== activeStore?.sector) || status !== "ALL";
  // A single shop has exactly one sector, so the pills only offer that sector (plus "All" for the
  // org-level view) instead of tempting a Mart owner to filter for Food rows that can never exist.
  const sectorOptions: (Sector | "ALL")[] = activeStore ? ["ALL", activeStore.sector] : SECTORS;

  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const lastRefreshRef = useRef(0);

  const handleRefresh = useCallback(async () => {
    if (refreshingRef.current || !remoteConfigured()) return;
    const now = Date.now();
    if (now - lastRefreshRef.current < 30_000) return;
    lastRefreshRef.current = now;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      await refreshSellerProducts();
      toast.success("Products refreshed");
    } catch {
      toast.error("Couldn't refresh products", {
        description: "Showing the last loaded list.",
      });
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }, []);

  // Web-native equivalent of the customer app's pull-to-refresh: scrolling to the bottom of the
  // page re-fetches live rows from the gateway. The 30s cooldown stops it from looping.
  useEffect(() => {
    const onScroll = () => {
      const doc = document.documentElement;
      const nearBottom = doc.scrollHeight - (doc.scrollTop + doc.clientHeight) <= 100;
      if (nearBottom) void handleRefresh();
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [handleRefresh]);

  return (
    <>
      <PageHeader
        title="Products"
        sub="Catalog"
        right={
          <div className="flex shrink-0 items-center gap-2">
            <Link
              href="/seller/products/trash"
              className="flex items-center gap-1 rounded-xl border border-border bg-card px-3 py-2 text-xs font-semibold"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Trash
            </Link>
            <Link
              href="/seller/products/new"
              className="flex items-center gap-1 rounded-xl bg-foreground px-3 py-2 text-xs font-semibold text-background"
            >
              <Plus className="h-3.5 w-3.5" />
              Add
            </Link>
          </div>
        }
      />

      <div className="space-y-3 px-4 pt-3 pb-6">
        <div className="flex items-center gap-2">
          <div className="flex flex-1 items-center gap-2 rounded-xl border border-border bg-card px-3 py-2">
            <Search className="h-4 w-4 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, id or pack size"
              className="w-full bg-transparent text-sm outline-none"
            />
          </div>
          <button
            aria-label="Filters"
            onClick={() => setFiltersOpen(true)}
            className={cn(
              "relative rounded-xl border p-2",
              filtersActive
                ? "border-foreground bg-foreground text-background"
                : "border-border bg-card",
            )}
          >
            <SlidersHorizontal className="h-4 w-4" />
            {filtersActive && (
              <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-brand" />
            )}
          </button>
        </div>

        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto">
          {sectorOptions.map((option) => (
            <button
              key={option}
              onClick={() => setSector(sector === option ? "ALL" : option)}
              className={cn(
                "flex shrink-0 items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium",
                sector === option
                  ? "border-foreground bg-foreground text-background"
                  : "border-border bg-card",
              )}
            >
              {option === "ALL" ? "All" : sectorLabel(option)}
              {sector === option && option !== "ALL" && <X className="h-3 w-3" />}
            </button>
          ))}
        </div>

        {loading && rows.length === 0 ? (
          <div className="space-y-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-24 animate-pulse rounded-2xl bg-muted" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<Package className="h-12 w-12" strokeWidth={1.2} />}
            text="No products match — clear the filters or add a new product"
          />
        ) : (
          <div className="grid gap-3">
            {rows.map((group) => (
              <ProductRow key={group.key} group={group} />
            ))}
          </div>
        )}

        {groups.length > rows.length && (
          <button
            onClick={() => setLimit((l) => l + 10)}
            className="w-full rounded-xl border border-border bg-card py-3 text-sm font-semibold"
          >
            Load more ({groups.length - rows.length} remaining)
          </button>
        )}

        {groups.length === 0 && !loading && (
          <Link
            href="/seller/products/new"
            className="block rounded-xl bg-foreground py-3 text-center text-sm font-semibold text-background"
          >
            Add your first product
          </Link>
        )}

        {refreshing && (
          <div className="flex items-center justify-center gap-2 py-3 text-xs font-medium text-brand">
            <Loader2 className="h-4 w-4 animate-spin" />
            Refreshing…
          </div>
        )}
      </div>

      <Sheet open={filtersOpen} onClose={() => setFiltersOpen(false)} title="Filters">
        <p className="pt-2 text-xs font-bold text-muted-foreground">Status</p>
        {STATUSES.map((option) => (
          <button
            key={option}
            onClick={() => setStatus(option === status ? "ALL" : option)}
            className="flex w-full items-center justify-between border-b border-border py-3 text-left text-sm last:border-0"
          >
            {option.replace(/_/g, " ")}
            <span
              className={cn(
                "h-3.5 w-3.5 rounded-full border-2",
                status === option ? "border-foreground bg-foreground" : "border-border",
              )}
            />
          </button>
        ))}
        <div className="flex gap-2 pt-4">
          <button
            onClick={() => setFiltersOpen(false)}
            className="flex-1 rounded-xl border border-border bg-card px-4 py-3 text-sm font-semibold"
          >
            Done
          </button>
        </div>
      </Sheet>
    </>
  );
}

/**
 * One product card: the folded option group. The whole card is one listing, so it shows the
 * primary option's identity/price, the aggregated review status, and — for a multi-option product —
 * a disclosure listing every pack with its own price, status and reviewer note.
 */
function ProductRow({ group }: { group: VariantGroup<ProductRecord> }) {
  const primary = group.primary;
  const image = productImage(primary);
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const reasonId = useId();
  const discount =
    primary.mrpPaisa && primary.mrpPaisa > primary.pricePaisa
      ? Math.round(((primary.mrpPaisa - primary.pricePaisa) / primary.mrpPaisa) * 100)
      : 0;
  const editHref = `/seller/products/${encodeURIComponent(primary.productId)}/edit`;

  const remove = async () => {
    setBusy(true);
    try {
      if (group.multi) await deleteProductGroup(group.key, reason);
      else deleteProduct(primary.productId, reason);
      toast.success(group.multi ? `${group.options.length} options deleted` : "Product deleted", {
        description: "Restore it from Trash within 7 days.",
      });
      setConfirming(false);
    } catch (err) {
      toast.error("Couldn't delete product", {
        description: err instanceof Error && err.message ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-w-0 max-w-full">
      <Card className="min-w-0 max-w-full overflow-hidden p-3">
        <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
          <Link href={editHref} className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-muted text-xl sm:h-14 sm:w-14 sm:text-2xl">
              {image ? (
                <img src={image} alt={primary.name} className="h-full w-full object-cover" />
              ) : primary.emoji ? (
                primary.emoji
              ) : (
                <ImageOff className="h-4 w-4 text-muted-foreground" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <p className="min-w-0 truncate text-sm font-semibold">{primary.name}</p>
                <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {primary.sector}
                </span>
                {group.multi && (
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[9px] font-bold uppercase">
                    {group.options.length} options
                  </span>
                )}
              </div>
              <p className="min-w-0 truncate text-[11px] text-muted-foreground">
                {primary.category}
              </p>
              <p className="min-w-0 truncate text-[11px] text-muted-foreground">
                {group.options.map((option) => packLabelOf(option)).join(" · ")}
              </p>
              <div className="mt-1 flex min-w-0 items-center gap-2 text-xs">
                <b className="min-w-0 truncate">{formatINR(primary.pricePaisa)}</b>
                {discount > 0 ? (
                  <>
                    <span className="shrink-0 text-[10px] text-muted-foreground line-through">
                      {formatINR(primary.mrpPaisa ?? 0)}
                    </span>
                    <span className="shrink-0 rounded bg-success-soft px-1.5 py-0.5 text-[9px] font-bold text-success">
                      {discount}% OFF
                    </span>
                  </>
                ) : null}
                <span
                  className={cn(
                    "ml-auto shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase",
                    STATUS_PILL[group.status],
                  )}
                >
                  {group.status.replace(/_/g, " ")}
                </span>
              </div>
            </div>
          </Link>
          <div className="flex shrink-0 flex-col items-end gap-1.5">
            <Link
              href={editHref}
              className="rounded-lg border border-border px-2 py-1 text-[10px] font-semibold text-muted-foreground hover:bg-muted"
            >
              Edit
            </Link>
            <button
              aria-label={`Delete ${primary.name}`}
              onClick={() => {
                setReason("");
                setConfirming(true);
              }}
              className="rounded-lg border border-border p-1.5 text-muted-foreground hover:bg-muted hover:text-brand"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="mt-1 flex items-center gap-2">
          <Link
            href={`/seller/products/new?variantOf=${encodeURIComponent(primary.productId)}`}
            className="text-[11px] font-semibold text-info"
          >
            Add another size
          </Link>
          {group.multi && (
            <button
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
              className="ml-auto flex items-center gap-1 text-[11px] font-semibold text-info"
            >
              {open ? "Hide options" : `Show ${group.options.length} options`}
              <ChevronDown className={cn("h-3 w-3 transition-transform", open && "rotate-180")} />
            </button>
          )}
        </div>

        {group.multi && open && (
          <ul className="mt-1 rounded-xl bg-muted/40">
            {group.options.map((option) => {
              const strike =
                option.mrpPaisa && option.mrpPaisa > option.pricePaisa
                  ? option.mrpPaisa
                  : undefined;
              return (
                <li
                  key={option.productId}
                  className="border-b border-border/60 px-2 py-2 last:border-0"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[11px] font-medium">
                      {packLabelOf(option)}
                    </span>
                    <span className="shrink-0 text-[11px] font-semibold">
                      {formatINR(option.pricePaisa)}
                    </span>
                    {strike ? (
                      <span className="shrink-0 text-[10px] text-muted-foreground line-through">
                        {formatINR(strike)}
                      </span>
                    ) : null}
                    <span
                      className={cn(
                        "shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase",
                        STATUS_PILL[option.status],
                      )}
                    >
                      {option.status.replace(/_/g, " ")}
                    </span>
                    <Link
                      href={`/seller/products/${encodeURIComponent(option.productId)}/edit`}
                      className="shrink-0 rounded-lg border border-border px-2 py-0.5 text-[10px] font-semibold text-muted-foreground hover:bg-muted"
                    >
                      Edit
                    </Link>
                  </div>
                  {(option.status === "REJECTED" || option.status === "CHANGES_REQUESTED") &&
                  option.reviewReason ? (
                    <p className="mt-1 rounded bg-brand-soft px-2 py-1 text-[11px] break-words text-brand">
                      {option.reviewReason}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Sheet
        open={confirming}
        onClose={() => {
          if (!busy) setConfirming(false);
        }}
        title={group.multi ? `Delete all ${group.options.length} options?` : "Delete this product?"}
        footer={
          <div className="flex gap-2">
            <button
              onClick={() => setConfirming(false)}
              disabled={busy}
              className="flex-1 rounded-xl border border-border bg-card px-4 py-3 text-sm font-semibold"
            >
              Cancel
            </button>
            <button
              onClick={() => void remove()}
              disabled={busy}
              className="flex-1 rounded-xl bg-foreground px-4 py-3 text-sm font-semibold text-background disabled:opacity-60"
            >
              {busy ? "Deleting…" : "Delete"}
            </button>
          </div>
        }
      >
        <p className="pt-2 text-sm text-muted-foreground">
          {group.multi
            ? `All ${group.options.length} options of ${primary.name} move to Trash.`
            : `${primary.name} moves to Trash.`}{" "}
          Restore it within 7 days or it is removed permanently.
        </p>
        <label
          className="mt-4 block text-xs font-bold text-muted-foreground"
          htmlFor={reasonId}
        >
          Reason (optional)
        </label>
        <input
          id={reasonId}
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Why are you removing it?"
          className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
        />
      </Sheet>
    </div>
  );
}

export default SellerProducts;
