"use client";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { StatusPill } from "@/components/patterns/Pills";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatINR, formatNumber, formatPercent } from "@/lib/format";
import { updateAdRate, type AdRate } from "@/lib/api";
import { useAdminAdsOverview } from "@/lib/api/hooks";
import { cn } from "@/lib/utils";

function sectorLabel(sector: string): string {
  return sector === "" ? "Default" : sector;
}

/** One editable CPC row. Local draft, saved explicitly so a half-typed number never hits the DB. */
function RateRow({ rate, onSaved }: { rate: AdRate; onSaved: () => Promise<unknown> }) {
  const [cpc, setCpc] = useState(String(rate.cpcPaisa / 100));
  const [minTopup, setMinTopup] = useState(String(rate.minTopupPaisa / 100));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setCpc(String(rate.cpcPaisa / 100));
    setMinTopup(String(rate.minTopupPaisa / 100));
  }, [rate.cpcPaisa, rate.minTopupPaisa]);

  const save = async () => {
    setSaving(true);
    try {
      await updateAdRate({
        placement: rate.placement,
        sector: rate.sector,
        cpcPaisa: Math.round(Number(cpc) * 100),
        minTopupPaisa: Math.round(Number(minTopup) * 100),
      });
      await onSaved();
      toast.success("Rate updated");
    } catch {
      toast.error("Couldn't update the rate");
    } finally {
      setSaving(false);
    }
  };

  return (
    <TableRow className="h-14">
      <TableCell className="font-medium">{rate.placement}</TableCell>
      <TableCell className="num text-xs text-muted-foreground">{sectorLabel(rate.sector)}</TableCell>
      <TableCell className="text-right">
        <input
          type="number"
          value={cpc}
          onChange={(e) => setCpc(e.target.value)}
          className="w-20 rounded-lg border border-border bg-card px-2 py-1 text-right text-sm"
          aria-label={`CPC for ${rate.placement} ${sectorLabel(rate.sector)}`}
        />
      </TableCell>
      <TableCell className="text-right">
        <input
          type="number"
          value={minTopup}
          onChange={(e) => setMinTopup(e.target.value)}
          className="w-20 rounded-lg border border-border bg-card px-2 py-1 text-right text-sm"
          aria-label={`Minimum top-up for ${rate.placement} ${sectorLabel(rate.sector)}`}
        />
      </TableCell>
      <TableCell className="text-right">
        <Button size="sm" disabled={saving} onClick={() => void save()}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </TableCell>
    </TableRow>
  );
}

function SuperAds() {
  const overview = useAdminAdsOverview();
  const data = overview.data;
  const orders = data?.orders ?? [];
  const wallets = data?.wallets ?? [];
  const rates = data?.rates ?? [];

  const active = orders.filter((o) => o.status === "ACTIVE").length;
  const views = orders.reduce((t, o) => t + o.views, 0);
  const clicks = orders.reduce((t, o) => t + o.clicks, 0);
  const revenue = orders.reduce((t, o) => t + o.revenuePaisa, 0);
  const balance = wallets.reduce((t, w) => t + w.balancePaisa, 0);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Self-serve ads"
        description="Rate card, seller wallets and every prepaid CPC campaign. Views are free; only valid clicks debit a wallet."
      />

      <KpiStrip
        items={[
          { label: "Wallet float", value: formatINR(balance) },
          { label: "Active campaigns", value: formatNumber(active) },
          { label: "Views (free)", value: formatNumber(views) },
          { label: "Clicks", value: formatNumber(clicks) },
          { label: "CTR", value: views ? formatPercent((clicks / views) * 100, 2) : "0%" },
          { label: "Ad revenue", value: formatINR(revenue) },
        ]}
      />

      <SectionCard
        title="Rate card"
        description="Per-click (CPC) rates by placement and sector. “Default” is the fallback for a placement."
      >
        <DataShell
          loading={overview.loading && rates.length === 0}
          isEmpty={rates.length === 0}
          empty={<EmptyState title="No rates" description="The seed migration should create nine rows." />}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Placement</TableHead>
                <TableHead>Sector</TableHead>
                <TableHead className="text-right">CPC (₹)</TableHead>
                <TableHead className="text-right">Min top-up (₹)</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rates.map((rate) => (
                <RateRow
                  key={`${rate.placement}-${rate.sector}`}
                  rate={rate}
                  onSaved={() => overview.refresh()}
                />
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <SectionCard title="Seller wallets" bodyClassName="p-0">
        <DataShell
          loading={overview.loading && wallets.length === 0}
          isEmpty={wallets.length === 0}
          empty={<EmptyState title="No wallets" description="A wallet is created on the first top-up." />}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Seller</TableHead>
                <TableHead className="text-right">Balance</TableHead>
                <TableHead className="text-right">Lifetime top-ups</TableHead>
                <TableHead>Updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {wallets.map((w) => (
                <TableRow key={w.sellerId} className="h-14">
                  <TableCell className="num text-xs">{w.sellerId}</TableCell>
                  <TableCell className="num text-right font-semibold">
                    {formatINR(w.balancePaisa)}
                  </TableCell>
                  <TableCell className="num text-right text-muted-foreground">
                    {formatINR(w.lifetimeTopupPaisa)}
                  </TableCell>
                  <TableCell className="num text-xs text-muted-foreground">
                    {new Date(w.updatedAt).toLocaleString()}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <SectionCard title="Campaigns" bodyClassName="p-0">
        <DataShell
          loading={overview.loading && orders.length === 0}
          isEmpty={orders.length === 0}
          empty={<EmptyState title="No campaigns" description="Sellers launch campaigns from /seller/ads." />}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Campaign</TableHead>
                <TableHead>Seller</TableHead>
                <TableHead className="text-right">Budget</TableHead>
                <TableHead className="text-right">Spent</TableHead>
                <TableHead className="text-right">Views</TableHead>
                <TableHead className="text-right">Clicks</TableHead>
                <TableHead className="text-right">CTR</TableHead>
                <TableHead className="text-right">Revenue</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orders.map((o) => (
                <TableRow key={o.orderId} className="h-14">
                  <TableCell className="num text-xs">{o.orderId}</TableCell>
                  <TableCell className="num text-xs text-muted-foreground">{o.sellerId}</TableCell>
                  <TableCell className="num text-right">{formatINR(o.budgetPaisa)}</TableCell>
                  <TableCell className={cn("num text-right", o.spentPaisa > 0 && "text-brand")}>
                    {formatINR(o.spentPaisa)}
                  </TableCell>
                  <TableCell className="num text-right">{formatNumber(o.views)}</TableCell>
                  <TableCell className="num text-right">{formatNumber(o.clicks)}</TableCell>
                  <TableCell className="num text-right">
                    {o.views ? formatPercent((o.clicks / o.views) * 100, 2) : "—"}
                  </TableCell>
                  <TableCell className="num text-right text-success">
                    {formatINR(o.revenuePaisa)}
                  </TableCell>
                  <TableCell>
                    <StatusPill status={o.status} />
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

export default SuperAds;
