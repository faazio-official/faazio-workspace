import React, { memo, useEffect } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowRight, ShoppingCart } from 'lucide-react-native';
import AppText from '@/components/AppText';
import { countLabel } from '@/utils/cartScope';
import { CART_PILL_TONES, type CartPillTone } from '@/theme/cartPill';
import { FLOATING_NAV } from '@/theme/spacing';
import { hs, ms, vs } from '@/utils/responsive';

export type CartPillDock = 'tabs' | 'screen';

interface SectorCartPillProps {
  /** Total units in this pill's scope; the pill hides itself at 0. */
  count: number;
  tone: CartPillTone;
  onPress: () => void;
  /**
   * `tabs` lifts the pill clear of the floating bottom navbar (main-app tabs);
   * `screen` parks it in the bottom safe area of a full-screen sub-app route.
   */
  dock?: CartPillDock;
  /** Exact `bottom` in `tabs` dock — pass the hosting navbar's own height + gap. */
  lift?: number;
}

/**
 * Compact cart pill anchored to the bottom-right: teal for the common cart, the
 * sub-app's own brand fill inside Mart / Food / Pharma. It hugs its content
 * (icon + count + arrow) so it never stretches across the screen.
 */
const SectorCartPill = memo(function SectorCartPill({
  count,
  tone,
  onPress,
  dock = 'screen',
  lift,
}: SectorCartPillProps) {
  const insets = useSafeAreaInsets();
  const colors = CART_PILL_TONES[tone];
  const scale = useSharedValue(1);

  useEffect(() => {
    if (count <= 0) return;
    scale.value = withSequence(withTiming(1.04, { duration: 110 }), withSpring(1, { damping: 14 }));
  }, [count, scale]);

  const bumpStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  if (count <= 0) return null;

  const bottom =
    dock === 'tabs'
      ? lift ?? FLOATING_NAV.GAP + FLOATING_NAV.BAR_H + insets.bottom + vs(10)
      : insets.bottom + vs(14);

  return (
    <Animated.View style={[styles.wrap, { bottom }, bumpStyle]} pointerEvents="box-none">
      <TouchableOpacity
        style={[styles.pill, { backgroundColor: colors.fill }]}
        onPress={onPress}
        activeOpacity={0.9}
        accessibilityRole="button"
        accessibilityLabel={`${count} ${count === 1 ? 'item' : 'items'} in cart. View cart`}
      >
        <View style={[styles.iconWrap, { backgroundColor: colors.soft }]}>
          <ShoppingCart color={colors.ink} size={ms(16)} />
        </View>
        <AppText style={[styles.count, { color: colors.ink }]} numberOfLines={1}>
          {countLabel(count)}
        </AppText>
        <AppText style={[styles.cta, { color: colors.ink }]} numberOfLines={1}>
          Order Now
        </AppText>
        <ArrowRight color={colors.ink} size={ms(15)} />
      </TouchableOpacity>
    </Animated.View>
  );
});

export default SectorCartPill;

/** Compact pill metrics — deliberately smaller than FLOATING_NAV.BAR_H so it reads as a chip. */
const PILL_H = vs(44);
const PILL_ICON = vs(32);

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    right: FLOATING_NAV.MARGIN,
    zIndex: 40,
    alignItems: 'flex-end',
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(6),
    height: PILL_H,
    paddingLeft: hs(5),
    paddingRight: hs(13),
    borderRadius: PILL_H / 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 12,
    elevation: 8,
  },
  iconWrap: {
    width: PILL_ICON,
    height: PILL_ICON,
    borderRadius: PILL_ICON / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  count: {
    fontSize: ms(15),
    fontWeight: '800',
    letterSpacing: 0.2,
  },
  cta: {
    fontSize: ms(13),
    fontWeight: '700',
    letterSpacing: 0.2,
  },
});
