"use client";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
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
import { formatNumber, formatPercent } from "@/lib/format";
import { setAdStatus } from "@/lib/api";
import { useAdSlots, usePortalLoading, usePlacements } from "@/lib/api/hooks";
import { placementLabel } from "@/lib/api/reference";

/**
 * Ads live monitor — product rails only. Banner heroes are authored on the Banners page (SDUI
 * control plane), so this board is the safety net for the paid product shelves a seller buys.
 */
function SuperAds() {
  const loading = usePortalLoading();
  const placements = usePlacements();
  const slots = useAdSlots();
  const impressions = slots.reduce((t, s) => t + s.impressions, 0);
  const clicks = slots.reduce((t, s) => t + s.clicks, 0);
  const live = slots.filter((s) => s.status === "LIVE").length;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Ads live monitor"
        description="Product rails are the only ad a seller buys. Banner heroes are published on the Banners page; this board is the safety net for rail placements."
      />

      <KpiStrip
        items={[
          { label: "Live rails", value: formatNumber(live) },
          { label: "Placements", value: formatNumber(slots.length) },
          { label: "Impressions", value: formatNumber(impressions) },
          { label: "CTR", value: impressions ? formatPercent((clicks / impressions) * 100, 2) : "0%" },
        ]}
      />

      <SectionCard
        title="Rail placements"
        bodyClassName="p-0"
        actions={
          <div className="flex items-center gap-1.5">
            <ComponentHelp id="takedown-button" label="About taking down a campaign" />
            <ComponentHelp id="restore-button" label="About restoring a campaign" />
          </div>
        }
      >
        <DataShell
          loading={loading}
          isEmpty={slots.length === 0}
          empty={
            <EmptyState
              title="No rail placements"
              description="Sellers request a rail slot from their Ads page — it appears here for approval."
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Placement</TableHead>
                <TableHead>Seller</TableHead>
                <TableHead>Product</TableHead>
                <TableHead className="text-right">Impressions</TableHead>
                <TableHead className="text-right">CTR</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {slots.map((slot) => (
                <TableRow key={slot.slotId} className="h-14">
                  <TableCell className="font-medium">{placementLabel(placements, slot.placement)}</TableCell>
                  <TableCell className="num text-xs text-muted-foreground">{slot.sellerId}</TableCell>
                  <TableCell className="num text-xs">{slot.productId}</TableCell>
                  <TableCell className="num text-right">{formatNumber(slot.impressions)}</TableCell>
                  <TableCell className="num text-right">
                    {slot.impressions ? formatPercent((slot.clicks / slot.impressions) * 100, 2) : "—"}
                  </TableCell>
                  <TableCell>
                    <StatusPill status={slot.status} />
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button
                        size="sm"
                        disabled={slot.status === "APPROVED"}
                        onClick={() => {
                          setAdStatus(slot.slotId, "APPROVED");
                          toast.success("Placement approved");
                        }}
                      >
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={slot.status === "REJECTED"}
                        onClick={() => {
                          setAdStatus(slot.slotId, "REJECTED");
                          toast.success("Placement rejected");
                        }}
                      >
                        Reject
                      </Button>
                    </div>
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
