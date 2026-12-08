"use client";
import { RotateCcw } from "lucide-react";
import { Card, EmptyState } from "@/components/sellers/kit";
import { SellerPageFrame } from "@/components/sellers/frame";
import { formatDateTime } from "@/lib/format";
import { decideSellerReturn, type SellerReturnStatus } from "@/lib/api";
import { useSellerReturns } from "@/lib/api/hooks";
import { useSellerMutation } from "@/lib/api/useSellerMutation";
import { cn } from "@/lib/utils";

const STATUS_LABEL: Record<SellerReturnStatus, string> = {
  REQUESTED: "Awaiting you",
  APPROVED: "Approved",
  REJECTED: "Declined",
  COMPLETED: "Completed",
};

const STATUS_TONE: Record<SellerReturnStatus, string> = {
  REQUESTED: "bg-warning-soft text-warning",
  APPROVED: "bg-success-soft text-success",
  REJECTED: "bg-muted text-muted-foreground",
  COMPLETED: "bg-brand-soft text-brand",
};

function SellerReturns() {
  const { returns, loading, reload } = useSellerReturns();

  const decide = useSellerMutation(
    (returnId: string, status: "APPROVED" | "REJECTED") => decideSellerReturn(returnId, status),
    {
      success: (row) => (row.status === "APPROVED" ? "Return approved" : "Return declined"),
      errorTitle: "Could not update the return",
      onSuccess: reload,
    },
  );

  return (
    <SellerPageFrame title="Returns" sub="Operations" back>
      {loading && returns.length === 0 ? (
        <div className="space-y-3">
          {[0, 1].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-2xl bg-muted" />
          ))}
        </div>
      ) : returns.length === 0 ? (
        <EmptyState
          icon={<RotateCcw className="h-12 w-12" strokeWidth={1.2} />}
          text="No open returns — return requests from shoppers land in this queue"
        />
      ) : (
        returns.map((ret) => {
          const open = ret.status === "REQUESTED";
          return (
            <Card key={ret.returnId} className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-bold">#{ret.orderId}</p>
                  <p className="text-[10px] text-muted-foreground">
                    Raised {formatDateTime(ret.createdAt)}
                  </p>
                </div>
                <span
                  className={cn(
                    "shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase",
                    STATUS_TONE[ret.status],
                  )}
                >
                  {STATUS_LABEL[ret.status]}
                </span>
              </div>
              <p className="rounded-xl bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                {ret.reason || "No reason given"}
              </p>
              {open ? (
                <div className="flex gap-2 border-t border-border pt-3">
                  <button
                    disabled={decide.pending}
                    onClick={() => void decide.run(ret.returnId, "REJECTED")}
                    className="flex-1 rounded-xl border border-border bg-card px-4 py-2.5 text-xs font-semibold text-brand disabled:opacity-40"
                  >
                    Decline
                  </button>
                  <button
                    disabled={decide.pending}
                    onClick={() => void decide.run(ret.returnId, "APPROVED")}
                    className="flex-1 rounded-xl bg-foreground px-4 py-2.5 text-xs font-semibold text-background disabled:opacity-40"
                  >
                    Approve
                  </button>
                </div>
              ) : (
                <p className="text-[10px] text-muted-foreground">
                  {ret.status === "APPROVED"
                    ? "Approved — the shopper now sees this order as returned."
                    : "Declined — the order stays delivered and the shopper is told."}
                </p>
              )}
            </Card>
          );
        })
      )}
    </SellerPageFrame>
  );
}

export default SellerReturns;
