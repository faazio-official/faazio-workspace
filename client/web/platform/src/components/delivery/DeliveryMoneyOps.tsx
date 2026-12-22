"use client";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { StatusPill } from "@/components/patterns/Pills";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime, formatINR } from "@/lib/format";
import { remoteConfigured } from "@/lib/config";
import {
  listAdminCodDeposits,
  reviewAdminCodDeposit,
  listAdminPayoutBatches,
  createAdminPayoutBatch,
  markAdminPayoutBatchPaid,
  setAdminPayoutBatchStatus,
  type AdminCodDeposit,
  type AdminPayoutBatch,
} from "@/lib/api/delivery";

type Scope = "SUPER" | "DISTRICT";

export function DeliveryMoneyOps({ scope }: { scope: Scope }) {
  const [deposits, setDeposits] = useState<AdminCodDeposit[]>([]);
  const [batches, setBatches] = useState<AdminPayoutBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [district, setDistrict] = useState("");
  const [note, setNote] = useState<Record<string, string>>({});
  const [utr, setUtr] = useState<Record<string, string>>({});
  const [riderId, setRiderId] = useState("");
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!remoteConfigured()) {
      setError("Connect a gateway to load COD deposits and payout batches.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const districtParam = scope === "SUPER" && district ? district : undefined;
      const [dep, batch] = await Promise.all([
        listAdminCodDeposits({ district: districtParam }),
        listAdminPayoutBatches({ district: districtParam }),
      ]);
      setDeposits(dep.items ?? []);
      setBatches(batch.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load rider money queues.");
    } finally {
      setLoading(false);
    }
  }, [scope, district]);

  useEffect(() => {
    void load();
  }, [load]);

  const review = async (depositId: string, action: "approve" | "reject") => {
    setBusy(depositId);
    try {
      await reviewAdminCodDeposit(depositId, action, note[depositId] ?? "");
      toast.success(action === "approve" ? "COD deposit approved" : "COD deposit rejected");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not review the deposit");
    } finally {
      setBusy(null);
    }
  };

  const createBatch = async () => {
    if (!riderId.trim() || !periodStart || !periodEnd) {
      toast.error("Rider, period start and period end are required");
      return;
    }
    setBusy("create");
    try {
      await createAdminPayoutBatch({
        riderId: riderId.trim(),
        periodStart,
        periodEnd,
      });
      toast.success("Payout batch drafted");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the batch");
    } finally {
      setBusy(null);
    }
  };

  const markPaid = async (batchId: string) => {
    const ref = (utr[batchId] ?? "").trim();
    if (!ref) {
      toast.error("Enter the bank UTR reference before marking paid");
      return;
    }
    setBusy(batchId);
    try {
      await markAdminPayoutBatchPaid(batchId, ref);
      toast.success("Batch marked paid");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not mark the batch paid");
    } finally {
      setBusy(null);
    }
  };

  const holdOrFail = async (batchId: string, status: "ON_HOLD" | "FAILED") => {
    setBusy(batchId);
    try {
      await setAdminPayoutBatchStatus(batchId, { status, note: note[batchId] ?? "" });
      toast.success(status === "ON_HOLD" ? "Batch put on hold" : "Batch marked failed");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update the batch");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      {scope === "SUPER" ? (
        <div className="max-w-xs">
          <Label htmlFor="money-ops-district">District code</Label>
          <Input
            id="money-ops-district"
            value={district}
            onChange={(e) => setDistrict(e.target.value)}
            placeholder="All districts"
          />
        </div>
      ) : null}

      <SectionCard title="COD deposits awaiting review" bodyClassName="p-0">
        <DataShell
          loading={loading}
          error={error}
          isEmpty={deposits.length === 0}
          empty={<EmptyState title="No COD deposits" description="Rider deposit claims appear here." />}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Rider</TableHead>
                <TableHead>District</TableHead>
                <TableHead>Method</TableHead>
                <TableHead>UTR</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Submitted</TableHead>
                <TableHead>Note</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {deposits.map((d) => (
                <TableRow key={d.depositId} className="h-12">
                  <TableCell className="text-[13px]">{d.riderName || d.riderId}</TableCell>
                  <TableCell className="text-[12px]">{d.districtCode || "—"}</TableCell>
                  <TableCell className="text-[12px]">{d.method}</TableCell>
                  <TableCell className="text-[12px]">
                    {d.utrRef || "—"}
                    {d.proofUrl ? (
                      <>
                        {" "}
                        <a className="text-brand underline" href={d.proofUrl} target="_blank" rel="noreferrer">
                          proof
                        </a>
                      </>
                    ) : null}
                  </TableCell>
                  <TableCell className="num text-right text-[12px]">{formatINR(d.amountPaisa)}</TableCell>
                  <TableCell>
                    <StatusPill status={d.status} />
                  </TableCell>
                  <TableCell className="text-[12px]">{formatDateTime(d.submittedAt)}</TableCell>
                  <TableCell className="w-56">
                    {d.status === "PENDING" ? (
                      <Input
                        value={note[d.depositId] ?? ""}
                        onChange={(e) => setNote((n) => ({ ...n, [d.depositId]: e.target.value }))}
                        placeholder="Review note"
                      />
                    ) : (
                      <span className="text-[12px]">{d.reviewNote || "—"}</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {d.status === "PENDING" ? (
                      <div className="flex justify-end gap-2">
                        <Button
                          size="sm"
                          disabled={busy === d.depositId}
                          onClick={() => void review(d.depositId, "approve")}
                        >
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy === d.depositId}
                          onClick={() => void review(d.depositId, "reject")}
                        >
                          Reject
                        </Button>
                      </div>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <SectionCard title="Manual payout batches" bodyClassName="p-0">
        <div className="flex flex-wrap items-end gap-3 border-b border-border p-4">
          <div>
            <Label htmlFor="batch-rider">Rider ID</Label>
            <Input id="batch-rider" value={riderId} onChange={(e) => setRiderId(e.target.value)} placeholder="rider-…" />
          </div>
          <div>
            <Label htmlFor="batch-start">Period start</Label>
            <Input id="batch-start" type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="batch-end">Period end</Label>
            <Input id="batch-end" type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
          </div>
          <Button disabled={busy === "create"} onClick={() => void createBatch()}>
            Draft batch
          </Button>
        </div>
        <DataShell
          loading={loading}
          error={error}
          isEmpty={batches.length === 0}
          empty={<EmptyState title="No payout batches" description="Draft a weekly batch for a rider." />}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Rider</TableHead>
                <TableHead>Period</TableHead>
                <TableHead className="text-right">Delivery</TableHead>
                <TableHead className="text-right">Bonuses</TableHead>
                <TableHead className="text-right">COD held</TableHead>
                <TableHead className="text-right">Net payable</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>UTR / note</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {batches.map((b) => (
                <TableRow key={b.batchId} className="h-12">
                  <TableCell className="text-[13px]">{b.riderName || b.riderId}</TableCell>
                  <TableCell className="text-[12px]">
                    {b.periodStart} – {b.periodEnd}
                  </TableCell>
                  <TableCell className="num text-right text-[12px]">{formatINR(b.grossEarningsPaisa)}</TableCell>
                  <TableCell className="num text-right text-[12px]">{formatINR(b.bonusPaisa)}</TableCell>
                  <TableCell className="num text-right text-[12px]">{formatINR(b.heldCodDeductedPaisa)}</TableCell>
                  <TableCell className="num text-right text-[12px]">
                    {formatINR(b.netPayablePaisa)}
                    {b.carryForwardDebtPaisa > 0 ? (
                      <div className="text-[11px] text-ink-muted">
                        {formatINR(b.carryForwardDebtPaisa)} carries forward
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <StatusPill status={b.status} />
                  </TableCell>
                  <TableCell className="w-56">
                    {b.status === "PAID" ? (
                      <span className="text-[12px]">
                        {b.utrRef} · {b.paidAt ? formatDateTime(b.paidAt) : "—"}
                      </span>
                    ) : (
                      <div className="space-y-1">
                        <Input
                          value={utr[b.batchId] ?? ""}
                          onChange={(e) => setUtr((u) => ({ ...u, [b.batchId]: e.target.value }))}
                          placeholder="UTR reference"
                        />
                        <Input
                          value={note[b.batchId] ?? ""}
                          onChange={(e) => setNote((n) => ({ ...n, [b.batchId]: e.target.value }))}
                          placeholder="Hold/fail note"
                        />
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {b.status !== "PAID" ? (
                      <div className="flex justify-end gap-2">
                        <Button size="sm" disabled={busy === b.batchId} onClick={() => void markPaid(b.batchId)}>
                          Mark paid
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy === b.batchId}
                          onClick={() => void holdOrFail(b.batchId, "ON_HOLD")}
                        >
                          Hold
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy === b.batchId}
                          onClick={() => void holdOrFail(b.batchId, "FAILED")}
                        >
                          Fail
                        </Button>
                      </div>
                    ) : (
                      "—"
                    )}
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
