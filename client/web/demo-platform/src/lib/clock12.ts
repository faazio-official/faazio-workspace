/** Seller-facing 12-hour clock helpers for the per-item selling windows (0195).
 *
 * The stored contract stays a 24-hour IST `HH:MM` pair (the gateway's `storehours.NormalizeSlots`
 * and `public.is_item_available_ist` both read that form); the portal only *asks* for the window in
 * 12-hour terms so the seller never has to translate 16:00 back to 4:00 PM in their head.
 */

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

export type Meridiem = "AM" | "PM";

export type ClockParts = { hour12: number; minute: number; meridiem: Meridiem };

/** Splits a stored `HH:MM` clock into the hour/minutes/AM-PM the pickers show. */
export function parseClock(clock: string): ClockParts | null {
  const match = CLOCK.exec(clock.trim());
  if (!match) return null;
  const hour24 = Number(match[1]);
  const minute = Number(match[2]);
  // Standard 24 → 12-hour mapping: 0 wraps to 12, 13 wraps to 1 — no hour needs a branch of its own.
  return {
    hour12: ((hour24 + 11) % 12) + 1,
    minute,
    meridiem: hour24 < 12 ? "AM" : "PM",
  };
}

/** Back to the stored `HH:MM` form: 12 AM is 00:00, 12 PM is 12:00. */
export function clockFromParts({ hour12, minute, meridiem }: ClockParts): string {
  const hour24 = ((Math.min(12, Math.max(1, hour12)) % 12) + (meridiem === "PM" ? 12 : 0)) % 24;
  return `${String(hour24).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** "4:00 PM"; empty string when the clock is not set. */
export function formatClock12(clock: string): string {
  const parts = parseClock(clock);
  if (!parts) return "";
  return `${parts.hour12}:${String(parts.minute).padStart(2, "0")} ${parts.meridiem}`;
}

/** Minute options in 5-minute steps, keeping a stored off-step minute (e.g. 16:07) selectable. */
export function minuteOptions(minute: number): number[] {
  const steps = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];
  if (Number.isInteger(minute) && minute >= 0 && minute <= 59 && !steps.includes(minute)) {
    return [...steps, minute].sort((a, b) => a - b);
  }
  return steps;
}
