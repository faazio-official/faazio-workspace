import React, { useEffect, useRef } from 'react';
import { StyleSheet, TouchableOpacity } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { Minus, Plus } from 'lucide-react-native';
import { ms } from '@/utils/responsive';
import { DURATION, RE_EASE_ENTRANCE, RE_EASE_MOVE } from '@/theme/motion';
import { neutral } from '@/theme/brandTokens';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import AppText from '@/components/AppText';

export type AddToCartVariant = 'solid' | 'outline';

export interface AddToCartControlProps {
  /** Current cart quantity. `0` shows the "Add" pill; `> 0` shows the stepper. */
  quantity: number;
  onAdd: () => void;
  onIncrement?: () => void;
  onDecrement?: () => void;
  /** Fill for the "Add" pill (solid) or its border/text (outline). */
  accent: string;
  /** Text/icon colour on a solid `accent`. Defaults to white. */
  onAccent?: string;
  /** Fill for the stepper once added. Defaults to `accent`. */
  addedAccent?: string;
  variant?: AddToCartVariant;
  /** Denser sizing for compact rail cards. */
  compact?: boolean;
  disabled?: boolean;
  /** Product name used to build the accessibility labels. */
  label: string;
  /**
   * Lift the pill off the card. Used when the control floats over the product image, so the shadow
   * sits on the blue fill itself instead of a backing plate behind it.
   */
  elevated?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * The one add-to-cart affordance: a sentence-case "Add" pill that morphs into a
 * `− qty +` stepper the moment the line exists. Both states share one fixed
 * footprint, so the price row never reflows; the swap is a cross-fade + scale on
 * the entrance curve (docs/UI_DESIGN_SYSTEM.md §3 Pass 9) and reduce-motion
 * flips it instantly.
 *
 * Performance contract: this component mounts once per card, so it registers exactly one shared
 * value (`progress`) and two animated styles. Touch feedback is `TouchableOpacity`'s native opacity
 * rather than a per-card press worklet, and there is no idle pulse — both used to add two more
 * shared values and two more styles per card on the UI thread.
 */
export function AddToCartControl({
  quantity,
  onAdd,
  onIncrement,
  onDecrement,
  accent,
  onAccent = neutral.card,
  addedAccent,
  variant = 'solid',
  compact = false,
  disabled = false,
  label,
  elevated = false,
  style,
}: AddToCartControlProps) {
  const expanded = quantity > 0;
  const reduceMotion = useReducedMotion();

  const stepWidth = compact ? ms(56) : ms(64);
  const height = compact ? ms(32) : ms(36);
  const iconSize = compact ? ms(12) : ms(13);
  // Square "Add" button with mild rounded corners (not a pill); the stepper keeps the same mild
  // radius and stays wide enough for `− qty +`.
  const addSize = height;
  const radius = ms(8);

  const progress = useSharedValue(expanded ? 1 : 0);
  const firstRender = useRef(true);

  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      progress.value = expanded ? 1 : 0;
      return;
    }
    if (reduceMotion) {
      progress.value = expanded ? 1 : 0;
      return;
    }
    progress.value = withTiming(expanded ? 1 : 0, {
      duration: expanded ? DURATION.menu : DURATION.exit,
      easing: expanded ? RE_EASE_ENTRANCE : RE_EASE_MOVE,
    });
  }, [expanded, reduceMotion, progress]);

  const addStyle = useAnimatedStyle(() => ({
    opacity: 1 - progress.value,
    transform: [{ scale: 1 - 0.1 * progress.value }],
  }));

  const stepperStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ scale: 0.9 + 0.1 * progress.value }],
  }));

  const solid = variant === 'solid';
  const stepAccent = addedAccent ?? accent;
  const addTextColor = solid ? onAccent : accent;
  const stepColor = solid ? onAccent : stepAccent;

  return (
    <Animated.View style={[styles.container, { width: stepWidth, height }, style]}>
      <Animated.View
        pointerEvents={expanded ? 'none' : 'auto'}
        accessibilityElementsHidden={expanded}
        importantForAccessibility={expanded ? 'no-hide-descendants' : 'auto'}
        style={[
          styles.layer,
          styles.addLayer,
          { width: addSize, height, borderRadius: radius },
          {
            backgroundColor: solid ? accent : neutral.card,
            borderColor: accent,
          },
          elevated ? styles.floating : null,
          addStyle,
        ]}
      >
        <TouchableOpacity
          style={styles.fillCenter}
          onPress={onAdd}
          disabled={disabled}
          activeOpacity={0.85}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={`Add ${label} to cart`}
          accessibilityState={{ disabled }}
        >
          <AppText
            style={[styles.addText, { fontSize: compact ? ms(12) : ms(13), color: addTextColor }]}
          >
            Add
          </AppText>
        </TouchableOpacity>
      </Animated.View>

      <Animated.View
        pointerEvents={expanded ? 'auto' : 'none'}
        accessibilityElementsHidden={!expanded}
        importantForAccessibility={expanded ? 'auto' : 'no-hide-descendants'}
        style={[
          styles.layer,
          styles.row,
          { width: stepWidth, height, borderRadius: radius },
          {
            backgroundColor: solid ? stepAccent : neutral.card,
            borderColor: stepAccent,
          },
          elevated ? styles.floating : null,
          stepperStyle,
        ]}
      >
        <TouchableOpacity
          style={styles.stepBtn}
          onPress={onDecrement}
          disabled={disabled || !onDecrement}
          activeOpacity={0.7}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={`Remove one ${label}`}
          accessibilityState={{ disabled: disabled || !onDecrement }}
        >
          <Minus size={iconSize} color={stepColor} strokeWidth={2.6} />
        </TouchableOpacity>

        <AppText style={[styles.qty, { fontSize: compact ? ms(12) : ms(13), color: stepColor }]}>
          {quantity > 0 ? quantity : 1}
        </AppText>

        <TouchableOpacity
          style={styles.stepBtn}
          onPress={onIncrement}
          disabled={disabled || !onIncrement}
          activeOpacity={0.7}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={`Add one more ${label}`}
          accessibilityState={{ disabled: disabled || !onIncrement }}
        >
          <Plus size={iconSize} color={stepColor} strokeWidth={2.6} />
        </TouchableOpacity>
      </Animated.View>
    </Animated.View>
  );
}

export default AddToCartControl;

const styles = StyleSheet.create({
  container: {
    alignSelf: 'flex-end',
  },
  layer: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  addLayer: {
    right: 0,
  },
  /** Shadow for a control that floats over an image; lives on the fill, not a backing plate. */
  floating: {
    shadowColor: neutral.ink,
    shadowOpacity: 0.22,
    shadowRadius: ms(6),
    shadowOffset: { width: 0, height: ms(2) },
    elevation: 5,
  },
  row: {
    flexDirection: 'row',
  },
  fillCenter: {
    flex: 1,
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
  },
  addText: {
    fontWeight: '800',
    letterSpacing: 0.2,
  },
  stepBtn: {
    flex: 1,
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
  },
  qty: {
    fontWeight: '600',
    minWidth: ms(12),
    textAlign: 'center',
  },
});
