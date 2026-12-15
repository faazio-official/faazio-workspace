import React, { useState } from 'react';
import { StyleSheet, View, TouchableOpacity } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { TextInput } from 'react-native';
import { ArrowLeft, Search } from 'lucide-react-native';
import Svg, { Defs, LinearGradient as SvgGrad, Stop, Rect as SvgRect, Circle as SvgCircle } from 'react-native-svg';
import { SCREEN_W, hs, vs, ms } from '@/utils/responsive';
import AppText from '@/components/AppText';
import AppTextInput from '@/components/AppTextInput';
import FaazioCoinButton from '@/components/shared/FaazioCoinButton';
import { SEARCH_FIELD } from '@/theme/tokens';
import type { SduiHeaderTheme } from '@/services/api/sduiLayout';
import {
  headerBackdropGradient,
  headerInk,
  headerSearchPlaceholder,
  isLightHex,
} from '@/components/sdui/headerTheme';

const SUB_HEADER_TOP_GAP = vs(12);
const SUB_HEADER_ROW_H = vs(24);
const SUB_HEADER_ROW_GAP = vs(10);
const SUB_HEADER_SEARCH_H = Math.max(40, vs(40));
const SUB_HEADER_BOTTOM_PAD = vs(12);
/** Height of the sub-app header rail slot, mirroring the Home hub `HEADER_RAIL_H`. */
const SUB_HEADER_RAIL_H = vs(30);
/** Height of the sub-app header, incl. the OS status-bar inset. Pass `withRail`
 *  when a `belowSearchSlot` (e.g. the pinned Mart category rail) is rendered. */
export const subAppHeaderH = (topInset: number, compact: boolean, withRail = false) =>
  topInset +
  SUB_HEADER_TOP_GAP +
  (compact ? 0 : SUB_HEADER_ROW_H + SUB_HEADER_ROW_GAP) +
  SUB_HEADER_SEARCH_H +
  (withRail ? SUB_HEADER_ROW_GAP + SUB_HEADER_RAIL_H : 0) +
  SUB_HEADER_BOTTOM_PAD;

interface SubAppHeaderProps {
  title: string;
  gradient: [string, string];
  textColor: string;
  /** SDUI `header_theme`: recolours the header backdrop, search pill and hint to match the hero. */
  theme?: SduiHeaderTheme | null | undefined;
  onBack: () => void;
  searchValue: string;
  onSearchChange: (text: string) => void;
  searchPlaceholder: string;
  /** Opens the Faazio Coins page. Renders the coin token beside the search field. */
  onCoinsPress?: () => void;
  rightSlot?: React.ReactNode;
  inputRef?: React.RefObject<TextInput | null>;
  hideBrandRow?: boolean;
  /** Rendered below the search row (e.g. the pinned Mart category rail). */
  belowSearchSlot?: React.ReactNode;
  /** Rendered inside the header band, below the search/rail (e.g. the Mart/Pharma SDUI hero). */
  heroSlot?: React.ReactNode;
  /** Round the header's bottom two corners (Mart / Pharma). */
  roundedBottom?: boolean;
  /** Reports the header's measured height so the host can pad the viewport to match. */
  onHeightChange?: (height: number) => void;
}

export default function SubAppHeader({
  title,
  gradient,
  textColor,
  theme,
  onBack,
  searchValue,
  onSearchChange,
  searchPlaceholder,
  onCoinsPress,
  rightSlot,
  inputRef,
  hideBrandRow = false,
  belowSearchSlot,
  heroSlot,
  roundedBottom = false,
  onHeightChange,
}: SubAppHeaderProps) {
  const insets = useSafeAreaInsets();
  const topInset = insets.top;
  const [measuredH, setMeasuredH] = useState(0);
  // Published theme wins; without one every value below is the built-in header, untouched.
  const backdrop = headerBackdropGradient(gradient, theme);
  const ink = headerInk(textColor, theme);
  const searchTint = theme?.search_bar_bg_hex ?? null;
  const searchIsLight = searchTint ? isLightHex(searchTint) : true;
  const searchInk = searchIsLight ? '#94a3b8' : 'rgba(255,255,255,0.86)';
  const hint = headerSearchPlaceholder(searchPlaceholder, theme);
  return (
    <View
      style={[styles.headerOuter, roundedBottom && styles.headerRounded]}
      onLayout={(e) => {
        const h = e.nativeEvent.layout.height;
        setMeasuredH((prev) => (Math.abs(prev - h) > 1 ? h : prev));
        onHeightChange?.(h);
      }}
    >
      <Svg
        width="100%"
        height={measuredH || undefined}
        style={styles.headerBackdrop}
      >
        <Defs>
          <SvgGrad id="subHeaderGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0%" stopColor={backdrop[0]} />
            <Stop offset="100%" stopColor={backdrop[1]} />
          </SvgGrad>
        </Defs>
        <SvgRect width="100%" height="100%" fill="url(#subHeaderGrad)" />
        <SvgCircle cx={SCREEN_W * 1.1} cy={vs(-20)} r={ms(96)} fill="rgba(255,255,255,0.05)" />
        <SvgCircle cx={hs(-30)} cy={vs(120)} r={ms(96)} fill="rgba(255,255,255,0.04)" />
      </Svg>
      <View style={[styles.headerContent, hideBrandRow && styles.headerContentCompact, { paddingTop: topInset + SUB_HEADER_TOP_GAP }]}>
        {!hideBrandRow && (
          <View style={styles.headerTopRow}>
            <View style={styles.brandChip}>
              <AppText style={[styles.brandTitle, { color: ink }]} numberOfLines={1}>
                {title}
              </AppText>
            </View>
            {rightSlot}
          </View>
        )}
        <View style={styles.searchRow}>
          <TouchableOpacity onPress={onBack} style={styles.backBtn} activeOpacity={0.7}>
            <ArrowLeft size={ms(18)} color={ink} />
          </TouchableOpacity>
          <View style={[styles.searchPill, searchTint ? { backgroundColor: searchTint } : null]}>
            <Search size={ms(17)} color={searchInk} />
            <AppTextInput
              ref={inputRef}
              style={[styles.searchInput, searchIsLight ? null : styles.searchInputThemed]}
              value={searchValue}
              onChangeText={onSearchChange}
              placeholder={hint}
              placeholderTextColor={searchInk}
            />
          </View>
          {onCoinsPress ? (
            <FaazioCoinButton onPress={onCoinsPress} size={SUB_HEADER_SEARCH_H} />
          ) : null}
        </View>
        {belowSearchSlot}
      </View>
      {heroSlot}
    </View>
  );
}

const styles = StyleSheet.create({
  headerOuter: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 30,
    overflow: 'hidden',
  },
  headerRounded: {
    borderBottomLeftRadius: ms(20),
    borderBottomRightRadius: ms(20),
  },
  headerBackdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  headerContent: {
    paddingBottom: SUB_HEADER_BOTTOM_PAD,
    paddingHorizontal: hs(16),
    gap: SUB_HEADER_ROW_GAP,
  },
  headerContentCompact: {
    paddingBottom: SUB_HEADER_BOTTOM_PAD,
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: SUB_HEADER_ROW_H,
  },
  brandChip: {
    height: SUB_HEADER_ROW_H,
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
    borderRadius: ms(12),
    paddingHorizontal: hs(12),
    justifyContent: 'center',
  },
  brandTitle: {
    fontSize: ms(12),
    fontWeight: '900',
    letterSpacing: 0.3,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(8),
  },
  backBtn: {
    width: 44,
    height: SUB_HEADER_SEARCH_H,
    borderRadius: ms(12),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  searchPill: {
    flex: 1,
    height: SUB_HEADER_SEARCH_H,
    borderRadius: ms(22),
    backgroundColor: '#ffffff',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: hs(14),
    gap: hs(8),
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 6,
    elevation: 2,
  },
  searchInput: {
    ...SEARCH_FIELD,
    flex: 1,
    fontSize: ms(12),
    fontWeight: '600',
    color: '#0f172a',
  },
  searchInputThemed: {
    color: '#FFFFFF',
  },
});
