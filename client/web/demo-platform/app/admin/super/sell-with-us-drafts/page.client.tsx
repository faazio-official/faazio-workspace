"use client";
import { Fragment, useState } from "react";
import { ChevronDown } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { SectionCard } from "@/components/patterns/SectionCard";
import { KpiStrip } from "@/components/patterns/KpiCard";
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
import { DraftFormView } from "./DraftFormView";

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
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState(false);
  // Guard the render: a gateway that answers with an envelope (or an error object) must show the
  // empty state, never white-screen the console on `.map is not a function`.
  const rows = Array.isArray(drafts.data) ? drafts.data : [];
  const staleCount = rows.filter((d) => isStale(d.updatedAt)).length;
  const dayMs = 24 * 60 * 60 * 1000;
  const activeCount = rows.filter((d) => {
    const at = Date.parse(d.updatedAt);
    return !Number.isNaN(at) && Date.now() - at <= dayMs;
  }).length;
  const oldestDays = rows.reduce((max, d) => {
    const at = Date.parse(d.updatedAt);
    return Number.isNaN(at) ? max : Math.max(max, Math.floor((Date.now() - at) / dayMs));
  }, 0);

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
      <SuperHubTabs hub="sellers" />

      <PageHeader title="New Drafts" description="Half-filled applications, cleared on submit." />

      <KpiStrip
        items={[
          {
            label: "Drafts waiting",
            value: drafts.loading ? "…" : String(rows.length),
            info: "Autosaved Sell with us applications that were never submitted.",
          },
          {
            label: "Stale (14d+)",
            value: drafts.loading ? "…" : String(staleCount),
            info: "Untouched for over 14 days — dismiss them once the phone is cold.",
          },
          {
            label: "Active (24h)",
            value: drafts.loading ? "…" : String(activeCount),
            info: "Drafts someone typed in during the last 24 hours.",
          },
          {
            label: "Oldest wait",
            value: drafts.loading ? "…" : `${oldestDays}d`,
            info: "Days since the oldest draft in view was last typed.",
          },
        ]}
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
                <TableHead className="text-right">Application</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((d) => {
                const expanded = expandedId === d.userId;
                return (
                  <Fragment key={d.userId}>
                    <TableRow className="h-12">
                      <TableCell className="font-medium">{d.ownerName || "—"}</TableCell>
                      <TableCell className="num text-muted-foreground">
                        {maskPhone(d.contactPhone)}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {d.shopName || "—"}
                        {d.details?.categoryLabel ? (
                          <span className="block text-[11px] text-muted-foreground">
                            {d.details.categoryLabel}
                          </span>
                        ) : null}
                      </TableCell>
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
                        <span className="inline-flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-expanded={expanded}
                            aria-label={expanded ? "Hide the form" : "Show the form inline"}
                            onClick={() => setExpandedId(expanded ? null : d.userId)}
                          >
                            <ChevronDown
                              className={`h-4 w-4 transition-transform duration-[var(--motion-fast)] ${
                                expanded ? "rotate-180" : ""
                              }`}
                            />
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setSelected(d)}>
                            View form
                          </Button>
                        </span>
                      </TableCell>
                    </TableRow>
                    {expanded ? (
                      <TableRow className="hover:bg-transparent">
                        <TableCell colSpan={6} className="bg-muted/30 p-4">
                          <DraftFormView draft={d} />
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <Dialog open={!!selected} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent className="max-h-[92dvh] max-w-3xl overflow-y-auto p-0">
          <DialogHeader className="border-b px-5 pb-3 pt-5 sm:text-left">
            <DialogTitle>{selected?.shopName || selected?.ownerName || "Application"}</DialogTitle>
            <DialogDescription>
              The applicant&apos;s own form, section for section, as last typed in the app. Captured
              attachments show a status only — the image itself stays on their phone until they submit.
            </DialogDescription>
          </DialogHeader>

          {selected ? (
            <div className="space-y-3 px-4 pb-3 sm:px-5">
              <DraftFormView draft={selected} />

              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted-foreground">
                <span className="num">Account {selected.userId}</span>
                <span>Last typed {formatDateTime(selected.updatedAt)}</span>
              </div>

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
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default SellWithUsDrafts;
