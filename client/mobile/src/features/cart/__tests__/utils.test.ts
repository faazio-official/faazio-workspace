import { computeTotals } from '../utils';
import { restaurantCartCount } from '@/utils/cartScope';
import type { CartItem } from '@/state/cartStore';

function item(overrides: Partial<CartItem> = {}): CartItem {
  return { id: 'd1', name: 'Dish', price: 100, quantity: 1, emoji: 'dining', ...overrides };
}

describe('computeTotals with add-ons', () => {
  it('adds the per-unit add-on price to the subtotal', () => {
    const totals = computeTotals([item({ quantity: 2, addonPrice: 20 })], 0, 'PICKUP');
    expect(totals.subtotal).toBe(240);
    expect(totals.finalTotal).toBe(240);
  });

  it('applies a discount after including add-ons', () => {
    const totals = computeTotals([item({ quantity: 2, addonPrice: 20 })], 40, 'PICKUP');
    expect(totals.subtotal).toBe(240);
    expect(totals.finalTotal).toBe(200);
  });

  it('keeps plain lines unchanged', () => {
    const totals = computeTotals([item({ quantity: 3 })], 0, 'PICKUP');
    expect(totals.subtotal).toBe(300);
  });
});

describe('restaurantCartCount', () => {
  it('counts a server-hydrated line that carries storeId but no restaurantId', () => {
    // cartStore.hydrate rebuilds remote lines from the gateway row: category + storeId,
    // never the legacy restaurantId tag. The restaurant pill used to read 0 for these.
    const hydrated = item({
      id: 'd-hydrated',
      quantity: 2,
      category: 'FOOD',
      storeId: 'r1',
      restaurantId: undefined,
    });
    expect(restaurantCartCount([hydrated], 'r1')).toBe(2);
  });

  it('counts legacy restaurant-tagged lines and ignores other restaurants', () => {
    const legacy = item({ id: 'd-legacy', quantity: 1, category: 'FOOD', restaurantId: 'r1' });
    const other = item({ id: 'd-other', quantity: 4, category: 'FOOD', storeId: 'r2' });
    expect(restaurantCartCount([legacy, other], 'r1')).toBe(1);
  });

  it('combines hydrated and freshly added lines into one pill count', () => {
    const hydrated = item({ id: 'a', quantity: 2, category: 'FOOD', storeId: 'r1' });
    const fresh = item({
      id: 'b',
      quantity: 3,
      category: 'FOOD',
      storeId: 'r1',
      restaurantId: 'r1',
    });
    expect(restaurantCartCount([hydrated, fresh], 'r1')).toBe(5);
  });
});
