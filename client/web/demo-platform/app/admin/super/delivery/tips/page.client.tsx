"use client";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime, formatINR, formatNumber } from "@/lib/format";
import { fetchAdminTips, type AdminTipsResult } from "@/lib/api";

export function RiderTipsPage() {
  const [data, setData] = useState<AdminTipsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchAdminTips()
      .then((res) => {
        if (active) {
          setData(res);
          setError(null);
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Could not load rider tips");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const tips = data?.tips ?? [];
  const byRider = [...(data?.byRider ?? [])].sort((a, b) => b.tipPaisa - a.tipPaisa);

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="payouts" />

      <PageHeader title="Rider Tips" description="Customer tips, per order and rider." />

      <KpiStrip
        items={[
          { label: "Total tips", value: formatINR(data?.totalTipPaisa ?? 0, { compact: true }) },
          { label: "Tipped orders", value: formatNumber(data?.tippedOrders ?? 0) },
          { label: "Riders tipped", value: formatNumber(byRider.length) },
        ]}
      />

      <SectionCard title="By rider" bodyClassName="p-0">
        <DataShell
          loading={loading}
          error={error}
          isEmpty={byRider.length === 0}
          empty={<EmptyState title="No tips yet" description="A customer tip appears here once the delivery completes." />}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Rider</TableHead>
                <TableHead className="text-right">Tips</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {byRider.map((r) => (
                <TableRow key={r.riderId} className="h-12">
                  <TableCell className="text-[13px] font-medium">{r.riderName || r.riderId}</TableCell>
                  <TableCell className="num text-right text-[13px] font-medium">
                    {formatINR(r.tipPaisa)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <SectionCard title="Tipped orders" bodyClassName="p-0">
        <DataShell
          loading={loading}
          error={error}
          isEmpty={tips.length === 0}
          empty={<EmptyState title="No tipped orders" description="Tips are recorded on completed delivery orders." />}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Order</TableHead>
                <TableHead>Rider</TableHead>
                <TableHead>District</TableHead>
                <TableHead>Completed</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Tip</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tips.map((t) => (
                <TableRow key={t.orderId} className="h-12">
                  <TableCell className="num text-[13px] font-medium">{t.customerOrderId || t.orderId}</TableCell>
                  <TableCell className="text-[13px]">{t.riderName || t.riderId}</TableCell>
                  <TableCell className="num text-[13px]">{t.districtCode || "—"}</TableCell>
                  <TableCell className="num text-[12px] text-muted-foreground">
                    {t.completedAt ? formatDateTime(t.completedAt) : "—"}
                  </TableCell>
                  <TableCell className="text-[12px]">{t.status || "—"}</TableCell>
                  <TableCell className="num text-right text-[13px] font-medium">{formatINR(t.tipPaisa)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>
    </div>
  );
}

export default RiderTipsPage;
