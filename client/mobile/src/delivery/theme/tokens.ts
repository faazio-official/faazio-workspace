import type { TextStyle } from 'react-native';
import { resolveFontFamily } from '@/theme/fonts';
import { ms, hs, vs } from '@/utils/responsive';

/**
 * Rider cockpit design tokens.
 *
 * One token home for the Swiggy/Zomato-grade rider shell. Screens resolve every colour, radius and
 * numeric style from here — never a raw hex in a screen. The values mirror the finalized rider
 * design system: cool canvas, white cards with a hairline border, one cobalt accent, emerald for
 * money/online and the dark-green navigation HUD.
 */
export const COCKPIT = {
  canvas: '#F5F5F5',
  card: '#FFFFFF',
  border: '#E5E7EB',
  hairline: '#E5E7EB',

  brand: '#1D61E7',
  brandSoft: '#EEF4FF',
  brandDeep: '#1E40AF',
  onBrand: '#FFFFFF',

  success: '#0C831F',
  successSoft: '#ECFDF3',
  successStrong: '#0B6B19',

  warning: '#F59E0B',
  warningSoft: '#FFFBEB',
  warningInk: '#92400E',

  danger: '#B91C1C',
  dangerSoft: '#FEECEC',

  /** Persistent active-order HUD and the dark on-route surface. */
  hud: '#1C212B',
  hudSoft: '#EEEEEE',
  inset: '#EEEEEE',

  ink: '#1C212B',
  /** Text/icon colour that sits on an `ink` background (contrast-safe in both themes). */
  onInk: '#FFFFFF',
  inkMuted: '#5B6472',
  inkSubtle: '#9CA3AF',

  shadow: '#0F172A',

  /** Reference surface accents: promo cards, route corridor, locked controls. */
  navy: '#181E2B',
  blueCard: '#1E40AF',
  slate: '#1C212B',
  route: '#1E88E5',
  amber: '#FACC15',
  locked: '#9CA3AF',
  lockedBg: '#E5E7EB',
} as const;

export type CockpitPalette = { -readonly [K in keyof typeof COCKPIT]: string };

/** Cohesive low-contrast slate/navy variant used when the persisted Dark theme toggle is on. */
export const DARK_COCKPIT: CockpitPalette = {
  canvas: '#000000',
  card: '#121212',
  border: '#262626',
  hairline: '#262626',

  brand: '#60A5FA',
  brandSoft: '#1C1C1C',
  brandDeep: '#1E3A8A',
  onBrand: '#000000',

  success: '#22C55E',
  successSoft: '#1C1C1C',
  successStrong: '#4ADE80',

  warning: '#FBBF24',
  warningSoft: '#1C1C1C',
  warningInk: '#FCD34D',
  inset: '#1C1C1C',

  danger: '#F87171',
  dangerSoft: '#1C1C1C',

  hud: '#121212',
  hudSoft: '#1C1C1C',

  ink: '#F5F5F5',
  /** On the light `ink` surface in dark mode the label must be dark, not white. */
  onInk: '#000000',
  inkMuted: '#A3A3A3',
  inkSubtle: '#737373',

  shadow: '#000000',

  navy: '#121212',
  blueCard: '#1E3A8A',
  slate: '#1C1C1C',
  route: '#38BDF8',
  amber: '#FBBF24',
  locked: '#737373',
  lockedBg: '#262626',
};

export const CT_RADIUS = {
  sm: ms(8),
  md: ms(12),
  lg: ms(16),
  xl: ms(22),
  pill: 999,
} as const;

/** 8pt/4pt spatial grid: every gap, padding and inset in the delivery UI uses one of these. */
export const CT_GRID = {
  0: 0,
  4: 4,
  8: 8,
  12: 12,
  16: 16,
  20: 20,
  24: 24,
  32: 32,
} as const;

/** Single outer horizontal keyline for every delivery screen (never double-padded in a box). */
export const CT_KEYLINE = 20;

/** Tight gap inside a group vs generous gap between groups (Gestalt proximity, no boxes). */
export const CT_PROXIMITY = { tight: 6, group: 8, section: 28 } as const;

export const CT_SPACE = {
  screen: CT_KEYLINE,
  section: CT_PROXIMITY.section,
  item: CT_GRID[12],
  tight: CT_PROXIMITY.tight,
} as const;

/** Tabular numerals: every timer, distance and ₹ amount uses one numeral width. */
export const NUMERAL: TextStyle = { fontVariant: ['tabular-nums'] } as TextStyle;

const FAMILY = {
  regular: resolveFontFamily('400'),
  medium: resolveFontFamily('500'),
  semibold: resolveFontFamily('600'),
};

/** Type scale. Hierarchy comes from size + colour, never from 700–900 weights. */
export const CT_TYPE = {
  micro: { fontFamily: FAMILY.medium, fontSize: ms(11), lineHeight: ms(15), ...NUMERAL },
  caption: { fontFamily: FAMILY.regular, fontSize: ms(12), lineHeight: ms(17) },
  label: { fontFamily: FAMILY.medium, fontSize: ms(13), lineHeight: ms(19) },
  body: { fontFamily: FAMILY.regular, fontSize: ms(14), lineHeight: ms(20) },
  strong: { fontFamily: FAMILY.semibold, fontSize: ms(14), lineHeight: ms(20) },
  title: { fontFamily: FAMILY.semibold, fontSize: ms(18), lineHeight: ms(24) },
  hero: { fontFamily: FAMILY.semibold, fontSize: ms(26), lineHeight: ms(32), ...NUMERAL },
  display: { fontFamily: FAMILY.semibold, fontSize: ms(34), lineHeight: ms(40), ...NUMERAL },
  timer: { fontFamily: FAMILY.semibold, fontSize: ms(15), lineHeight: ms(20), ...NUMERAL },
  code: { fontFamily: FAMILY.semibold, fontSize: ms(26), lineHeight: ms(32), ...NUMERAL },
} as const;

/**
 * Elevation is reserved for floating overlays only: map header pills/buttons, the GPS recenter
 * FAB, the rounded-top Feed bottom sheet and modal sheets. Stacked content uses zero shadows and
 * zero borders — separation comes from whitespace, tonal bands and inset hairlines.
 */
export const CT_FLOAT_SHADOW = {
  shadowColor: COCKPIT.shadow,
  shadowOpacity: 0.16,
  shadowRadius: 12,
  shadowOffset: { width: 0, height: 4 },
  elevation: 8,
} as const;

/** Minimum touch target (Fitts's law) for every interactive control in the delivery UI. */
export const CT_TOUCH = 48 as const;

/**
 * Legacy elevation token. Only `floating` may be used in shipping delivery screens; `card` and
 * `raised` are kept for compile compatibility with non-shipping reference usage and must not be
 * applied to stacked content sections.
 */
export const CT_SHADOW = {
  floating: CT_FLOAT_SHADOW,
  card: {
    shadowColor: COCKPIT.shadow,
    shadowOpacity: 0.06,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 2,
  },
  raised: {
    shadowColor: COCKPIT.shadow,
    shadowOpacity: 0.14,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
} as const;

export type CockpitTone = 'brand' | 'success' | 'warning' | 'danger' | 'neutral';

export const CT_TONE: Record<CockpitTone, { fg: string; bg: string; soft: string }> = {
  brand: { fg: COCKPIT.brand, bg: COCKPIT.brand, soft: COCKPIT.brandSoft },
  success: { fg: COCKPIT.successStrong, bg: COCKPIT.success, soft: COCKPIT.successSoft },
  warning: { fg: COCKPIT.warningInk, bg: COCKPIT.warning, soft: COCKPIT.warningSoft },
  danger: { fg: COCKPIT.danger, bg: COCKPIT.danger, soft: COCKPIT.dangerSoft },
  neutral: { fg: COCKPIT.inkMuted, bg: COCKPIT.inkSubtle, soft: COCKPIT.canvas },
};
