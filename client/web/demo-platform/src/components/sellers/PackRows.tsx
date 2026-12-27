"use client";
import {
  formatNetUnitLabel,
  formatPackSize,
  packTypeForNetUnit,
  parsePackSpec,
} from "@/lib/productOptions";
import { cn } from "@/lib/utils";
import type { NetUnit } from "@/data/types";

/** One pack card: selling price (+ optional MRP) | pack size, with stock and remove in the header. */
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
  "h-9 w-full min-w-0 rounded-lg border border-border bg-card px-2.5 py-1.5 text-sm tabular-nums outline-none focus:border-foreground";

function CellLabel({ children }: { children: React.ReactNode }) {
  return <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{children}</p>;
}

/**
 * Pack cards for Section 3 (Pack & price). Each pack is a vertical card with a
 * header bar (`Pack 1 · 1 L`, In stock, ×) and stacked full-width rows on mobile
 * (price + MRP, then pack size) that widen into three columns at `md:`.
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
  requireMrp = false,
  mrpFirst = false,
}: {
  rows: PackRowValue[];
  onChange: (rows: PackRowValue[]) => void;
  unitOptions: NetUnit[];
  sizeChips?: string[];
  removable?: boolean;
  showStock?: boolean;
  showErrors?: boolean;
  addLabel?: string;
  /** Always render the MRP input and require it (no "+ Add MRP" / clear buttons). */
  requireMrp?: boolean;
  /** Render the MRP cell before the selling price cell. */
  mrpFirst?: boolean;
}) {
  const update = (i: number, patch: Partial<PackRowValue>) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  // The gateway keeps one pack label per listing (products_variant_group_label_uidx), so two rows
  // with the same quantity + unit are flagged here instead of failing on submit.
  const labelCounts = new Map<string, number>();
  for (const row of rows) {
    if (!row.unit || !(Number(row.qty) > 0)) continue;
    const key = formatPackSize(Number(row.qty), row.unit).trim().toLowerCase();
    labelCounts.set(key, (labelCounts.get(key) ?? 0) + 1);
  }

  return (
    <div className="space-y-2">
      {rows.map((row, i) => {
        const pricePaisa = Math.round(Number(row.price) * 100);
        const showMrpInput = requireMrp || !row.sameAsPrice;
        const mrpPaisa = showMrpInput ? Math.round(Number(row.mrp) * 100) : pricePaisa;
        const shopperLabel = formatPackSize(Number(row.qty) || undefined, row.unit);
        const priceBad = showErrors && !(pricePaisa > 0);
        const mrpBad = showErrors && showMrpInput && (mrpPaisa < pricePaisa || (requireMrp && !(mrpPaisa > 0)));
        const sizeBad = showErrors && !(row.unit && Number(row.qty) > 0);
        const duplicateSize =
          Boolean(shopperLabel) && (labelCounts.get(shopperLabel.trim().toLowerCase()) ?? 0) > 1;
        const priceCell = (
          <div className="min-w-0">
            <CellLabel>Selling price ₹</CellLabel>
            <input
              type="number"
              inputMode="decimal"
              value={row.price}
              onChange={(e) => update(i, { price: e.target.value })}
              placeholder="70"
              aria-label={`Selling price ₹${rows.length > 1 ? ` (pack ${i + 1})` : ""}`}
              className={cn(inputCls, priceBad && "border-destructive")}
            />
            {priceBad ? <p className="mt-1 text-[10px] text-destructive">Enter a price above ₹0</p> : null}
          </div>
        );
        const mrpCell = (
          <div className="min-w-0">
            <CellLabel>MRP ₹</CellLabel>
            {!showMrpInput ? (
              <button
                type="button"
                onClick={() => update(i, { sameAsPrice: false })}
                className="flex h-9 w-full items-center justify-center rounded-lg border border-dashed border-border text-xs font-semibold text-muted-foreground hover:border-foreground hover:text-foreground"
              >
                + Add MRP
              </button>
            ) : (
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  inputMode="decimal"
                  value={row.mrp}
                  onChange={(e) => update(i, { mrp: e.target.value })}
                  placeholder="MRP ₹"
                  aria-label={`MRP ₹${rows.length > 1 ? ` (pack ${i + 1})` : ""}`}
                  className={cn(inputCls, "flex-1", mrpBad && "border-destructive")}
                />
                {requireMrp ? null : (
                  <button
                    type="button"
                    onClick={() => update(i, { sameAsPrice: true, mrp: "" })}
                    aria-label="MRP same as selling price"
                    className="flex h-9 w-8 shrink-0 items-center justify-center rounded-lg border border-border text-xs font-semibold text-muted-foreground hover:border-destructive hover:text-destructive"
                  >
                    ✕
                  </button>
                )}
              </div>
            )}
            {mrpBad ? (
              <p className="mt-1 text-[10px] text-destructive">
                {requireMrp && !(mrpPaisa > 0) ? "Enter an MRP" : "MRP ≥ selling price"}
              </p>
            ) : null}
          </div>
        );
        return (
          <div
            key={i}
            className={cn(
              "overflow-hidden rounded-xl border bg-card",
              duplicateSize ? "border-destructive" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2">
              <p className="min-w-0 truncate text-xs font-semibold">
                Pack {i + 1}
                {shopperLabel ? ` · ${shopperLabel}` : ""}
              </p>
              <div className="flex shrink-0 items-center gap-1.5">
                {showStock ? (
                  <label
                    className={cn(
                      "flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold sm:min-h-0",
                      row.inStock
                        ? "border-border bg-card text-foreground"
                        : "border-border bg-muted text-muted-foreground",
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={row.inStock}
                      onChange={(e) => update(i, { inStock: e.target.checked })}
                      aria-label={`In stock${rows.length > 1 ? ` (pack ${i + 1})` : ""}`}
                      className="h-3.5 w-3.5 accent-foreground"
                    />
                    In stock
                  </label>
                ) : null}
                {removable && i > 0 ? (
                  <button
                    type="button"
                    onClick={() => onChange(rows.filter((_, j) => j !== i))}
                    aria-label={`Remove pack ${i + 1}`}
                    className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border text-sm font-semibold text-muted-foreground hover:border-destructive hover:text-destructive sm:h-8 sm:w-8"
                  >
                    ×
                  </button>
                ) : null}
              </div>
            </div>

            {duplicateSize ? (
              <p className="border-b border-destructive/30 bg-destructive/5 px-3 py-1.5 text-[10px] font-semibold text-destructive">
                Same size as another pack — each option needs a different size
              </p>
            ) : null}

            <div className="space-y-3 p-3 md:grid md:grid-cols-[1fr_1fr_1.4fr] md:items-end md:gap-3 md:space-y-0">
              {/* Row 1 on mobile — price and MRP, side by side; own grid cells from md */}
              <div className="grid min-w-0 grid-cols-2 gap-2 md:contents">
                {mrpFirst ? (
                  <>
                    {mrpCell}
                    {priceCell}
                  </>
                ) : (
                  <>
                    {priceCell}
                    {mrpCell}
                  </>
                )}
              </div>

              {/* Row 2 on mobile — full-width pack size; third column from md */}
              <div className="min-w-0">
                <CellLabel>Pack size</CellLabel>
                {sizeChips.length > 0 ? (
                  <div className="mb-2 flex flex-wrap gap-1.5">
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
                            "rounded-full border px-2.5 py-1 text-[11px] font-semibold",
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
                <div className="flex gap-2">
                  <input
                    type="number"
                    inputMode="decimal"
                    value={row.qty}
                    onChange={(e) => update(i, { qty: e.target.value })}
                    placeholder="Qty"
                    aria-label={`Pack quantity${rows.length > 1 ? ` (pack ${i + 1})` : ""}`}
                    className={cn(inputCls, "w-24 shrink-0", sizeBad && "border-destructive")}
                  />
                  <select
                    value={row.unit}
                    onChange={(e) => update(i, { unit: e.target.value as NetUnit | "" })}
                    aria-label={`Pack unit${rows.length > 1 ? ` (pack ${i + 1})` : ""}`}
                    className={cn(inputCls, "min-w-0 flex-1", sizeBad && "border-destructive")}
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
                {sizeBad ? <p className="mt-1 text-[10px] text-destructive">Pick a quantity and unit</p> : null}
              </div>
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
