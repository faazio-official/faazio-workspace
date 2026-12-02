"use client";
import { useState } from "react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { Badge } from "@/components/ui/badge";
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
import { toast } from "sonner";
import type { SellerDraftRecord } from "@/data/types";
import { useSellerDrafts } from "@/lib/api/hooks";
import { dismissSellerDraft } from "@/lib/api";

// The app's Sell with us form has exactly two steps (SellerRegistrationScreen): step 1 is the
// business account, step 2 is the licence/bank sheet. It never sends 3+ — labelling phantom steps
// told admins "Shop & address" for someone actually stuck on bank details.
const STEP_LABELS: Record<number, string> = {
  1: "Business account (owner, shop & address)",
  2: "Licence, bank & passbook",
};

function StepLabel(step: number): string {
  return STEP_LABELS[step] ?? `Step ${step}`;
}

/** Days after which an untouched draft is a dead lead rather than a live start. */
const STALE_DAYS = 14;

function isStale(updatedAt: string): boolean {
  const at = Date.parse(updatedAt);
  if (Number.isNaN(at)) return false;
  return Date.now() - at > STALE_DAYS * 24 * 60 * 60 * 1000;
}

/** Keep the first three and last two digits: enough to match a callback, not enough to leak a line. */
function maskPhone(phone: string): string {
  const digits = phone.replace(/[^\d]/g, "");
  if (digits.length < 8) return phone || "—";
  const prefix = phone.startsWith("+") ? "+" : "";
  return `${prefix}${digits.slice(0, 3)}•••••${digits.slice(-2)}`;
}

function SellWithUsDrafts() {
  const drafts = useSellerDrafts();
  const [selected, setSelected] = useState<SellerDraftRecord | null>(null);
  const [dismissing, setDismissing] = useState(false);
  // Guard the render: a gateway that answers with an envelope (or an error object) must show the
  // empty state, never white-screen the console on `.map is not a function`.
  const rows = Array.isArray(drafts.data) ? drafts.data : [];
  const staleCount = rows.filter((d) => isStale(d.updatedAt)).length;

  const dismiss = async (draft: SellerDraftRecord) => {
    setDismissing(true);
    try {
      await dismissSellerDraft(draft.userId);
      setSelected(null);
      await drafts.refresh();
      toast.success("Draft dismissed");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not dismiss this draft");
    } finally {
      setDismissing(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Sell with us drafts"
        description="Half-filled applications mirrored from the app as the applicant types. Autosaved on the device and sent to the gateway, so backing out or closing the app still leaves a callback lead. Rows clear on submit; signed-out visitors never mirror a row."
      />

      <SectionCard
        title={rows.length === 1 ? "1 half-filled application" : `${rows.length} half-filled applications`}
        description={
          staleCount > 0
            ? `${staleCount} untouched for over ${STALE_DAYS} days — dismiss them once the phone is cold.`
            : undefined
        }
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
                  <TableCell className="num text-muted-foreground">
                    {maskPhone(d.contactPhone)}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{d.shopName || "—"}</TableCell>
                  <TableCell className="text-muted-foreground">{StepLabel(d.step)}</TableCell>
                  <TableCell className="text-muted-foreground">
                    <span className="inline-flex items-center gap-2">
                      {formatDateTime(d.updatedAt)}
                      {isStale(d.updatedAt) ? (
                        <Badge variant="outline" className="font-normal">
                          Stale
                        </Badge>
                      ) : null}
                    </span>
                  </TableCell>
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
            <>
              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                <Detail label="Owner name" value={selected.ownerName || "—"} />
                <Detail label="Phone" value={maskPhone(selected.contactPhone)} />
                <Detail label="Shop name" value={selected.shopName || "—"} />
                <Detail label="Stopped at" value={StepLabel(selected.step)} />
                <Detail label="Last typed" value={formatDateTime(selected.updatedAt)} />
                <Detail label="Account id" value={selected.userId} />
              </dl>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                <p className="text-[12px] text-muted-foreground">
                  Dismiss removes this autosave only. It never touches the applicant&apos;s account or
                  application.
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={dismissing}
                  onClick={() => void dismiss(selected)}
                >
                  {dismissing ? "Dismissing…" : "Dismiss draft"}
                </Button>
              </div>
            </>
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
