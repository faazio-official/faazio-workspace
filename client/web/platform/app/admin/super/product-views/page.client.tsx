"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { VisitTrend } from "@/components/patterns/Charts";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatINR, formatNumber, formatPercent } from "@/lib/format";
import { fetchProductViews, type TrafficOverview } from "@/lib/api";

/** Daily · weekly · monthly visit windows, all rolling IST days the gateway counts. */
const WINDOWS = [
  { days: 1, label: "Today" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
] as const;

export default function ProductViewsPage() {
  const [overview, setOverview] = useState<TrafficOverview | null>(null);
  const [days, setDays] = useState<number>(30);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setOverview(await fetchProductViews(days));
    } catch (err) {
      setError(err instanceof Error ? err.message : "The gateway rejected the request.");
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    void load();
  }, [load]);

  const stores = useMemo(() => {
    if (!overview) return [];
    return [...overview.stores].sort((a, b) => b.views - a.views);
  }, [overview]);

  const totals = overview?.totals;
  const windowOrders = useMemo(
    () => stores.reduce((sum, store) => sum + store.orders, 0),
    [stores],
  );
  const conversion = totals && totals.views > 0 ? (windowOrders / totals.views) * 100 : 0;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Product visits"
        description="Daily visits counted from the customer app — one view per signed-in customer per product per IST day — and how many of those views became orders."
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
      </div>

      {totals ? (
        <KpiStrip
          items={[
            { label: "Visits", value: formatNumber(totals.views) },
            { label: "Orders in window", value: formatNumber(windowOrders) },
            { label: "Views → orders", value: formatPercent(conversion) },
          ]}        />
      ) : null}

      <SectionCard
        title="Daily visits"
        description="Marketplace-wide visits per IST day in the selected window."
      >
        <DataShell loading={loading} error={error}>
          {overview && overview.daily.length > 0 ? (
            <VisitTrend data={overview.daily} height={220} />
          ) : (
            <EmptyState
              title="No visits in this window"
              description="Widen the window to see daily visit counts."
            />
          )}
        </DataShell>
      </SectionCard>

      <SectionCard
        title="Stores"
        description="Visits each store received and the orders those views produced. Open a seller to see this split per product."
        bodyClassName="p-0"
      >
        <DataShell
          loading={loading}
          error={error}
          isEmpty={stores.length === 0}
          empty={
            <EmptyState
              title="No store traffic in this window"
              description="Store rows appear once customers view their products in the app."
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Store</TableHead>
                <TableHead className="text-right">Views</TableHead>
                <TableHead className="text-right">Products viewed</TableHead>
                <TableHead className="text-right">Orders</TableHead>
                <TableHead className="text-right">Views → orders</TableHead>
                <TableHead className="text-right">Sales</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {stores.map((store) => (
                <TableRow key={store.storeId}>
                  <TableCell className="text-[13px]">{store.shopName}</TableCell>
                  <TableCell className="num text-right">{formatNumber(store.views)}</TableCell>
                  <TableCell className="num text-right">
                    {formatNumber(store.productsViewed)}
                  </TableCell>
                  <TableCell className="num text-right">{formatNumber(store.orders)}</TableCell>
                  <TableCell className="num text-right">
                    {store.views > 0 ? formatPercent((store.orders / store.views) * 100) : "—"}
                  </TableCell>
                  <TableCell className="num text-right">{formatINR(store.gmvPaisa)}</TableCell>
                  <TableCell className="text-right">
                    <Link
                      href={`/admin/super/sellers/${store.sellerId}`}
                      className="text-[12px] font-medium text-primary hover:underline"
                    >
                      Seller ledger
                    </Link>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>
    </div>
  );
}
