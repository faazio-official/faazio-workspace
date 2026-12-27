"use client";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell } from "@/components/patterns/DataState";
import { StatusPill } from "@/components/patterns/Pills";
import { formatNumber } from "@/lib/format";
import { fetchAdminReferrals, type ReferralRow } from "@/lib/api";
import { usePortalLoading } from "@/lib/api/hooks";

function ReferralsPage() {
  const loading = usePortalLoading();
  const [rows, setRows] = useState<ReferralRow[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState("");
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchAdminReferrals(status)
      .then((r) => {
        if (cancelled) return;
        setRows(r.items);
        setTotal(r.total);
        setError(false);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [status]);

  const rewarded = rows.filter((r) => r.status === "REWARDED").length;
  const coinsPaid = rows
    .filter((r) => r.status === "REWARDED")
    .reduce((sum, r) => sum + r.rewardCoins, 0);

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="customers" />

      <PageHeader
        title="Referrals"
        description="Codes shared, and 50 coins per first delivered order."
      />
      <div className="grid gap-2.5 sm:grid-cols-3">
        <div className="rounded-[10px] border border-border bg-card px-3.5 py-3">
          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">Referrals</p>
          <p className="num mt-1.5 text-[22px] font-medium leading-none">{formatNumber(total)}</p>
        </div>
        <div className="rounded-[10px] border border-border bg-card px-3.5 py-3">
          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">Rewarded</p>
          <p className="num mt-1.5 text-[22px] font-medium leading-none">{formatNumber(rewarded)}</p>
        </div>
        <div className="rounded-[10px] border border-border bg-card px-3.5 py-3">
          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">Coins paid</p>
          <p className="num mt-1.5 text-[22px] font-medium leading-none">{formatNumber(coinsPaid)}</p>
        </div>
      </div>

      {error ? (
        <p className="rounded-[10px] border border-warning/40 bg-warning/10 px-3 py-2 text-[13px]">
          Referrals unavailable right now.
        </p>
      ) : null}

      <SectionCard
        title="Conversions"
        actions={
          <select
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="h-[36px] rounded-md border border-border bg-background px-2 text-[13px]"
          >
            <option value="">All</option>
            <option value="PENDING">Pending</option>
            <option value="REWARDED">Rewarded</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        }
      >
        <DataShell loading={loading}>
          {rows.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">No referrals yet in this filter.</p>
          ) : (
            <div className="divide-y divide-border">
              {rows.map((r) => (
                <div key={r.referralId} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="num text-[13px] font-medium">{r.referralCode}</p>
                    <p className="truncate text-[11px] text-muted-foreground">
                      referrer {r.referrerUserId.slice(0, 10)} → friend {r.refereeUserId.slice(0, 10)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="num text-[12px] text-muted-foreground">+{r.rewardCoins}</span>
                    <StatusPill status={r.status} />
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

export default ReferralsPage;
