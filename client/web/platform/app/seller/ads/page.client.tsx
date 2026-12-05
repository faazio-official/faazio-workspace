"use client";
import { useMemo, useState } from "react";
import { Check, ImageOff, Megaphone, Search, Wallet } from "lucide-react";
import { toast } from "sonner";
import { HubHeader } from "@/components/sellers/shells";
import { Card, EmptyState, PrimaryButton, SectionTitle, TextField } from "@/components/sellers/kit";
import {
  AdPlacementPreview,
  AD_PLACEMENTS,
  type AdPlacement,
  type AdPreviewProduct,
} from "@/components/sellers/AdPlacementPreview";
import { formatINR, formatNumber, formatPercent } from "@/lib/format";
import { productImage } from "@/lib/media/productImages";
import { cn } from "@/lib/utils";
import { createAdOrder, setAdOrderStatus, topupAdWallet, type AdOrder } from "@/lib/api";
import { usePortalStore } from "@/lib/api/store";
import {
  useAdOrders,
  useAdRateCard,
  useAdWallet,
  useCategoryTree,
  useProducts,
  useSellerScope,
} from "@/lib/api/hooks";
import type { ProductRecord } from "@/data/types";

const PACKS = [299, 999, 2499];
const STEPS = ["Products", "Where & budget"] as const;

const STATUS_PILL: Record<string, string> = {
  ACTIVE: "bg-success-soft text-success",
  PAUSED: "bg-warning-soft text-warning",
  EXHAUSTED: "bg-brand-soft text-brand",
  ENDED: "bg-muted text-muted-foreground",
};

function toPaisa(rupees: string): number {
  const n = Number(rupees);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 100);
}

function ctr(order: AdOrder): string {
  return order.views ? formatPercent((order.clicks / order.views) * 100, 2) : "—";
}

function SellerAds() {
  const { sellerId, storeId, activeStore } = useSellerScope();
  const session = usePortalStore((s) => s.session);
  const [step, setStep] = useState(0);
  // One placement is preselected (Home) so the seller makes one choice, not three.
  const [placements, setPlacements] = useState<AdPlacement["id"][]>(["HOME_TOP"]);
  const [picked, setPicked] = useState<Record<string, ProductRecord>>({});
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("ALL");
  const [subcategory, setSubcategory] = useState("ALL");
  const [budget, setBudget] = useState("999");
  const [customTopup, setCustomTopup] = useState("299");
  const [busy, setBusy] = useState(false);
  // '' = every district; otherwise the seller's own district code (0165).
  const [districtOnly, setDistrictOnly] = useState(false);
  const sellerDistrict = session?.districtCode ?? "";
  const districtCodes = districtOnly && sellerDistrict ? [sellerDistrict] : [];

  const sector = activeStore?.sector ?? "MART";
  const products = useProducts({ sellerId, storeId: storeId || undefined });
  const tree = useCategoryTree(sector);
  const rates = useAdRateCard().data ?? [];
  const walletRead = useAdWallet(sellerId);
  const ordersRead = useAdOrders(sellerId);
  const wallet = walletRead.data;
  const orders = ordersRead.data ?? [];

  const categoryById = useMemo(() => new Map(tree.map((c) => [c.id, c])), [tree]);
  const pickedList = useMemo(() => Object.values(picked), [picked]);
  const previewProduct: AdPreviewProduct | undefined = pickedList[0]
    ? {
        name: pickedList[0].name,
        imageUrl: pickedList[0].imageUrl,
        emoji: pickedList[0].emoji,
        pricePaisa: pickedList[0].pricePaisa,
      }
    : undefined;

  const rateFor = (placement: string): number => {
    const exact = rates.find((r) => r.placement === placement && r.sector === sector && r.isActive);
    const fallback = rates.find((r) => r.placement === placement && r.sector === "" && r.isActive);
    return exact?.cpcPaisa ?? fallback?.cpcPaisa ?? 200;
  };
  const maxCPC = placements.reduce((m, p) => Math.max(m, rateFor(p)), 0);
  const budgetPaisa = toPaisa(budget);
  const estimatedClicks = maxCPC > 0 ? Math.floor(budgetPaisa / maxCPC) : 0;
  const balancePaisa = wallet?.balancePaisa ?? 0;
  const canCover = budgetPaisa > 0 && balancePaisa >= budgetPaisa;

  const categoryOptions = useMemo(() => {
    const set = new Set<string>();
    for (const p of products) if (p.category) set.add(p.category);
    return ["ALL", ...[...set].sort()];
  }, [products]);

  const subcategoryOptions = useMemo(() => {
    const set = new Set<string>();
    for (const p of products) {
      const node = p.taxonomyCategoryId ? categoryById.get(p.taxonomyCategoryId) : undefined;
      if (node?.name) set.add(node.name);
    }
    return ["ALL", ...[...set].sort()];
  }, [products, categoryById]);

  const visibleProducts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return products
      .filter((p) => p.status === "ACTIVE")
      .filter((p) => (category === "ALL" ? true : p.category === category))
      .filter((p) => {
        if (subcategory === "ALL") return true;
        const node = p.taxonomyCategoryId ? categoryById.get(p.taxonomyCategoryId) : undefined;
        return node?.name === subcategory;
      })
      .filter((p) => (q ? p.name.toLowerCase().includes(q) : true))
      .slice(0, 60);
  }, [products, query, category, subcategory, categoryById]);

  const togglePlacement = (id: AdPlacement["id"]) =>
    setPlacements((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  const toggleProduct = (p: ProductRecord) =>
    setPicked((cur) => {
      const next = { ...cur };
      if (next[p.productId]) delete next[p.productId];
      else next[p.productId] = p;
      return next;
    });

  const doTopup = async (amountRupees: number) => {
    const amountPaisa = amountRupees * 100;
    if (amountPaisa < 20000) {
      toast.error("Minimum top-up is ₹200");
      return;
    }
    setBusy(true);
    try {
      await topupAdWallet(amountPaisa);
      await walletRead.refresh();
      toast.success(`${formatINR(amountPaisa)} added to your ad wallet`);
    } catch {
      toast.error("Couldn't add wallet credit");
    } finally {
      setBusy(false);
    }
  };

  const launch = async () => {
    if (placements.length === 0) {
      toast.error("Pick at least one placement");
      return;
    }
    if (pickedList.length === 0) {
      toast.error("Pick at least one product");
      return;
    }
    if (budgetPaisa < 100) {
      toast.error("Set a campaign budget");
      return;
    }
    if (!canCover) {
      toast.error("Top up the wallet to cover this budget");
      return;
    }
    const items = pickedList.flatMap((p) =>
      placements.map((placement) => ({ productId: p.productId, placement })),
    );
    setBusy(true);
    try {
      await createAdOrder(budgetPaisa, items, districtCodes);
      await Promise.all([ordersRead.refresh(), walletRead.refresh()]);
      toast.success("Campaign is live — views are free, you pay per click");
      setStep(0);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Couldn't launch the campaign";
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <HubHeader />
      <div className="space-y-4 px-4 pt-3 pb-10">
        <Card className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-brand-soft text-brand">
              <Wallet className="h-4 w-4" />
            </span>
            <div>
              <p className="text-[10px] text-muted-foreground">Ad wallet balance</p>
              <p className="text-lg font-extrabold">{formatINR(balancePaisa)}</p>
            </div>
          </div>
          <div className="text-right">
            <p className="text-[10px] text-muted-foreground">Views</p>
            <p className="text-xs font-bold text-success">₹0 · free</p>
            <p className="text-[10px] text-muted-foreground">Clicks billed per CPC</p>
          </div>
        </Card>

        <div className="grid grid-cols-2 gap-1.5 rounded-2xl border border-border bg-muted/40 p-1">
          {STEPS.map((label, i) => (
            <button
              key={label}
              type="button"
              onClick={() => setStep(i)}
              className={cn(
                "rounded-xl px-2 py-2 text-[11px] font-semibold transition-colors",
                step === i ? "bg-card text-foreground shadow-sm" : "text-muted-foreground",
              )}
            >
              <span className="mr-1 inline-flex h-4 w-4 items-center justify-center rounded-full bg-brand text-[9px] text-white">
                {i + 1}
              </span>
              {label}
            </button>
          ))}
        </div>

        {step === 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-sm font-bold">
                Pick products{" "}
                <span className="text-muted-foreground">({pickedList.length} selected)</span>
              </p>
              <button
                type="button"
                className="text-[11px] font-semibold text-info"
                onClick={() => setStep(1)}
                disabled={pickedList.length === 0}
              >
                Next →
              </button>
            </div>

            <div className="rounded-2xl border border-border bg-card p-3">
              <div className="flex items-center gap-2 rounded-xl border border-border px-2.5 py-2">
                <Search className="h-4 w-4 text-muted-foreground" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search your catalog"
                  className="w-full bg-transparent text-sm outline-none"
                />
              </div>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <label className="text-[11px] font-medium text-muted-foreground">
                  Category
                  <select
                    value={category}
                    onChange={(e) => {
                      setCategory(e.target.value);
                      setSubcategory("ALL");
                    }}
                    className="mt-1 w-full rounded-xl border border-border bg-card px-2.5 py-2 text-sm text-foreground"
                  >
                    {categoryOptions.map((c) => (
                      <option key={c} value={c}>
                        {c === "ALL" ? "All categories" : c}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-[11px] font-medium text-muted-foreground">
                  Subcategory
                  <select
                    value={subcategory}
                    onChange={(e) => setSubcategory(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-border bg-card px-2.5 py-2 text-sm text-foreground"
                  >
                    {subcategoryOptions.map((c) => (
                      <option key={c} value={c}>
                        {c === "ALL" ? "All subcategories" : c}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            {visibleProducts.length === 0 ? (
              <EmptyState
                icon={<Megaphone className="h-10 w-10" strokeWidth={1.2} />}
                text="No active products match these filters"
              />
            ) : (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                {visibleProducts.map((p) => {
                  const selected = Boolean(picked[p.productId]);
                  const image = productImage(p);
                  return (
                    <button
                      key={p.productId}
                      type="button"
                      onClick={() => toggleProduct(p)}
                      className={cn(
                        "rounded-2xl border bg-card p-2 text-left transition-colors",
                        selected ? "border-brand ring-1 ring-brand/30" : "border-border",
                      )}
                    >
                      <div className="relative flex h-20 items-center justify-center overflow-hidden rounded-xl bg-muted">
                        {image ? (
                          <img src={image} alt="" className="h-full w-full object-cover" />
                        ) : p.emoji ? (
                          <span className="text-2xl">{p.emoji}</span>
                        ) : (
                          <ImageOff className="h-5 w-5 text-muted-foreground" />
                        )}
                        {selected && (
                          <span className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-brand text-white">
                            <Check className="h-3.5 w-3.5" />
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 line-clamp-2 text-[11px] font-semibold leading-tight">
                        {p.name}
                      </p>
                      <p className="text-[11px] font-bold text-brand">{formatINR(p.pricePaisa)}</p>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {step === 1 && (
          <section className="space-y-3">
            <div>
              <p className="px-1 pb-2 text-sm font-bold">Where it shows</p>
              <div className="grid gap-3 lg:grid-cols-3">
                {AD_PLACEMENTS.map((p) => (
                  <AdPlacementPreview
                    key={p.id}
                    placement={p}
                    selected={placements.includes(p.id)}
                    product={previewProduct}
                    onToggle={() => togglePlacement(p.id)}
                  />
                ))}
              </div>
            </div>

            <Card>
              <p className="text-xs font-bold">Who sees it</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setDistrictOnly(false)}
                  className={cn(
                    "rounded-xl border px-2 py-2 text-[11px] font-semibold",
                    !districtOnly
                      ? "border-brand bg-brand-soft text-brand"
                      : "border-border bg-card",
                  )}
                >
                  All districts
                </button>
                <button
                  type="button"
                  disabled={!sellerDistrict}
                  onClick={() => setDistrictOnly(true)}
                  className={cn(
                    "rounded-xl border px-2 py-2 text-[11px] font-semibold",
                    districtOnly && sellerDistrict
                      ? "border-brand bg-brand-soft text-brand"
                      : "border-border bg-card",
                    !sellerDistrict && "opacity-50",
                  )}
                >
                  {sellerDistrict ? `My district · ${sellerDistrict}` : "My district"}
                </button>
              </div>
            </Card>

            <Card>
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold">CPC</p>
                <p className="text-[11px] text-muted-foreground">Views free · pay per click</p>
              </div>
              <div className="mt-2 space-y-1.5">
                {placements.map((p) => {
                  const label = AD_PLACEMENTS.find((x) => x.id === p)?.label ?? p;
                  return (
                    <div key={p} className="flex items-center justify-between text-[11px]">
                      <span className="text-muted-foreground">{label}</span>
                      <span className="font-bold">{formatINR(rateFor(p))} / click</span>
                    </div>
                  );
                })}
              </div>
            </Card>

            <Card>
              <p className="text-xs font-bold">Budget</p>
              <TextField
                label="Budget (₹)"
                value={budget}
                onChange={setBudget}
                type="number"
                placeholder="999"
              />
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>≈ clicks</span>
                <span className="font-bold text-foreground">{formatNumber(estimatedClicks)}</span>
              </div>
              <div className="mt-1 flex items-center justify-between text-[11px] text-muted-foreground">
                <span>Wallet balance</span>
                <span className={cn("font-bold", canCover ? "text-success" : "text-brand")}>
                  {formatINR(balancePaisa)}
                </span>
              </div>
            </Card>

            <Card>
              <p className="text-xs font-bold">Top up</p>
              <div className="mt-2 grid grid-cols-3 gap-2">
                {PACKS.map((pack) => (
                  <button
                    key={pack}
                    type="button"
                    disabled={busy}
                    onClick={() => void doTopup(pack)}
                    className="rounded-xl border border-border bg-card px-2 py-2 text-sm font-bold hover:border-brand"
                  >
                    ₹{pack}
                  </button>
                ))}
              </div>
              <div className="mt-2 flex items-end gap-2">
                <div className="flex-1">
                  <TextField
                    label="Custom amount (₹)"
                    value={customTopup}
                    onChange={setCustomTopup}
                    type="number"
                  />
                </div>
                <PrimaryButton
                  variant="outline"
                  disabled={busy}
                  onClick={() => void doTopup(Number(customTopup))}
                >
                  Add
                </PrimaryButton>
              </div>
              <p className="mt-2 text-[10px] text-muted-foreground">Minimum ₹200</p>
            </Card>

            <PrimaryButton
              className="w-full"
              disabled={busy || !canCover || pickedList.length === 0 || placements.length === 0}
              onClick={() => void launch()}
            >
              {busy ? "Launching…" : "Launch campaign"}
            </PrimaryButton>
            {!canCover && budgetPaisa > 0 ? (
              <p className="text-center text-[11px] text-brand">
                Top up {formatINR(Math.max(0, budgetPaisa - balancePaisa))} more to cover this
                budget.
              </p>
            ) : null}
          </section>
        )}

        <SectionTitle>Active campaigns</SectionTitle>
        {orders.length === 0 ? (
          <EmptyState
            icon={<Megaphone className="h-12 w-12" strokeWidth={1.2} />}
            text="No campaigns yet — pick products, then set where and a budget"
          />
        ) : (
          <div className="space-y-3">
            {orders.map((order) => (
              <Card key={order.orderId}>
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold">
                      {order.items[0]?.name || "Campaign"}{" "}
                      {order.items.length > 1 ? `+${order.items.length - 1}` : ""}
                    </p>
                    <p className="num truncate text-[10px] text-muted-foreground">
                      {order.orderId}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase",
                      STATUS_PILL[order.status] ?? "bg-muted text-muted-foreground",
                    )}
                  >
                    {order.status}
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 border-t border-border pt-3 text-center text-[10px] sm:grid-cols-5">
                  <div>
                    <p className="text-muted-foreground">Views (free)</p>
                    <b>{formatNumber(order.views)}</b>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Clicks</p>
                    <b>{formatNumber(order.clicks)}</b>
                  </div>
                  <div>
                    <p className="text-muted-foreground">CTR</p>
                    <b>{ctr(order)}</b>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Spent</p>
                    <b>{formatINR(order.spentPaisa)}</b>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Revenue</p>
                    <b className="text-success">{formatINR(order.revenuePaisa)}</b>
                  </div>
                </div>
                <div className="mt-2 flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>
                    Budget {formatINR(order.budgetPaisa)} ·{" "}
                    {order.districtCodes?.length ? order.districtCodes.join(", ") : "All districts"}
                  </span>
                  <div className="flex gap-2">
                    {order.status === "ACTIVE" ? (
                      <button
                        type="button"
                        className="font-semibold text-warning"
                        onClick={() =>
                          void setAdOrderStatus(order.orderId, "PAUSED").then(() =>
                            ordersRead.refresh(),
                          )
                        }
                      >
                        Pause
                      </button>
                    ) : null}
                    {order.status === "PAUSED" ? (
                      <button
                        type="button"
                        className="font-semibold text-success"
                        onClick={() =>
                          void setAdOrderStatus(order.orderId, "ACTIVE").then(() =>
                            ordersRead.refresh(),
                          )
                        }
                      >
                        Resume
                      </button>
                    ) : null}
                    {order.status !== "ENDED" ? (
                      <button
                        type="button"
                        className="font-semibold text-brand"
                        onClick={() =>
                          void setAdOrderStatus(order.orderId, "ENDED").then(() =>
                            ordersRead.refresh(),
                          )
                        }
                      >
                        End
                      </button>
                    ) : null}
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

export default SellerAds;
