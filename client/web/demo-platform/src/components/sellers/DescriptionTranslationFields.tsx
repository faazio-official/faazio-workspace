"use client";
/**
 * The four translated description boxes of one listing — Tamil, Kannada, Hindi and Malayalam — that
 * fill themselves from the English description and stay editable.
 *
 * Same override contract as `AutoTransliterateFields`, for the longer copy: typing an English
 * description debounces into `GET /transliterate?lang=all` (`useAutoTransliteration`) and each box
 * lands while the seller types, so a listing is authored in five languages without writing four of
 * them by hand. Per box:
 *   - a box the seller types in keeps their wording: a later edit of the English description never
 *     overwrites it;
 *   - a box that already holds saved copy this component did not write (an edit form loading the
 *     listing's translations) is treated as the seller's own and is never overwritten;
 *   - "Reset to auto" hands the box back to the live spelling.
 *
 * Blank stays valid: "not translated yet", so the gateway keeps whatever the row carries and the
 * shopper app falls back to English.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAutoTransliteration } from "@/lib/transliterateAll";
import {
  LANGUAGE_LABEL,
  LANGUAGE_PLACEHOLDER,
  LOCALIZED_LANGUAGES,
  localizedFieldError,
  type LocalizedLanguage,
} from "@/lib/translationFields";

/** The four description boxes, keyed by language, as a seller form holds them. */
export type TranslatedDescriptions = Record<LocalizedLanguage, string>;

export function DescriptionTranslationFields({
  baseId,
  label = "Description",
  english,
  value,
  maxLength = 4000,
  onChange,
}: {
  baseId: string;
  /** The row's own field name ("Description"), so each box reads "Description (Kannada)". */
  label?: string;
  /** The English source text: every box fills from it until the seller edits that box. */
  english: string;
  value: TranslatedDescriptions;
  maxLength?: number;
  onChange: (language: LocalizedLanguage, text: string) => void;
}) {
  const auto = useAutoTransliteration(english);
  // What this component last wrote into each box, and the boxes the seller owns now.
  const written = useRef<Partial<Record<LocalizedLanguage, string>>>({});
  const locked = useRef<Set<LocalizedLanguage>>(new Set());
  const [, bump] = useState(0);

  useEffect(() => {
    let lockedChanged = false;
    for (const language of LOCALIZED_LANGUAGES) {
      if (locked.current.has(language)) continue;
      const current = value[language].trim();
      const spelled = auto.text[language].trim();
      const wrote = written.current[language] ?? "";
      // Copy this component did not write is the seller's own: a saved translation an edit form
      // loaded, or a spelling they typed. Never overwrite it.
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
    <div className="grid gap-2 sm:grid-cols-2">
      {LOCALIZED_LANGUAGES.map((language) => {
        const id = `${baseId}-${language}`;
        const error = localizedFieldError(language, value[language], maxLength);
        return (
          <div key={language} className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={id}>
                {label} ({LANGUAGE_LABEL[language]})
              </Label>
              {locked.current.has(language) && auto.text[language].trim() ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[11px]"
                  onClick={() => resetToAuto(language)}
                >
                  Reset to auto
                </Button>
              ) : null}
            </div>
            <Textarea
              id={id}
              lang={language}
              rows={3}
              value={value[language]}
              onChange={(e) => type(language, e.target.value)}
              placeholder={LANGUAGE_PLACEHOLDER[language]}
            />
            {error ? <p className="text-[11px] text-destructive">{error}</p> : null}
          </div>
        );
      })}
    </div>
  );
}

export default DescriptionTranslationFields;
