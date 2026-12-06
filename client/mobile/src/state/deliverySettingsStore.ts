import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY = 'faazio.delivery.settings';

interface PersistedSettings {
  vibrateOnOffer?: boolean;
  soundOnOffer?: boolean;
}

interface DeliverySettingsState {
  hydrated: boolean;
  /** Haptic alert when a new offer lands while the app is open. */
  vibrateOnOffer: boolean;
  /** Offer chime when a new offer lands while the app is open. */
  soundOnOffer: boolean;
  hydrate: () => Promise<void>;
  setVibrateOnOffer: (value: boolean) => Promise<void>;
  setSoundOnOffer: (value: boolean) => Promise<void>;
}

/**
 * Delivery-partner local preferences. These are device preferences (not server
 * data), persisted with AsyncStorage, so the app keeps its single shared-state
 * home under `src/state/`. The Dashboard honours `vibrateOnOffer` and `soundOnOffer`.
 */
export const useDeliverySettingsStore = create<DeliverySettingsState>()((set, get) => ({
  hydrated: false,
  vibrateOnOffer: true,
  soundOnOffer: true,
  hydrate: async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      const parsed: PersistedSettings = raw ? (JSON.parse(raw) as PersistedSettings) : {};
      set({
        vibrateOnOffer: parsed.vibrateOnOffer ?? true,
        soundOnOffer: parsed.soundOnOffer ?? true,
        hydrated: true,
      });
    } catch {
      set({ hydrated: true });
    }
  },
  setVibrateOnOffer: async (value) => {
    set({ vibrateOnOffer: value });
    try {
      const { vibrateOnOffer, soundOnOffer } = get();
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ vibrateOnOffer, soundOnOffer }));
    } catch {
      // Persisting a local preference failing is non-fatal; the in-memory value stays.
    }
  },
  setSoundOnOffer: async (value) => {
    set({ soundOnOffer: value });
    try {
      const { vibrateOnOffer, soundOnOffer } = get();
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ vibrateOnOffer, soundOnOffer }));
    } catch {
      // Persisting a local preference failing is non-fatal; the in-memory value stays.
    }
  },
}));
