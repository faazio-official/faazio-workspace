"use client";
// The two stock sheets shared by the Shop screen: the out-of-stock reason + restock ETA picker and
// the batch/expiry editor. Stock itself is a single boolean on the listing (`in_stock`), so there is
// no quantity to decrement — an item is either orderable or it is not, and the ETA tells the shopper
// when it will be back.
import { useState } from "react";
import { RadioRow, Sheet } from "@/components/sellers/kit";
import { cn } from "@/lib/utils";

/** The ETA a SKU gets when it is turned back on without the seller choosing one. */
export const RESTOCK_ETA_MINUTES = 30;

export type OosItem = { productId: string; name: string } | null;
export type LotItem = { productId: string; name: string; batchNo: string; expiryDate: string } | null;

/** True when the lot is past its expiry date (the server also treats it as unavailable). */
export function isExpired(expiryDate?: string): boolean {
  if (!expiryDate) return false;
  return expiryDate < new Date().toISOString().slice(0, 10);
}

export function StockPill({ inStock }: { inStock: boolean }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase",
        inStock ? "bg-success-soft text-success" : "bg-brand-soft text-brand",
      )}
    >
      {inStock ? "In stock" : "Out of stock"}
    </span>
  );
}

/** "Mark it out of stock — when will it be back?" One write: `inStock:false` plus the chosen ETA. */
export function OosSheet({
  item,
  restockEta = RESTOCK_ETA_MINUTES,
  onSave,
  onClose,
}: {
  item: OosItem;
  restockEta?: number;
  onSave: (productId: string, etaMinutes: number) => void;
  onClose: () => void;
}) {
  const [opt, setOpt] = useState("2h");
  const [date, setDate] = useState(new Date(Date.now() + 864e5).toISOString().slice(0, 10));
  const [time, setTime] = useState("10:00");
  const options = [
    { key: "2h", label: "2 hours", sub: "Back in stock in 2 hours" },
    { key: "4h", label: "4 hours", sub: "Back in stock in 4 hours" },
    { key: "next", label: "Next business day", sub: "Back in stock tomorrow" },
    { key: "custom", label: "Custom date & time", sub: "Pick a moment" },
    { key: "manual", label: "I will turn it back in stock myself", sub: "No automatic restore" },
  ];
  const etaFor = (key: string): number => {
    if (key === "2h") return 120;
    if (key === "4h") return 240;
    if (key === "next") return 600;
    if (key === "custom")
      return Math.max(
        0,
        Math.round((new Date(`${date}T${time || "00:00"}`).getTime() - Date.now()) / 60000),
      );
    return restockEta;
  };
  return (
    <Sheet
      open={item !== null}
      onClose={onClose}
      title="Mark item out of stock"
      footer={
        <div className="flex gap-2">
          <button
            onClick={onClose}
            className="flex-1 rounded-xl border border-border bg-card px-4 py-3 text-sm font-semibold"
          >
            Back
          </button>
          <button
            onClick={() => {
              if (!item) return;
              onSave(item.productId, etaFor(opt));
              onClose();
            }}
            className="flex-1 rounded-xl bg-foreground px-4 py-3 text-sm font-semibold text-background"
          >
            Confirm
          </button>
        </div>
      }
    >
      <p className="mb-1 text-xs text-muted-foreground">
        {item?.name} — when should it be back in stock?
      </p>
      {options.map((o) => (
        <div key={o.key}>
          <RadioRow
            label={o.label}
            sub={o.sub}
            checked={opt === o.key}
            onClick={() => setOpt(o.key)}
          />
          {o.key === "custom" && opt === "custom" && (
            <div className="flex gap-2 pb-3">
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="flex-1 rounded-lg border border-border px-2 py-2 text-sm"
              />
              <input
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                className="w-28 rounded-lg border border-border px-2 py-2 text-sm"
              />
            </div>
          )}
        </div>
      ))}
    </Sheet>
  );
}

/**
 * Batch + expiry editor for one SKU (0123). A pharmacy row records the lot it is selling; leaving
 * both blank clears the lot.
 */
export function LotSheet({
  item,
  onSave,
  onClose,
}: {
  item: LotItem;
  onSave: (productId: string, batchNo: string, expiryDate: string) => void;
  onClose: () => void;
}) {
  const [batch, setBatch] = useState(item?.batchNo ?? "");
  const [expiry, setExpiry] = useState(item?.expiryDate ?? "");
  return (
    <Sheet
      open={item !== null}
      onClose={onClose}
      title="Batch & expiry"
      footer={
        <div className="flex gap-2">
          <button
            onClick={onClose}
            className="flex-1 rounded-xl border border-border bg-card px-4 py-3 text-sm font-semibold"
          >
            Back
          </button>
          <button
            onClick={() => {
              if (!item) return;
              onSave(item.productId, batch.trim(), expiry);
              onClose();
            }}
            className="flex-1 rounded-xl bg-foreground px-4 py-3 text-sm font-semibold text-background"
          >
            Save
          </button>
        </div>
      }
    >
      <p className="mb-3 text-xs text-muted-foreground">
        {item?.name} — leave both blank for a SKU that carries no lot or expiry.
      </p>
      <label className="mb-1 block text-[11px] font-semibold" htmlFor="lot-batch">
        Batch / lot number
      </label>
      <input
        id="lot-batch"
        value={batch}
        maxLength={40}
        onChange={(e) => setBatch(e.target.value)}
        placeholder="e.g. B-2291"
        className="mb-3 w-full rounded-lg border border-border px-3 py-2 text-sm"
      />
      <label className="mb-1 block text-[11px] font-semibold" htmlFor="lot-expiry">
        Expiry date
      </label>
      <input
        id="lot-expiry"
        type="date"
        value={expiry}
        onChange={(e) => setExpiry(e.target.value)}
        className="w-full rounded-lg border border-border px-3 py-2 text-sm"
      />
      {expiry && isExpired(expiry) && (
        <p className="mt-2 text-[11px] font-semibold text-brand">
          This date is in the past — the SKU stops being sellable.
        </p>
      )}
    </Sheet>
  );
}
