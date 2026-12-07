import React, { useEffect, useRef } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { ChevronUp, Minus, Plus } from 'lucide-react-native';
import { ms } from '@/utils/responsive';
import { DURATION, RE_EASE_ENTRANCE, RE_EASE_MOVE } from '@/theme/motion';
import { neutral } from '@/theme/brandTokens';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import AppText from '@/components/AppText';
import { availabilityA11y } from '@/lib/availability';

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
  /**
   * Shop outside its active hours (0155): the pill stays visible as a black, disabled Add — the
   * shopper sees the affordance but cannot add — and a stepper that already exists reads black and
   * stays disabled. Images behind it are greyscaled by the card.
   */
  closed?: boolean;
  /**
   * The item is outside its own IST selling window (0195). Same black, disabled Add as `closed`, but
   * the copy names when it reopens; cart and checkout refuse the line either way.
   */
  unavailable?: boolean;
  /** The server's next-window label ("Today, 4:00 PM") for the disabled Add's spoken copy. */
  unavailableAt?: string;
  /** Product name used to build the accessibility labels. */
  label: string;
  /**
   * The item has size / pack options, so the pill reads "Add ⌃": the caret tells the shopper this
   * one has a choice behind it instead of a single SKU. The tap still adds as it always did — the
   * affordance is a cue, and screen readers hear ", options available".
   */
  hasOptions?: boolean;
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
  closed = false,
  unavailable = false,
  unavailableAt,
  label,
  hasOptions = false,
  elevated = false,
  style,
}: AddToCartControlProps) {
  const expanded = quantity > 0;
  const reduceMotion = useReducedMotion();

  const stepWidth = compact ? ms(56) : ms(64);
  const height = compact ? ms(32) : ms(36);
  const iconSize = compact ? ms(12) : ms(13);
  // Square "Add" button with mild rounded corners (not a pill); the stepper keeps the same mild
  // radius and stays wide enough for `− qty +`. An item with options widens the square by the
  // caret's footprint instead of shrinking the label, so "Add ⌃" never wraps or clips.
  const caretSize = compact ? ms(10) : ms(11);
  const addSize = hasOptions ? height + caretSize * 0.9 : height;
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
  // A closed shop and a closed item render the same black, disabled affordance; only the spoken copy
  // differs (one is about the shop, one about the item's window).
  const blocked = closed || unavailable;
  const stepAccent = blocked ? neutral.ink : addedAccent ?? accent;
  const addTextColor = blocked ? neutral.card : solid ? onAccent : accent;
  const stepColor = blocked ? neutral.card : solid ? onAccent : stepAccent;
  const addDisabled = disabled || blocked;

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
            backgroundColor: closed ? neutral.ink : solid ? accent : neutral.card,
            borderColor: closed ? neutral.ink : accent,
          },
          elevated ? styles.floating : null,
          addStyle,
        ]}
      >
        <TouchableOpacity
          style={styles.fillCenter}
          onPress={onAdd}
          disabled={addDisabled}
          activeOpacity={0.85}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={
            closed
              ? `${label} is unavailable, the shop is closed`
              : unavailable
                ? availabilityA11y(label, unavailableAt)
                : hasOptions
                  ? `Add ${label} to cart, options available`
                  : `Add ${label} to cart`
          }
          accessibilityState={{ disabled: addDisabled }}
        >
          <View style={styles.addRow}>
            <AppText
              style={[styles.addText, { fontSize: compact ? ms(12) : ms(13), color: addTextColor }]}
            >
              Add
            </AppText>
            {hasOptions ? (
              <ChevronUp
                size={caretSize}
                color={addTextColor}
                strokeWidth={3}
                style={styles.caret}
                accessibilityElementsHidden
                importantForAccessibility="no"
              />
            ) : null}
          </View>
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
            backgroundColor: closed ? neutral.ink : solid ? stepAccent : neutral.card,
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
          disabled={addDisabled || !onIncrement}
          activeOpacity={0.7}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={`Add one more ${label}`}
          accessibilityState={{ disabled: addDisabled || !onIncrement }}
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
  /** Label + option caret sit side by side; the caret tight to the word, not centred in a gap. */
  addRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  caret: {
    marginLeft: -ms(1),
    marginTop: ms(1),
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
