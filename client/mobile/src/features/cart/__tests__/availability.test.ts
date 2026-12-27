import { availabilityA11y, availabilityFields, availabilityLabel, isOutsideWindow } from '@/lib/availability';
import { checkoutErrorMessage } from '../utils';

describe('availability helpers', () => {
  it('treats only an explicit false as out of window', () => {
    expect(isOutsideWindow({ isAvailableNow: false })).toBe(true);
    expect(isOutsideWindow({ isAvailableNow: true })).toBe(false);
    expect(isOutsideWindow({})).toBe(false);
    expect(isOutsideWindow(null)).toBe(false);
  });

  it('prefixes the server label without doubling the word', () => {
    expect(availabilityLabel('Today, 4:00 PM')).toBe('Available Today, 4:00 PM');
    expect(availabilityLabel(undefined)).toBe('Unavailable now');
    expect(availabilityLabel('  ')).toBe('Unavailable now');
  });

  it('speaks the reopening time for the disabled Add', () => {
    expect(availabilityA11y('Poha', 'Tomorrow, 7:00 AM')).toBe(
      'Poha is unavailable, available Tomorrow, 7:00 AM',
    );
    expect(availabilityA11y('Poha')).toBe('Poha is unavailable right now');
  });

  it('copies only the window fields the server sent', () => {
    expect(availabilityFields({ isAvailableNow: false, nextAvailableAt: 'Today, 4:00 PM' })).toEqual({
      isAvailableNow: false,
      nextAvailableAt: 'Today, 4:00 PM',
    });
    expect(availabilityFields({})).toEqual({});
  });
});

describe('checkoutErrorMessage for closed selling windows', () => {
  it('prefers the gateway message that names the item and its reopening', () => {
    expect(
      checkoutErrorMessage(409, 'item_unavailable', 'Poha is not available right now — it reopens Tomorrow, 7:00 AM'),
    ).toBe('Poha is not available right now — it reopens Tomorrow, 7:00 AM');
  });

  it('falls back to the item name when the gateway sends no message', () => {
    // 0213: an item outside its window reads "unavailable right now" — the shop may well be open,
    // so "outside its selling hours" misnamed the cause of the refusal.
    expect(checkoutErrorMessage(409, 'item_unavailable', undefined, 'Poha')).toBe(
      'Poha is unavailable right now. Remove it and try again.',
    );
    expect(checkoutErrorMessage(409, 'item_unavailable')).toBe(
      'An item in your cart is unavailable right now. Remove it and try again.',
    );
  });

  it('names the shop state behind a store_closed refusal', () => {
    // A pause, an hours-free shop and a kitchen that just stopped are three different problems for
    // the shopper, so the copy follows the row the cart already holds (0213).
    expect(checkoutErrorMessage(409, 'store_closed', undefined, undefined, { manualClosed: true })).toBe(
      'This store is temporarily paused. Try again when it reopens.',
    );
    expect(checkoutErrorMessage(409, 'store_closed', undefined, undefined, { isOpen: false })).toBe(
      'This store is outside its operating hours right now. Try again when it opens.',
    );
    // No row, or one that says nothing about the shop: the gateway's own copy, else a neutral line.
    expect(checkoutErrorMessage(409, 'store_closed')).toMatch(/stopped taking orders/i);
    expect(
      checkoutErrorMessage(409, 'store_closed', 'This shop is closed for the day.'),
    ).toBe('This shop is closed for the day.');
  });
});

describe('Wave 3 checkout errors', () => {
  it('prompts a vertical switch when checkout mixes sections', () => {
    const msg = checkoutErrorMessage(409, 'vertical_mix', undefined, undefined, undefined, 'food, pharma');
    expect(msg).toMatch(/food and pharma/i);
    expect(msg).toMatch(/switch|separately/i);
  });
  it('explains Rx online-only and minimum order value', () => {
    expect(checkoutErrorMessage(409, 'rx_online_only')).toMatch(/paid online/i);
    expect(checkoutErrorMessage(409, 'min_order_value', 'Add items worth 200 more.')).toBe(
      'Add items worth 200 more.',
    );
  });
});
