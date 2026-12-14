/**
 * The languages the app ships: English (the default) plus the four translated languages — Tamil,
 * Kannada, Hindi and Malayalam. Consumed by the onboarding picker and the Account → Language screen
 * so the list exists once, and by the rider app, which keeps a language of its own.
 *
 * `id` is stored by `languageStore` (AsyncStorage `faazio:selectedLanguage`) and read by the font
 * and catalog-copy resolvers, so it must stay in sync with the DB CHECK in migration 0214, the
 * gateway's `platform/locale` list and `lib/localizedText`. The rider app stores the same ids under
 * `state/riderLanguageStore` (`faazio:riderLanguage`).
 */
export interface AppLanguage {
  id: string;
  /** Name in its own script — what the picker shows as the row title. */
  native: string;
  english: string;
  avatar: string;
}

export const DEFAULT_LANGUAGE: AppLanguage = {
  id: 'en',
  native: 'English',
  english: 'English',
  avatar: 'EN',
};

export const OTHER_LANGUAGES: AppLanguage[] = [
  { id: 'ta', native: 'தமிழ்', english: 'Tamil', avatar: 'தமி' },
  { id: 'kn', native: 'ಕನ್ನಡ', english: 'Kannada', avatar: 'ಕನ' },
  { id: 'hi', native: 'हिन्दी', english: 'Hindi', avatar: 'हि' },
  { id: 'ml', native: 'മലയാളം', english: 'Malayalam', avatar: 'മല' },
];

export const LANGUAGES: AppLanguage[] = [DEFAULT_LANGUAGE, ...OTHER_LANGUAGES];

/** The five shipped ids, in display order. Mirrors the gateway's `locale.Languages`. */
export const LANGUAGE_IDS = LANGUAGES.map((l) => l.id);

/** True when `id` is one of the five shipped languages (anything else falls back to English). */
export function isShippedLanguage(id: string | undefined | null): boolean {
  const value = (id ?? '').trim().toLowerCase();
  return LANGUAGE_IDS.includes(value);
}

/** Display label for the selected language, e.g. "தமிழ் (Tamil)" or "English". */
export function languageLabel(id: string): string {
  const match = LANGUAGES.find((l) => l.id === id);
  if (!match) return DEFAULT_LANGUAGE.native;
  return match.id === DEFAULT_LANGUAGE.id ? match.native : `${match.native} (${match.english})`;
}
