import { create } from 'zustand';
import type { GoOnlineResponse } from '@/services/api/GatewayClient';

interface GoOnlineGateState {
  gate: GoOnlineResponse | null;
  setGate: (gate: GoOnlineResponse | null) => void;
  clearGate: () => void;
  /** Pop-up #2: a booked gig is active right now and the rider should go online. */
  activeGigPrompt: string | null;
  promptActiveGig: (gigTimeLabel: string) => void;
  clearActiveGigPrompt: () => void;
}

/** Non-READY outcomes of POST /delivery/go-online, rendered as edge-to-edge bottom-sheet pop-ups. */
export const useGoOnlineGateStore = create<GoOnlineGateState>()((set) => ({
  gate: null,
  setGate: (gate) => set({ gate }),
  clearGate: () => set({ gate: null }),
  activeGigPrompt: null,
  promptActiveGig: (gigTimeLabel) => set({ activeGigPrompt: gigTimeLabel }),
  clearActiveGigPrompt: () => set({ activeGigPrompt: null }),
}));
