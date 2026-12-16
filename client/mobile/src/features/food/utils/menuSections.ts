import type { SpecialDish } from '@data/types';

export interface MenuSection {
  title: string;
  dishes: SpecialDish[];
}

/**
 * Dishes grouped under the menu section the seller filed them in, in the menu's own order — the
 * sectioned list both the profile and the full menu render.
 *
 * The gateway returns `GET /stores/{id}/menu` ordered by the taxonomy's `sec.sort_order` then
 * `sub.sort_order`, so first-seen order IS the seller's menu order and is preserved as-is. The
 * heading is the dish's own `sectionName` (the superadmin section header), then its
 * `subCategoryName` for a legacy row filed on a leaf whose parent was dropped, and only then the
 * free-text `cuisine` — the whole list a row filed before the taxonomy existed still has. A dish
 * with none of the three lands in a trailing "Other dishes" section instead of being dropped.
 */
export function getMenuSections(menu: SpecialDish[]): MenuSection[] {
  const sections: MenuSection[] = [];
  const byTitle = new Map<string, MenuSection>();
  const other: MenuSection = { title: 'Other dishes', dishes: [] };

  for (const dish of menu) {
    const title =
      (dish.storeSectionName ?? '').trim() ||
      (dish.sectionName ?? '').trim() ||
      (dish.subCategoryName ?? '').trim() ||
      (dish.cuisine ?? '').trim();
    if (!title) {
      other.dishes.push(dish);
      continue;
    }
    let section = byTitle.get(title);
    if (!section) {
      section = { title, dishes: [] };
      byTitle.set(title, section);
      sections.push(section);
    }
    section.dishes.push(dish);
  }

  if (other.dishes.length > 0) sections.push(other);
  return sections;
}
