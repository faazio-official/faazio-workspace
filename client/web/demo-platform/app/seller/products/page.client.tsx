"use client";
// The Shop screen for Mart and Pharmacy: one card per product, with the stock controls that used to
// live on the separate /seller/inventory screen folded onto the card itself. A listing is orderable
// or it is not (`in_stock`), plus the restock ETA and the batch/expiry lot for regulated SKUs.
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Clock,
  ImageOff,
  Layers,
  Loader2,
  Lock,
  Package,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { PageHeader, Card, EmptyState, Sheet, Toggle } from "@/components/sellers/kit";
import {
  CountsSheet,
  LotSheet,
  OosSheet,
  RESTOCK_ETA_MINUTES,
  isExpired,
  type CountsItem,
  type LotItem,
  type OosItem,
} from "@/components/sellers/inventory/stock-sheets";
import {
  deleteProduct,
  deleteProductGroup,
  updateGroupStock,
  updateStock,
  updateStockCounts,
} from "@/lib/api";
import { formatINR } from "@/lib/format";
import { remoteConfigured } from "@/lib/config";
import { refreshSellerProducts } from "@/lib/api/sync";
import { usePortalLoading, useProducts, useSellerScope, useStock } from "@/lib/api/hooks";
import { productImage } from "@/lib/media/productImages";
import { foldGroups, packLabelOf, type VariantGroup } from "@/lib/variants/group";
import { cn } from "@/lib/utils";
import type { ProductRecord, ProductStatus } from "@/data/types";

const STATUSES: (ProductStatus | "ALL")[] = [
  "ALL",
  "ACTIVE",
  "PENDING_REVIEW",
  "CHANGES_REQUESTED",
  "REJECTED",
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

/** One stock row per option, as `useStock` returns it. */
type StockRow = ReturnType<typeof useStock>[number];

const chipCls =
  "flex min-h-[44px] shrink-0 items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 text-[11px] font-semibold text-muted-foreground sm:min-h-0";

function SellerProducts() {
  const { sellerId, storeId, activeStore } = useSellerScope();
  const loading = usePortalLoading();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<ProductStatus | "ALL">("ALL");
  const [onlyOut, setOnlyOut] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [limit, setLimit] = useState(10);
  const [oos, setOos] = useState<OosItem>(null);
  const [lot, setLot] = useState<LotItem>(null);
  const [counts, setCounts] = useState<CountsItem>(null);

  // The list is always the active shop's sector: the shop sells in one vertical and the StoreSwitcher
  // is what changes scope, so the page never offers a sector pill for a row the shop cannot carry.
  const products = useProducts({ sellerId, storeId, query, sector: activeStore?.sector, status });
  const stock = useStock(sellerId, storeId);
  const stockById = useMemo(
    () => new Map(stock.map((row) => [row.productId, row])),
    [stock],
  );

  // Stock is the row's inventory join; an unknown row never counts as "out". An expired lot is not
  // sellable either, exactly as the server treats it.
  const usableOf = useCallback(
    (p: ProductRecord) => {
      const row = stockById.get(p.productId);
      if (!row) return p.inStock !== false;
      return row.inStock && !isExpired(row.expiryDate);
    },
    [stockById],
  );

  // The gateway list is one row per option; the page is one card per product, so fold by
  // variant_group_id before the limit and count products — Ghee appears once, not per pack.
  const groups = foldGroups(products, (p) => p, usableOf);
  const visible = onlyOut ? groups.filter((g) => !g.inStock) : groups;
  const rows = visible.slice(0, limit);
  const filtersActive = status !== "ALL";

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
      <PageHeader title="Products" sub="Shop" />

      <div className="space-y-3 px-4 pt-3 pb-24">
        {/* The Shop action bar: every catalog surface one tap from the list, no hub page. */}
        <div className="no-scrollbar -mx-1 flex items-center gap-1.5 overflow-x-auto px-1">
          <Link href="/seller/offers" className={chipCls}>
            Offers
          </Link>
          <Link href="/seller/pricing" className={chipCls}>
            Pricing
          </Link>
          <Link href="/seller/stores" className={chipCls}>
            Store hours &amp; info
          </Link>
          <Link href="/seller/products/trash" className={chipCls}>
            <Trash2 className="h-3 w-3" />
            Trash
          </Link>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex flex-1 items-center gap-2 rounded-xl border border-border bg-card px-3 py-2">
            <Search className="h-4 w-4 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, pack size or product id"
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
          <button
            onClick={() => setOnlyOut((v) => !v)}
            aria-pressed={onlyOut}
            className={cn(
              "flex min-h-[44px] shrink-0 items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium sm:min-h-0",
              onlyOut
                ? "border-foreground bg-foreground text-background"
                : "border-border bg-card",
            )}
          >
            Out of stock only
          </button>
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
            text={
              onlyOut
                ? "Nothing is out of stock — every listing is orderable"
                : "No products match — clear the filters or add a new product"
            }
          />
        ) : (
          <div className="grid gap-3">
            {rows.map((group) => (
              <ProductRow
                key={group.key}
                group={group}
                stockById={stockById}
                onOos={setOos}
                onLot={setLot}
                onCounts={setCounts}
              />
            ))}
          </div>
        )}

        {visible.length > rows.length && (
          <button
            onClick={() => setLimit((l) => l + 10)}
            className="w-full rounded-xl border border-border bg-card py-3 text-sm font-semibold"
          >
            Load more ({visible.length - rows.length} product
            {visible.length - rows.length === 1 ? "" : "s"} remaining)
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
            // One tap: the filter applies and the sheet closes, so there is no separate "Done".
            onClick={() => {
              setStatus(option === status ? "ALL" : option);
              setFiltersOpen(false);
            }}
            className="flex min-h-12 w-full items-center justify-between border-b border-border py-3 text-left text-sm last:border-0"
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
      </Sheet>

      <OosSheet
        item={oos}
        onSave={(productId, etaMinutes) => {
          updateStock(productId, false, etaMinutes);
          toast.success("Marked out of stock");
        }}
        onClose={() => setOos(null)}
      />
      <LotSheet
        item={lot}
        onSave={(productId, batchNo, expiryDate) => {
          const row = stockById.get(productId);
          updateStock(productId, row?.inStock ?? true, row?.etaMinutes ?? RESTOCK_ETA_MINUTES, {
            batchNo,
            expiryDate,
          });
          toast.success("Batch details saved");
        }}
        onClose={() => setLot(null)}
      />
      <CountsSheet
        item={counts}
        onSave={(productId, c) => {
          updateStockCounts(productId, c);
          toast.success("Stock counts saved");
        }}
        onClose={() => setCounts(null)}
      />

      {/* The one way to list a new product: a rounded pill floating bottom-right, clear of the
          mobile nav bar (the same offsets every seller action bar uses) and pinned bottom-right
          on desktop too. An empty catalogue keeps its single "Add your first product" button. */}
      {groups.length > 0 || loading ? (
        <Link
          href="/seller/products/new"
          className="fixed right-4 bottom-[calc(var(--seller-nav-gap)+var(--seller-nav-h)+0.75rem+env(safe-area-inset-bottom))] z-40 flex items-center gap-1.5 rounded-full bg-foreground px-4 py-2.5 text-sm font-semibold text-background shadow-lg md:right-8 md:bottom-6"
        >
          <Plus className="h-4 w-4" />
          Add
        </Link>
      ) : null}
    </>
  );
}

function ProductRow({
  group,
  stockById,
  onOos,
  onLot,
  onCounts,
}: {
  group: VariantGroup<ProductRecord>;
  stockById: Map<string, StockRow>;
  onOos: (item: Exclude<OosItem, null>) => void;
  onLot: (item: Exclude<LotItem, null>) => void;
  onCounts: (item: Exclude<CountsItem, null>) => void;
}) {
  const primary = group.primary;
  const image = productImage(primary);
  const status: ProductStatus = group.status ?? primary.status;
  const discount =
    primary.mrpPaisa && primary.mrpPaisa > primary.pricePaisa
      ? Math.round(((primary.mrpPaisa - primary.pricePaisa) / primary.mrpPaisa) * 100)
      : 0;
  const groupId = primary.variantGroupId;
  // A real multi-option product leaves the list as one unit; a standalone listing deletes row-only.
  const composite = group.multi && !!groupId;
  const stockRow = stockById.get(primary.productId);
  const eta = stockRow?.etaMinutes ?? RESTOCK_ETA_MINUTES;
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");

  /** One switch for the card: the whole group when it has packs, else the single listing. */
  const setStock = (next: boolean) => {
    if (group.multi) {
      updateGroupStock(group.key, next, next ? RESTOCK_ETA_MINUTES : undefined);
      toast.success(
        next
          ? `${primary.name}: all ${group.options.length} packs are in stock`
          : `${primary.name}: all ${group.options.length} packs are out of stock`,
      );
      return;
    }
    if (next) {
      updateStock(primary.productId, true, RESTOCK_ETA_MINUTES);
      toast.success(`${primary.name} is back in stock`);
    } else {
      onOos({ productId: primary.productId, name: primary.name });
    }
  };

  const remove = async () => {
    const note = reason.trim() || "Removed by seller";
    try {
      if (composite && groupId) await deleteProductGroup(groupId, note);
      else await deleteProduct(primary.productId, note);
      setConfirming(false);
      setReason("");
      toast.success(
        composite ? `${group.options.length} options moved to Trash` : "Product moved to Trash",
      );
    } catch {
      toast.error("Could not move the product to Trash");
    }
  };

  return (
    <div className="min-w-0 max-w-full">
      <Card className="min-w-0 max-w-full overflow-hidden">
        <Link
          href={`/seller/products/${primary.productId}/edit`}
          className="flex min-w-0 max-w-full items-center gap-2.5 p-3 sm:gap-3"
        >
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
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[9px] font-bold uppercase text-muted-foreground">
                  {group.options.length} options
                </span>
              )}
            </div>
            <p className="min-w-0 truncate text-[11px] text-muted-foreground">
              {primary.category} · {group.labels.join(" · ")}
            </p>
            {stockRow && (stockRow.batchNo || stockRow.expiryDate) && !group.multi ? (
              <p
                className={cn(
                  "min-w-0 truncate text-[10px]",
                  isExpired(stockRow.expiryDate)
                    ? "font-semibold text-brand"
                    : "text-muted-foreground",
                )}
              >
                {stockRow.batchNo ? `Batch ${stockRow.batchNo}` : "No batch"}
                {stockRow.expiryDate ? ` · Exp ${stockRow.expiryDate}` : ""}
                {isExpired(stockRow.expiryDate) ? " · expired" : ""}
              </p>
            ) : null}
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
                  STATUS_PILL[status],
                )}
              >
                {status.replace(/_/g, " ")}
              </span>
            </div>
            {(status === "REJECTED" || status === "CHANGES_REQUESTED") && primary.reviewReason ? (
              <p className="mt-1 rounded bg-brand-soft px-2 py-1 text-[11px] break-words text-brand">
                {primary.reviewReason}
              </p>
            ) : null}
          </div>
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
        </Link>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-3 py-2 text-[11px] font-semibold">
          {primary.adminLockedDisabled ? (
            <span
              className="flex min-h-[44px] shrink-0 items-center gap-1 rounded-full border border-destructive/30 bg-destructive/10 px-2.5 py-1 text-[11px] font-semibold text-destructive sm:min-h-0"
              title={primary.adminLockReason || undefined}
            >
              <Lock className="h-3 w-3" />
              Disabled by Super Admin
            </span>
          ) : (
            <div className="flex items-center gap-1.5">
              <Toggle
                label={`${primary.name} in stock`}
                checked={group.inStock}
                onChange={setStock}
              />
              <span className={group.inStock ? "text-success" : "text-brand"}>
                {group.inStock ? "In stock" : "Out of stock"}
              </span>
            </div>
          )}
          {!group.multi ? (
            <>
              <button
                onClick={() => onOos({ productId: primary.productId, name: primary.name })}
                className="flex items-center gap-1 text-muted-foreground"
              >
                <Clock className="h-3 w-3" />
                ETA {eta}m
              </button>
              <button
                onClick={() =>
                  onLot({
                    productId: primary.productId,
                    name: primary.name,
                    batchNo: stockRow?.batchNo ?? "",
                    expiryDate: stockRow?.expiryDate ?? "",
                  })
                }
                className="flex items-center gap-1 text-muted-foreground"
              >
                <Layers className="h-3 w-3" />
                Lot
              </button>
              <button
                onClick={() =>
                  onCounts({
                    productId: primary.productId,
                    name: primary.name,
                    stockQty: stockRow?.stockQty,
                    lowStockThreshold: stockRow?.lowStockThreshold,
                    minQty: stockRow?.minQty,
                    maxQty: stockRow?.maxQty,
                  })
                }
                className="flex items-center gap-1 text-muted-foreground"
              >
                <Package className="h-3 w-3" />
                Counts
              </button>
            </>
          ) : (
            <button
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
              className="flex items-center gap-1 text-muted-foreground"
            >
              <ChevronDown
                className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")}
              />
              {open ? "Hide options" : `Show ${group.options.length} options`}
            </button>
          )}
          <Link
            href={`/seller/products/new?variantOf=${encodeURIComponent(primary.productId)}`}
            className="text-info"
          >
            Add another size
          </Link>
          <button
            onClick={() => setConfirming((v) => !v)}
            aria-expanded={confirming}
            className="ml-auto flex items-center gap-1 text-brand"
          >
            <Trash2 className="h-3 w-3" />
            Delete
          </button>
        </div>

        {confirming && (
          <div className="space-y-2 border-t border-border bg-brand-soft/40 px-3 py-2">
            <p className="text-[11px] font-semibold text-brand">
              {composite
                ? `Move all ${group.options.length} options to Trash?`
                : "Move this product to Trash?"}
            </p>
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Reason (optional)"
              className="w-full rounded-lg border border-border bg-card px-2 py-1.5 text-[11px]"
            />
            <div className="flex gap-2">
              <button
                onClick={() => {
                  setConfirming(false);
                  setReason("");
                }}
                className="flex-1 rounded-lg border border-border bg-card py-1.5 text-[11px] font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={remove}
                className="flex-1 rounded-lg bg-foreground py-1.5 text-[11px] font-semibold text-background"
              >
                Move to Trash
              </button>
            </div>
          </div>
        )}

        {open && group.multi && (
          <ul className="divide-y divide-border border-t border-border">
            {group.options.map((option) => {
              const optionStock = stockById.get(option.productId);
              const optionUsable = optionStock
                ? optionStock.inStock && !isExpired(optionStock.expiryDate)
                : option.inStock !== false;
              const optionDiscount =
                option.mrpPaisa && option.mrpPaisa > option.pricePaisa
                  ? Math.round(((option.mrpPaisa - option.pricePaisa) / option.mrpPaisa) * 100)
                  : 0;
              return (
                <li key={option.productId} className="flex items-center gap-2 px-3 py-2">
                  <Link
                    href={`/seller/products/${option.productId}/edit`}
                    className="flex min-w-0 flex-1 items-start gap-2"
                  >
                    <span className="w-16 shrink-0 truncate text-[11px] font-semibold">
                      {packLabelOf(option)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-2 text-xs">
                        <b className="shrink-0">{formatINR(option.pricePaisa)}</b>
                        {optionDiscount > 0 ? (
                          <span className="shrink-0 text-[10px] text-muted-foreground line-through">
                            {formatINR(option.mrpPaisa ?? 0)}
                          </span>
                        ) : null}
                        <span
                          className={cn(
                            "ml-auto shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase",
                            STATUS_PILL[option.status],
                          )}
                        >
                          {option.status.replace(/_/g, " ")}
                        </span>
                      </span>
                      {(option.status === "REJECTED" ||
                        option.status === "CHANGES_REQUESTED") &&
                      option.reviewReason ? (
                        <span className="mt-1 block rounded bg-brand-soft px-2 py-1 text-[11px] break-words text-brand">
                          {option.reviewReason}
                        </span>
                      ) : null}
                    </span>
                    <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  </Link>
                  <button
                    aria-label={`Batch and expiry for ${primary.name} ${packLabelOf(option)}`}
                    onClick={() =>
                      onLot({
                        productId: option.productId,
                        name: `${primary.name} ${packLabelOf(option)}`,
                        batchNo: optionStock?.batchNo ?? "",
                        expiryDate: optionStock?.expiryDate ?? "",
                      })
                    }
                    className="shrink-0 rounded-lg border border-border px-2 py-1 text-[10px] font-semibold text-muted-foreground"
                  >
                    Lot
                  </button>
                  <Toggle
                    label={`${primary.name} ${packLabelOf(option)} in stock`}
                    checked={optionUsable}
                    onChange={(next) => {
                      if (next) {
                        updateStock(option.productId, true, RESTOCK_ETA_MINUTES);
                        toast.success(`${primary.name} ${packLabelOf(option)} is back in stock`);
                      } else {
                        onOos({
                          productId: option.productId,
                          name: `${primary.name} ${packLabelOf(option)}`,
                        });
                      }
                    }}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}

export default SellerProducts;
