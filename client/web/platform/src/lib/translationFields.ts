/**
 * Per-language validation for the translated fields the portal authors.
 *
 * A Tamil (or Kannada, Hindi, Malayalam) column must not accept Latin text: a mistyped English word
 * would surface as English copy in that language's app. The gateway re-validates with the same rule
 * (`locale.IsValidLocalizedText`), so this only keeps a form honest before submit — it is not the
 * authority. Blank is valid in every language: "not translated yet" falls back to English on read.
 *
 * Tamil keeps its own older helper (`@/lib/tamil`) for the fields that were written before the other
 * three languages shipped; both rules are the same one per script.
 */

/** The four translated languages, in display order. English is the source, not a translation. */
export type LocalizedLanguage = "ta" | "kn" | "hi" | "ml";

export const LOCALIZED_LANGUAGES: LocalizedLanguage[] = ["ta", "kn", "hi", "ml"];

/** The language's own name, as a label reads it ("Name (Kannada)"). */
export const LANGUAGE_LABEL: Record<LocalizedLanguage, string> = {
  ta: "Tamil",
  kn: "Kannada",
  hi: "Hindi",
  ml: "Malayalam",
};

/** The field's own placeholder: the language's script saying "in this language only". */
export const LANGUAGE_PLACEHOLDER: Record<LocalizedLanguage, string> = {
  ta: "தமிழில் மட்டும்",
  kn: "ಕನ್ನಡದಲ್ಲಿ ಮಾತ್ರ",
  hi: "केवल हिंदी में",
  ml: "മലയാളത്തിൽ മാത്രം",
};

/**
 * One language's Unicode block plus the neutral characters every language shares: whitespace,
 * digits, light punctuation and the rupee sign the price copy carries ("காய்கறி, பழங்கள் (₹50)").
 */
const SCRIPTS: Record<LocalizedLanguage, RegExp> = {
  ta: /^[\u0B80-\u0BFF\s\d.,\-–—/()&%!?'"+:;₹|*]*$/,
  kn: /^[\u0C80-\u0CFF\s\d.,\-–—/()&%!?'"+:;₹|*]*$/,
  hi: /^[\u0900-\u097F\s\d.,\-–—/()&%!?'"+:;₹|*]*$/,
  ml: /^[\u0D00-\u0D7F\s\d.,\-–—/()&%!?'"+:;₹|*]*$/,
};

/** True when every character is that language's script, a digit, or neutral punctuation. */
export function isLocalizedText(language: LocalizedLanguage, value: string): boolean {
  return SCRIPTS[language].test(value);
}

/**
 * Returns an error message for one translated field, or null when it is acceptable. Blank is valid —
 * it means "not translated yet" and the app falls back to English.
 */
export function localizedFieldError(
  language: LocalizedLanguage,
  value: string,
  maxLength: number,
  label = `${LANGUAGE_LABEL[language]} text`,
): string | null {
  const trimmed = value.trim();
  if (trimmed.length > maxLength) return `${label} must be ${maxLength} characters or fewer.`;
  if (trimmed && !isLocalizedText(language, trimmed)) {
    return `${label}: use ${LANGUAGE_LABEL[language]} letters only.`;
  }
  return null;
}

/** One listing's five-language map as the gateway stores it (`{ ta: { name, desc }, … }`). */
export type LocalizedTranslations = Partial<
  Record<LocalizedLanguage, { name?: string; desc?: string }>
>;

/**
 * Builds the translations map a product save posts: the name and description of each language,
 * keyed by language. A blank language (or a blank half of one) is left out, so a form that could
 * not fill a field never sends an empty spelling the gateway would store over an authored one.
 */
export function localizedTranslations(
  names: Partial<Record<LocalizedLanguage, string>>,
  descriptions: Partial<Record<LocalizedLanguage, string>>,
): LocalizedTranslations {
  const out: LocalizedTranslations = {};
  for (const language of LOCALIZED_LANGUAGES) {
    const name = (names[language] ?? "").trim();
    const desc = (descriptions[language] ?? "").trim();
    if (!name && !desc) continue;
    out[language] = { ...(name ? { name } : {}), ...(desc ? { desc } : {}) };
  }
  return out;
}
