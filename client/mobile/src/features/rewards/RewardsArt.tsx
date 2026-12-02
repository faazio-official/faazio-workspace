import React from 'react';
import Svg, {
  Circle,
  Defs,
  Ellipse,
  G,
  LinearGradient as SvgGrad,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';
import { brandRamp, neutral, parentRamp } from '@/theme/brandTokens';

const GOLD_LIGHT = brandRamp.MART.baseLift;
const GOLD = brandRamp.MART.base;
const GOLD_DEEP = brandRamp.MART.deep;

/** Five-point star centred on the origin, radius 9 — the coin face mark. */
const STAR =
  'M0 -9 L2.02 -2.78 L8.56 -2.78 L3.27 1.06 L5.29 7.28 L0 3.44 L-5.29 7.28 L-3.27 1.06 L-8.56 -2.78 L-2.02 -2.78 Z';

/**
 * Gold coin stack for the "Your Coins" hero card: a rear stack of three coins
 * and one large star-marked coin in front, with two sparkles. Decorative only —
 * the balance beside it is the readable value.
 */
export function CoinStackArt({ width, height }: { width: number; height: number }) {
  return (
    <Svg width={width} height={height} viewBox="0 0 130 100">
      <Defs>
        <RadialGradient id="rwCoinFace" cx="0.35" cy="0.28" r="0.85">
          <Stop offset="0" stopColor={GOLD_LIGHT} />
          <Stop offset="0.55" stopColor={GOLD} />
          <Stop offset="1" stopColor={GOLD_DEEP} />
        </RadialGradient>
        <SvgGrad id="rwCoinEdge" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#C88A08" />
          <Stop offset="1" stopColor={GOLD_DEEP} />
        </SvgGrad>
        <RadialGradient id="rwHalo" cx="0.5" cy="0.5" r="0.5">
          <Stop offset="0" stopColor={GOLD_LIGHT} stopOpacity="0.4" />
          <Stop offset="1" stopColor={GOLD_LIGHT} stopOpacity="0" />
        </RadialGradient>
      </Defs>

      <Circle cx="92" cy="46" r="46" fill="url(#rwHalo)" />

      {/* rear stack — edge then face, so each coin reads as having thickness */}
      {[72, 60, 48, 36].map((cy) => (
        <G key={cy}>
          <Ellipse cx="96" cy={cy + 5} rx="24" ry="9.5" fill="url(#rwCoinEdge)" />
          <Ellipse cx="96" cy={cy} rx="24" ry="9.5" fill="url(#rwCoinFace)" stroke="#FFF3C4" strokeWidth="0.7" />
          <Ellipse cx="96" cy={cy} rx="16" ry="6" fill="none" stroke={GOLD_DEEP} strokeOpacity="0.28" strokeWidth="1" />
        </G>
      ))}

      {/* front coin */}
      <Circle cx="52" cy="68" r="26" fill="url(#rwCoinEdge)" />
      <Circle cx="52" cy="66" r="25" fill="url(#rwCoinFace)" stroke="#FFF3C4" strokeWidth="1.2" />
      <Circle cx="52" cy="66" r="18" fill="none" stroke={GOLD_DEEP} strokeOpacity="0.3" strokeWidth="1.4" />
      <G transform="translate(52,66)" fill={GOLD_DEEP} fillOpacity="0.78">
        <Path d={STAR} />
      </G>

      {/* sparkles */}
      <G stroke="#FFF3C4" strokeWidth="2.4" strokeLinecap="round">
        <Path d="M26 22 L29 15" />
        <Path d="M34 34 L41 31" />
      </G>
    </Svg>
  );
}

/**
 * Empty-history illustration: a tilted receipt with a gold coin at its corner.
 * Sits behind "No transactions yet" — no text is baked into the art.
 */
export function EmptyHistoryArt({ width, height }: { width: number; height: number }) {
  return (
    <Svg width={width} height={height} viewBox="0 0 150 100">
      <Defs>
        <SvgGrad id="rwReceipt" x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor="#DCD9FA" />
          <Stop offset="1" stopColor="#B9B2F2" />
        </SvgGrad>
        <RadialGradient id="rwEmptyCoin" cx="0.35" cy="0.28" r="0.85">
          <Stop offset="0" stopColor={GOLD_LIGHT} />
          <Stop offset="0.6" stopColor={GOLD} />
          <Stop offset="1" stopColor={GOLD_DEEP} />
        </RadialGradient>
      </Defs>

      <G transform="translate(34,10) rotate(-7)">
        <Path
          d="M6 0 H58 a6 6 0 0 1 6 6 V62 l-7 5 -7 -5 -7 5 -7 -5 -7 5 -7 -5 -7 5 -7 -5 -7 5 -7 -5 V6 a6 6 0 0 1 6 -6 Z"
          fill="url(#rwReceipt)"
          transform="translate(0,3)"
        />
        <Rect x="16" y="16" width="34" height="4.5" rx="2.2" fill={neutral.card} fillOpacity="0.85" />
        <Rect x="16" y="28" width="26" height="4.5" rx="2.2" fill={neutral.card} fillOpacity="0.7" />
        <Rect x="16" y="40" width="38" height="4.5" rx="2.2" fill={neutral.card} fillOpacity="0.7" />
        <Rect x="16" y="52" width="20" height="4.5" rx="2.2" fill={neutral.card} fillOpacity="0.55" />
      </G>

      <G stroke={parentRamp.base} strokeWidth="2.6" strokeLinecap="round" opacity="0.55">
        <Path d="M116 18 L120 9" />
        <Path d="M124 30 L132 26" />
      </G>

      <Circle cx="105" cy="72" r="17" fill="#C88A08" />
      <Circle cx="105" cy="70" r="16" fill="url(#rwEmptyCoin)" stroke="#FFF3C4" strokeWidth="1" />
      <G transform="translate(105,70) scale(0.9)" fill={GOLD_DEEP} fillOpacity="0.75">
        <Path d={STAR} />
      </G>
    </Svg>
  );
}
