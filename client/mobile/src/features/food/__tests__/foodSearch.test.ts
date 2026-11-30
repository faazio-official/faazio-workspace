import { dishMatchesQuery } from '../utils/foodSearch';
import type { SpecialDish } from '../types';

const dish: SpecialDish = {
  id: 'd1',
  dishName: 'Hyderabadi Chicken Biryani',
  dishNameTa: 'ஹைதராபாத் சிக்கன் பிரியாணி',
  restaurant: 'Paradise',
  price: 249,
  image: '',
  isVeg: false,
  description: 'Slow-cooked basmati with saffron',
  cuisine: 'Biryani',
};

describe('dishMatchesQuery', () => {
  it('matches everything for an empty query', () => {
    expect(dishMatchesQuery(dish, '')).toBe(true);
    expect(dishMatchesQuery(dish, '   ')).toBe(true);
  });

  it('matches a dish name case-insensitively', () => {
    expect(dishMatchesQuery(dish, 'biryani')).toBe(true);
    expect(dishMatchesQuery(dish, 'CHICKEN')).toBe(true);
  });

  it('matches restaurant, cuisine and description', () => {
    expect(dishMatchesQuery(dish, 'paradise')).toBe(true);
    expect(dishMatchesQuery(dish, 'saffron')).toBe(true);
  });

  it('matches the Tamil name', () => {
    expect(dishMatchesQuery(dish, 'பிரியாணி')).toBe(true);
  });

  it('does not match an unrelated query', () => {
    expect(dishMatchesQuery(dish, 'pizza')).toBe(false);
  });
});
