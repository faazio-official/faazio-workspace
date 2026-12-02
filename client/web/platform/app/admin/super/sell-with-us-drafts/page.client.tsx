"use client";
import { useState } from "react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatDateTime } from "@/lib/format";
import type { SellerDraftRecord } from "@/data/types";
import { useSellerDrafts } from "@/lib/api/hooks";

const STEP_LABELS: Record<number, string> = {
  1: "Identity (name, phone)",
  2: "Shop & address",
  3: "Menu / catalogue",
  4: "KYC documents",
  5: "Bank & payout",
  6: "Review & submit",
};

function StepLabel(step: number): string {
  return STEP_LABELS[step] ?? `Step ${step}`;
}

function SellWithUsDrafts() {
  const drafts = useSellerDrafts();
  const [selected, setSelected] = useState<SellerDraftRecord | null>(null);
  // Guard the render: a gateway that answers with an envelope (or an error object) must show the
  // empty state, never white-screen the console on `.map is not a function`.
  const rows = Array.isArray(drafts.data) ? drafts.data : [];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Sell with us drafts"
        description="Counts of half-filled applications mirrored from the app as the applicant types. Autosaved on the device and sent to the gateway, so backing out or closing the app still leaves a callback lead."
      />

      <SectionCard
        title={rows.length === 1 ? "1 half-filled application" : `${rows.length} half-filled applications`}
        bodyClassName="p-0"
      >
        <DataShell
          loading={drafts.loading}
          error={drafts.error ? String(drafts.error) : null}
          isEmpty={rows.length === 0}
          empty={
            <EmptyState
              title="No half-filled applications"
              description="Rows appear here when someone starts the Sell with us form in the app and leaves before submitting."
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Applicant</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead>Shop</TableHead>
                <TableHead>Stopped at</TableHead>
                <TableHead>Last typed</TableHead>
                <TableHead className="text-right">Detail</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((d) => (
                <TableRow key={d.userId} className="h-12">
                  <TableCell className="font-medium">{d.ownerName || "—"}</TableCell>
                  <TableCell className="num text-muted-foreground">{d.contactPhone || "—"}</TableCell>
                  <TableCell className="text-muted-foreground">{d.shopName || "—"}</TableCell>
                  <TableCell className="text-muted-foreground">{StepLabel(d.step)}</TableCell>
                  <TableCell className="text-muted-foreground">{formatDateTime(d.updatedAt)}</TableCell>
                  <TableCell className="text-right">
                    <Button size="sm" variant="outline" onClick={() => setSelected(d)}>
                      View
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <Dialog open={!!selected} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{selected?.ownerName || "Applicant"}</DialogTitle>
            <DialogDescription>
              Only the identity fields leave the device; KYC, bank and photos stay on the app until the
              application is submitted.
            </DialogDescription>
          </DialogHeader>
          {selected ? (
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <Detail label="Owner name" value={selected.ownerName || "—"} />
              <Detail label="Phone" value={selected.contactPhone || "—"} />
              <Detail label="Shop name" value={selected.shopName || "—"} />
              <Detail label="Stopped at" value={StepLabel(selected.step)} />
              <Detail label="Last typed" value={formatDateTime(selected.updatedAt)} />
              <Detail label="Account id" value={selected.userId} />
            </dl>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-[12px] uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="num text-foreground">{value}</dd>
    </div>
  );
}

export default SellWithUsDrafts;
