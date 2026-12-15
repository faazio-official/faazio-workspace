import type { SduiHeaderTheme } from '@/services/api/sduiLayout';
import { neutral } from '@/theme/brandTokens';

/**
 * Header-theme resolution shared by every surface that paints the published `header_theme`
 * (Home's search bar, the Mart/Pharma sub-app header, the Food header strip). A surface with no
 * published theme keeps its own built-in colours: the helpers take the built-in value as the
 * fallback, so an unpublished scope renders exactly as it did before the theme was wired in.
 */

/**
 * True when a `#RRGGBB` colour is light enough to carry dark ink. Anything unparseable counts as
 * light, so a malformed value keeps the app's dark-ink default instead of painting white on white.
 */
export function isLightHex(hex: string): boolean {
  const value = hex.replace('#', '');
  if (value.length !== 6) return true;
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return true;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.55;
}

/**
 * The two stops of the header backdrop. A published theme paints its `background_hex` at both
 * stops, which keeps the band flat (the decorative circles and rounded bottom still come from the
 * header's own SVG); no theme keeps the built-in gradient untouched.
 */
export function headerBackdropGradient(
  gradient: [string, string],
  theme: SduiHeaderTheme | null | undefined,
): [string, string] {
  if (!theme) return gradient;
  return [theme.background_hex, theme.background_hex];
}

/** Ink for text and icons sitting on the header backdrop: white over a dark published colour. */
export function headerInk(
  fallback: string,
  theme: SduiHeaderTheme | null | undefined,
): string {
  if (!theme) return fallback;
  return isLightHex(theme.background_hex) ? fallback : neutral.card;
}

/** The search field's placeholder: the first published hint, else the app's own copy. */
export function headerSearchPlaceholder(
  fallback: string,
  theme: SduiHeaderTheme | null | undefined,
): string {
  const hint = theme?.search_placeholders?.[0];
  return hint && hint.trim().length > 0 ? hint : fallback;
}
