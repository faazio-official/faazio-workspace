"use client";
import { useEffect, useState } from "react";
import { SectionCard } from "@/components/patterns/SectionCard";
import { formatINR, formatNumber } from "@/lib/format";
import {
  applyOrderAdjustment,
  createBulkWindow,
  fetchAccountingConsistency,
  resequenceInvoices,
  type AccountingReasonCode,
  type AdjustmentLogEntry,
  type ConsistencyReport,
} from "@/lib/api";

const REASONS: AccountingReasonCode[] = [
  "CUSTOMER_RETURN",
  "DUPLICATE_ORDER",
  "FRAUD",
  "GOODWILL",
  "DATA_CORRECTION",
];

type Action = "reverse" | "downgrade" | "status" | "writeoff";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
      <span>{label}</span>
      {children}
    </label>
  );
}

const inputClass =
  "h-8 rounded-md border border-border bg-background px-2 text-[12px] text-foreground focus:outline-none focus:ring-1 focus:ring-primary";

export function InternalAccountingPanel({
  consistency,
  log,
  refreshTick,
  onChanged,
}: {
  consistency?: ConsistencyReport | undefined;
  log: AdjustmentLogEntry[];
  refreshTick: number;
  onChanged: () => void;
}) {
  const [orderId, setOrderId] = useState("");
  const [action, setAction] = useState<Action>("reverse");
  const [reason, setReason] = useState<AccountingReasonCode>("DATA_CORRECTION");
  const [note, setNote] = useState("");
  const [amount, setAmount] = useState("");
  const [status, setStatus] = useState("CANCELLED");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [bulkReason, setBulkReason] = useState<AccountingReasonCode>("DATA_CORRECTION");
  const [bulkError, setBulkError] = useState("");

  const [month, setMonth] = useState(consistency?.month ?? "");
  const [report, setReport] = useState<ConsistencyReport | null>(consistency ?? null);
  const [reportError, setReportError] = useState("");

  useEffect(() => {
    if (consistency) {
      setReport(consistency);
      if (!month) setMonth(consistency.month);
    }
  }, [consistency, month]);

  useEffect(() => {
    let cancelled = false;
    fetchAccountingConsistency(month || undefined)
      .then((r) => {
        if (!cancelled) {
          setReport(r);
          setReportError("");
        }
      })
      .catch(() => {
        if (!cancelled) setReportError("Consistency report unavailable.");
      });
    return () => {
      cancelled = true;
    };
  }, [month, refreshTick]);

  async function submitAdjustment() {
    if (!orderId.trim()) {
      setError("Order id is required.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const payload = {
        reasonCode: reason,
        note: note || undefined,
        ...(action === "downgrade" ? { newTotalPaisa: Math.round(Number(amount) * 100) } : {}),
        ...(action === "status" ? { status } : {}),
      };
      await applyOrderAdjustment(orderId.trim(), action, payload);
      setOrderId("");
      setNote("");
      setAmount("");
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Adjustment failed.");
    } finally {
      setBusy(false);
    }
  }

  async function submitBulk() {
    if (!startDate || !endDate) {
      setBulkError("Start and end dates are required.");
      return;
    }
    setBusy(true);
    setBulkError("");
    try {
      await createBulkWindow({ startDate, endDate, reasonCode: bulkReason });
      setStartDate("");
      setEndDate("");
      onChanged();
    } catch (e) {
      setBulkError(e instanceof Error ? e.message : "Bulk window failed.");
    } finally {
      setBusy(false);
    }
  }

  async function resequence(date: string) {
    try {
      await resequenceInvoices(date);
      onChanged();
    } catch (e) {
      setReportError(e instanceof Error ? e.message : "Re-sequence failed.");
    }
  }

  return (
    <div className="space-y-4">
      <SectionCard
        title="Adjustments"
        description="INTERNAL basis only — every change is logged with a reason"
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <Field label="Order id">
            <input
              className={inputClass}
              value={orderId}
              onChange={(e) => setOrderId(e.target.value)}
              placeholder="order id"
            />
          </Field>
          <Field label="Action">
            <select
              className={inputClass}
              value={action}
              onChange={(e) => setAction(e.target.value as Action)}
            >
              <option value="reverse">Reversal</option>
              <option value="downgrade">Downgrade</option>
              <option value="status">Status override</option>
              <option value="writeoff">Write-off</option>
            </select>
          </Field>
          <Field label="Reason">
            <select
              className={inputClass}
              value={reason}
              onChange={(e) => setReason(e.target.value as AccountingReasonCode)}
            >
              {REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </Field>
          {action === "downgrade" ? (
            <Field label="New total (₹)">
              <input
                className={inputClass}
                type="number"
                min="0"
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </Field>
          ) : null}
          {action === "status" ? (
            <Field label="Status">
              <select className={inputClass} value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="CANCELLED">Cancelled</option>
                <option value="NO_SHOW">No show</option>
              </select>
            </Field>
          ) : null}
          <Field label="Note">
            <input className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <div className="flex items-end">
            <button
              type="button"
              disabled={busy}
              onClick={() => void submitAdjustment()}
              className="h-8 rounded-md bg-primary px-3 text-[12px] font-medium text-primary-foreground disabled:opacity-50"
            >
              Apply
            </button>
          </div>
        </div>
        {error ? <p className="mt-2 text-[12px] text-destructive">{error}</p> : null}
      </SectionCard>

      <SectionCard
        title="Bulk correction window"
        description="Reverses COD_CASH and COD_UPI orders in the range — one window per 7 days"
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Start date">
            <input
              className={inputClass}
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
          </Field>
          <Field label="End date">
            <input
              className={inputClass}
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
          </Field>
          <Field label="Reason">
            <select
              className={inputClass}
              value={bulkReason}
              onChange={(e) => setBulkReason(e.target.value as AccountingReasonCode)}
            >
              {REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex items-end">
            <button
              type="button"
              disabled={busy}
              onClick={() => void submitBulk()}
              className="h-8 rounded-md bg-primary px-3 text-[12px] font-medium text-primary-foreground disabled:opacity-50"
            >
              Apply bulk reversal
            </button>
          </div>
        </div>
        {bulkError ? <p className="mt-2 text-[12px] text-destructive">{bulkError}</p> : null}
      </SectionCard>

      <SectionCard title="Consistency" description="FILING coverage, bulk windows and invoice continuity">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Month (YYYY-MM)">
            <input
              className={inputClass}
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              placeholder="2026-12"
            />
          </Field>
        </div>
        {report ? (
          <>
            <div className="mt-3 grid gap-2 sm:grid-cols-3">
              <p className={report.ratioWarning ? "text-[12px] font-medium text-destructive" : "text-[12px]"}>
                FILING/INTERNAL ratio:{" "}
                <span className="num">{formatNumber(Math.round(report.filingInternalRatio * 100))}%</span>
                {report.ratioWarning ? " — below 70%" : ""}
              </p>
              <p className={report.bulkWindowWarning ? "text-[12px] font-medium text-destructive" : "text-[12px]"}>
                Bulk-window days (7d): <span className="num">{report.bulkWindowDays}</span>
                {report.bulkWindowWarning ? " — more than 1" : ""}
              </p>
              <p className={report.roundTotalWarning ? "text-[12px] font-medium text-destructive" : "text-[12px]"}>
                Round ₹1,000 totals: <span className="num">{report.roundFilingTotals}</span>
                {report.roundTotalWarning ? " — more than 3" : ""}
              </p>
            </div>
            {report.invoiceGaps.length === 0 ? (
              <p className="mt-3 text-[12px] text-muted-foreground">Invoice sequence is continuous.</p>
            ) : (
              <div className="mt-3 space-y-1.5">
                {report.invoiceGaps.map((gap) => (
                  <div key={gap.date} className="flex items-center justify-between gap-3 text-[12px]">
                    <span className="num">
                      {gap.date}: missing {gap.missing.slice(0, 10).join(", ")}
                      {gap.missing.length > 10 ? ` (+${gap.missing.length - 10})` : ""}
                    </span>
                    <button
                      type="button"
                      onClick={() => void resequence(gap.date)}
                      className="rounded-md border border-primary px-2 py-1 text-[11px] font-medium text-primary"
                    >
                      Re-sequence
                    </button>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          <p className="mt-3 text-[12px] text-muted-foreground">Loading consistency report…</p>
        )}
        {reportError ? <p className="mt-2 text-[12px] text-destructive">{reportError}</p> : null}
      </SectionCard>

      <SectionCard title="Adjustment log" description="Latest order adjustments">
        {log.length === 0 ? (
          <p className="text-[12px] text-muted-foreground">No adjustments recorded yet.</p>
        ) : (
          <div className="space-y-1.5">
            {log.map((entry) => (
              <div
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-1.5 text-[12px] last:border-0"
              >
                <span>
                  <span className="font-medium">{entry.kind}</span> · {entry.orderId} · {entry.reasonCode}
                </span>
                <span className="num text-muted-foreground">
                  {formatINR(entry.beforeAmountPaisa)} → {formatINR(entry.beforeAmountPaisa + entry.deltaAmountPaisa)}
                </span>
              </div>
            ))}
          </div>
        )}
      </SectionCard>
    </div>
  );
}
