import { Dimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('screen');

const BASELINE_W = 375;
const BASELINE_H = 812;

export { SCREEN_W, SCREEN_H };

export function useTopInset(): number {
  return useSafeAreaInsets().top;
}

/** Bottom safe-area value reserved **once** by a standalone app root that pads its
 *  container (the delivery and seller partner roots, and iOS home indicator). The
 *  customer app root (`App.tsx`) is fully edge-to-edge and does NOT reserve it, so
 *  customer screens and bottom bars add `insets.bottom` to their own offsets
 *  instead. `Math.max(…, vs(8))` keeps a minimum strip on devices with no reported
 *  inset. */
export function useBottomInset(): number {
  return Math.max(useSafeAreaInsets().bottom, vs(8));
}

export function hs(n: number): number {
  return (n * SCREEN_W) / BASELINE_W;
}

export function vs(n: number): number {
  return (n * SCREEN_H) / BASELINE_H;
}

export function ms(n: number, factor = 0.5): number {
  return n + (hs(n) - n) * factor;
}

export function wp(pct: number): number {
  return (SCREEN_W * pct) / 100;
}

export function hp(pct: number): number {
  return (SCREEN_H * pct) / 100;
}

export const DOME_RADIUS = ms(44);
