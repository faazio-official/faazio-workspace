"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { SellerPayoutBoard } from "@/components/payouts/SellerPayoutBoard";
import { GmvTrend, OrdersTrend } from "@/components/patterns/Charts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { formatINR, formatNumber, formatPercent } from "@/lib/format";
import {
  fetchSellerLedger,
  updateVendorPlatformFee,
  type SellerLedger,
} from "@/lib/api";

/** Daily · weekly · monthly order windows, all rolling IST days the gateway counts. */
const WINDOWS = [
  { days: 1, label: "Today" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
] as const;

const PRICE_BANDS = [
  { id: "ALL", label: "All prices", test: (_: number) => true },
  { id: "UNDER_200", label: "Under ₹200", test: (p: number) => p < 20000 },
  { id: "MID", label: "₹200 – ₹999", test: (p: number) => p >= 20000 && p < 100000 },
  { id: "PREMIUM", label: "₹1,000+", test: (p: number) => p >= 100000 },
] as const;

type SortKey = "views" | "orders" | "gmv";

export default function SellerLedgerPage() {
  const { id } = useParams<{ id: string }>();
  const [ledger, setLedger] = useState<SellerLedger | null>(null);
  const [days, setDays] = useState<number>(30);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [category, setCategory] = useState("ALL");
  const [band, setBand] = useState<string>("ALL");
  const [sort, setSort] = useState<SortKey>("views");

  const [feeStore, setFeeStore] = useState<{ storeId: string; shopName: string } | null>(null);
  const [feeInput, setFeeInput] = useState("");
  const [savingFee, setSavingFee] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const nextLedger = await fetchSellerLedger(id, days);
      setLedger(nextLedger);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The gateway rejected the request.");
    } finally {
      setLoading(false);
    }
  }, [days, id]);

  useEffect(() => {
    void load();
  }, [load]);

  const products = useMemo(() => {
    if (!ledger) return [];
    const priceBand = PRICE_BANDS.find((b) => b.id === band) ?? PRICE_BANDS[0];
    const rows = ledger.products.filter(
      (p) => (category === "ALL" || p.category === category) && priceBand.test(p.pricePaisa),
    );
    return [...rows].sort((a, b) => {
      if (sort === "orders") return b.orders - a.orders;
      if (sort === "gmv") return b.gmvPaisa - a.gmvPaisa;
      return b.views - a.views;
    });
  }, [band, category, ledger, sort]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const p of ledger?.products ?? []) if (p.category) set.add(p.category);
    return [...set].sort();
  }, [ledger]);

  const openFee = useCallback((storeId: string, shopName: string, pct: number) => {
    setFeeStore({ storeId, shopName });
    setFeeInput(String(pct));
  }, []);

  const saveFee = useCallback(async () => {
    if (!feeStore) return;
    const pct = Number(feeInput);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      toast.error("Platform fee must be between 0 and 100");
      return;
    }
    setSavingFee(true);
    try {
      await updateVendorPlatformFee(id, feeStore.storeId, pct);
      toast.success(`Platform fee set to ${pct}% for ${feeStore.shopName}`);
      setFeeStore(null);
      await load();
    } catch (err) {
      toast.error("Could not update the platform fee", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingFee(false);
    }
  }, [feeInput, feeStore, id, load]);

  const title = ledger?.sellerName ?? (loading ? "Seller ledger" : "Seller not found");
  const shop = ledger?.shopName ?? "";
  const cycle = ledger?.payoutCycle;

  if (!loading && !ledger && error) {
    return (
      <EmptyState
        title="Seller ledger unavailable"
        description={error}
        action={
          <Link href="/admin/super/sellers" className="text-[13px] font-medium text-primary">
            Back to sellers
          </Link>
        }
      />
    );
  }

  const totals = ledger?.totals;
  const avgOrders = totals && totals.uniqueDays > 0 ? totals.orders / totals.uniqueDays : 0;
  const conversion = totals && totals.views > 0 ? (totals.orders / totals.views) * 100 : 0;

  return (
    <div className="space-y-5">
      <PageHeader
        title={title}
        description={
          shop
            ? `${shop} · Platform split and settlement for this seller. Payout cycle is set by the seller in their portal settings.`
            : "Platform split and settlement for this seller."
        }
        actions={
          <>
            <Link
              href="/admin/super/sellers"
              className="focus-ringed rounded-md border border-border bg-card px-3 py-1.5 text-[13px] text-muted-foreground hover:text-foreground"
            >
              All sellers
            </Link>
            <Button variant="outline" onClick={() => void load()} disabled={loading}>
              Refresh
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        {WINDOWS.map((w) => (
          <FilterChip
            key={w.days}
            label={w.label}
            active={days === w.days}
            onClick={() => setDays(w.days)}
          />
        ))}
        {cycle ? (
          <span className="num ml-auto text-[12px] text-muted-foreground">
            Payout cycle · {cycle === "WEEKLY" ? "Weekly" : "Monthly"}
          </span>
        ) : null}
      </div>

      {totals ? (
        <KpiStrip
          items={[
            { label: "Orders", value: formatNumber(totals.orders) },
            { label: "Gross sales", value: formatINR(totals.gmvPaisa) },
            { label: "Platform fee", value: formatINR(totals.feePaisa) },
            { label: "Seller net", value: formatINR(totals.netPaisa) },
            { label: "Avg orders / day", value: avgOrders.toFixed(1) },
            { label: "Views → orders", value: formatPercent(conversion) },
          ]}
        />
      ) : null}

      <SectionCard
        title="Sales and visits"
        description="Orders and gross sales per IST day in the selected window. Visits count one view per signed-in customer per product per day."
      >
        <DataShell loading={loading} error={error}>
          {ledger && ledger.series.length > 0 ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <div>
                <p className="mb-2 text-[12px] text-muted-foreground">Gross sales</p>
                <GmvTrend data={ledger.series} height={200} />
              </div>
              <div>
                <p className="mb-2 text-[12px] text-muted-foreground">Orders</p>
                <OrdersTrend data={ledger.series} height={200} />
              </div>
            </div>
          ) : (
            <EmptyState
              title="No sales in this window"
              description="Widen the window to see the seller's daily orders and gross sales."
            />
          )}
        </DataShell>
      </SectionCard>

      <SectionCard
        title="Store platform fee"
        description="Each store carries its own commission percentage. The gateway re-checks the platform floor when you save."
        bodyClassName="p-0"
      >
        <DataShell
          loading={loading}
          error={error}
          isEmpty={(ledger?.stores.length ?? 0) === 0}
          empty={
            <EmptyState
              title="No stores on this seller"
              description="A store appears here once the seller's shop is approved."
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Store</TableHead>
                <TableHead className="text-right">Platform fee</TableHead>
                <TableHead className="text-right">Change</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(ledger?.stores ?? []).map((store) => (
                <TableRow key={store.storeId}>
                  <TableCell className="text-[13px]">{store.shopName}</TableCell>
                  <TableCell className="num text-right">{formatPercent(store.platformFeePct)}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openFee(store.storeId, store.shopName, store.platformFeePct)}
                    >
                      Edit fee
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <SectionCard
        title="Product performance"
        description="Every live product with its visits, orders and the fee those orders earn the platform in this window."
        bodyClassName="p-0"
        actions={
          <span className="num text-[12px] text-muted-foreground">
            {products.length} of {ledger?.products.length ?? 0}
          </span>
        }
      >
        <div className="flex flex-wrap items-end gap-2 border-b border-border px-4 py-3">
          <div className="space-y-1">
            <Label htmlFor="ledger-category" className="text-[11px] text-muted-foreground">
              Category
            </Label>
            <select
              id="ledger-category"
              className="h-9 rounded-md border border-border bg-background px-3 text-[13px]"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="ALL">All categories</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="ledger-band" className="text-[11px] text-muted-foreground">
              Price
            </Label>
            <select
              id="ledger-band"
              className="h-9 rounded-md border border-border bg-background px-3 text-[13px]"
              value={band}
              onChange={(e) => setBand(e.target.value)}
            >
              {PRICE_BANDS.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="ledger-sort" className="text-[11px] text-muted-foreground">
              Sort
            </Label>
            <select
              id="ledger-sort"
              className="h-9 rounded-md border border-border bg-background px-3 text-[13px]"
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
            >
              <option value="views">Most viewed</option>
              <option value="orders">Most ordered</option>
              <option value="gmv">Highest sales</option>
            </select>
          </div>
        </div>

        <DataShell
          loading={loading}
          error={error}
          isEmpty={products.length === 0}
          empty={
            <EmptyState
              title="No products match these filters"
              description="Clear the category or price filter, or widen the window."
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Product</TableHead>
                <TableHead>Category</TableHead>
                <TableHead className="text-right">Price</TableHead>
                <TableHead className="text-right">Views</TableHead>
                <TableHead className="text-right">Orders</TableHead>
                <TableHead className="text-right">Views → orders</TableHead>
                <TableHead className="text-right">Sales</TableHead>
                <TableHead className="text-right">Platform fee</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {products.map((p) => (
                <TableRow key={p.productId}>
                  <TableCell className="max-w-[240px] truncate text-[13px]">{p.name}</TableCell>
                  <TableCell className="text-[12px] text-muted-foreground">{p.category || "—"}</TableCell>
                  <TableCell className="num text-right">{formatINR(p.pricePaisa)}</TableCell>
                  <TableCell className="num text-right">{formatNumber(p.views)}</TableCell>
                  <TableCell className="num text-right">{formatNumber(p.orders)}</TableCell>
                  <TableCell className="num text-right">
                    {p.views > 0 ? formatPercent((p.orders / p.views) * 100) : "—"}
                  </TableCell>
                  <TableCell className="num text-right">{formatINR(p.gmvPaisa)}</TableCell>
                  <TableCell className="num text-right">{formatINR(p.feePaisa)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <SellerPayoutBoard scope="SUPER" sellerId={id} embedded />

      <Dialog open={feeStore !== null} onOpenChange={(open) => (open ? null : setFeeStore(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Platform fee · {feeStore?.shopName}</DialogTitle>
            <DialogDescription>
              Percentage of each delivered order line the platform keeps. The seller keeps the rest,
              less TCS and TDS.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="platform-fee">Platform fee (%)</Label>
            <Input
              id="platform-fee"
              inputMode="decimal"
              value={feeInput}
              onChange={(e) => setFeeInput(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFeeStore(null)} disabled={savingFee}>
              Cancel
            </Button>
            <Button onClick={() => void saveFee()} disabled={savingFee}>
              {savingFee ? "Saving…" : "Save fee"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
