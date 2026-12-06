/**
 * Phone helpers for the seller registration form.
 *
 * The landing page only sells inside the Faazio service area (India), so this is the +91 subset of the
 * mobile app's `src/lib/phone.ts`: same function names and the same rule that validation delegates to
 * normalisation, so the two can never disagree. An explicit `+` is always honoured as an
 * international number and is never re-homed into +91.
 */

export const DEFAULT_COUNTRY = "IN";

const digitsOnly = (value: string): string => (value ?? "").replace(/\D/g, "");

/** True for an Indian national number: 10 digits, first digit 6–9 (the mobile `isValidNumber`). */
const isIndianNational = (digits: string): boolean => /^[6-9]\d{9}$/.test(digits);

/**
 * Normalise raw input into E.164 (`+91XXXXXXXXXX`).
 *
 * An explicit leading `+` wins: the digits are kept as given so an OTP is never silently sent to a
 * rewritten number. National input is validated against +91 and returns "" when it cannot be one.
 */
export function toE164(digits: string, country: string = DEFAULT_COUNTRY): string {
  const raw = (digits ?? "").trim();
  const clean = digitsOnly(raw);
  if (!clean) return "";

  if (raw.startsWith("+")) return `+${clean}`;
  if (country !== DEFAULT_COUNTRY) return "";

  // A national value that carries its calling code without a `+` (e.g. 919876543210).
  if (clean.startsWith("91") && clean.length === 12 && isIndianNational(clean.slice(2))) {
    return `+${clean}`;
  }
  if (clean.length === 10 && isIndianNational(clean)) return `+91${clean}`;
  return "";
}

/** True when the raw input is a valid +91 number. Delegates to `toE164` so the two agree. */
export function isValidPhone(digits: string, country: string = DEFAULT_COUNTRY): boolean {
  return toE164(digits, country) !== "";
}
