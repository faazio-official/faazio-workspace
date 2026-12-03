"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Check, Loader2, RefreshCw, ShieldQuestion, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ApiError } from "@/lib/api/http";
import {
  decideApproval,
  listApprovals,
  type ApprovalRequest,
} from "@/lib/api/hierarchy";

const STATUS_TONE: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  pending: "default",
  approved: "secondary",
  rejected: "destructive",
};

function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.message || err.code;
  return err instanceof Error ? err.message : "Something went wrong";
}

function compact(payload: unknown): string {
  if (payload === null || payload === undefined) return "—";
  try {
    return JSON.stringify(payload);
  } catch {
    return String(payload);
  }
}

/**
 * Maker–checker queue: vouchers a delegated admin cannot settle alone land here and are decided by
 * a second person. The approval executes on the gateway when it is approved, so this screen never
 * performs the underlying write itself.
 */
export function ApprovalsConsole() {
  const [status, setStatus] = useState("pending");
  const [rows, setRows] = useState<ApprovalRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await listApprovals(status === "all" ? undefined : status));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (row: ApprovalRequest, decision: "approve" | "reject") => {
    setBusy(row.approvalId);
    try {
      const updated = await decideApproval(row.approvalId, decision, notes[row.approvalId]?.trim() ?? "");
      setRows((prev) =>
        status === "pending"
          ? prev.filter((r) => r.approvalId !== row.approvalId)
          : prev.map((r) => (r.approvalId === row.approvalId ? updated : r)),
      );
      toast.success(decision === "approve" ? "Approved and applied" : "Rejected");
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const summary = useMemo(() => {
    if (loading) return "Loading approvals…";
    if (rows.length === 0) return status === "pending" ? "Nothing waiting on you." : "No approvals here.";
    return `${rows.length} approval${rows.length === 1 ? "" : "s"}`;
  }, [loading, rows.length, status]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-muted-foreground">{summary}</p>
        <div className="flex items-center gap-2">
          <Tabs value={status} onValueChange={setStatus}>
            <TabsList>
              <TabsTrigger value="pending">Waiting</TabsTrigger>
              <TabsTrigger value="approved">Approved</TabsTrigger>
              <TabsTrigger value="rejected">Rejected</TabsTrigger>
              <TabsTrigger value="all">All</TabsTrigger>
            </TabsList>
          </Tabs>
          <Button size="icon" variant="ghost" className="size-8" aria-label="Refresh" onClick={() => void load()}>
            <RefreshCw className={loading ? "size-3.5 animate-spin" : "size-3.5"} />
          </Button>
        </div>
      </div>

      {error && !loading && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-[13px]">
          <p className="font-medium text-destructive">Could not load approvals</p>
          <p className="mt-0.5 text-muted-foreground">{error}</p>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      )}

      {loading && (
        <div className="flex items-center gap-2 py-10 text-[13px] text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Loading…
        </div>
      )}

      {!loading && !error && rows.length === 0 && (
        <div className="rounded-lg border border-dashed border-border px-4 py-10 text-center">
          <ShieldQuestion className="mx-auto size-6 text-muted-foreground" />
          <p className="mt-2 text-[13.5px] font-medium">
            {status === "pending" ? "Nothing needs a second pair of eyes" : "No approvals in this view"}
          </p>
          <p className="mt-1 text-[12.5px] text-muted-foreground">
            Requests above a delegated admin's own limit show up here for approval.
          </p>
        </div>
      )}

      <ul className="space-y-2">
        {rows.map((row) => (
          <li key={row.approvalId} className="rounded-lg border border-border bg-card px-3.5 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={STATUS_TONE[row.status] ?? "outline"} className="font-normal capitalize">
                {row.status}
              </Badge>
              <span className="text-[12px] text-muted-foreground">{row.capability}</span>
              <time className="ml-auto text-[11px] text-muted-foreground">
                {new Date(row.createdAt).toLocaleString()}
              </time>
            </div>
            <p className="mt-1.5 text-[13px] font-medium">{row.action}</p>
            <p className="mt-0.5 text-[12px] text-muted-foreground">
              Requested by {row.requesterRole}
              {row.districtCode ? ` · ${row.districtCode}` : ""}
            </p>
            <pre className="mt-1.5 max-h-24 overflow-auto rounded bg-muted/50 px-2 py-1.5 text-[11px] leading-snug text-muted-foreground">
              {compact(row.payload)}
            </pre>

            {row.status === "pending" ? (
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <Input
                  value={notes[row.approvalId] ?? ""}
                  onChange={(e) => setNotes({ ...notes, [row.approvalId]: e.target.value })}
                  placeholder="Note (optional)"
                  className="h-8 max-w-xs text-[12.5px]"
                  aria-label="Decision note"
                />
                <Button
                  size="sm"
                  className="h-8"
                  disabled={busy === row.approvalId}
                  onClick={() => void decide(row, "approve")}
                >
                  {busy === row.approvalId ? (
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  ) : (
                    <Check className="mr-1.5 size-3.5" />
                  )}
                  Approve
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8"
                  disabled={busy === row.approvalId}
                  onClick={() => void decide(row, "reject")}
                >
                  <X className="mr-1.5 size-3.5" />
                  Reject
                </Button>
              </div>
            ) : (
              <p className="mt-2 text-[11.5px] text-muted-foreground">
                {row.decisionNote ? `Note: ${row.decisionNote}` : "No note"}
                {row.errorMessage ? ` · Execution failed: ${row.errorMessage}` : ""}
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
