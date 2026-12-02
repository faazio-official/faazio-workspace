import { create } from 'zustand';
import { isStoreOpenNow, type StoreHours } from '@/utils/storeHours';

/**
 * Store open windows for the customer cards (0155).
 *
 * Cards only know a `storeId`, so the gateway reads that carry a store's `openTime`/`closeTime`
 * hand them here once, and any card can ask whether that shop is taking orders right now. A shop
 * that was never registered reads as open — an unknown window never hides or greys a card.
 *
 * Refresh: every read that reports a window calls `register`, so the map follows the gateway.
 * The open/closed boolean is precomputed per shop and recomputed on one shared 60-second tick
 * (`storeHoursTick`), so N mounted cards cost one Date comparison per minute between them instead
 * of N Date parses per selector evaluation.
 */
interface StoreHoursEntry extends StoreHours {
  id: string;
}

interface StoreHoursState {
  entries: Record<string, StoreHours>;
  /** Precomputed `!isStoreOpenNow(entry)`; the only value cards subscribe to. */
  closed: Record<string, boolean>;
  /** End of the live window cache; `0` means "not computed yet". */
  computedAt: number;
  /** Replace the windows reported by one read. Ids missing from `list` keep their last window. */
  register: (list: StoreHoursEntry[]) => void;
  /** Recompute every cached `closed` flag. Driven by the 60s tick, never by a card. */
  recompute: () => void;
  reset: () => void;
}

/** Cards redeclare their closed state at most once a minute; store hours move in minutes. */
export const STORE_HOURS_TICK_MS = 60_000;

function windows(list: StoreHoursEntry[]): Record<string, StoreHours> {
  const next: Record<string, StoreHours> = {};
  for (const entry of list) {
    if (!entry.openTime || !entry.closeTime) continue;
    next[entry.id] = { openTime: entry.openTime, closeTime: entry.closeTime };
  }
  return next;
}

function closedMap(entries: Record<string, StoreHours>): Record<string, boolean> {
  const closed: Record<string, boolean> = {};
  for (const id of Object.keys(entries)) closed[id] = !isStoreOpenNow(entries[id]);
  return closed;
}

/**
 * Merge new windows in and recompute. The recompute is shallow-equal aware: if no shop changed
 * state, the previous `closed` object is reused so no card re-renders.
 */
function withEntries(
  state: StoreHoursState,
  entries: Record<string, StoreHours>
): Partial<StoreHoursState> {
  const closed = closedMap(entries);
  const unchanged =
    Object.keys(closed).length === Object.keys(state.closed).length &&
    // eslint-disable-next-line no-restricted-syntax
    Object.keys(closed).every((id) => state.closed[id] === closed[id] && state.entries[id] === entries[id]);
  return {
    entries,
    computedAt: Date.now(),
    ...(unchanged ? {} : { closed }),
  };
}

export const useStoreHoursStore = create<StoreHoursState>((set) => ({
  entries: {},
  closed: {},
  computedAt: 0,
  register: (list) => {
    const patch = windows(list);
    if (Object.keys(patch).length === 0) return;
    set((state) => withEntries(state, { ...state.entries, ...patch }));
  },
  recompute: () => set((state) => withEntries(state, state.entries)),
  reset: () => set({ entries: {}, closed: {}, computedAt: 0 }),
}));

/** Report the windows carried by a stores/venues read. Safe to call on every fetch. */
export function registerStoreHours(list: StoreHoursEntry[] | undefined | null): void {
  if (!list || list.length === 0) return;
  useStoreHoursStore.getState().register(list);
}

let tickTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Start (or keep) the single app-wide 60-second recompute. Idempotent: repeated calls from mounts
 * and from `AppState` resume reuse the one timer.
 */
export function startStoreHoursTick(): void {
  if (tickTimer) return;
  tickTimer = setInterval(() => {
    useStoreHoursStore.getState().recompute();
  }, STORE_HOURS_TICK_MS);
}

/** Stop the shared tick (backgrounded app); the next foreground tick recomputes on resume. */
export function stopStoreHoursTick(): void {
  if (!tickTimer) return;
  clearInterval(tickTimer);
  tickTimer = null;
}

/** True when this shop is outside its active hours and its cards should read as closed. */
export function useStoreClosed(storeId?: string): boolean {
  return useStoreHoursStore((state) => (storeId ? state.closed[storeId] === true : false));
}

/** The registered window for a shop, for the "Closed" note under a card. */
export function useStoreHours(storeId?: string): StoreHours | undefined {
  return useStoreHoursStore((state) => (storeId ? state.entries[storeId] : undefined));
}
