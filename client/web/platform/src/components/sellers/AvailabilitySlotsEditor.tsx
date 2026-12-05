"use client";
import { Plus, X } from "lucide-react";
import { TextField } from "@/components/sellers/kit";

export type TimeSlot = { start: string; end: string };

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Returns the first error the gateway would reject, or null when the list is saveable. */
export function slotsError(slots: TimeSlot[]): string | null {
  if (slots.length > 8) return "At most 8 time slots";
  const seen = new Set<string>();
  for (const slot of slots) {
    if (!CLOCK.test(slot.start) || !CLOCK.test(slot.end)) return "Use 24-hour HH:MM, e.g. 16:00";
    if (slot.start === slot.end) return "Start and end must differ";
    const key = `${slot.start}-${slot.end}`;
    if (seen.has(key)) return "Duplicate time slot";
    seen.add(key);
  }
  return null;
}

/**
 * Per-item IST selling windows (migration 0195). Empty list = inherit the shop's open/close hours;
 * each row overrides it. Saves instantly — it never resets the listing's review status.
 */
export function AvailabilitySlotsEditor({
  slots,
  onChange,
  storeWindow,
  showErrors,
}: {
  slots: TimeSlot[];
  onChange: (next: TimeSlot[]) => void;
  /** The shop's open/close clocks, shown as the default when no slot is set. */
  storeWindow?: { openTime: string; closeTime: string } | undefined;
  showErrors: boolean;
}) {
  const error = slotsError(slots);
  const add = () => {
    const last = slots[slots.length - 1];
    onChange([...slots, { start: last?.end ?? "07:00", end: "10:30" }]);
  };
  return (
    <div>
      <p className="text-sm font-bold">Selling hours</p>
      <p className="mt-1 text-[11px] text-muted-foreground">
        {slots.length === 0 && storeWindow
          ? `Inherits the shop: ${storeWindow.openTime} – ${storeWindow.closeTime}.`
          : "Shoppers can order this item only inside these windows (IST)."}
      </p>
      {slots.map((slot, i) => (
        <div key={i} className="mt-2 flex items-end gap-2">
          <TextField
            label="From"
            value={slot.start}
            placeholder="07:00"
            onChange={(v) => onChange(slots.map((s, j) => (j === i ? { ...s, start: v } : s)))}
          />
          <TextField
            label="To"
            value={slot.end}
            placeholder="10:30"
            onChange={(v) => onChange(slots.map((s, j) => (j === i ? { ...s, end: v } : s)))}
          />
          <button
            type="button"
            aria-label="Remove selling window"
            className="mb-4 rounded-lg border border-border p-2 text-muted-foreground hover:text-foreground"
            onClick={() => onChange(slots.filter((_, j) => j !== i))}
          >
            <X className="size-4" />
          </button>
        </div>
      ))}
      {slots.length < 8 ? (
        <button
          type="button"
          className="mt-1 inline-flex items-center gap-1 text-[12px] font-semibold text-primary"
          onClick={add}
        >
          <Plus className="size-3.5" /> Add window
        </button>
      ) : null}
      {showErrors && error ? <p className="mt-1 text-[11px] font-semibold text-danger">{error}</p> : null}
    </div>
  );
}
