import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';

/**
 * The delivery partner's own language, kept apart from the shopper's.
 *
 * A rider often installs the delivery app on the same phone they shop with, so sharing
 * `faazio:selectedLanguage` meant switching the cockpit to Kannada also switched the storefront — and
 * the reverse. This store owns `faazio:riderLanguage` only; the customer app keeps reading and writing
 * `faazio:selectedLanguage` through `state/languageStore`.
 *
 * The same value is synced to `delivery.delivery_boys.preferred_language` on the rider profile, so a
 * rider who reinstalls keeps their choice. Only the five shipped languages (en / ta / kn / hi / ml) are
 * accepted; anything else falls back to English rather than leaving an empty UI.
 */
const STORAGE_KEY = 'faazio:riderLanguage';

/** The five shipped languages, matching `lib/languages` and the DB CHECK in migration 0214. */
export const RIDER_LANGUAGES = ['en', 'ta', 'kn', 'hi', 'ml'] as const;

export type RiderLanguage = (typeof RIDER_LANGUAGES)[number];

/** Narrow a stored or server-supplied value to a shipped language, defaulting to English. */
export function normalizeRiderLanguage(id: string | undefined | null): RiderLanguage {
  const value = (id ?? '').trim().toLowerCase();
  return (RIDER_LANGUAGES as readonly string[]).includes(value) ? (value as RiderLanguage) : 'en';
}

interface RiderLanguageState {
  language: RiderLanguage;
  hydrated: boolean;
  setLanguage: (id: string) => void;
  hydrate: () => Promise<void>;
}

export const useRiderLanguageStore = create<RiderLanguageState>()((set) => ({
  language: 'en',
  hydrated: false,
  setLanguage: (id) => {
    const language = normalizeRiderLanguage(id);
    set({ language });
    AsyncStorage.setItem(STORAGE_KEY, language).catch(() => {});
  },
  hydrate: async () => {
    try {
      const stored = await AsyncStorage.getItem(STORAGE_KEY);
      if (stored) {
        set({ language: normalizeRiderLanguage(stored) });
      }
    } finally {
      set({ hydrated: true });
    }
  },
}));
