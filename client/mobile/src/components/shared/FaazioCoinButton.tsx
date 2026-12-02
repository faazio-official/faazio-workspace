import React, { memo, useId } from 'react';
import { StyleSheet, TouchableOpacity } from 'react-native';
import Svg, {
  Defs,
  RadialGradient,
  Stop,
  Circle,
  Text as SvgText,
} from 'react-native-svg';
import { brandRamp, parentRamp } from '@/theme/brandTokens';

/**
 * The Faazio Coins door that sits beside the search field on every shopping
 * home (hub, Food, Mart, Pharma). Art reuses the coins promo plate: midnight
 * navy token with the gold rupee coin, so the button reads as the same
 * currency wherever it appears, on a blue, white, yellow or teal header.
 */

const NAVY_TOP = parentRamp.deep;
const NAVY_BOTTOM = parentRamp.base;
const GOLD_LIGHT = brandRamp.MART.baseLift;
const GOLD = brandRamp.MART.base;
const GOLD_DEEP = brandRamp.MART.deep;

/** Icon is drawn against the promo art's 44px reference box. */
const BOX = 44;
const COIN_R = 13.2;

interface FaazioCoinButtonProps {
  onPress: () => void;
  /** Square edge length. 44 or more clears the touch-target minimum on its own. */
  size?: number;
}

function FaazioCoinButton({ onPress, size = 44 }: FaazioCoinButtonProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const radius = Math.round(size * 0.32);
  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.86}
      accessibilityRole="button"
      accessibilityLabel="Faazio Coins"
      accessibilityHint="Opens your Faazio Coins and rewards"
      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
      style={[
        styles.button,
        { width: size, height: size, borderRadius: radius, backgroundColor: NAVY_TOP },
      ]}
    >
      <Svg width={size} height={size} viewBox={`0 0 ${BOX} ${BOX}`}>
        <Defs>
          <RadialGradient id={`coinFace${uid}`} cx="0.36" cy="0.3" r="0.85">
            <Stop offset="0" stopColor={GOLD_LIGHT} />
            <Stop offset="0.55" stopColor={GOLD} />
            <Stop offset="1" stopColor={GOLD_DEEP} />
          </RadialGradient>
        </Defs>
        <Circle cx="22" cy="22" r={COIN_R} fill={NAVY_BOTTOM} opacity={0.55} />
        <Circle cx="22" cy="22" r={COIN_R} fill={GOLD_DEEP} />
        <Circle
          cx="22"
          cy="22"
          r={COIN_R - 1.1}
          fill={`url(#coinFace${uid})`}
          stroke={GOLD_LIGHT}
          strokeWidth="0.8"
        />
        <SvgText
          x="22"
          y="27.2"
          fontSize="14.5"
          fontWeight="700"
          fill={GOLD_DEEP}
          textAnchor="middle"
        >
          ₹
        </SvgText>
        <Circle cx="33.4" cy="9.6" r="1.5" fill={GOLD_LIGHT} />
        <Circle cx="30.2" cy="34.6" r="1.1" fill={GOLD} opacity={0.7} />
      </Svg>
    </TouchableOpacity>
  );
}

export default memo(FaazioCoinButton);

const styles = StyleSheet.create({
  button: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderWidth: 1,
    // Hairline keeps the navy tile separated on the hub's blue header, where the
    // navy-on-navy fill alone is under 3:1.
    borderColor: 'rgba(255,255,255,0.28)',
  },
});
