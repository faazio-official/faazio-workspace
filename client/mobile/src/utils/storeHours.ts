/**
 * Store open/closed derivation.
 *
 * Two sources, in this order of trust:
 * - `openTime`/`closeTime` (0155) — the structured IST window the gateway enforces. This is what
 *   the customer cards key the closed/greyscale state off (`isStoreOpenNow`).
 * - the free-text `hours` string (`10 AM – 9 PM`, `5 PM – 3 AM`) — the older display text, parsed
 *   only for surfaces that have no structured window (`getStoreOpenStatus`). Unrecognised text is
 *   `unknown`, never guessed; an overnight range (`5 PM – 3 AM`) is handled.
 */

export type StoreOpenStatus = 'open' | 'closed' | 'unknown';

interface Range {
  /** Minutes from midnight. */
  open: number;
  /** Minutes from midnight; may be <= open for an overnight range. */
  close: number;
}

function parseTime(token: string): number | null {
  const match = token.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)$/i);
  if (!match) return null;
  const hour12 = Number(match[1]);
  const minutes = match[2] ? Number(match[2]) : 0;
  if (!Number.isFinite(hour12) || hour12 < 1 || hour12 > 12 || minutes > 59) return null;
  let hour = hour12 % 12;
  if (/PM/i.test(match[3])) hour += 12;
  return hour * 60 + minutes;
}

/** Parse a single `open – close` range; `null` when the text is not a recognised format. */
export function parseOpenHours(hours?: string): Range[] | null {
  if (!hours) return null;
  if (/(open\s*)?24\s*(hours|hrs)/i.test(hours)) return [{ open: 0, close: 24 * 60 }];
  const normalized = hours.replace(/[\u2013\u2014-]/g, '-');
  const parts = normalized.split('-').map((part) => part.trim());
  if (parts.length !== 2) return null;
  const open = parseTime(parts[0]);
  const close = parseTime(parts[1]);
  if (open === null || close === null) return null;
  return [{ open, close }];
}

/**
 * `open` / `closed` when the hours were understood, otherwise `unknown` (render only the text).
 * `now` is injectable so the derivation is testable.
 */
export function getStoreOpenStatus(hours?: string, now: Date = new Date()): StoreOpenStatus {
  const ranges = parseOpenHours(hours);
  if (!ranges) return 'unknown';
  const minutes = now.getHours() * 60 + now.getMinutes();
  for (const range of ranges) {
    const { open, close } = range;
    if (open === 0 && close === 24 * 60) return 'open';
    if (open <= close) {
      if (minutes >= open && minutes < close) return 'open';
    } else if (minutes >= open || minutes < close) {
      // Overnight, e.g. 5 PM – 3 AM.
      return 'open';
    }
  }
  return 'closed';
}

export interface StoreHours {
  openTime?: string;
  closeTime?: string;
  /**
   * The seller's manual pause (0199), straight off the gateway. `true` closes the shop whatever the
   * clock says — this is the flag that makes a pause take effect on every card at once.
   */
  manualClosed?: boolean;
  /**
   * When a manual pause lifts itself (0213). A paused shop with an auto-resume is closed now but can
   * say "reopens 3:40 PM", so a shopper knows the shop is coming back rather than gone.
   */
  pausedUntil?: string;
  /**
   * A temporary hours override (0213) every sector may set — open early or stay open past
   * `closeTime`. It is NOT Kitchen Rush Mode: a Mart or a pharmacy shop carries one too.
   */
  openOverrideUntil?: string;
  /**
   * Kitchen Rush Mode is running with this much extra prep (0213), FOOD only, so the card can warn
   * "High demand · +15m prep" instead of the usual delivery estimate.
   */
  rushPrepBufferMins?: number;
  /**
   * The server's own verdict (`storehours.IsOpen`): online, approved, not paused, and either in a
   * running hours override or inside the active hours. Present on Store/Product/DishCard reads now, so
   * a card renders the server's answer instead of re-deriving it. `undefined` (an older row) falls
   * back to the local clock rule below.
   */
  isOpen?: boolean;
}

const IST_OFFSET_MINUTES = 5 * 60 + 30;

function clockMinutes(clock?: string): number | null {
  if (!clock || clock.length !== 5 || clock[2] !== ':') return null;
  const h = Number(clock.slice(0, 2));
  const m = Number(clock.slice(3));
  if (!Number.isInteger(h) || !Number.isInteger(m)) return null;
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

/** Minutes past midnight in IST, independent of the device timezone (travellers included). */
function istMinutes(now: Date): number {
  return (now.getUTCHours() * 60 + now.getUTCMinutes() + IST_OFFSET_MINUTES) % (24 * 60);
}

/**
 * True when the shop accepts orders at `now` (default: right now).
 *
 * The server's own answer wins whenever it travelled with the row: `manualClosed` (0199) closes the
 * shop immediately, whatever the clock says, and `isOpen` is the whole rule (published, approved, not
 * paused, inside a running hours override or inside the hours) already evaluated by
 * `storehours.IsOpen`. Only a row that carries neither falls back to the local IST window rule — with
 * `openOverrideUntil`/`pausedUntil` honoured, so a card never greys a shop the server calls open.
 *
 * `rushPrepBufferMins` deliberately does NOT open anything: Kitchen Rush Mode adds prep time to a
 * shop that is already open, and treating it as an open reason was the bug that made a Mart hours
 * override and a Food prep buffer the same flag.
 */
export function isStoreOpenNow(hours: StoreHours, now: Date = new Date()): boolean {
  if (hours.manualClosed === true) {
    // A pause with an auto-resume still closes the shop until it lifts; the expiry only gives the
    // card a "reopens at" line, it never reopens the shop on its own here.
    return false;
  }
  if (hours.isOpen === false) return false;
  if (hours.isOpen === true) return true;
  const override = overrideEnd(hours.openOverrideUntil);
  if (override !== null && override > now.getTime()) return true;
  const open = clockMinutes(hours.openTime);
  const close = clockMinutes(hours.closeTime);
  if (open === null || close === null || open === close) return true;
  const current = istMinutes(now);
  if (open < close) return current >= open && current < close;
  return current >= open || current < close;
}

/** The epoch millis of an ISO instant, or null when it is absent or unparseable. */
function overrideEnd(iso?: string): number | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : null;
}

/**
 * The "High demand · +15m prep" note for a Food card, or '' when the kitchen is not rushing. It is
 * read off the server's own buffer, so the app never invents a surcharge the kitchen did not set.
 */
export function rushPrepNote(hours: StoreHours): string {
  const mins = hours.rushPrepBufferMins ?? 0;
  if (mins <= 0 || !isStoreOpenNow(hours)) return '';
  return `High demand · +${mins}m prep`;
}

/**
 * The line under a paused card: "Paused · reopens 3:40 PM" when the seller set an auto-resume, and ''
 * when the pause is indefinite (the card already says it is paused).
 */
export function pauseNote(hours: StoreHours): string {
  if (hours.manualClosed !== true || !hours.pausedUntil) return '';
  const at = overrideEnd(hours.pausedUntil);
  if (at === null) return '';
  const clock = new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  return `Paused · reopens ${clock}`;
}

/** Display clock for a closed card ("09:00 – 21:00"), or '' when the shop has no window. */
export function storeHoursLabel(hours: StoreHours): string {
  if (!hours.openTime || !hours.closeTime) return '';
  return `${hours.openTime} – ${hours.closeTime}`;
}
