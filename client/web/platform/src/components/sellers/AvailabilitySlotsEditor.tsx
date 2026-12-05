"use client";
import { Plus, X } from "lucide-react";
import { clockFromParts, formatClock12, minuteOptions, parseClock, type Meridiem } from "@/lib/clock12";
import { cn } from "@/lib/utils";

export type TimeSlot = { start: string; end: string };

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const HOURS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const MERIDIEMS: Meridiem[] = ["AM", "PM"];

/** Returns the first error the gateway would reject, or null when the list is saveable. */
export function slotsError(slots: TimeSlot[]): string | null {
  if (slots.length > 8) return "At most 8 time slots";
  const seen = new Set<string>();
  for (const slot of slots) {
    if (!CLOCK.test(slot.start) || !CLOCK.test(slot.end)) return "Pick a from and a to time";
    if (slot.start === slot.end) return "Start and end must differ";
    const key = `${slot.start}-${slot.end}`;
    if (seen.has(key)) return "Duplicate time slot";
    seen.add(key);
  }
  return null;
}

/**
 * One 12-hour time for a window end: hour + minute + an explicit AM/PM choice, stored back as the
 * 24-hour IST `HH:MM` the gateway validates.
 */
function ClockPicker({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const parts = parseClock(value) ?? { hour12: 7, minute: 0, meridiem: "AM" as Meridiem };
  const set = (patch: Partial<typeof parts>) => onChange(clockFromParts({ ...parts, ...patch }));
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
      <span className="w-9 shrink-0 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      <div className="flex items-center gap-1">
        <select
          aria-label={`${label} hour`}
          value={parts.hour12}
          onChange={(e) => set({ hour12: Number(e.target.value) })}
          className="w-16 rounded-lg border border-border bg-card px-2 py-2 text-[16px] font-semibold tabular-nums outline-none focus:border-info md:text-sm"
        >
          {HOURS.map((hour) => (
            <option key={hour} value={hour}>
              {hour}
            </option>
          ))}
        </select>
        <span aria-hidden className="text-sm font-semibold text-muted-foreground">
          :
        </span>
        <select
          aria-label={`${label} minute`}
          value={parts.minute}
          onChange={(e) => set({ minute: Number(e.target.value) })}
          className="w-[4.5rem] rounded-lg border border-border bg-card px-2 py-2 text-[16px] font-semibold tabular-nums outline-none focus:border-info md:text-sm"
        >
          {minuteOptions(parts.minute).map((minute) => (
            <option key={minute} value={minute}>
              {String(minute).padStart(2, "0")}
            </option>
          ))}
        </select>
      </div>
      <div
        role="group"
        aria-label={`${label} AM or PM`}
        className="inline-flex shrink-0 rounded-lg border border-border bg-muted p-0.5"
      >
        {MERIDIEMS.map((meridiem) => (
          <button
            key={meridiem}
            type="button"
            aria-pressed={parts.meridiem === meridiem}
            onClick={() => set({ meridiem })}
            className={cn(
              "rounded-md px-2.5 py-1.5 text-[11px] font-bold transition-colors",
              parts.meridiem === meridiem
                ? "bg-primary text-primary-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {meridiem}
          </button>
        ))}
      </div>
    </div>
  );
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
          ? `Inherits the shop: ${formatClock12(storeWindow.openTime) || storeWindow.openTime} – ${formatClock12(storeWindow.closeTime) || storeWindow.closeTime} IST. Add a window to override it.`
          : "Shoppers can order this item only inside these windows (IST). Choose the hour, minutes and AM or PM for each From and To."}
      </p>
      {slots.map((slot, i) => (
        <fieldset key={i} className="relative mt-2 rounded-xl border border-border p-2.5 pr-11">
          <legend className="px-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            Window {i + 1}
          </legend>
          <div className="space-y-2">
            <ClockPicker
              label="From"
              value={slot.start}
              onChange={(v) => onChange(slots.map((s, j) => (j === i ? { ...s, start: v } : s)))}
            />
            <ClockPicker
              label="To"
              value={slot.end}
              onChange={(v) => onChange(slots.map((s, j) => (j === i ? { ...s, end: v } : s)))}
            />
          </div>
          <button
            type="button"
            aria-label={`Remove selling window ${i + 1}`}
            className="absolute right-2 top-2 rounded-lg p-1.5 text-muted-foreground hover:text-foreground"
            onClick={() => onChange(slots.filter((_, j) => j !== i))}
          >
            <X className="size-4" />
          </button>
          {CLOCK.test(slot.start) && CLOCK.test(slot.end) ? (
            <p className="mt-2 text-[11px] font-medium text-foreground">
              {formatClock12(slot.start)} – {formatClock12(slot.end)} IST
              {slot.end < slot.start ? (
                <span className="font-normal text-muted-foreground"> (ends the next day)</span>
              ) : null}
            </p>
          ) : null}
        </fieldset>
      ))}
      {slots.length < 8 ? (
        <button
          type="button"
          className="mt-2 inline-flex items-center gap-1 text-[12px] font-semibold text-primary"
          onClick={add}
        >
          <Plus className="size-3.5" /> Add window
        </button>
      ) : null}
      {showErrors && error ? <p className="mt-1 text-[11px] font-semibold text-destructive">{error}</p> : null}
    </div>
  );
}
