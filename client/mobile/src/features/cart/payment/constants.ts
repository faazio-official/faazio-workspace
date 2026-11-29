import { parentRamp } from '@/theme/brandTokens';
/** Shared colour tokens for the Payment Options screen. */
export const BRAND = {
  /** White screen background. */
  screenBg: '#FFFFFF',
  /** Ink / primary text. */
  ink: '#111827',
  /** Selected / pay accent. */
  green: '#12A34B',
  /** Add-new + promo accent. */
  orange: '#FF7A1A',
  /** Section titles. */
  section: '#374151',
  /** Subtle borders / separators. */
  border: '#EEF1F4',
  /** Destination dot / timeline. */
  blue: parentRamp.base,
} as const;
