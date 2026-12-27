"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  formatINR,
  simulatePricing,
  type EvalResult,
  type SimulateDiff,
  type SimulationInput,
} from "@/lib/api/pricingControl";

export interface PricingSimulatorProps {
  /** Example order inputs. `version` bumps to force a refresh after a save or rule change. */
  input: SimulationInput;
  /** Optional draft overrides; when set the endpoint returns baseline vs candidate diff. */
  candidate?: SimulationInput | undefined;
  version?: number | undefined;
  title?: string | undefined;
}

function DiffValue({ before, after }: { before: number; after: number }) {
  const delta = after - before;
  return (
    <span className="tabular-nums">
      {formatINR(before)}
      <span aria-hidden> → </span>
      <span className="sr-only">to</span>
      {formatINR(after)}
      {delta !== 0 && (
        <span
          className={`ml-2 text-xs ${delta > 0 ? "text-destructive" : "text-emerald-600"}`}
        >
          ({delta > 0 ? "+" : ""}
          {formatINR(delta)})
        </span>
      )}
    </span>
  );
}

const BUYER_ROWS: Array<[keyof EvalResult["buyerBill"], string]> = [
  ["itemGrossPaisa", "Item gross"],
  ["discountPaisa", "Offer discount"],
  ["deliveryFeePaisa", "Delivery fee"],
  ["platformFeePaisa", "Platform fee"],
  ["weatherSurgePaisa", "Weather surge"],
  ["festivalSurgePaisa", "Festival surge"],
  ["taxPaisa", "Tax"],
  ["tcsPaisa", "TCS"],
  ["totalPaisa", "Customer total"],
];

const TAX_ROWS: Array<[keyof EvalResult["statutoryTaxes"], string]> = [
  ["gstGoodsPaisa", "GST on goods"],
  ["gstDeliveryPaisa", "GST on delivery"],
  ["gstPlatformFeePaisa", "GST on platform fee"],
  ["tcsPaisa", "TCS"],
  ["tdsPaisa", "TDS"],
  ["totalPaisa", "Total statutory"],
];

const DEDUCTION_ROWS: Array<[keyof EvalResult["commercialDeductions"], string]> = [
  ["commissionPaisa", "Commission"],
  ["closingFeePaisa", "Closing fee"],
  ["pgFeePaisa", "Payment gateway fee"],
  ["sellerDiscountPaisa", "Seller-funded discount"],
  ["platformDiscountPaisa", "Platform-funded discount"],
  ["totalPaisa", "Total deductions"],
];

const SETTLEMENT_ROWS: Array<[keyof EvalResult["netSettlement"], string]> = [
  ["sellerPayoutPaisa", "Seller payout"],
  ["platformNetPaisa", "Platform net"],
  ["riderWeatherBonusPaisa", "Rider weather bonus"],
  ["netPaisa", "Net"],
];

function ChunkCard({
  heading,
  rows,
  result,
  baseline,
}: {
  heading: string;
  rows: Array<[string, string]>;
  result: EvalResult;
  baseline?: EvalResult | undefined;
}) {
  const chunk = heading === "Buyer bill"
    ? result.buyerBill
    : heading === "Statutory taxes"
      ? result.statutoryTaxes
      : heading === "Commercial deductions"
        ? result.commercialDeductions
        : result.netSettlement;
  const baseChunk = baseline
    ? heading === "Buyer bill"
      ? baseline.buyerBill
      : heading === "Statutory taxes"
        ? baseline.statutoryTaxes
        : heading === "Commercial deductions"
          ? baseline.commercialDeductions
          : baseline.netSettlement
    : undefined;
  return (
    <div className="rounded-lg border border-border p-4" data-testid={`sim-chunk-${heading.toLowerCase().replace(/\s+/g, "-")}`}>
      <h4 className="mb-2 text-sm font-semibold text-statement-foreground">{heading}</h4>
      <dl className="space-y-1.5">
        {rows.map(([key, label]) => {
          const value = Number((chunk as unknown as Record<string, unknown>)[key] ?? 0);
          const baseValue = baseChunk
            ? Number((baseChunk as unknown as Record<string, unknown>)[key] ?? 0)
            : undefined;
          return (
            <div key={key} className="flex items-baseline justify-between gap-3 text-sm">
              <dt className="text-statement-muted">{label}</dt>
              <dd className="font-medium text-statement-foreground">
                {baseValue !== undefined && baseValue !== value ? (
                  <DiffValue before={baseValue} after={value} />
                ) : (
                  <span className="tabular-nums">{formatINR(value)}</span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

export function PricingSimulator({ input, candidate, version = 0, title = "Live pricing preview" }: PricingSimulatorProps) {
  const [diff, setDiff] = useState<SimulateDiff | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const requestSeq = useRef(0);

  // Serialize only the inputs so a caller passing fresh object literals does not loop.
  const inputKey = useMemo(() => JSON.stringify(input ?? {}), [input]);
  const candidateKey = useMemo(() => JSON.stringify(candidate ?? null), [candidate]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const seq = ++requestSeq.current;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      setError(null);
      const parsedInput = JSON.parse(inputKey) as SimulationInput;
      const parsedCandidate = candidateKey === "null" ? undefined : (JSON.parse(candidateKey) as SimulationInput);
      void simulatePricing({
        input: parsedInput,
        ...(parsedCandidate ? { candidate: parsedCandidate } : {}),
      })
        .then((next) => {
          if (seq !== requestSeq.current) return;
          setDiff(next);
        })
        .catch((err: unknown) => {
          if (seq !== requestSeq.current) return;
          if (err instanceof DOMException && err.name === "AbortError") return;
          const status = (err as { status?: number }).status;
          if (status === 429) {
            setError("Pricing engine is rate-limited right now. Pause a moment, then refresh.");
          } else {
            setError(err instanceof Error ? err.message : "Could not simulate pricing.");
          }
        })
        .finally(() => {
          if (seq === requestSeq.current) setLoading(false);
        });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [inputKey, candidateKey, version, refreshTick]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const hasDiff = Boolean(candidate);
  const result = diff?.candidate ?? null;
  const baseline = hasDiff ? diff?.baseline : undefined;

  return (
    <section
      className="rounded-xl border border-border bg-card p-4"
      aria-labelledby="pricing-sim-title"
      aria-busy={loading}
    >
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 id="pricing-sim-title" className="flex items-center gap-2 text-base font-semibold">
          {title}
          {loading && <Loader2 className="h-4 w-4 animate-spin text-statement-muted" aria-hidden />}
        </h3>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setRefreshTick((n) => n + 1)}
          disabled={loading}
        >
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden />
          Refresh
        </Button>
      </div>

      {error && (
        <p role="alert" className="mb-3 rounded-md border border-destructive/40 bg-destructive/5 p-2 text-sm text-destructive">
          {error}
        </p>
      )}

      <div aria-live="polite" aria-atomic="false" className="space-y-3">
        {result ? (
          <>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <ChunkCard heading="Buyer bill" rows={BUYER_ROWS as Array<[string, string]>} result={result} baseline={baseline} />
              <ChunkCard heading="Statutory taxes" rows={TAX_ROWS as Array<[string, string]>} result={result} baseline={baseline} />
              <ChunkCard heading="Commercial deductions" rows={DEDUCTION_ROWS as Array<[string, string]>} result={result} baseline={baseline} />
              <ChunkCard heading="Net settlement" rows={SETTLEMENT_ROWS as Array<[string, string]>} result={result} baseline={baseline} />
            </div>
            {result.blocked && (
              <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-sm text-destructive">
                Blocked: {result.blockReason || "This configuration cannot be applied."}
              </p>
            )}
            {result.warnings.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-sm text-amber-700 dark:text-amber-400">
                {result.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
            {result.appliedRuleRefs.length > 0 && (
              <p className="text-xs text-statement-muted">
                Applied rules: <span className="font-mono">{result.appliedRuleRefs.join(", ")}</span>
              </p>
            )}
          </>
        ) : (
          !loading && (
            <p className="text-sm text-statement-muted">Enter an example order to see the four-chunk bill.</p>
          )
        )}
      </div>
    </section>
  );
}

/**
 * Before → After confirmation dialog used before publishing a tax rule or saving a draft that
 * changes money math. The delta itself comes from the Go pricing engine.
 */
export function SimulationDiffDialog({
  open,
  title,
  description,
  diff,
  busy,
  confirmLabel = "Confirm",
  reason,
  onReasonChange,
  reasonPlaceholder = "Reason for this change",
  confirmDisabled,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description?: string | undefined;
  diff: SimulateDiff | null;
  busy?: boolean | undefined;
  confirmLabel?: string | undefined;
  reason?: string | undefined;
  onReasonChange?: ((value: string) => void) | undefined;
  reasonPlaceholder?: string | undefined;
  confirmDisabled?: boolean | undefined;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sim-diff-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div className="max-h-[85vh] w-full max-w-3xl overflow-y-auto rounded-xl bg-card p-5 shadow-xl">
        <h2 id="sim-diff-title" className="text-lg font-semibold">{title}</h2>
        {description && <p className="mt-1 text-sm text-statement-muted">{description}</p>}
        {diff ? (
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
            <ChunkCard heading="Buyer bill" rows={BUYER_ROWS as Array<[string, string]>} result={diff.candidate} baseline={diff.baseline} />
            <ChunkCard heading="Statutory taxes" rows={TAX_ROWS as Array<[string, string]>} result={diff.candidate} baseline={diff.baseline} />
            <ChunkCard heading="Commercial deductions" rows={DEDUCTION_ROWS as Array<[string, string]>} result={diff.candidate} baseline={diff.baseline} />
            <ChunkCard heading="Net settlement" rows={SETTLEMENT_ROWS as Array<[string, string]>} result={diff.candidate} baseline={diff.baseline} />
          </div>
        ) : (
          <p className="mt-4 text-sm text-statement-muted">Computing the before/after preview…</p>
        )}
        {onReasonChange && (
          <div className="mt-4 space-y-1.5">
            <label htmlFor="sim-diff-reason" className="text-sm font-medium">
              Reason (required)
            </label>
            <input
              id="sim-diff-reason"
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              value={reason ?? ""}
              onChange={(e) => onReasonChange(e.target.value)}
              placeholder={reasonPlaceholder}
            />
          </div>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="button"
            onClick={onConfirm}
            disabled={busy || confirmDisabled}
          >
            {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
