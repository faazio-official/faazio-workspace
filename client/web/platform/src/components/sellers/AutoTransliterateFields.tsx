"use client";
/**
 * The four translated name inputs of one row — Tamil, Kannada, Hindi and Malayalam — that fill
 * themselves from the English name and stay editable.
 *
 * Auto-fill is the default: typing an English name debounces into `GET /transliterate?lang=all`
 * (`useAutoTransliteration`) and every regional box lands while the operator types, so a Mart product,
 * a Food dish or a Pharma medicine is authored in five languages without typing four of them.
 *
 * The override contract, per field:
 *   - a box the operator types in is marked dirty and keeps their spelling: a later edit of the
 *     English name never overwrites it;
 *   - a box that already holds copy this component did not write (a saved translation loaded by an
 *     edit form) is treated as the operator's own and is never overwritten;
 *   - "Reset to auto" hands the box back to the live spelling and clears its dirty mark.
 *
 * Blank stays valid: it means "not translated yet", the gateway spells that language from the
 * English name on write, and the app falls back to English on read.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  TranslatedFields,
  type TranslatedNames,
} from "@/components/admin/TranslatedFields";
import { useAutoTransliteration } from "@/lib/transliterateAll";
import { LOCALIZED_LANGUAGES, type LocalizedLanguage } from "@/lib/translationFields";

/** The one field a language is stored in, so the auto-fill reads the row's own shape. */
function nameKey(language: LocalizedLanguage): keyof TranslatedNames {
  switch (language) {
    case "ta":
      return "nameTa";
    case "kn":
      return "nameKn";
    case "hi":
      return "nameHi";
    default:
      return "nameMl";
  }
}

/**
 * Renders one labelled input per translated language, each auto-filled from `english` until the
 * operator edits it. `value`/`onChange` hold the row's four names, so the page keeps owning the
 * state that is saved.
 */
export function AutoTransliterateFields({
  baseId,
  label,
  english,
  value,
  maxLength = 100,
  onChange,
}: {
  baseId: string;
  label: string;
  /** The English source text: every box fills from it until the operator edits that box. */
  english: string;
  value: TranslatedNames;
  maxLength?: number;
  onChange: (language: LocalizedLanguage, text: string) => void;
}) {
  const auto = useAutoTransliteration(english);
  // What this component last wrote into each box, and the boxes the operator owns now.
  const written = useRef<Partial<Record<LocalizedLanguage, string>>>({});
  const locked = useRef<Set<LocalizedLanguage>>(new Set());
  const [, bump] = useState(0);

  useEffect(() => {
    let lockedChanged = false;
    for (const language of LOCALIZED_LANGUAGES) {
      if (locked.current.has(language)) continue;
      const current = value[nameKey(language)].trim();
      const spelled = auto.text[language].trim();
      const wrote = written.current[language] ?? "";
      // Copy this component did not write is the operator's own: a saved translation that an edit
      // form loaded, or a spelling they typed. Never overwrite it.
      if (current && current !== spelled && current !== wrote) {
        locked.current.add(language);
        lockedChanged = true;
        continue;
      }
      if (!spelled || current === spelled) continue;
      written.current[language] = spelled;
      onChange(language, spelled);
    }
    if (lockedChanged) bump((n) => n + 1);
  }, [value, auto.text, onChange]);

  const type = useCallback(
    (language: LocalizedLanguage, text: string) => {
      locked.current.add(language);
      written.current[language] = text;
      onChange(language, text);
      bump((n) => n + 1);
    },
    [onChange],
  );

  const resetToAuto = useCallback(
    (language: LocalizedLanguage) => {
      locked.current.delete(language);
      const spelled = auto.text[language].trim();
      written.current[language] = spelled;
      onChange(language, spelled);
      bump((n) => n + 1);
    },
    [auto.text, onChange],
  );

  return (
    <TranslatedFields
      baseId={baseId}
      label={label}
      value={value}
      maxLength={maxLength}
      onChange={type}
      action={(language) =>
        locked.current.has(language) && auto.text[language].trim() ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-[11px]"
            onClick={() => resetToAuto(language)}
          >
            Reset to auto
          </Button>
        ) : null
      }
    />
  );
}

export default AutoTransliterateFields;
