"use client";
/**
 * Live English→Tamil spelling for the seller's Tamil name field.
 *
 * Typing an English product/dish name debounces 250ms into GET /transliterate (gateway, Valkey-
 * cached by query), and the seller sees the Tamil spelling land in the editable name_ta box while
 * they type. The local `transliterateTa` rule table is only the offline fallback — when the gateway
 * is unreachable the box still fills, so the seller is never blocked by a dropped connection.
 */
import { useEffect, useState } from "react";
import { remote } from "@/lib/api/http";
import { remoteConfigured } from "@/lib/config";
import { transliterateTa } from "@/lib/transliterateTa";

const DEBOUNCE_MS = 250;

/** GET /transliterate rejects a query over 200 runes, so a long description goes out in word-sized chunks. */
const MAX_QUERY_RUNES = 180;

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

/** One source word with the alternative readings the seller can pick instead. */
export interface TamilWord {
  source: string;
  text: string;
  candidates: string[];
}

export interface LiveTamil {
  text: string;
  candidates: string[];
  words: TamilWord[];
  busy: boolean;
}

interface Result {
  text: string;
  candidates: string[];
  words?: TamilWord[];
}

const EMPTY: LiveTamil = { text: "", candidates: [], words: [], busy: false };

/**
 * Debounced transliteration of an English name. Returns the best Tamil spelling plus the
 * alternatives the seller can pick from. Input changes cancel the pending request, so a fast typist
 * never sees an older spelling overwrite a newer one.
 */
export function useLiveTamil(english: string): LiveTamil {
  const [state, setState] = useState<LiveTamil>(EMPTY);
  const q = english.trim();

  useEffect(() => {
    if (!q) {
      setState(EMPTY);
      return;
    }
    let live = true;
    setState((prev) => ({ ...prev, busy: true }));

    const timer = setTimeout(() => {
      const local = transliterateTa(q);
      if (!remoteConfigured()) {
        if (live) setState({ text: local, candidates: [local], words: [], busy: false });
        return;
      }
      const chunks = toChunks(q);
      Promise.all(chunks.map((chunk) => remote.get<Result>("/transliterate", { query: { lang: "ta", q: chunk.trim() } })))
        .then((results) => {
          if (!live) return;
          // A single chunk is a name: its alternatives are pickable. A split description fills the
          // whole field, so only its words (not whole-text alternatives) are offered.
          const single = chunks.length === 1 ? results[0] : undefined;
          const text = results.map((res) => res.text).join(" ").trim() || local;
          setState({
            text,
            candidates: single ? (single.candidates?.length ? single.candidates : [text]) : [text],
            words: results.flatMap((res) => res.words ?? []),
            busy: false,
          });
        })
        .catch(() => {
          // Gateway unreachable: keep the field usable with the local rule table.
          if (live) setState({ text: local, candidates: [local], words: [], busy: false });
        });
    }, DEBOUNCE_MS);

    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);

  return state;
}
