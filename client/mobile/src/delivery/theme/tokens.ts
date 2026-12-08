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
  canvas: '#F8F9FC',
  card: '#FFFFFF',
  border: '#E2E8F0',
  hairline: '#E2E8F0',

  brand: '#1627E9',
  brandSoft: '#EEF2FF',
  brandDeep: '#0B166F',
  onBrand: '#FFFFFF',

  success: '#16A34A',
  successSoft: '#ECFDF5',
  successStrong: '#15803D',

  warning: '#D97706',
  warningSoft: '#FFFBEB',

  danger: '#DC2626',
  dangerSoft: '#FEF2F2',

  /** Persistent active-order HUD and the dark on-route surface. */
  hud: '#14532D',
  hudSoft: '#DCFCE7',

  ink: '#0F172A',
  inkMuted: '#64748B',
  inkSubtle: '#94A3B8',

  shadow: '#0F172A',
} as const;

export const CT_RADIUS = {
  sm: ms(8),
  md: ms(12),
  lg: ms(16),
  xl: ms(22),
  pill: 999,
} as const;

export const CT_SPACE = {
  screen: hs(16),
  section: vs(20),
  item: vs(12),
  tight: vs(6),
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

/** Shared elevation. Subtle by contract: `shadowOpacity 0.06`, `shadowRadius 8`. */
export const CT_SHADOW = {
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
  warning: { fg: '#92400E', bg: COCKPIT.warning, soft: COCKPIT.warningSoft },
  danger: { fg: COCKPIT.danger, bg: COCKPIT.danger, soft: COCKPIT.dangerSoft },
  neutral: { fg: COCKPIT.inkMuted, bg: COCKPIT.inkSubtle, soft: COCKPIT.canvas },
};
