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
 * Nothing ticks on a timer; the closed look is recomputed on the next render of the screen the
 * shopper is on, which in practice is a tap or a pull-to-refresh.
 */
interface StoreHoursEntry extends StoreHours {
  id: string;
}

interface StoreHoursState {
  entries: Record<string, StoreHours>;
  /** Replace the windows reported by one read. Ids missing from `list` keep their last window. */
  register: (list: StoreHoursEntry[]) => void;
  reset: () => void;
}

function windows(list: StoreHoursEntry[]): Record<string, StoreHours> {
  const next: Record<string, StoreHours> = {};
  for (const entry of list) {
    if (!entry.openTime || !entry.closeTime) continue;
    next[entry.id] = { openTime: entry.openTime, closeTime: entry.closeTime };
  }
  return next;
}

export const useStoreHoursStore = create<StoreHoursState>((set) => ({
  entries: {},
  register: (list) => {
    const patch = windows(list);
    if (Object.keys(patch).length === 0) return;
    set((state) => ({ entries: { ...state.entries, ...patch } }));
  },
  reset: () => set({ entries: {} }),
}));

/** Report the windows carried by a stores/venues read. Safe to call on every fetch. */
export function registerStoreHours(list: StoreHoursEntry[] | undefined | null): void {
  if (!list || list.length === 0) return;
  useStoreHoursStore.getState().register(list);
}

/** True when this shop is outside its active hours and its cards should read as closed. */
export function useStoreClosed(storeId?: string): boolean {
  return useStoreHoursStore((state) => {
    if (!storeId) return false;
    const entry = state.entries[storeId];
    return entry ? !isStoreOpenNow(entry) : false;
  });
}

/** The registered window for a shop, for the "Closed" note under a card. */
export function useStoreHours(storeId?: string): StoreHours | undefined {
  return useStoreHoursStore((state) => (storeId ? state.entries[storeId] : undefined));
}
