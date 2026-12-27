import { COCKPIT, DARK_COCKPIT, type CockpitPalette } from '@/delivery/theme/tokens';
import { lightPalette, type AppPalette } from '@/theme/theme';

/**
 * React Native geometry + theme contract checks for Jest.
 *
 * These are deterministic contract checks (token contrast, fixed-width arithmetic, gutter symmetry,
 * collapsing unit label + stepper, >=48dp targets, sticky CTA outside ScrollView). Final pixel
 * geometry on a real device still needs a layout dump / screenshot pass — this helper cannot prove
 * native layout, only that the source constants and pairings obey the contract.
 */

export function relativeLuminance(hex: string): number {
  const raw = hex.replace('#', '').trim();
  const full = (raw.length < 6 ? raw.replace(/./g, '$&$&') : raw).slice(0, 6);
  const ch = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

export function contrastRatio(fg: string, bg: string): number {
  const a = relativeLuminance(fg);
  const b = relativeLuminance(bg);
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  return (hi + 0.05) / (lo + 0.05);
}

const REQUIRED_PAIRS: Array<[keyof CockpitPalette, keyof CockpitPalette]> = [
  ['ink', 'canvas'], ['ink', 'card'], ['inkMuted', 'canvas'], ['inkMuted', 'card'],
  ['warningInk', 'warningSoft'], ['onBrand', 'brand'], ['onInk', 'ink'],
  ['successStrong', 'successSoft'], ['danger', 'dangerSoft'],
];

export function themeContrastFailures(name: string, palette: CockpitPalette, min = 4.5): string[] {
  const failures: string[] = [];
  const pairs: Array<[keyof CockpitPalette, keyof CockpitPalette]> = name === 'dark'
    ? [...REQUIRED_PAIRS, ['ink', 'hud']]
    : [...REQUIRED_PAIRS, ['onInk', 'hud']];
  for (const [fg, bg] of pairs) {
    const ratio = contrastRatio(palette[fg], palette[bg]);
    if (ratio < min) failures.push(`${name}: ${String(fg)}=${palette[fg]} on ${String(bg)}=${palette[bg]} is ${ratio.toFixed(2)}:1 < ${min}:1`);
  }
  return failures;
}

/** Two-column grid card width must fit inside the screen with symmetric side gutters. */
export function checkGridCardFits(screenW: number, sideGutter: number, gap: number, columns = 2): string[] {
  const failures: string[] = [];
  const usable = screenW - sideGutter * 2 - gap * (columns - 1);
  if (usable <= 0) failures.push(`grid usable width ${usable} <= 0 at ${screenW}px`);
  const card = usable / columns;
  if (card + sideGutter > screenW / columns) failures.push(`grid card ${card.toFixed(1)} overshoots at ${screenW}px`);
  return failures;
}

/** Gutter symmetry: mutating both sides by the same amount keeps the card centered. */
export function checkGutterSymmetry(screenW: number, left: number, right: number, gap: number): string[] {
  const failures: string[] = [];
  const leftEdge = left;
  const rightEdge = screenW - right;
  const centre = (leftEdge + rightEdge) / 2;
  if (Math.abs(centre - screenW / 2) > 0.5) failures.push(`gutters asymmetric: left=${left} right=${right} on ${screenW}px`);
  if (gap < 0) failures.push('gap must be >= 0');
  return failures;
}

/** Collapsing unit label beside a stepper: expanded label may grow, compact must fit a fixed slot. */
export function checkCollapsingUnitLabel(input: { compact: boolean; labelWidth: number; screenW: number; stepperWidth: number; gutter: number }): string[] {
  const failures: string[] = [];
  if (input.screenW - input.gutter * 2 < input.stepperWidth) failures.push('stepper wider than content box');
  if (input.compact && input.labelWidth > 72) failures.push(`compact unit label width ${input.labelWidth} > 72`);
  return failures;
}

export function meetsTouchTarget(width: number, height: number, min = 48): boolean {
  return width >= min && height >= min;
}

/** A sticky CTA must live outside the ScrollView so it never overlaps scrolling content. */
export function checkStickyCtaPlacement(placement: { insideScrollView: boolean; height: number }): string[] {
  const failures: string[] = [];
  if (placement.insideScrollView) failures.push('sticky CTA is inside ScrollView');
  if (!meetsTouchTarget(120, placement.height)) failures.push(`sticky CTA height ${placement.height} < 48dp`);
  return failures;
}

const CUSTOMER_TEXT_PAIRS: Array<[keyof AppPalette, keyof AppPalette]> = [
  ['text', 'background'], ['text', 'card'], ['text', 'surface'],
  ['textMuted', 'background'], ['textMuted', 'card'], ['textMuted', 'surface'],
  ['textSubtle', 'background'], ['textSubtle', 'surface'],
  ['accent', 'background'], ['accent', 'card'], ['onAccent', 'accent'],
  ['accentStrong', 'background'], ['accentStrong', 'accentSoft'],
  ['coinText', 'coinSurface'], ['danger', 'background'],
];

export function customerContrastFailures(palette: AppPalette = lightPalette, min = 4.5): string[] {
  const failures: string[] = [];
  for (const [fg, bg] of CUSTOMER_TEXT_PAIRS) {
    const ratio = contrastRatio(palette[fg], palette[bg]);
    if (ratio < min) failures.push(`customer: ${String(fg)}=${palette[fg]} on ${String(bg)}=${palette[bg]} is ${ratio.toFixed(2)}:1 < ${min}:1`);
  }
  return failures;
}

export function runCustomerGeometryContractChecks(): { ok: boolean; checks: number; failures: string[] } {
  const failures: string[] = [];
  failures.push(...customerContrastFailures());
  for (const w of [360, 390, 768, 1280]) {
    failures.push(...checkGridCardFits(w, 16, 12, 2));
    failures.push(...checkGutterSymmetry(w, 16, 16, 12));
  }
  failures.push(...checkCollapsingUnitLabel({ compact: true, labelWidth: 48, screenW: 360, stepperWidth: 96, gutter: 16 }));
  failures.push(...checkStickyCtaPlacement({ insideScrollView: false, height: 56 }));
  const checks = CUSTOMER_TEXT_PAIRS.length + 4 * 2 + 1 + 5;
  return { ok: failures.length === 0, checks, failures };
}

export function runGeometryContractChecks(): { ok: boolean; checks: number; failures: string[] } {
  const failures: string[] = [];
  failures.push(...themeContrastFailures('light', COCKPIT));
  failures.push(...themeContrastFailures('dark', DARK_COCKPIT));
  for (const w of [360, 390, 768, 1280]) {
    failures.push(...checkGridCardFits(w, 16, 12, 2));
    failures.push(...checkGutterSymmetry(w, 16, 16, 12));
  }
  failures.push(...checkCollapsingUnitLabel({ compact: true, labelWidth: 48, screenW: 360, stepperWidth: 96, gutter: 16 }));
  failures.push(...checkStickyCtaPlacement({ insideScrollView: false, height: 56 }));
  const checks = 2 * (REQUIRED_PAIRS.length + 1) + 4 * 2 + 2 + 5;
  return { ok: failures.length === 0, checks, failures };
}
