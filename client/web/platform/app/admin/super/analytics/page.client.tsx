"use client";
import { useState } from "react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { SectionCard } from "@/components/patterns/SectionCard";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { CategoryBars, GmvTrend, OrdersTrend, StatusDonut } from "@/components/patterns/Charts";
import { DataShell } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatINR, formatNumber, formatPercent } from "@/lib/format";
import { periodDelta, sumGmv, sumOrders } from "@/lib/analytics/derive";
import { useAnalyticsRanks, useAnalyticsSeries, usePortalLoading, useOrders, useProducts, useRoutingMetrics, useSellers, useStates } from "@/lib/api/hooks";


const PERIODS = [7, 30, 90];

function SuperAnalytics() {
  const loading = usePortalLoading();
  const [days, setDays] = useState(30);
  const states = useStates();
  const series = useAnalyticsSeries("global", "", days);
  const ranks = useAnalyticsRanks(days);
  const sellers = useSellers();
  const products = useProducts();
  const orders = useOrders();
  const { data: routing, failed: routingFailed } = useRoutingMetrics();

  const routingCalls = routing?.googleCalls ?? 0;
  const routingCap = routing?.monthlyCap ?? 70000;
  const quotaPct = routingCap > 0 ? Math.min(100, (routingCalls / routingCap) * 100) : 0;
  const quotaBarClass =
    quotaPct >= 95 ? "bg-red-500" : quotaPct >= 75 ? "bg-amber-500" : "bg-emerald-500";
  const cacheHits = routing?.cacheHits ?? 0;
  const cacheSavedPct =
    routingCalls + cacheHits > 0 ? (cacheHits / (routingCalls + cacheHits)) * 100 : 0;

  const sellerTotal = new Map(ranks.sellers.map((rank) => [rank.id, rank]));
  const stateTotal = new Map(ranks.states.map((rank) => [rank.id, rank]));
  const gmv = sumGmv(series);
  const perSeller = sellers
    .map((seller) => ({ seller, gmv: sellerTotal.get(seller.sellerId)?.gmvPaisa ?? 0 }))
    .sort((a, b) => b.gmv - a.gmv);
  const topTenShare = perSeller.slice(0, 10).reduce((t, r) => t + r.gmv, 0);
  const sellerGmvTotal = perSeller.reduce((t, r) => t + r.gmv, 0);

  const byState = states.map((info) => ({
    label: info.stateCode,
    value: stateTotal.get(info.stateCode)?.gmvPaisa ?? 0,
  })).sort((a, b) => b.value - a.value);

  const byCategory = Object.entries(
    products.reduce<Record<string, number>>((acc, product) => {
      acc[product.category] = (acc[product.category] ?? 0) + product.pricePaisa;
      return acc;
    }, {}),
  )
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value);

  const sectorMix = Object.entries(
    orders.reduce<Record<string, number>>((acc, o) => {
      acc[o.sector] = (acc[o.sector] ?? 0) + o.amountPaisa;
      return acc;
    }, {}),
  ).map(([label, value]) => ({ label, value }));

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="insights" />

      <PageHeader
        title="Global analytics"
        description="Sales, orders and category mix, all districts."
        actions={
          <div className="flex items-center gap-1.5">
            {PERIODS.map((option) => (
              <FilterChip
                key={option}
                label={`${option}d`}
                active={days === option}
                onClick={() => setDays(option)}
              />
            ))}
            <ComponentHelp id="period-filter" label="About the date range" />
          </div>
        }
      />

      <DataShell loading={loading}>
        <KpiStrip
          items={[
            {
              label: `Sales (${days}d)`,
              value: formatINR(gmv, { compact: true }),
              deltaPercent: periodDelta(series, (p) => p.gmvPaisa),
              compare: "vs previous period",
            },
            {
              label: "Orders",
              value: formatNumber(sumOrders(series)),
              deltaPercent: periodDelta(series, (p) => p.orders),
              compare: "vs previous period",
            },
            {
              label: "Avg order value",
              value: sumOrders(series) ? formatINR(Math.round(gmv / sumOrders(series))) : "—",
            },
            {
              label: "Top-10 seller share",
              value: sellerGmvTotal ? formatPercent((topTenShare / sellerGmvTotal) * 100) : "0%",
              hint: "Concentration risk",
            },
            { label: "Listings", value: formatNumber(products.length) },
          ]}
        />
      </DataShell>

      <SectionCard
        title="Routing & distance telemetry"
        description={
          routing?.billingMonth
            ? `Google Routes Essentials · ${routing.billingMonth}`
            : "Google Routes Essentials · this billing month"
        }
        actions={<ComponentHelp id="routing-telemetry" label="About routing telemetry" />}
      >
        {routingFailed && !routing ? (
          <p className="text-[12px] text-muted-foreground">
            Routing telemetry is unavailable right now.
          </p>
        ) : (
          <>
            <div className="mb-3">
              <div className="flex items-center justify-between text-[12px] text-muted-foreground">
                <span>Google Routes monthly quota</span>
                <span className="num">
                  {formatNumber(routingCalls)} / {formatNumber(routingCap)}
                </span>
              </div>
              <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-muted">
                <div className={`h-full ${quotaBarClass}`} style={{ width: `${quotaPct}%` }} />
              </div>
              <p className="mt-1 text-[12px] text-muted-foreground">
                {quotaPct.toFixed(1)}% of the free monthly cap · hard stop at{" "}
                {formatNumber(routing?.softCap ?? 68000)}
              </p>
            </div>
            <KpiStrip
              items={[
                {
                  label: "Google Routes calls",
                  value: formatNumber(routingCalls),
                  hint: `${quotaPct.toFixed(1)}% of ${formatNumber(routingCap)}`,
                },
                {
                  label: "Quote-lock cache hits",
                  value: formatNumber(cacheHits),
                  hint:
                    cacheSavedPct > 0
                      ? `${cacheSavedPct.toFixed(1)}% saved`
                      : "15-minute quote lock",
                },
                {
                  label: "Routed without Google",
                  value: formatNumber(routing?.h3Fallbacks ?? 0),
                  hint: "H3 fallbacks · road estimate, no Google call",
                },
                {
                  label: "Avg quoted vs actual",
                  value: routing
                    ? `${(routing.avgQuotedKm ?? 0).toFixed(2)} km vs ${(routing.avgActualKm ?? 0).toFixed(2)} km`
                    : "—",
                  hint: "Last 30 days",
                },
              ]}
            />
          </>
        )}
      </SectionCard>

      <div className="grid gap-4 lg:grid-cols-3">
        <SectionCard title="Sales trend" className="lg:col-span-2">
          <GmvTrend data={series} />
        </SectionCard>
        <SectionCard title="Sector mix">
          <StatusDonut
            data={sectorMix}
            colors={{
              MART: "var(--color-mart)",
              FOOD: "var(--color-food)",
              PHARMA: "var(--color-pharma)",
            }}
          />
        </SectionCard>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <SectionCard title="Orders per day">
          <OrdersTrend data={series} />
        </SectionCard>
        <SectionCard title="Sales by state">
          <CategoryBars data={byState} />
        </SectionCard>
      </div>

      <SectionCard
        title="Category performance"
        description="Catalogue value by category"
        actions={<ComponentHelp id="category-performance" label="About category performance" />}
      >
        <CategoryBars data={byCategory.slice(0, 8)} />
      </SectionCard>

      <SectionCard
        title="Seller concentration"
        description={`Ranked by sales over ${days} days`}
        bodyClassName="p-0"
        actions={<ComponentHelp id="seller-concentration" label="About seller concentration" />}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>#</TableHead>
              <TableHead>Seller</TableHead>
              <TableHead>State</TableHead>
              <TableHead className="text-right">Sales</TableHead>
              <TableHead className="text-right">Share</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {perSeller.map((row, index) => (
              <TableRow key={row.seller.sellerId} className="h-12">
                <TableCell className="num text-[12px] text-muted-foreground">{index + 1}</TableCell>
                <TableCell className="text-[13px] font-medium">{row.seller.shopName}</TableCell>
                <TableCell className="num text-[13px]">{row.seller.stateCode}</TableCell>
                <TableCell className="num text-right font-medium">{formatINR(row.gmv)}</TableCell>
                <TableCell className="num text-right">
                  {sellerGmvTotal ? formatPercent((row.gmv / sellerGmvTotal) * 100) : "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </SectionCard>
    </div>
  );
}

export default SuperAnalytics;
