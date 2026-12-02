import React, { memo, useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { hs, ms, vs } from '@/utils/responsive';
import { brandRamp, neutral, parentRamp } from '@/theme/brandTokens';
import AppText from '@/components/AppText';
import { useReducedMotion } from '@/hooks/useReducedMotion';

export type PageLoaderVariant = 'home' | 'mart' | 'food' | 'pharma' | 'store' | 'default';

/**
 * Accent + status line per destination. Accents come from the brand ramps' `deep` shade: the
 * bright brand anchors fail contrast on white (Mart 1.63, Pharma 2.49, Food 2.80), so the loader
 * uses the dark end of each ramp instead of inventing a colour.
 */
const VARIANTS: Record<PageLoaderVariant, { accent: string; status: string }> = {
  home: { accent: parentRamp.base, status: 'Loading fresh picks...' },
  mart: { accent: brandRamp.MART.deep, status: 'Opening FA Mart...' },
  food: { accent: brandRamp.FOOD.deep, status: 'Finding kitchens near you...' },
  pharma: { accent: brandRamp.PHARMA.deep, status: 'Opening FA Pharma...' },
  store: { accent: parentRamp.base, status: 'Opening this store...' },
  default: { accent: parentRamp.base, status: 'Loading...' },
};

interface WhitePageLoaderProps {
  variant?: PageLoaderVariant;
  /** Overrides the variant's status line (sector names, store names). */
  status?: string;
}

const RING = ms(56);
const ARC = ms(56);

/**
 * Full-screen, pure-white route loader. One accent arc draws a full turn on the UI thread and one
 * soft dot pulses beneath it — transform/opacity only, no layout work, so it stays at 60fps while
 * the destination screen mounts. Reduce Motion drops to a static mark with the same status line.
 */
function WhitePageLoaderBase({ variant = 'default', status }: WhitePageLoaderProps) {
  const reduced = useReducedMotion();
  const spin = useSharedValue(0);
  const pulse = useSharedValue(0);
  const { accent, status: defaultStatus } = VARIANTS[variant];
  const label = status ?? defaultStatus;

  useEffect(() => {
    if (reduced) {
      spin.value = 0;
      pulse.value = 0;
      return;
    }
    spin.value = withRepeat(
      withTiming(360, { duration: 900, easing: Easing.inOut(Easing.cubic) }),
      -1,
      false,
    );
    pulse.value = withRepeat(
      withTiming(1, { duration: 900, easing: Easing.inOut(Easing.quad) }),
      -1,
      true,
    );
    return () => {
      cancelAnimation(spin);
      cancelAnimation(pulse);
    };
  }, [spin, pulse, reduced]);

  const arcStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${spin.value}deg` }] }));
  const dotStyle = useAnimatedStyle(() => ({
    opacity: 0.15 + pulse.value * 0.35,
    transform: [{ scaleX: 0.7 + pulse.value * 0.3 }],
  }));

  return (
    <View style={styles.screen} accessibilityRole="progressbar" accessibilityLabel={label}>
      <View style={styles.mark}>
        <View style={styles.ring} />
        <Animated.View style={[styles.arcWrap, arcStyle]} pointerEvents="none">
          <View style={[styles.arc, { borderTopColor: accent }]} />
        </Animated.View>
      </View>
      <Animated.View style={[styles.dot, { backgroundColor: accent }, dotStyle]} />
      <AppText style={styles.status}>{label}</AppText>
    </View>
  );
}

export const WhitePageLoader = memo(WhitePageLoaderBase);
export default WhitePageLoader;

interface RouteTransitionGateProps {
  /** True once the destination has its initial data (or an honest empty/error state). */
  isReady: boolean;
  /** Minimum time the white loader stays up, so a fast cache hit never flashes a blank frame. */
  minDurationMs?: number;
  /** When the read is slower than this, hand the loader off to the layout-matched skeleton. */
  maxLoaderMs?: number;
  variant?: PageLoaderVariant;
  status?: string;
  skeleton?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * Route transition gate. Keeps the pure-white loader over the destination until it has data:
 * - loader for at least `minDurationMs` (default 280ms) while the screen mounts and its prefetched
 *   read settles;
 * - at `maxLoaderMs` (default 950ms) it swaps to the layout-matched `skeleton`, so a slow read never
 *   leaves a bare spinner or an empty page;
 * - once `isReady`, the overlay cross-fades out over 180ms and the live screen is revealed.
 * Reduce Motion swaps without the fade.
 */
export function RouteTransitionGate({
  isReady,
  minDurationMs = 280,
  maxLoaderMs = 950,
  variant = 'default',
  status,
  skeleton,
  children,
}: RouteTransitionGateProps) {
  const reduced = useReducedMotion();
  const mountedAt = React.useRef(Date.now());
  const [phase, setPhase] = React.useState<'loader' | 'skeleton' | 'done'>('loader');
  const [overlayMounted, setOverlayMounted] = React.useState(true);
  const opacity = useSharedValue(1);

  // Reveal only after the minimum duration, so the loader feels intentional rather than a flash.
  useEffect(() => {
    if (!isReady || phase === 'done') return;
    const remaining = Math.max(0, minDurationMs - (Date.now() - mountedAt.current));
    const timer = setTimeout(() => setPhase('done'), remaining);
    return () => clearTimeout(timer);
  }, [isReady, phase, minDurationMs]);

  // Slow read: hand off from the loader to the destination's own skeleton at the ceiling.
  useEffect(() => {
    if (isReady || phase !== 'loader') return;
    const remaining = Math.max(0, maxLoaderMs - (Date.now() - mountedAt.current));
    const timer = setTimeout(() => setPhase('skeleton'), remaining);
    return () => clearTimeout(timer);
  }, [isReady, phase, maxLoaderMs]);

  useEffect(() => {
    if (phase !== 'done') return;
    if (reduced) {
      setOverlayMounted(false);
      return;
    }
    opacity.value = withTiming(0, { duration: 180, easing: Easing.out(Easing.quad) }, (finished) => {
      if (finished) runOnJS(setOverlayMounted)(false);
    });
  }, [phase, reduced, opacity]);

  const overlayStyle = useAnimatedStyle(() => ({ opacity: opacity.value }));

  return (
    <View style={styles.gate}>
      {children}
      {overlayMounted ? (
        <Animated.View
          style={[styles.overlay, overlayStyle]}
          pointerEvents={phase === 'done' ? 'none' : 'auto'}
        >
          {phase === 'skeleton' && skeleton ? (
            skeleton
          ) : (
            <WhitePageLoader variant={variant} status={status} />
          )}
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  gate: {
    flex: 1,
    backgroundColor: neutral.card,
  },
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: neutral.card,
  },
  screen: {
    flex: 1,
    backgroundColor: neutral.card,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: hs(32),
  },
  mark: {
    width: RING,
    height: RING,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ring: {
    position: 'absolute',
    width: RING,
    height: RING,
    borderRadius: RING / 2,
    borderWidth: ms(2),
    borderColor: neutral.border,
  },
  arcWrap: {
    width: ARC,
    height: ARC,
  },
  arc: {
    width: ARC,
    height: ARC,
    borderRadius: ARC / 2,
    borderWidth: ms(2),
    borderColor: 'transparent',
    borderTopColor: parentRamp.base,
  },
  dot: {
    marginTop: vs(18),
    width: ms(26),
    height: ms(3),
    borderRadius: ms(2),
    backgroundColor: parentRamp.base,
  },
  status: {
    marginTop: vs(14),
    fontSize: ms(13),
    lineHeight: ms(18),
    color: neutral.inkMuted,
    textAlign: 'center',
  },
});
