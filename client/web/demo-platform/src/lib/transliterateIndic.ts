/**
 * Latin → Kannada / Hindi / Malayalam phonetic transliteration for the portal's translated fields.
 *
 * The same rule table the gateway ships (`internal/voice/kannada.go` + `internal/translit/scripts.go`)
 * written once here, so the portal can pre-fill a translated field without a request: the facet import
 * fills `name_kn` / `name_hi` / `name_ml` for a row the workbook left blank, and a form can show the
 * spelling as the seller types. The backend is still the authority — it re-checks and re-fills on write —
 * so this is a spelling aid, not a dictionary: it cannot know that "biryani" is ಬಿರಿಯಾನಿ rather than
 * ಬಿರಿಯಾನಿ, which is why the field stays editable.
 *
 * Tamil lives in `transliterateTa.ts` (it has the grantha letters and the long-vowel loan rule the other
 * three do not need).
 */

export type IndicLanguage = "kn" | "hi" | "ml";

type Vowel = { latin: string; independent: string; matra: string };

interface Script {
  virama: string;
  consonants: Record<string, string>;
  vowels: Vowel[];
}

const VOWELS: Vowel[] = [
  { latin: "au", independent: "", matra: "" },
  { latin: "ai", independent: "", matra: "" },
  { latin: "aa", independent: "", matra: "" },
  { latin: "ee", independent: "", matra: "" },
  { latin: "ii", independent: "", matra: "" },
  { latin: "oo", independent: "", matra: "" },
  { latin: "uu", independent: "", matra: "" },
  { latin: "a", independent: "", matra: "" },
  { latin: "e", independent: "", matra: "" },
  { latin: "i", independent: "", matra: "" },
  { latin: "o", independent: "", matra: "" },
  { latin: "u", independent: "", matra: "" },
];

/** The vowel row with one script's own letters filled in, in the longest-first order above. */
function vowelsFor(independent: string[], matras: string[]): Vowel[] {
  return VOWELS.map((vowel, index) => ({
    latin: vowel.latin,
    independent: independent[index] ?? "",
    matra: matras[index] ?? "",
  }));
}

const SCRIPTS: Record<IndicLanguage, Script> = {
  kn: {
    virama: "್",
    consonants: {
      chh: "ಛ", zh: "ಜ", ng: "ಂಗ", nj: "ಂಜ", sh: "ಷ", th: "ತ", dh: "ದ", kh: "ಖ", gh: "ಗ",
      ph: "ಫ", bh: "ಬ", ch: "ಚ", ks: "ಕ್ಸ", k: "ಕ", g: "ಗ", c: "ಚ", j: "ಜ", t: "ಟ", d: "ಡ",
      n: "ನ", p: "ಪ", b: "ಬ", m: "ಮ", y: "ಯ", r: "ರ", l: "ಲ", v: "ವ", w: "ವ", s: "ಸ", h: "ಹ",
      f: "ಫ", z: "ಜ", q: "ಕ", x: "ಕ್ಸ",
    },
    vowels: vowelsFor(
      ["ಔ", "ಐ", "ಆ", "ಈ", "ಈ", "ಊ", "ಊ", "ಅ", "ಎ", "ಇ", "ಒ", "ಉ"],
      ["ೌ", "ೈ", "ಾ", "ೀ", "ೀ", "ೂ", "ೂ", "", "ೆ", "ಿ", "ೊ", "ು"],
    ),
  },
  hi: {
    virama: "्",
    consonants: {
      chh: "छ", zh: "झ", ng: "ंग", nj: "ंज", sh: "श", th: "थ", dh: "ध", kh: "ख", gh: "घ",
      ph: "फ", bh: "भ", ch: "च", ks: "क्स", k: "क", g: "ग", c: "च", j: "ज", t: "ट", d: "ड",
      n: "न", p: "प", b: "ब", m: "म", y: "य", r: "र", l: "ल", v: "व", w: "व", s: "स", h: "ह",
      f: "फ", z: "ज़", q: "क", x: "क्स",
    },
    vowels: vowelsFor(
      ["औ", "ऐ", "आ", "ई", "ई", "ऊ", "ऊ", "अ", "ए", "इ", "ओ", "उ"],
      ["ौ", "ै", "ा", "ी", "ी", "ू", "ू", "", "े", "ि", "ो", "ु"],
    ),
  },
  ml: {
    virama: "്",
    consonants: {
      chh: "ഛ", zh: "ഴ", ng: "ങ", nj: "ഞ", sh: "ഷ", th: "ത", dh: "ദ", kh: "ഖ", gh: "ഗ",
      ph: "ഫ", bh: "ഭ", ch: "ച", ks: "ക്സ", k: "ക", g: "ഗ", c: "ച", j: "ജ", t: "ട", d: "ഡ",
      n: "ന", p: "പ", b: "ബ", m: "മ", y: "യ", r: "ര", l: "ല", v: "വ", w: "വ", s: "സ", h: "ഹ",
      f: "ഫ", z: "ജ", q: "ക", x: "ക്സ",
    },
    vowels: vowelsFor(
      ["ഔ", "ഐ", "ആ", "ഈ", "ഈ", "ഊ", "ഊ", "അ", "എ", "ഇ", "ഒ", "ഉ"],
      ["ൌ", "ൈ", "ാ", "ീ", "ീ", "ൂ", "ൂ", "", "െ", "ി", "ൊ", "ു"],
    ),
  },
};

const CONSONANT_KEYS = [
  "chh", "zh", "ng", "nj", "sh", "th", "dh", "kh", "gh", "ph", "bh", "ch", "ks",
  "k", "g", "c", "j", "t", "d", "n", "p", "b", "m", "y", "r", "l", "v", "w", "s", "h", "f",
  "z", "q", "x",
];

/** A token that carries a digit, a unit or a non-Latin letter keeps its shape. */
function spellable(token: string): boolean {
  return hasLatinLetters(token);
}

const GEMINATES = new Set(["t", "k", "p", "c", "q", "x", "f"]);
const VOWEL_LETTERS = new Set(["a", "e", "i", "o", "u"]);

/** One token in a script: consonant + optional matra, or an independent vowel letter. */
function spellToken(script: Script, token: string): string {
  const lower = token.toLowerCase();
  let out = "";
  let pendingConsonant = false;
  const flush = () => {
    if (pendingConsonant) {
      out += script.virama;
      pendingConsonant = false;
    }
  };
  for (let i = 0; i < lower.length; ) {
    const consonant = CONSONANT_KEYS.find((key) => lower.startsWith(key, i));
    if (consonant) {
      if (pendingConsonant) flush();
      const letter = script.consonants[consonant] ?? "";
      // A voiceless stop between two vowels doubles, the loan-word convention every South Indian
      // script uses (Tata → ಟಾಟಾ / टाटा / ടാടാ).
      const doubles =
        GEMINATES.has(consonant) &&
        i > 0 &&
        i + consonant.length < lower.length &&
        VOWEL_LETTERS.has(lower[i - 1] ?? "") &&
        VOWEL_LETTERS.has(lower[i + consonant.length] ?? "");
      out += doubles ? `${letter}${script.virama}${letter}` : letter;
      pendingConsonant = true;
      i += consonant.length;
      continue;
    }
    const vowel = script.vowels.find((v) => lower.startsWith(v.latin, i));
    if (vowel) {
      out += pendingConsonant ? vowel.matra : vowel.independent;
      pendingConsonant = false;
      i += vowel.latin.length;
      continue;
    }
    flush();
    out += lower[i];
    i += 1;
  }
  flush();
  return out;
}

/**
 * Transliterate `text` into `lang`, word by word. A token that carries a digit, a unit ("500g",
 * "1L") or a letter outside the Latin alphabet is kept verbatim, so a pack size or a name the
 * seller already translated survives the fill.
 */
export function transliterateIndic(lang: IndicLanguage, text: string): string {
  const script = SCRIPTS[lang];
  if (!script) return text;
  return text
    .split(/\s+/)
    .map((token) => (token && spellable(token) ? spellToken(script, token) : token))
    .join(" ")
    .trim();
}

/** True when `text` carries at least one Latin letter (the import's "needs a spelling" test). */
function hasLatinLetters(text: string): boolean {
  return /[A-Za-z]/.test(text) && !/[\u0900-\u0D7F]/.test(text);
}
