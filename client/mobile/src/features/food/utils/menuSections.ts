import type { SpecialDish } from '@data/types';

export interface MenuSection {
  title: string;
  dishes: SpecialDish[];
}

/** Dishes grouped under their own cuisine heading, in the menu's own first-seen order — the
 *  sectioned list both the profile and the full menu render. A dish with no cuisine lands in a
 *  trailing "Other dishes" section instead of being dropped (the old chip rail silently hid it). */
export function getMenuSections(menu: SpecialDish[]): MenuSection[] {
  const sections: MenuSection[] = [];
  const byTitle = new Map<string, MenuSection>();
  const other: MenuSection = { title: 'Other dishes', dishes: [] };

  for (const dish of menu) {
    const cuisine = (dish.cuisine ?? '').trim();
    if (!cuisine) {
      other.dishes.push(dish);
      continue;
    }
    let section = byTitle.get(cuisine);
    if (!section) {
      section = { title: cuisine, dishes: [] };
      byTitle.set(cuisine, section);
      sections.push(section);
    }
    section.dishes.push(dish);
  }

  if (other.dishes.length > 0) sections.push(other);
  return sections;
}
