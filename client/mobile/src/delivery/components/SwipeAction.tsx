import React, { useCallback, useMemo, useState } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { ArrowRight, Check } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { type CockpitPalette, CT_RADIUS, CT_TYPE } from '../theme/tokens';
import { useCockpitColors } from '../theme/themeStore';
import { ms } from '@/utils/responsive';

const THUMB = ms(52);
const PAD = ms(4);

interface Props {
  label: string;
  onConfirm: () => void;
  disabled?: boolean;
  /** Reason shown when the slider is locked (e.g. "Confirm package first"). */
  disabledReason?: string;
  tone?: 'brand' | 'success' | 'danger';
}

/**
 * Native swipe-to-confirm. The thumb must travel at least 80% of the track before the action
 * fires; an early release springs back. Uses gesture-handler + reanimated so the gesture stays on
 * the UI thread and the spring never drops frames.
 */
export function SwipeAction({ label, onConfirm, disabled = false, disabledReason, tone = 'brand' }: Props) {
  const C = useCockpitColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const offset = useSharedValue(0);
  const startX = useSharedValue(0);
  const limit = useSharedValue(1);
  const [trackWidth, setTrackWidth] = useState(0);

  const fire = useCallback(() => {
    if (!disabled) onConfirm();
  }, [disabled, onConfirm]);

  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const width = event.nativeEvent.layout.width;
      setTrackWidth(width);
      limit.value = Math.max(1, width - THUMB - PAD * 2);
    },
    [limit],
  );

  const pan = Gesture.Pan()
    .enabled(!disabled)
    .activeOffsetX([-12, 12])
    .failOffsetY([-24, 24])
    .onBegin(() => {
      startX.value = offset.value;
    })
    .onUpdate((event) => {
      const next = startX.value + event.translationX;
      offset.value = Math.max(0, Math.min(limit.value, next));
    })
    .onEnd(() => {
      if (offset.value >= limit.value * 0.8) {
        runOnJS(fire)();
      }
      offset.value = withSpring(0, { damping: 20, stiffness: 220 });
    });

  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: offset.value }],
  }));
  const checkStyle = useAnimatedStyle(() => ({
    opacity: offset.value >= limit.value * 0.8 ? 1 : 0,
  }));
  const arrowStyle = useAnimatedStyle(() => ({
    opacity: offset.value >= limit.value * 0.8 ? 0 : 1,
  }));

  const fill = disabled
    ? C.canvas
    : tone === 'success'
      ? C.successSoft
      : tone === 'danger'
        ? C.dangerSoft
        : C.brandSoft;
  const fg = disabled
    ? C.inkSubtle
    : tone === 'success'
      ? C.success
      : tone === 'danger'
        ? C.danger
        : C.brand;

  return (
    <View
      style={[styles.track, { backgroundColor: fill }]}
      onLayout={onLayout}
      accessibilityRole="button"
      accessibilityLabel={disabled ? (disabledReason ?? label) : label}
    >
      <AppText style={[styles.label, { color: disabled ? C.inkSubtle : fg }]} numberOfLines={1}>
        {disabled ? (disabledReason ?? label) : label}
      </AppText>
      {trackWidth > 0 ? (
        <GestureDetector gesture={pan}>
          <Animated.View
            style={[
              styles.thumb,
              { backgroundColor: disabled ? C.inkSubtle : fg },
              thumbStyle,
            ]}
          >
            <Animated.View style={[styles.icon, arrowStyle]}>
              <ArrowRight size={ms(20)} color={C.onBrand} strokeWidth={2.4} />
            </Animated.View>
            <Animated.View style={[styles.icon, checkStyle]}>
              <Check size={ms(20)} color={C.onBrand} strokeWidth={2.6} />
            </Animated.View>
          </Animated.View>
        </GestureDetector>
      ) : null}
    </View>
  );
}

const makeStyles = (C: CockpitPalette) => StyleSheet.create({
  track: {
    height: THUMB + PAD * 2,
    borderRadius: CT_RADIUS.lg,
    justifyContent: 'center',
    overflow: 'hidden',
    paddingHorizontal: PAD,
  },
  label: {
    ...CT_TYPE.strong,
    textAlign: 'center',
    paddingLeft: THUMB * 0.7,
  },
  thumb: {
    position: 'absolute',
    left: PAD,
    top: PAD,
    width: THUMB,
    height: THUMB,
    borderRadius: CT_RADIUS.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  icon: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
});
