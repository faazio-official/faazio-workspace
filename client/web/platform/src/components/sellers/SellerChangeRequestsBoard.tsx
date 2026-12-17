"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import { StatusPill } from "@/components/patterns/Pills";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { humanLabel } from "@/lib/labels";
import {
  approveSellerDetailChangeRequest,
  fetchAdminSellerDetailChangeRequests,
  rejectSellerDetailChangeRequest,
} from "@/lib/api";
import type { SellerDetailChangeRequest } from "@/data/types";

const STATUSES = ["PENDING", "APPROVED", "REJECTED", "ALL"] as const;

const CHANGE_LABEL: Record<string, string> = {
  BANK_ACCOUNT: "Settlement account",
  COD_SETTINGS: "Cash on delivery",
  SHOP_DETAILS: "Shop details",
};

/** Field labels for the before/after pills; `<key>` is what the reviewer reads. */
const FIELD_LABEL: Record<string, string> = {
  bankName: "Bank",
  accountNumberMasked: "Account",
  ifsc: "IFSC",
  beneficiaryName: "Beneficiary",
  upiId: "UPI ID",
  acceptsCod: "Cash on delivery",
  shopName: "Shop name",
  shopAddress: "Address",
  shopPhone: "Shop phone",
  openTime: "Opens",
  closeTime: "Closes",
  ownerName: "Owner",
  contactEmail: "Contact email",
};

/** `storeId` is the request's own scope, not a value the reviewer compares. */
const HIDDEN_FIELDS = new Set(["storeId"]);

function valueText(value: unknown): string {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (value === null || value === undefined || value === "") return "—";
  return String(value);
}

/**
 * The Current vs Requested pills for one request: every field the seller asked to change, with the
 * value in force beside the value they asked for. `currentSnapshot` is captured by the gateway when
 * the request is filed, so the "before" is never the seller's own claim.
 */
function DiffPills({ request }: { request: SellerDetailChangeRequest }) {
  const rows = useMemo(() => {
    const requested = request.requestedPayload ?? {};
    const current = request.currentSnapshot ?? {};
    return Object.entries(requested)
      .filter(([key]) => !HIDDEN_FIELDS.has(key))
      .map(([key, value]) => ({
        key,
        label: humanLabel(FIELD_LABEL, key),
        from: valueText(current[key]),
        to: valueText(value),
      }));
  }, [request.currentSnapshot, request.requestedPayload]);
  if (rows.length === 0) {
    return <span className="text-[11px] text-muted-foreground">No fields</span>;
  }
  return (
    <div className="flex flex-col gap-1 py-1">
      {rows.map((row) => (
        <span key={row.key} className="flex flex-wrap items-center gap-1 text-[11px]">
          <span className="text-muted-foreground">{row.label}</span>
          <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground line-through">
            {row.from}
          </span>
          <span aria-hidden>→</span>
          <span className="rounded bg-brand-soft px-1.5 py-0.5 font-semibold text-brand">{row.to}</span>
        </span>
      ))}
    </div>
  );
}

/**
 * Super Admin review queue for seller-filed bank / COD / shop-detail changes (0212). Approving is
 * the write: the gateway applies the payload and marks the request approved in one transaction, so
 * this screen never performs the change itself.
 */
export function SellerChangeRequestsBoard() {
  const [status, setStatus] = useState<(typeof STATUSES)[number]>("PENDING");
  const [rows, setRows] = useState<SellerDetailChangeRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<SellerDetailChangeRequest | null>(null);
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const next = await fetchAdminSellerDetailChangeRequests(status === "ALL" ? undefined : status);
      setRows(next ?? []);
    } catch (err) {
      setRows([]);
      const message = err instanceof Error && err.message ? err.message : "Could not load seller change requests";
      setLoadError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);

  async function approve(row: SellerDetailChangeRequest) {
    setBusy(row.requestId);
    try {
      await approveSellerDetailChangeRequest(row.requestId);
      toast.success(`${row.shopName || row.sellerId} — change applied`);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not approve the request");
    } finally {
      setBusy(null);
    }
  }

  async function reject() {
    if (!rejecting) return;
    const why = reason.trim();
    if (why.length < 4) return;
    setBusy(rejecting.requestId);
    try {
      await rejectSellerDetailChangeRequest(rejecting.requestId, why);
      toast.success("Request rejected");
      setRejecting(null);
      setReason("");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not reject the request");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Seller change requests"
        description="Bank, cash-on-delivery and shop-detail changes a seller filed. Approving writes the value on the gateway; rejecting leaves the live value untouched."
      />

      <SectionCard bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          {STATUSES.map((option) => (
            <FilterChip
              key={option}
              label={option === "ALL" ? "All" : option[0] + option.slice(1).toLowerCase()}
              active={status === option}
              onClick={() => setStatus(option)}
            />
          ))}
        </div>
        <DataShell
          loading={loading}
          error={loadError}
          isEmpty={rows.length === 0}
          empty={
            <EmptyState
              title="No change requests"
              description="A seller who asks to move their payout account, turn cash on delivery on/off or edit shop details appears here for review."
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Seller</TableHead>
                <TableHead>Change</TableHead>
                <TableHead>Current → requested</TableHead>
                <TableHead>Filed</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(rows ?? []).map((row) => (
                <TableRow key={row.requestId} className="align-top">
                  <TableCell className="text-[13px] font-medium">
                    {row.ownerName || row.sellerId}
                    <p className="mt-0.5 text-[11px] font-normal text-muted-foreground">
                      {row.shopName || row.sellerId}
                      {row.sellerPhone ? ` · ${row.sellerPhone}` : ""}
                    </p>
                    {row.sellerNote ? (
                      <p className="mt-0.5 max-w-[22rem] truncate text-[11px] font-normal text-muted-foreground">
                        “{row.sellerNote}”
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-[12px]">
                    {humanLabel(CHANGE_LABEL, row.requestType)}
                  </TableCell>
                  <TableCell className="max-w-[26rem]">
                    <DiffPills request={row} />
                  </TableCell>
                  <TableCell className="num text-[12px]">{formatDateTime(row.createdAt)}</TableCell>
                  <TableCell>
                    <StatusPill status={row.status} />
                    {row.status === "REJECTED" && row.reviewReason ? (
                      <p className="mt-1 max-w-[12rem] text-[11px] text-muted-foreground">
                        {row.reviewReason}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right">
                    {row.status === "PENDING" ? (
                      <div className="flex justify-end gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy === row.requestId}
                          onClick={() => {
                            setReason("");
                            setRejecting(row);
                          }}
                        >
                          Reject
                        </Button>
                        <Button
                          size="sm"
                          disabled={busy === row.requestId}
                          onClick={() => void approve(row)}
                        >
                          Approve
                        </Button>
                      </div>
                    ) : (
                      <span className="text-[11px] text-muted-foreground">
                        {row.reviewedAt ? formatDateTime(row.reviewedAt) : "—"}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <Dialog
        open={rejecting !== null}
        onOpenChange={(open) => {
          if (!open && busy === null) setRejecting(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject this change request?</DialogTitle>
            <DialogDescription>
              {rejecting
                ? `${humanLabel(CHANGE_LABEL, rejecting.requestType)} for ${rejecting.shopName || rejecting.sellerId}. The live value stays exactly as it is.`
                : ""}
            </DialogDescription>
          </DialogHeader>
          <Input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Why is it rejected? (the seller sees this)"
            aria-label="Rejection reason"
          />
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setRejecting(null)}
              disabled={busy !== null}
            >
              Cancel
            </Button>
            <Button
              onClick={() => void reject()}
              disabled={reason.trim().length < 4 || busy !== null}
            >
              Reject request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
