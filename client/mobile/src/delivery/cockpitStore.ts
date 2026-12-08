import { create } from 'zustand';
import type {
  DeliveryOrder,
  DeliveryShiftSummary,
  PayoutSummary,
  RiderPayout,
} from '@/services/api/GatewayClient';

/** Preserved so the zero-value fallback does not allocate on every render. */
export const EMPTY_SUMMARY: PayoutSummary = {
  pendingPaisa: 0,
  paidPaisa: 0,
  codCollectedPaisa: 0,
};

/**
 * Shared rider-cockpit working set. The Feed, the HUD pill, the incoming-offer host and the active
 * cockpit all read the same order list so a stage change never leaves one surface stale.
 */
interface CockpitState {
  orders: DeliveryOrder[];
  shift: DeliveryShiftSummary | null;
  payouts: RiderPayout[];
  summary: PayoutSummary;
  lastLoadedAt: number;
  setOrders: (orders: DeliveryOrder[]) => void;
  setShift: (shift: DeliveryShiftSummary | null) => void;
  setPayouts: (payouts: RiderPayout[]) => void;
  setSummary: (summary: PayoutSummary) => void;
  reset: () => void;
}

export const useCockpitStore = create<CockpitState>()((set) => ({
  orders: [],
  shift: null,
  payouts: [],
  summary: EMPTY_SUMMARY,
  lastLoadedAt: 0,
  setOrders: (orders) => set({ orders, lastLoadedAt: Date.now() }),
  setShift: (shift) => set({ shift }),
  setPayouts: (payouts) => set({ payouts }),
  setSummary: (summary) => set({ summary }),
  reset: () =>
    set({ orders: [], shift: null, payouts: [], summary: EMPTY_SUMMARY, lastLoadedAt: 0 }),
}));
