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
      remote
        .get<Result>("/transliterate", { query: { lang: "ta", q } })
        .then((res) => {
          if (!live) return;
          setState({
            text: res.text || local,
            candidates: res.candidates?.length ? res.candidates : [res.text || local],
            words: res.words ?? [],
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
