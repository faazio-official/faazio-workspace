import { brandRamp } from './brandTokens';

/**
 * Cart-pill palette. The common cart (main-app home) is the only teal anchor that is not a
 * sub-app brand: `#0F766E` keeps it distinguishable from Pharma's `#14B8A6` while staying in the
 * same family the user asked for. Sub-app pills take their own brand fill so a yellow mart pill
 * reads as mart at a glance.
 */
export const CART_PILL_TONES = {
  COMMON: {
    fill: '#0F766E',
    ink: '#FFFFFF',
    soft: 'rgba(255,255,255,0.16)',
    softInk: '#CCFBF1',
  },
  MART: {
    fill: brandRamp.MART.base,
    ink: brandRamp.MART.onBase,
    soft: 'rgba(15,23,42,0.08)',
    softInk: brandRamp.MART.deep,
  },
  FOOD: {
    fill: brandRamp.FOOD.base,
    ink: brandRamp.FOOD.onBase,
    soft: 'rgba(15,23,42,0.08)',
    softInk: brandRamp.FOOD.deep,
  },
  PHARMA: {
    fill: brandRamp.PHARMA.base,
    ink: brandRamp.PHARMA.onBase,
    soft: 'rgba(15,23,42,0.08)',
    softInk: brandRamp.PHARMA.deep,
  },
} as const;

export type CartPillTone = keyof typeof CART_PILL_TONES;
