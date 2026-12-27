"use client";
/**
 * Live English → Tamil / Kannada / Hindi / Malayalam spelling for the four translated fields of one
 * entity.
 *
 * Typing an English name (or description) debounces 250 ms into `GET /transliterate?lang=all`, so one
 * keystroke fills all four regional boxes instead of four round-trips, and the operator sees them
 * land while they type. The local rule tables (`transliterateTa`, `transliterateIndic`) are the
 * offline fallback: when the gateway is unreachable the boxes still fill, so the form is never
 * blocked by a dropped connection. The backend stays the authority — it re-checks the script and
 * spells any language left blank on write — so this is a spelling aid, and every box stays editable.
 *
 * The query is split into gateway-sized chunks (`GET /transliterate` rejects a query over 200 runes),
 * so a long description fills across a few calls and the parts are joined back with one space.
 */
import { useEffect, useState } from "react";
import { remote } from "@/lib/api/http";
import { remoteConfigured } from "@/lib/config";
import { LOCALIZED_LANGUAGES, type LocalizedLanguage } from "@/lib/translationFields";
import { transliterateIndic } from "@/lib/transliterateIndic";
import { transliterateTa } from "@/lib/transliterateTa";

const DEBOUNCE_MS = 250;

/** GET /transliterate rejects a query over 200 runes, so a long description goes out in chunks. */
const MAX_QUERY_RUNES = 180;

/** One language's spelling, in the order the translated fields are rendered. */
export type AutoTransliteration = Record<LocalizedLanguage, string>;

export interface AutoTransliterationState {
  text: AutoTransliteration;
  /** True while the debounce or the request is in flight, so a caller can show a quiet hint. */
  busy: boolean;
}

const EMPTY: AutoTransliteration = { ta: "", kn: "", hi: "", ml: "" };

/** Splits text on word boundaries into gateway-sized chunks, keeping the original spacing. */
function toChunks(text: string): string[] {
  const out: string[] = [];
  let current = "";
  for (const token of text.split(/(\s+)/)) {
    if (current.trim() && Array.from(current + token).length > MAX_QUERY_RUNES) {
      out.push(current);
      current = token.trimStart();
      continue;
    }
    current += token;
  }
  if (current.trim()) out.push(current);
  return out.length > 1 ? out : [text];
}

/** The offline spelling of one language, from the same rule table the gateway ships. */
function spellLocally(language: LocalizedLanguage, text: string): string {
  return language === "ta" ? transliterateTa(text) : transliterateIndic(language, text);
}

/** The offline spelling of all four languages, in one pass. */
function spellAllLocally(text: string): AutoTransliteration {
  return {
    ta: spellLocally("ta", text),
    kn: spellLocally("kn", text),
    hi: spellLocally("hi", text),
    ml: spellLocally("ml", text),
  };
}

interface AllResult {
  ta?: { text?: string };
  kn?: { text?: string };
  hi?: { text?: string };
  ml?: { text?: string };
}

/**
 * Debounced auto-transliteration of one English string into the four translated languages. Input
 * changes cancel the pending request, so a fast typist never sees an older spelling overwrite a
 * newer one. A language the gateway answered blank keeps its offline spelling, so no box is left
 * empty while its neighbours are filled.
 */
export function useAutoTransliteration(english: string): AutoTransliterationState {
  const [state, setState] = useState<AutoTransliterationState>({ text: EMPTY, busy: false });
  const q = english.trim();

  useEffect(() => {
    if (!q) {
      setState({ text: EMPTY, busy: false });
      return;
    }
    let live = true;
    setState((prev) => ({ ...prev, busy: true }));

    const timer = setTimeout(() => {
      const local = spellAllLocally(q);
      if (!remoteConfigured()) {
        if (live) setState({ text: local, busy: false });
        return;
      }
      const chunks = toChunks(q);
      Promise.all(
        chunks.map((chunk) =>
          remote.get<AllResult>("/transliterate", { query: { lang: "all", q: chunk.trim() } }),
        ),
      )
        .then((results) => {
          if (!live) return;
          const text = { ...EMPTY };
          for (const language of LOCALIZED_LANGUAGES) {
            const spelled = results
              .map((result) => (result[language]?.text ?? "").trim())
              .filter(Boolean)
              .join(" ")
              .trim();
            text[language] = spelled || local[language];
          }
          setState({ text, busy: false });
        })
        .catch(() => {
          // Gateway unreachable: keep the boxes filling from the local rule table.
          if (live) setState({ text: local, busy: false });
        });
    }, DEBOUNCE_MS);

    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);

  return state;
}
