import { getMenuSections } from '../utils/menuSections';
import type { SpecialDish } from '../types';

function dish(id: string, cuisine?: string): SpecialDish {
  return {
    id,
    dishName: `Dish ${id}`,
    restaurant: 'Paradise',
    price: 200,
    image: '',
    isVeg: true,
    description: '',
    ...(cuisine === undefined ? {} : { cuisine }),
  };
}

describe('getMenuSections', () => {
  it('groups dishes under their cuisine in first-seen order', () => {
    const sections = getMenuSections([
      dish('a', 'Biryani'),
      dish('b', 'Starters'),
      dish('c', 'Biryani'),
    ]);
    expect(sections.map((s) => s.title)).toEqual(['Biryani', 'Starters']);
    expect(sections[0].dishes.map((d) => d.id)).toEqual(['a', 'c']);
    expect(sections[1].dishes.map((d) => d.id)).toEqual(['b']);
  });

  it('keeps every dish exactly once', () => {
    const menu = [dish('a', 'Biryani'), dish('b', 'Starters'), dish('c', 'Biryani')];
    const total = getMenuSections(menu).reduce((n, s) => n + s.dishes.length, 0);
    expect(total).toBe(menu.length);
  });

  it('puts dishes with no cuisine in a trailing "Other dishes" section', () => {
    const sections = getMenuSections([dish('a'), dish('b', 'Desserts'), dish('c', '   ')]);
    expect(sections.map((s) => s.title)).toEqual(['Desserts', 'Other dishes']);
    expect(sections[1].dishes.map((d) => d.id)).toEqual(['a', 'c']);
  });

  it('returns no sections for an empty menu', () => {
    expect(getMenuSections([])).toEqual([]);
  });
});
