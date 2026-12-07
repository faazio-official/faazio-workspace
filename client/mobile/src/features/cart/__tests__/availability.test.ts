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
    expect(checkoutErrorMessage(409, 'item_unavailable', undefined, 'Poha')).toBe(
      'Poha is outside its selling hours right now. Remove it and try again.',
    );
    expect(checkoutErrorMessage(409, 'item_unavailable')).toBe(
      'An item in your cart is outside its selling hours right now. Remove it and try again.',
    );
  });

  it('keeps the existing codes working', () => {
    expect(checkoutErrorMessage(409, 'store_closed')).toMatch(/closed/i);
  });
});
