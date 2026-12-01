import React, { memo } from 'react';
import { StyleSheet, View, TouchableOpacity } from 'react-native';
import Svg, {
  Defs,
  LinearGradient as SvgGrad,
  RadialGradient,
  Stop,
  Rect,
  Circle,
  G,
  Text as SvgText,
} from 'react-native-svg';
import { hs, vs, ms } from '@/utils/responsive';
import { GUTTER, SPACE } from '@/theme/spacing';
import { brandRamp, neutral, parentRamp, semanticTint } from '@/theme/brandTokens';
import AppText from '@/components/AppText';

/**
 * Deep-navy "coins" banner pair used above the shopping rails on Home, Mart and
 * Pharma. Art direction mirrors the approved promo banner: midnight-blue plate,
 * scattered stars, warm gold coins stacked on the right, one bold line + one
 * quiet line. Both cards open the "You" streak page.
 */

const NAVY_TOP = parentRamp.deep;
const NAVY_BOTTOM = parentRamp.base;
const GOLD_LIGHT = brandRamp.MART.baseLift;
const GOLD = brandRamp.MART.base;
const GOLD_DEEP = brandRamp.MART.deep;

interface BannerProps {
  title: string;
  subtitle: string;
  accessibilityLabel: string;
  onPress: () => void;
}

function CoinBanner({ title, subtitle, accessibilityLabel, onPress }: BannerProps) {
  return (
    <TouchableOpacity
      activeOpacity={0.9}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={styles.card}
    >
      <View style={styles.art} pointerEvents="none">
        <Svg width="100%" height="100%" viewBox="0 0 320 76" preserveAspectRatio="xMidYMid slice">
          <Defs>
            <SvgGrad id="plate" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor={NAVY_TOP} />
              <Stop offset="1" stopColor={NAVY_BOTTOM} />
            </SvgGrad>
            <RadialGradient id="coinFace" cx="0.36" cy="0.3" r="0.85">
              <Stop offset="0" stopColor={GOLD_LIGHT} />
              <Stop offset="0.55" stopColor={GOLD} />
              <Stop offset="1" stopColor={GOLD_DEEP} />
            </RadialGradient>
            <RadialGradient id="coinHalo" cx="0.5" cy="0.5" r="0.5">
              <Stop offset="0" stopColor={GOLD_LIGHT} stopOpacity="0.45" />
              <Stop offset="1" stopColor={GOLD_LIGHT} stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Rect width="320" height="76" fill="url(#plate)" />
          {/* faint light streak across the plate */}
          <G opacity={0.08}>
            <Rect x="-40" y="44" width="220" height="14" fill={neutral.card} transform="rotate(-6 40 50)" />
          </G>
          {/* stars */}
          <G fill={neutral.card}>
            <Circle cx="12" cy="14" r="0.9" opacity="0.8" />
            <Circle cx="58" cy="8" r="0.7" opacity="0.6" />
            <Circle cx="96" cy="62" r="0.8" opacity="0.5" />
            <Circle cx="146" cy="18" r="0.7" opacity="0.55" />
            <Circle cx="196" cy="66" r="0.9" opacity="0.5" />
            <Circle cx="232" cy="16" r="0.7" opacity="0.65" />
            <Circle cx="262" cy="70" r="0.7" opacity="0.5" />
            <Circle cx="300" cy="10" r="0.9" opacity="0.7" />
          </G>
          {/* gold coin cluster, right edge */}
          <Circle cx="284" cy="38" r="34" fill="url(#coinHalo)" />
          <Circle cx="284" cy="38" r="18.5" fill={GOLD_DEEP} />
          <Circle cx="284" cy="38" r="17" fill="url(#coinFace)" stroke={GOLD_LIGHT} strokeWidth="0.9" />
          <SvgText x="284" y="44" fontSize="17" fontWeight="700" fill={brandRamp.MART.deep} textAnchor="middle">
            ₹
          </SvgText>
          <Circle cx="311" cy="19" r="7.5" fill={GOLD_DEEP} />
          <Circle cx="311" cy="19" r="6.4" fill="url(#coinFace)" stroke={GOLD_LIGHT} strokeWidth="0.6" />
          <Circle cx="260" cy="64" r="5.6" fill={GOLD_DEEP} />
          <Circle cx="260" cy="64" r="4.6" fill="url(#coinFace)" stroke={GOLD_LIGHT} strokeWidth="0.5" />
        </Svg>
      </View>
      <View style={styles.copy}>
        <AppText style={styles.title} numberOfLines={1}>
          {title}
        </AppText>
        <AppText style={styles.subtitle} numberOfLines={1}>
          {subtitle}
        </AppText>
      </View>
    </TouchableOpacity>
  );
}

export interface CoinsPromoBannersProps {
  /** Both cards open the "You" streak page. */
  onOpenYou: () => void;
}

function CoinsPromoBanners({ onOpenYou }: CoinsPromoBannersProps) {
  return (
    <View style={styles.wrap}>
      <CoinBanner
        title="Earn Faazio Coins"
        subtitle="Get food offers"
        accessibilityLabel="Earn Faazio Coins and get food offers. Opens your streak page"
        onPress={onOpenYou}
      />
      <CoinBanner
        title="Win Streak"
        subtitle="Get offers"
        accessibilityLabel="Win your streak and get offers. Opens your streak page"
        onPress={onOpenYou}
      />
    </View>
  );
}

export default memo(CoinsPromoBanners);

const styles = StyleSheet.create({
  wrap: {
    paddingHorizontal: GUTTER,
    paddingTop: SPACE.ITEM,
    paddingBottom: SPACE.ITEM,
    gap: SPACE.ITEM,
  },
  card: {
    height: vs(76),
    borderRadius: ms(14),
    overflow: 'hidden',
    backgroundColor: NAVY_TOP,
    flexDirection: 'row',
    alignItems: 'center',
    shadowColor: parentRamp.deep,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.22,
    shadowRadius: 10,
    elevation: 3,
  },
  art: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  copy: {
    flex: 1,
    paddingLeft: hs(14),
    paddingRight: hs(96),
  },
  title: {
    color: parentRamp.onBase,
    fontSize: ms(15),
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  subtitle: {
    color: 'rgba(255,255,255,0.72)',
    fontSize: ms(10.5),
    fontWeight: '600',
    marginTop: vs(2),
  },
});
