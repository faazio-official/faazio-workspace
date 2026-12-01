import React, { useCallback, useRef } from 'react';
import { NativeModules, StyleSheet, View, Platform, Text } from 'react-native';
import { SplashWordmarkReveal } from '@/components/SplashWordmarkReveal';
import { parentRamp } from '@/theme/brandTokens';

/** Android-only bridge that releases the native splash hold. Absent on iOS. */
type SplashNativeModule = { hideNativeSplash?: () => void };
const splashNative = (NativeModules as { SplashModule?: SplashNativeModule }).SplashModule;

/**
 * Layer-2 must render the wordmark at the same optical size as the native
 * layer-1 splash, or the handoff visibly jumps.
 *
 * Layer 1 shows the square "Fa" brand mark (`adaptive-icon.png`) on a 288dp
 * canvas, scaled so its cap-height matches the leading "Fa" of the wordmark
 * below (`scripts/generate-splash-logo.py`). Layer 2 therefore renders the
 * wordmark at the pre-reveal 220dp width: its viewBox is 2171×724, so the box is
 * ~73.4dp tall and the "F" glyph spans 567.1/724 of that → a ~57.5dp cap-height,
 * identical to the native mark. Both layers centre the same-size "Fa".
 */
const WORDMARK_VIEW_W = 2171;
const WORDMARK_VIEW_H = 724;
/** Shared with `scripts/generate-splash-logo.py` (native "Fa" mark height). */
const ROYAL_LOGO_W = 220;
const ROYAL_LOGO_H = ROYAL_LOGO_W * (WORDMARK_VIEW_H / WORDMARK_VIEW_W);

/**
 * Bottom credit line. This is the single owner of the "Product of FA CREATORS"
 * credit on Android — the native splash draws only the wordmark, because a baked
 * bitmap cannot be shown without the platform stretching it into a
 * WindowManager-Shell-sized box (which distorted the text). The metrics mirror
 * the iOS storyboard label (one medium run, 0.3 tracking, 90% white) so the
 * credit looks the same on every platform.
 *
 * The credit is deliberately a *quiet caption*: at 10dp Roboto/System Medium it
 * measures ~121dp, i.e. ~0.71× the ~170dp wordmark ink. At the earlier 12dp it
 * measured ~144dp (0.85× the ink) and a wide baked-font native layer ran ~198dp
 * — wider than the wordmark itself, which read as a size mismatch. Keep this
 * value in lockstep with `pointSize` in `ios/Faazio/SplashScreen.storyboard`.
 */
const CREDIT_TEXT = 'Product of FA CREATORS';
const CREDIT_FONT_SIZE = 10;
const CREDIT_TRACKING = 0.3;
const CREDIT_OPACITY = 230 / 255;
/**
 * Matches the iOS storyboard's 56pt inset and, on Android API 31+, the platform's
 * 60dp branding margin where a native credit would otherwise have sat.
 */
const CREDIT_BOTTOM_INSET =
  Platform.OS === 'android' &&
  typeof Platform.Version === 'number' &&
  Platform.Version >= 31
    ? 60
    : 56;

/**
 * The single splash surface: the branded Faazio wordmark on Faazio blue with the
 * bottom credit (no spinner). Used for the cold-start gate and as the Suspense
 * fallback while a lazily-imported screen's chunk evaluates, so the app never
 * flashes a neutral white/logo/spinner screen between native launch, startup
 * hydration and the first route.
 */
export function SplashFallback() {
  // Release the native launch splash only once: its keep-on-screen condition is a single global
  // flag in MainActivity, so a re-mount (e.g. a later Suspense fallback) must not re-trigger it.
  const releasedRef = useRef(false);

  // The native splash may only be dismissed once this branded surface is actually committed to
  // screen. `onLayout` runs after the first layout pass; one rAF lets that #1627E9 + "Fa" frame be
  // presented before layer 1 is released, so the handoff has no intermediate blank frame.
  const handleLayout = useCallback(() => {
    if (releasedRef.current) return;
    releasedRef.current = true;
    requestAnimationFrame(() => splashNative?.hideNativeSplash?.());
  }, []);

  return (
    <View style={[styles.container, styles.royalContainer]} onLayout={handleLayout}>
      <View style={styles.royalLogoBox}>
        <SplashWordmarkReveal width={ROYAL_LOGO_W} height={ROYAL_LOGO_H} />
      </View>
      <Text style={styles.royalCredit}>{CREDIT_TEXT}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  royalContainer: {
    backgroundColor: parentRamp.base,
  },
  /**
   * Explicit numeric box so the reveal's SVG viewBox (0 0 2171 724) maps 1:1
   * onto the wordmark ink; the old Image relied on this to avoid falling back
   * to the asset's intrinsic 2171px width and center-cropping to "az".
   */
  royalLogoBox: {
    width: ROYAL_LOGO_W,
    height: ROYAL_LOGO_H,
  },
  /**
   * One line of type anchored at the platform's credit inset. The metrics match
   * the iOS storyboard label (single medium run, 10dp, 0.3 tracking, 90% white),
   * so the credit looks identical on Android and iOS.
   */
  royalCredit: {
    position: 'absolute',
    bottom: CREDIT_BOTTOM_INSET,
    left: 0,
    right: 0,
    textAlign: 'center',
    fontSize: CREDIT_FONT_SIZE,
    fontWeight: '500',
    letterSpacing: CREDIT_TRACKING,
    color: parentRamp.onBase,
    opacity: CREDIT_OPACITY,
  },
});
