import { NUMERAL } from './theme/tokens';

const inr = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

const inrWhole = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});

const numIN = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });

/** Formats paisa as an en-IN rupee string, e.g. 125050 -> "₹1,250.50". */
export function formatINR(paisa: number | null | undefined): string {
  return inr.format(Math.round(paisa ?? 0) / 100);
}

/** Whole-rupee form for chart labels and compact tiles. */
export function formatINRShort(paisa: number | null | undefined): string {
  return inrWhole.format(Math.round(paisa ?? 0) / 100);
}

export function formatINRRange(min: number | null | undefined, max: number | null | undefined): string {
  return `${formatINRShort(min)} - ${formatINRShort(max)}`;
}

export function formatNumberIN(value: number | null | undefined): string {
  return numIN.format(value ?? 0);
}

/** 95 minutes -> "1h 35m"; under an hour -> "45m". */
export function formatMinutes(minutes: number | null | undefined): string {
  const total = Math.max(0, Math.round(minutes ?? 0));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/** 95 minutes -> "01:35 hrs". */
export function formatLoginHours(minutes: number | null | undefined): string {
  const total = Math.max(0, Math.round(minutes ?? 0));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')} hrs`;
}

const IST = 'Asia/Kolkata';

export function istDateKey(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: IST,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

export function formatISTMonth(key: string): string {
  const [y, m] = key.split('-').map(Number);
  return new Intl.DateTimeFormat('en-IN', { timeZone: IST, month: 'long', year: 'numeric' }).format(
    new Date(Date.UTC(y, (m ?? 1) - 1, 1)),
  );
}

export function formatISTDateLong(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1, 6)));
}

export function formatISTDayNum(key: string): string {
  return String(Number(key.split('-')[2] ?? 0));
}

export function formatISTWeekdayShort(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  return new Intl.DateTimeFormat('en-IN', { timeZone: IST, weekday: 'short' }).format(
    new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1, 6)),
  );
}

export function formatISTClock(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(iso));
}

export function formatISTDateNumeric(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1, 6)));
}

/** Tabular numerals for money, hours, km, dates, and KPI values. */
export const tabular = { fontVariant: ['tabular-nums'] as ('tabular-nums')[] };

export function addDaysIST(key: string, days: number): string {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, (d ?? 1) + days, 6));
  return istDateKey(dt);
}

export { NUMERAL };
