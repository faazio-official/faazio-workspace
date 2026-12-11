import type { TextStyle } from 'react-native';
import { ms } from '@/utils/responsive';
import { neutral, parentRamp } from './brandTokens';

/**
 * Shared design tokens. Colours still come from `brandTokens.ts`; this file
 * adds the pieces every screen was inventing (radii, touch targets, icon sizes
 * and the text roles).
 */

export const RADIUS = {
  xs: ms(4),
  sm: ms(8),
  md: ms(12),
  lg: ms(16),
  xl: ms(20),
  pill: 999,
} as const;

/**
 * Minimum interactive size. Raw dp on purpose: 44pt is a physical target and
 * must not shrink on small screens.
 */
export const TOUCH = {
  min: 44,
  icon: 44,
} as const;

export const ICON = {
  sm: 16,
  md: 20,
  lg: 24,
} as const;

/**
 * The text box inside a search pill (and the fake placeholder a tap-target bar
 * draws in place of an input). One recipe for every search bar so the placeholder
 * sits on the pill's centre line, level with the magnifier: the box keeps no
 * padding or height of its own — the pill's `alignItems: 'center'` does the
 * centring — and Android's extra font padding is dropped, because it is
 * asymmetric (larger above the baseline than below) and pushed the glyphs down
 * away from the icon. Every bar had tuned this by hand (a `vs(26)` height on the
 * search screen, `vs(10)` padding on a shop's offers list, the platform default
 * on the address search), so the placeholder sat at a different height on each
 * page and never exactly on the pill's centre.
 */
export const SEARCH_FIELD: TextStyle = {
  paddingVertical: 0,
  paddingHorizontal: 0,
  includeFontPadding: false,
  textAlignVertical: 'center',
};

/** Three text roles only. */
export const TEXT = {
  primary: neutral.ink,
  secondary: neutral.inkMuted,
  muted: neutral.inkSubtle,
  inverse: '#FFFFFF',
} as const;

export type TextTone = keyof typeof TEXT;

/**
 * Add-to-cart pill. One look on every product rail (Mart, Food, Pharma,
 * sponsored): Faazio Blue fill, bold white label, pill radius. The stepper that
 * replaces it reads the same blue so the control never changes colour on add.
 */
export const ADD_CONTROL = {
  background: parentRamp.base,
  border: parentRamp.base,
  text: parentRamp.onBase,
} as const;

/**
 * Shadow colour. Shadows are the one place a literal black is still correct
 * (they are not text or surfaces), so the value lives here instead of being
 * repeated across screens.
 */
export const SHADOW_COLOR = '#000000';

/**
 * Type scale. Sizes are in dp; 11 is the floor. Hierarchy comes from size and
 * colour, not from 800/900 weights.
 */
export const TYPE = {
  micro: { fontSize: ms(11), lineHeight: ms(15), fontWeight: '500' },
  caption: { fontSize: ms(13), lineHeight: ms(18), fontWeight: '400' },
  body: { fontSize: ms(15), lineHeight: ms(21), fontWeight: '400' },
  label: { fontSize: ms(14), lineHeight: ms(20), fontWeight: '500' },
  title: { fontSize: ms(20), lineHeight: ms(26), fontWeight: '600' },
  display: { fontSize: ms(28), lineHeight: ms(34), fontWeight: '600' },
} as const;

export type TextVariant = keyof typeof TYPE;