"use client";
// The four translated name inputs of one entity — a category, a facet group, a facet option — in one
// grid so the operator fills a language row at a time. Shared by the two Super Admin sheets that
// author translated copy, so a fourth language is added in one place.
//
// Blank is valid: it means "not translated yet" and the gateway spells that language from the English
// name on write. Each field is checked in its own script here (`@/lib/translationFields`), so a Tamil
// spelling cannot land in the Kannada box unnoticed.
import type { ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  LANGUAGE_LABEL,
  LANGUAGE_PLACEHOLDER,
  LOCALIZED_LANGUAGES,
  localizedFieldError,
  type LocalizedLanguage,
} from "@/lib/translationFields";

/** One row's four translated names as the sheets hold them (blank = not translated yet). */
export interface TranslatedNames {
  nameTa: string;
  nameKn: string;
  nameHi: string;
  nameMl: string;
}

/** The four names keyed by language, so one loop covers every field and its error. */
export function namesByLanguage(names: TranslatedNames): Record<LocalizedLanguage, string> {
  return { ta: names.nameTa, kn: names.nameKn, hi: names.nameHi, ml: names.nameMl };
}

/** The one row field a language writes, as a patch a row's state updater accepts. */
export function namePatch(language: LocalizedLanguage, text: string): Partial<TranslatedNames> {
  switch (language) {
    case "ta":
      return { nameTa: text };
    case "kn":
      return { nameKn: text };
    case "hi":
      return { nameHi: text };
    default:
      return { nameMl: text };
  }
}

/**
 * Renders one labelled input per translated language. `label` is the row's own field name ("Name",
 * "Group name", "Label"), so each input reads "Name (Kannada)" without repeating the layout.
 * `action` is an optional control rendered beside one language's label — the auto-fill component puts
 * its "Reset to auto" there, so both components share one input renderer.
 */
export function TranslatedFields({
  baseId,
  label,
  value,
  maxLength = 100,
  onChange,
  action,
}: {
  baseId: string;
  label: string;
  value: TranslatedNames;
  maxLength?: number;
  onChange: (language: LocalizedLanguage, text: string) => void;
  action?: (language: LocalizedLanguage) => ReactNode;
}) {
  const names = namesByLanguage(value);
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {LOCALIZED_LANGUAGES.map((language) => {
        const id = `${baseId}-${language}`;
        const error = localizedFieldError(language, names[language], maxLength);
        return (
          <div key={language} className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={id}>
                {label} ({LANGUAGE_LABEL[language]})
              </Label>
              {action?.(language)}
            </div>
            <Input
              id={id}
              lang={language}
              value={names[language]}
              onChange={(e) => onChange(language, e.target.value)}
              placeholder={LANGUAGE_PLACEHOLDER[language]}
            />
            {error ? <p className="text-[11px] text-destructive">{error}</p> : null}
          </div>
        );
      })}
    </div>
  );
}
