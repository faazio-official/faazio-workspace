/**
 * Five-language display helpers. The catalog carries an English canonical name/description plus a
 * `translations` map — `{ ta: { name, desc }, kn: { name }, hi: { name }, ml: { name } }`, the
 * shape migration 0214 writes — authored by the seller (products, dishes, add-ons, stores) or the
 * super admin (categories).
 *
 * Resolution order for the shopper's selected language:
 *   1. `translations[language].name` (or a bare string value — the compact form the portal may post)
 *   2. the legacy per-language column (`nameTa` for Tamil), kept for rows written before 0214
 *   3. the English name
 * A blank translation is "not translated yet", so it can never leave a blank label.
 *
 * Cart/order identity stays English by design: these helpers are display-only.
 */
export const TAMIL_LANGUAGE = 'ta';

/** One language's translated copy: an object, or the bare string some rows still carry. */
export type Translation = { name?: string; desc?: string } | string;

type Translated = Record<string, Translation | undefined> | undefined;

interface Named {
  name: string;
  nameTa?: string;
  translations?: Translated;
}

interface Described {
  desc?: string;
  descTa?: string;
  translations?: Translated;
}

/** The name in `language` from the translations map, or '' when it holds none. */
function translatedName(translations: Translated, language: string): string {
  const value = translations?.[language];
  if (!value) return '';
  if (typeof value === 'string') return value.trim();
  return (value.name ?? '').trim();
}

/** The description in `language` from the translations map, or '' when it holds none. */
function translatedDesc(translations: Translated, language: string): string {
  const value = translations?.[language];
  if (!value || typeof value === 'string') return '';
  return (value.desc ?? '').trim();
}

/** Display name for the given language, falling back to the English canonical name. */
export function localizedName(item: Named, language: string): string {
  const translated = translatedName(item.translations, language);
  if (translated) return translated;
  if (language === TAMIL_LANGUAGE && item.nameTa) return item.nameTa;
  return item.name;
}

/** Display description for the given language, falling back to the English copy. */
export function localizedDesc(item: Described, language: string): string {
  const translated = translatedDesc(item.translations, language);
  if (translated) return translated;
  if (language === TAMIL_LANGUAGE && item.descTa) return item.descTa;
  return item.desc ?? '';
}

/** True when the row carries copy in the given language (drives the "already translated" hint). */
export function hasTranslation(item: Named, language: string): boolean {
  return translatedName(item.translations, language) !== '';
}

interface DishNamed {
  dishName: string;
  dishNameTa?: string;
  description?: string;
  descriptionTa?: string;
  translations?: Translated;
}

/** Display dish name (Food menu rows / specials) for the given language. */
export function localizedDishName(dish: DishNamed, language: string): string {
  const translated = translatedName(dish.translations, language);
  if (translated) return translated;
  if (language === TAMIL_LANGUAGE && dish.dishNameTa) return dish.dishNameTa;
  return dish.dishName;
}

/** Display dish description for the given language, falling back to the English copy. */
export function localizedDishDesc(dish: DishNamed, language: string): string {
  const translated = translatedDesc(dish.translations, language);
  if (translated) return translated;
  if (language === TAMIL_LANGUAGE && dish.descriptionTa) return dish.descriptionTa;
  return dish.description ?? '';
}

interface AddonNamed {
  name: string;
  nameTa?: string;
  groupName: string;
  groupNameTa?: string;
  translations?: Translated;
}

/** Display add-on name for the given language. */
export function localizedAddonName(addon: AddonNamed, language: string): string {
  const translated = translatedName(addon.translations, language);
  if (translated) return translated;
  if (language === TAMIL_LANGUAGE && addon.nameTa) return addon.nameTa;
  return addon.name;
}

/** Display add-on group label for the given language. */
export function localizedAddonGroup(addon: AddonNamed, language: string): string {
  if (language === TAMIL_LANGUAGE && addon.groupNameTa) return addon.groupNameTa;
  return addon.groupName;
}
