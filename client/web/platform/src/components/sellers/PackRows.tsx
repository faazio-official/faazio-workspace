"use client";
import {
  formatNetUnitLabel,
  formatPackSize,
  packTypeForNetUnit,
  parsePackSpec,
} from "@/lib/productOptions";
import { cn } from "@/lib/utils";
import type { NetUnit } from "@/data/types";

/** One side-by-side pack row: selling price (+ optional MRP) | pack size | In stock. */
export interface PackRowValue {
  qty: string;
  unit: NetUnit | "";
  price: string;
  mrp: string;
  sameAsPrice: boolean;
  inStock: boolean;
}

export function emptyPackRow(inStock = true): PackRowValue {
  return { qty: "", unit: "", price: "", mrp: "", sameAsPrice: true, inStock };
}

const inputCls =
  "w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-sm tabular-nums outline-none focus:border-foreground";

function CellLabel({ children }: { children: React.ReactNode }) {
  return <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{children}</p>;
}

/**
 * Compact side-by-side pack rows for Section 3 (Pack & price). Each row is
 * `Selling price ₹ | Pack size | In stock | ×` on one line — no tall vertical blocks.
 */
export function PackRows({
  rows,
  onChange,
  unitOptions,
  sizeChips = [],
  removable = false,
  showStock = true,
  showErrors = false,
  addLabel = "+ Add pack",
}: {
  rows: PackRowValue[];
  onChange: (rows: PackRowValue[]) => void;
  unitOptions: NetUnit[];
  sizeChips?: string[];
  removable?: boolean;
  showStock?: boolean;
  showErrors?: boolean;
  addLabel?: string;
}) {
  const update = (i: number, patch: Partial<PackRowValue>) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="space-y-2">
      <div
        className={cn(
          "hidden gap-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground sm:grid",
          showStock ? "sm:grid-cols-[1fr_1.35fr_84px_28px]" : "sm:grid-cols-[1fr_1.35fr_28px]",
        )}
      >
        <span>Selling price ₹</span>
        <span>Pack size</span>
        {showStock ? <span>In stock</span> : null}
        <span />
      </div>

      {rows.map((row, i) => {
        const pricePaisa = Math.round(Number(row.price) * 100);
        const mrpPaisa = row.sameAsPrice ? pricePaisa : Math.round(Number(row.mrp) * 100);
        const shopperLabel = formatPackSize(Number(row.qty) || undefined, row.unit);
        const priceBad = showErrors && !(pricePaisa > 0);
        const mrpBad = showErrors && !row.sameAsPrice && mrpPaisa > 0 && mrpPaisa < pricePaisa;
        const sizeBad = showErrors && !(row.unit && Number(row.qty) > 0);
        return (
          <div
            key={i}
            className={cn(
              "grid grid-cols-2 items-end gap-2 rounded-xl border border-border p-2",
              showStock ? "sm:grid-cols-[1fr_1.35fr_84px_28px]" : "sm:grid-cols-[1fr_1.35fr_28px]",
            )}
          >
            {/* Left column: selling price, optional compact MRP tucked underneath */}
            <div>
              <div className="sm:hidden">
                <CellLabel>Selling price ₹</CellLabel>
              </div>
              <input
                type="number"
                inputMode="decimal"
                value={row.price}
                onChange={(e) => update(i, { price: e.target.value })}
                placeholder="70"
                aria-label={`Selling price ₹${rows.length > 1 ? ` (pack ${i + 1})` : ""}`}
                className={cn(inputCls, priceBad && "border-destructive")}
              />
              {row.sameAsPrice ? (
                <button
                  type="button"
                  onClick={() => update(i, { sameAsPrice: false })}
                  className="mt-0.5 text-[10px] font-semibold text-brand"
                >
                  + MRP
                </button>
              ) : (
                <div className="mt-0.5 flex items-center gap-1">
                  <input
                    type="number"
                    inputMode="decimal"
                    value={row.mrp}
                    onChange={(e) => update(i, { mrp: e.target.value })}
                    placeholder="MRP ₹"
                    aria-label={`MRP ₹${rows.length > 1 ? ` (pack ${i + 1})` : ""}`}
                    className={cn(inputCls, "py-1 text-xs", mrpBad && "border-destructive")}
                  />
                  <button
                    type="button"
                    onClick={() => update(i, { sameAsPrice: true, mrp: "" })}
                    aria-label="MRP same as selling price"
                    className="px-1 text-[10px] font-semibold text-muted-foreground"
                  >
                    ✕
                  </button>
                </div>
              )}
              {priceBad ? <p className="mt-0.5 text-[10px] text-destructive">Enter a price above ₹0</p> : null}
              {mrpBad ? <p className="mt-0.5 text-[10px] text-destructive">MRP ≥ selling price</p> : null}
            </div>

            {/* Right column: quick-pick chips + qty + unit dropdown */}
            <div>
              <div className="sm:hidden">
                <CellLabel>Pack size</CellLabel>
              </div>
              {sizeChips.length > 0 ? (
                <div className="mb-1 flex flex-wrap gap-1">
                  {sizeChips.map((spec) => {
                    const parsed = parsePackSpec(spec);
                    const active = Boolean(
                      parsed && row.unit === parsed.netUnit && Number(row.qty) === parsed.netQty,
                    );
                    return (
                      <button
                        key={spec}
                        type="button"
                        onClick={() =>
                          parsed && update(i, { qty: String(parsed.netQty), unit: parsed.netUnit })
                        }
                        className={cn(
                          "rounded-full border px-2 py-0.5 text-[10px] font-semibold",
                          active
                            ? "border-foreground bg-foreground text-background"
                            : "border-border bg-card text-foreground",
                        )}
                      >
                        {spec}
                      </button>
                    );
                  })}
                </div>
              ) : null}
              <div className="flex gap-1">
                <input
                  type="number"
                  inputMode="decimal"
                  value={row.qty}
                  onChange={(e) => update(i, { qty: e.target.value })}
                  placeholder="Qty"
                  aria-label={`Pack quantity${rows.length > 1 ? ` (pack ${i + 1})` : ""}`}
                  className={cn(inputCls, "w-16", sizeBad && "border-destructive")}
                />
                <select
                  value={row.unit}
                  onChange={(e) => update(i, { unit: e.target.value as NetUnit | "" })}
                  aria-label={`Pack unit${rows.length > 1 ? ` (pack ${i + 1})` : ""}`}
                  className={cn(inputCls, sizeBad && "border-destructive")}
                >
                  <option value="">Unit…</option>
                  {(unitOptions.includes((row.unit || "") as NetUnit) || !row.unit
                    ? unitOptions
                    : [row.unit, ...unitOptions]
                  ).map((u) => (
                    <option key={u} value={u}>
                      {formatNetUnitLabel(u)}
                    </option>
                  ))}
                </select>
              </div>
              {shopperLabel ? (
                <p className="mt-0.5 text-[10px] text-muted-foreground">Shoppers see: {shopperLabel}</p>
              ) : null}
              {sizeBad ? (
                <p className="mt-0.5 text-[10px] text-destructive">Pick a quantity and unit</p>
              ) : null}
            </div>

            {showStock ? (
              <div>
                <div className="sm:hidden">
                  <CellLabel>In stock</CellLabel>
                </div>
                <label className="flex h-9 cursor-pointer items-center justify-center rounded-lg border border-border bg-card">
                  <input
                    type="checkbox"
                    checked={row.inStock}
                    onChange={(e) => update(i, { inStock: e.target.checked })}
                    aria-label={`In stock${rows.length > 1 ? ` (pack ${i + 1})` : ""}`}
                    className="h-4 w-4 accent-foreground"
                  />
                </label>
              </div>
            ) : null}

            <div className="flex justify-end">
              {removable && i > 0 ? (
                <button
                  type="button"
                  onClick={() => onChange(rows.filter((_, j) => j !== i))}
                  aria-label={`Remove pack ${i + 1}`}
                  className="h-7 w-7 rounded-lg border border-border text-sm font-semibold text-muted-foreground hover:border-destructive hover:text-destructive"
                >
                  ×
                </button>
              ) : null}
            </div>
          </div>
        );
      })}

      {removable ? (
        <button
          type="button"
          onClick={() => onChange([...rows, emptyPackRow()])}
          className="rounded-xl border border-dashed border-border px-3 py-2 text-xs font-semibold text-foreground hover:border-foreground"
        >
          {addLabel}
        </button>
      ) : null}
    </div>
  );
}

/** Helper for building one option payload entry from a row. */
export function packRowToShopperLabel(row: PackRowValue): string {
  return formatPackSize(Number(row.qty) || undefined, row.unit);
}

export { packTypeForNetUnit };
