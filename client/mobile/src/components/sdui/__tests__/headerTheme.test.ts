import type { SduiHeaderTheme } from '@/services/api/sduiLayout';
import { brandTokens, neutral, parentRamp } from '@/theme/brandTokens';
import {
  headerBackdropGradient,
  headerInk,
  headerSearchPlaceholder,
  isLightHex,
} from '../headerTheme';

// Real token values, so the test pins the pairings the app actually ships: Mart's bright band with
// dark ink, its white search pill, and the Home hub blue that must flip the ink to white.
const MART_GRADIENT = brandTokens.MART.headerGradient;
const MART_INK = brandTokens.MART.accent;
const MART_THEME: SduiHeaderTheme = {
  background_hex: brandTokens.MART.badgeBg,
  search_bar_bg_hex: neutral.card,
  status_bar_style: 'dark',
};
const HUB_BLUE = parentRamp.base;

describe('isLightHex', () => {
  it('reads a bright brand band as light and a dark authored colour as dark', () => {
    expect(isLightHex(brandTokens.MART.badgeBg)).toBe(true);
    expect(isLightHex(neutral.card)).toBe(true);
    expect(isLightHex(HUB_BLUE)).toBe(false);
  });

  it('treats a malformed value as light so dark ink stays the default', () => {
    expect(isLightHex('maroon')).toBe(true);
    expect(isLightHex('#12')).toBe(true);
  });
});

describe('headerBackdropGradient', () => {
  it('keeps the built-in gradient when no theme is published', () => {
    expect(headerBackdropGradient(MART_GRADIENT, null)).toBe(MART_GRADIENT);
    expect(headerBackdropGradient(MART_GRADIENT, undefined)).toBe(MART_GRADIENT);
  });

  it('paints the published colour at both stops so the band stays flat', () => {
    expect(
      headerBackdropGradient(MART_GRADIENT, { ...MART_THEME, background_hex: HUB_BLUE }),
    ).toEqual([HUB_BLUE, HUB_BLUE]);
  });
});

describe('headerInk', () => {
  it('keeps the built-in ink with no theme or on a light published header', () => {
    expect(headerInk(MART_INK, null)).toBe(MART_INK);
    expect(headerInk(MART_INK, MART_THEME)).toBe(MART_INK);
  });

  it('flips to white on a dark published header', () => {
    expect(headerInk(MART_INK, { ...MART_THEME, background_hex: HUB_BLUE })).toBe(neutral.card);
  });
});

describe('headerSearchPlaceholder', () => {
  it('falls back to the app copy when no hint is published', () => {
    expect(headerSearchPlaceholder('Search products in Mart...', MART_THEME)).toBe(
      'Search products in Mart...',
    );
    expect(headerSearchPlaceholder('Search products in Mart...', null)).toBe(
      'Search products in Mart...',
    );
  });

  it('uses the first published hint', () => {
    expect(
      headerSearchPlaceholder('Search products in Mart...', {
        ...MART_THEME,
        search_placeholders: ['Milk', 'Ghee'],
      }),
    ).toBe('Milk');
  });
});
