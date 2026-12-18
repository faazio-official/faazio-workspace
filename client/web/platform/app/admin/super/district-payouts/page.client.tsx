"use client";
import { useCallback, useEffect, useState } from "react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { DataShell } from "@/components/patterns/DataState";
import { StatusPill } from "@/components/patterns/Pills";
import { fetchPayoutAccounts, reviewPayoutAccount, type PayoutAccountRow } from "@/lib/api";
import { usePortalLoading } from "@/lib/api/hooks";

function DistrictPayoutsPage() {
  const loading = usePortalLoading();
  const [rows, setRows] = useState<PayoutAccountRow[]>([]);
  const [status, setStatus] = useState("PENDING");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState("");

  const load = useCallback(() => {
    fetchPayoutAccounts(status)
      .then((r) => {
        setRows(r);
        setError(false);
      })
      .catch(() => setError(true));
  }, [status]);

  useEffect(load, [load]);

  const review = async (id: string, next: "VERIFIED" | "REJECTED") => {
    setBusy(id);
    try {
      await reviewPayoutAccount(id, next);
      load();
    } catch {
      setError(true);
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="payouts" />

      <PageHeader title="District Payouts" description="District settlement accounts." />
      {error ? (
        <p className="rounded-[10px] border border-warning/40 bg-warning/10 px-3 py-2 text-[13px]">
          Payout queue unavailable right now.
        </p>
      ) : null}
      <SectionCard
        title="Review queue"
        actions={
          <select
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="h-[36px] rounded-md border border-border bg-background px-2 text-[13px]"
          >
            <option value="PENDING">Pending</option>
            <option value="VERIFIED">Verified</option>
            <option value="REJECTED">Rejected</option>
            <option value="">All</option>
          </select>
        }
      >
        <DataShell loading={loading}>
          {rows.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">Nothing in this queue.</p>
          ) : (
            <div className="divide-y divide-border">
              {rows.map((a) => (
                <div key={a.accountId} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium">
                      {a.beneficiaryName} <span className="num text-muted-foreground">· {a.districtCode}</span>
                    </p>
                    <p className="num text-[11px] text-muted-foreground">
                      {a.bankName} · {a.accountNumber} · {a.ifscCode}
                      {a.upiId ? ` · ${a.upiId}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusPill status={a.status} />
                    {a.status === "PENDING" ? (
                      <>
                        <button
                          type="button"
                          disabled={busy === a.accountId}
                          onClick={() => review(a.accountId, "VERIFIED")}
                          className="h-[36px] rounded-md bg-primary px-3 text-[12px] font-medium text-primary-foreground disabled:opacity-50"
                        >
                          Verify
                        </button>
                        <button
                          type="button"
                          disabled={busy === a.accountId}
                          onClick={() => review(a.accountId, "REJECTED")}
                          className="h-[36px] rounded-md border border-border px-3 text-[12px] font-medium disabled:opacity-50"
                        >
                          Reject
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </DataShell>
      </SectionCard>
    </div>
  );
}

export default DistrictPayoutsPage;
