/**
 * Latin → Tamil phonetic transliteration for the seller-facing Tamil fields.
 *
 * The portal authors Tamil display copy next to the English copy (product name/description, shop
 * name/description). Sellers type on an English keyboard, so typing "chicken biryani" into a
 * Tamil-only field used to be a validation error. This converts it locally — no network, no
 * dependency — so the field arrives pre-filled in Tamil and the seller can still correct it by hand.
 *
 * The mapping is the usual Tamil input-tool convention: inherent vowel on a bare consonant (a virama
 * `்` when it closes a syllable), independent letters for a vowel starting a syllable, and grantha
 * letters for the sounds Tamil borrows (ஜ ஷ ஸ ஹ). It is a spelling aid, not a dictionary: it cannot
 * know that "biryani" is பிரியாணி rather than பிரியானி, which is why the field stays editable.
 */

type Vowel = { latin: string; independent: string; matra: string };
type Consonant = { latin: string; tamil: string };

// Longest forms first so the tokenizer's greedy match prefers "aa" over "a" and "zh" over "z".
const VOWELS: Vowel[] = [
  { latin: "au", independent: "ஔ", matra: "ௌ" },
  { latin: "ai", independent: "ஐ", matra: "ை" },
  { latin: "aa", independent: "ஆ", matra: "ா" },
  { latin: "ee", independent: "ஈ", matra: "ீ" },
  { latin: "ii", independent: "ஈ", matra: "ீ" },
  { latin: "oo", independent: "ஓ", matra: "ோ" },
  { latin: "uu", independent: "ஊ", matra: "ூ" },
  { latin: "a", independent: "அ", matra: "" },
  { latin: "e", independent: "எ", matra: "ெ" },
  { latin: "i", independent: "இ", matra: "ி" },
  { latin: "o", independent: "ஒ", matra: "ொ" },
  { latin: "u", independent: "உ", matra: "ு" },
];

const CONSONANTS: Consonant[] = [
  { latin: "chh", tamil: "ச" },
  { latin: "zh", tamil: "ழ" },
  { latin: "ng", tamil: "ங" },
  { latin: "nj", tamil: "ஞ" },
  { latin: "sh", tamil: "ஷ" },
  { latin: "th", tamil: "த" },
  { latin: "dh", tamil: "த" },
  { latin: "kh", tamil: "க" },
  { latin: "gh", tamil: "க" },
  { latin: "ph", tamil: "ஃப" },
  { latin: "bh", tamil: "ப" },
  { latin: "ch", tamil: "ச" },
  { latin: "ks", tamil: "க்ஸ" },
  { latin: "k", tamil: "க" },
  { latin: "g", tamil: "க" },
  { latin: "c", tamil: "ச" },
  { latin: "j", tamil: "ஜ" },
  { latin: "t", tamil: "ட" },
  { latin: "d", tamil: "ட" },
  { latin: "n", tamil: "ந" },
  { latin: "p", tamil: "ப" },
  { latin: "b", tamil: "ப" },
  { latin: "m", tamil: "ம" },
  { latin: "y", tamil: "ய" },
  { latin: "r", tamil: "ர" },
  { latin: "l", tamil: "ல" },
  { latin: "v", tamil: "வ" },
  { latin: "w", tamil: "வ" },
  { latin: "s", tamil: "ஸ" },
  { latin: "h", tamil: "ஹ" },
  { latin: "f", tamil: "ஃப" },
  { latin: "z", tamil: "ஜ" },
  { latin: "q", tamil: "க" },
  { latin: "x", tamil: "க்ஸ" },
];

const VIRAMA = "்";

type Token = { kind: "consonant"; tamil: string } | { kind: "vowel"; vowel: Vowel } | { kind: "raw"; text: string };

/** Splits input into consonant/vowel/punctuation tokens using greedy longest-match. */
function tokenize(input: string): Token[] {
  const lower = input.toLowerCase();
  const tokens: Token[] = [];
  let i = 0;
  while (i < lower.length) {
    const rest = lower.slice(i);
    const consonant = CONSONANTS.find((c) => rest.startsWith(c.latin));
    if (consonant) {
      tokens.push({ kind: "consonant", tamil: consonant.tamil });
      i += consonant.latin.length;
      continue;
    }
    const vowel = VOWELS.find((v) => rest.startsWith(v.latin));
    if (vowel) {
      tokens.push({ kind: "vowel", vowel });
      i += vowel.latin.length;
      continue;
    }
    tokens.push({ kind: "raw", text: input[i]! });
    i += 1;
  }
  return tokens;
}

/**
 * Converts Latin text to Tamil. Anything that is not a Latin letter (Tamil already, digits,
 * punctuation, spaces) passes through untouched, so re-running this on a mixed string never
 * destroys what is already there.
 */
export function transliterateTa(input: string): string {
  const tokens = tokenize(input);
  let out = "";
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token.kind === "raw") {
      out += token.text;
      continue;
    }
    if (token.kind === "vowel") {
      out += token.vowel.independent;
      continue;
    }
    const next = tokens[i + 1];
    if (next && next.kind === "vowel") {
      out += token.tamil + next.vowel.matra;
      i += 1;
    } else {
      out += token.tamil + VIRAMA;
    }
  }
  return out;
}

/** True when the text still holds Latin letters (i.e. it is worth offering a conversion). */
export function hasLatinLetters(value: string): boolean {
  return /[A-Za-z]/.test(value);
}
