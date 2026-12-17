"use client";
// Super Admin Food dish queue (0240, `GET /admin/menus/queue`). A Food dish is a `directory.menus`
// row, so it never appears in the products queue; this is the one place a submitted dish is
// moderated. The scope is server-side: a super admin sees every store, a district admin only their
// own sellers. A dish is read newest submission first, and the row keeps the admin's note so a
// decision is never a bare status flip.
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import { StatusPill } from "@/components/patterns/Pills";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDate, formatINR } from "@/lib/format";
import { setMenuStatus } from "@/lib/api";
import { useAdminMenuQueue } from "@/lib/api/hooks";
import { resolveImage } from "@/lib/media/productImages";
import { VegMark } from "@/components/sellers/kit";
import type { MenuItemRecord } from "@/data/types";

type Tab = "PENDING_REVIEW" | "CHANGES_REQUESTED" | "ACTIVE" | "REJECTED" | "DELISTED" | "ALL";

const TABS: { id: Tab; label: string }[] = [
  { id: "PENDING_REVIEW", label: "Pending review" },
  { id: "CHANGES_REQUESTED", label: "Changes requested" },
  { id: "ACTIVE", label: "Live" },
  { id: "REJECTED", label: "Rejected" },
  { id: "DELISTED", label: "Delisted" },
  { id: "ALL", label: "All" },
];

type NoteStatus = "CHANGES_REQUESTED" | "REJECTED" | "DELISTED";

const NOTE_COPY: Record<NoteStatus, { title: string; cta: string; verb: string; hint: string }> = {
  CHANGES_REQUESTED: {
    title: "Request changes",
    cta: "Send request",
    verb: "Changes requested",
    hint: "e.g. The photo does not show the dish — add a clear one.",
  },
  REJECTED: {
    title: "Reject dish",
    cta: "Reject",
    verb: "Rejected",
    hint: "e.g. This dish belongs to another menu section.",
  },
  DELISTED: {
    title: "Delist dish",
    cta: "Delist",
    verb: "Delisted",
    hint: "e.g. Pulled while the shop is suspended.",
  },
};

/** The three diets a dish can carry, matching the seller editor's picker. */
function dietLabel(m: MenuItemRecord): "Veg" | "Non-Veg" | "Egg" {
  if (m.dietaryType === "EGG") return "Egg";
  if (m.dietaryType === "VEG" || (m.dietaryType == null && m.isVeg !== false)) return "Veg";
  return "Non-Veg";
}

function errorText(reason: unknown): string {
  return reason instanceof Error && reason.message
    ? reason.message
    : "The server rejected the change.";
}

function SuperFoodDishQueue() {
  const [tab, setTab] = useState<Tab>("PENDING_REVIEW");
  const [query, setQuery] = useState("");
  const [storeId, setStoreId] = useState("ALL");
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [noteTarget, setNoteTarget] = useState<{ status: NoteStatus; rows: MenuItemRecord[] } | null>(
    null,
  );
  const [note, setNote] = useState("");

  const searchParams = useSearchParams();
  const router = useRouter();
  const linkedDishId = searchParams.get("dishId");

  // The queue is read per status: `ALL` asks for every status, the rest ask the gateway for the
  // tab itself, so a moderator never downloads five tabs of dishes to show one.
  const queue = useAdminMenuQueue({
    status: tab === "ALL" ? null : tab,
    storeId: storeId === "ALL" ? undefined : storeId,
    q: query.trim() || undefined,
  });

  useEffect(() => {
    if (!linkedDishId) return;
    // A deep link (the DISH_SUBMITTED inbox row) lands on the dish, not on a bare queue.
    setQuery(linkedDishId);
    router.replace("/admin/super/menus");
  }, [linkedDishId, router]);

  const rows = useMemo(() => queue.data ?? [], [queue.data]);

  const counts = useMemo(() => {
    const next: Record<Tab, number> = {
      PENDING_REVIEW: 0,
      CHANGES_REQUESTED: 0,
      ACTIVE: 0,
      REJECTED: 0,
      DELISTED: 0,
      ALL: rows.length,
    };
    for (const row of rows) {
      if (row.status === "PENDING_REVIEW") next.PENDING_REVIEW += 1;
      else if (row.status === "CHANGES_REQUESTED") next.CHANGES_REQUESTED += 1;
      else if (row.status === "ACTIVE") next.ACTIVE += 1;
      else if (row.status === "REJECTED") next.REJECTED += 1;
      else if (row.status === "DELISTED") next.DELISTED += 1;
    }
    return next;
  }, [rows]);

  const storeOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const row of rows) {
      byId.set(row.venueId, row.storeName || row.venueId);
    }
    return Array.from(byId.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);

  // Newest submission first while the queue is the working tab: submitted_at is stamped on every
  // transition into PENDING_REVIEW (0240), so a resubmission re-enters at the top.
  const sorted = useMemo(() => {
    const stamp = (row: MenuItemRecord) =>
      Date.parse(row.submittedAt ?? row.approvedAt ?? "") || 0;
    return rows.slice().sort((a, b) => stamp(b) - stamp(a));
  }, [rows]);

  const pageSize = 25;
  const visible = sorted.slice(0, pageSize);

  function toggleExpanded(key: string) {
    setExpanded((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    );
  }

  async function approve(rows: MenuItemRecord[]) {
    if (rows.length === 0 || busy) return;
    setBusy(true);
    const results = await Promise.allSettled(
      rows.map((row) => setMenuStatus(row.venueId, row.dishId, "ACTIVE")),
    );
    const ok = results.filter((result) => result.status === "fulfilled").length;
    const failed = results.length - ok;
    if (failed > 0) {
      toast.error(`Approved ${ok} of ${results.length}`, {
        description: `${failed} dish${failed === 1 ? "" : "es"} could not be approved.`,
      });
    } else {
      toast.success(`Approved ${ok} dish${ok === 1 ? "" : "es"}`);
    }
    setBusy(false);
    void queue.refresh();
  }

  async function applyNote() {
    if (!noteTarget || busy) return;
    const text = note.trim();
    if (!text) {
      toast.error("Add a note so the seller knows what to fix");
      return;
    }
    setBusy(true);
    const results = await Promise.allSettled(
      noteTarget.rows.map((row) => setMenuStatus(row.venueId, row.dishId, noteTarget.status, text)),
    );
    const ok = results.filter((result) => result.status === "fulfilled").length;
    const failed = results.length - ok;
    const failedReason = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    )?.reason;
    if (failed > 0) {
      toast.error(`${NOTE_COPY[noteTarget.status].verb} ${ok} of ${results.length}`, {
        description: errorText(failedReason),
      });
    } else {
      toast.success(`${NOTE_COPY[noteTarget.status].verb} ${ok} dish${ok === 1 ? "" : "es"}`, {
        description: "The seller will see your note on their menu board.",
      });
    }
    setNoteTarget(null);
    setNote("");
    setBusy(false);
    void queue.refresh();
  }

  function quickActions(row: MenuItemRecord) {
    const pending = row.status === "PENDING_REVIEW" || row.status === "CHANGES_REQUESTED";
    return (
      <div className="flex items-center justify-end gap-1">
        {pending ? (
          <>
            <Button size="sm" disabled={busy} onClick={() => void approve([row])}>
              Approve
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setNote("");
                setNoteTarget({ status: "CHANGES_REQUESTED", rows: [row] });
              }}
            >
              Request changes
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive"
              disabled={busy}
              onClick={() => {
                setNote("");
                setNoteTarget({ status: "REJECTED", rows: [row] });
              }}
            >
              Reject
            </Button>
          </>
        ) : null}
        {row.status === "ACTIVE" ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setNote("");
              setNoteTarget({ status: "DELISTED", rows: [row] });
            }}
          >
            Delist
          </Button>
        ) : null}
        {!pending && row.status !== "ACTIVE" ? (
          <Button size="sm" disabled={busy} onClick={() => void approve([row])}>
            Re-Approve
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Food dish queue"
        description="Every submitted dish waits here: a Food dish cannot go live on the customer app until you approve it."
      />

      <SectionCard bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border p-3">
          {TABS.map((item) => (
            <FilterChip
              key={item.id}
              label={`${item.label} · ${counts[item.id]}`}
              active={tab === item.id}
              onClick={() => setTab(item.id)}
            />
          ))}
          {/* Item approval pipeline audit (read-only reference: schema, seller writes, reads, queues) */}
          <a
            href="/docs/item-approval-pipeline-forensics.md"
            target="_blank"
            rel="noreferrer"
            className="ml-auto rounded-full border border-border bg-card px-3 py-1.5 text-[11px] font-semibold text-info hover:bg-muted"
          >
            Architecture report
          </a>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search dish, store or dish id"
            className="h-8 w-64"
          />
          <select
            value={storeId}
            onChange={(e) => setStoreId(e.target.value)}
            aria-label="Filter by store"
            className="h-8 max-w-56 rounded-md border border-border bg-card px-2 text-[12px] text-foreground focus-ringed"
          >
            <option value="ALL">All stores</option>
            {storeOptions.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </div>

        <DataShell
          loading={queue.loading}
          error={queue.error}
          isEmpty={visible.length === 0}
          skeletonRows={8}
          empty={
            <EmptyState
              title="Nothing in this tab"
              description="No dish matches the current tab, search and store filter."
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Dish</TableHead>
                <TableHead>Store</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Diet</TableHead>
                <TableHead>Price</TableHead>
                <TableHead>Submitted</TableHead>
                <TableHead>Status &amp; note</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((row) => {
                const key = `${row.venueId}:${row.dishId}`;
                const src = resolveImage(row.imageUrl);
                const open = expanded.includes(key);
                return (
                  <TableRow key={key}>
                    <TableCell>
                      <div className="flex min-w-0 items-center gap-2">
                        {src ? (
                          <img
                            src={src}
                            alt=""
                            loading="lazy"
                            className="size-9 shrink-0 rounded-md border border-border object-cover"
                          />
                        ) : (
                          <div className="size-9 shrink-0 rounded-md border border-dashed border-border bg-muted" />
                        )}
                        <div className="min-w-0">
                          <p className="max-w-56 truncate text-[13px] font-medium">{row.name}</p>
                          <button
                            type="button"
                            onClick={() => toggleExpanded(key)}
                            className="focus-ringed truncate text-[11px] text-muted-foreground hover:text-foreground"
                          >
                            {row.dishId}
                          </button>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <p className="max-w-48 truncate text-[12px]">
                        {row.storeName || row.venueId}
                      </p>
                      <p className="max-w-48 truncate text-[11px] text-muted-foreground">
                        {row.sellerId || "—"}
                      </p>
                    </TableCell>
                    <TableCell className="text-[12px]">
                      {row.subCategoryName || row.sectionName || "—"}
                    </TableCell>
                    <TableCell>
                      <span className="inline-flex items-center gap-1.5 text-[12px]">
                        <VegMark veg={dietLabel(row) === "Veg"} />
                        {dietLabel(row)}
                      </span>
                    </TableCell>
                    <TableCell>
                      <span className="num text-[12px] font-medium">
                        {formatINR(row.pricePaisa)}
                      </span>
                      {row.mrpPaisa && row.mrpPaisa > row.pricePaisa ? (
                        <s className="num ml-1.5 text-[11px] text-muted-foreground">
                          {formatINR(row.mrpPaisa)}
                        </s>
                      ) : null}
                    </TableCell>
                    <TableCell className="num whitespace-nowrap text-[12px] text-muted-foreground">
                      {row.submittedAt || row.approvedAt
                        ? formatDate((row.submittedAt ?? row.approvedAt) as string)
                        : "—"}
                    </TableCell>
                    <TableCell>
                      <StatusPill status={row.status} />
                      {row.reviewReason ? (
                        <p
                          title={row.reviewReason}
                          className="mt-0.5 max-w-56 truncate text-[11px] text-muted-foreground"
                        >
                          {row.reviewReason}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right">{quickActions(row)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </DataShell>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2 text-[12px] text-muted-foreground">
          <span className="num">
            {sorted.length === 0
              ? "0"
              : `${visible.length} of ${sorted.length}`}{" "}
            dish{sorted.length === 1 ? "" : "es"}
          </span>
          {sorted.length > pageSize ? (
            <span className="num">Showing the newest {pageSize} — narrow the tab or search.</span>
          ) : null}
        </div>
      </SectionCard>

      <Dialog
        open={noteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setNoteTarget(null);
            setNote("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{noteTarget ? NOTE_COPY[noteTarget.status].title : ""}</DialogTitle>
            <DialogDescription>
              {noteTarget
                ? `Applies to ${noteTarget.rows.length} dish${noteTarget.rows.length === 1 ? "" : "es"}. The seller sees this note on their menu board and can fix and resubmit.`
                : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="dish-review-note">Note to the seller</Label>
            <Textarea
              id="dish-review-note"
              value={note}
              onChange={(e) => setNote(e.target.value.slice(0, 500))}
              rows={4}
              placeholder={noteTarget ? NOTE_COPY[noteTarget.status].hint : ""}
            />
            <p className="text-right text-[11px] text-muted-foreground">{note.length}/500</p>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setNoteTarget(null);
                setNote("");
              }}
            >
              Cancel
            </Button>
            <Button
              variant={noteTarget?.status === "REJECTED" ? "destructive" : "default"}
              disabled={busy || note.trim().length === 0}
              onClick={() => void applyNote()}
            >
              {busy ? "Saving…" : noteTarget ? NOTE_COPY[noteTarget.status].cta : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function PageClient() {
  return <SuperFoodDishQueue />;
}
