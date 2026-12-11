import React, { memo } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { ArrowLeft, Search, X } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { hs, ms, vs } from '@/utils/responsive';
import { SEARCH_FIELD } from '@/theme/tokens';
import AppTextInput from '@/components/AppTextInput';
import FaazioCoinButton from '@/components/shared/FaazioCoinButton';
import { foodTheme } from '../constants/theme';
import type { SduiHeaderTheme } from '@/services/api/sduiLayout';

interface FoodHeaderProps {
  onBack?: () => void;
  /** Controlled search text — filters the restaurant grid and the dish rail below the header. */
  searchValue?: string;
  /** Called on keystroke (and on clear) so the grid and dish rail can filter. */
  onSearchChange?: (text: string) => void;
  /** SDUI `header_theme`: tints the native header surface + search bar to match the hero. */
  theme?: SduiHeaderTheme;
  /** A promo hero renders directly below: drop the header's foot gap so the poster meets it. */
  flushBottom?: boolean;
  /** Opens the Faazio Coins page; renders the coin token at the row's end. */
  onCoinsPress: () => void;
}

/**
 * Dedicated Food header — back chevron with the search field filling the rest
 * of the row to its right. Renders below the status-bar inset.
 *
 * The All / Veg / Non-Veg filter lives below the hero banner on the Food home
 * (`FoodDietBar`), so this header carries back navigation and search only.
 *
 * The search row is a live input: typing filters both the restaurant grid and the
 * "Today's Special Near You" dish rail below it. When an SDUI layout is live it
 * renders in the payload's `header_theme` colours so the top matches the published
 * banner. There is no district label — the header is search only.
 */
const FoodHeader = memo(function FoodHeader({
  onBack,
  searchValue = '',
  onSearchChange,
  theme,
  flushBottom,
  onCoinsPress,
}: FoodHeaderProps) {
  const insets = useSafeAreaInsets();
  const themed = theme !== undefined;
  const hasSearch = searchValue.length > 0;

  return (
    <View
      style={[
        styles.container,
        { paddingTop: insets.top + vs(8) },
        theme ? { backgroundColor: theme.background_hex } : null,
        flushBottom ? styles.containerFlush : null,
      ]}
    >
      <View style={styles.row}>
        <TouchableOpacity
          style={[styles.iconBtn, themed ? styles.iconBtnThemed : null]}
          onPress={onBack}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <ArrowLeft size={ms(20)} color={themed ? '#FFFFFF' : foodTheme.textPrimary} strokeWidth={2.4} />
        </TouchableOpacity>

        <View
          style={[
            styles.searchRow,
            themed
              ? { backgroundColor: theme.search_bar_bg_hex }
              : { backgroundColor: foodTheme.primarySoft },
          ]}
        >
          <Search
            size={ms(15)}
            color={themed ? 'rgba(255,255,255,0.7)' : foodTheme.textMuted}
            strokeWidth={2.2}
          />
          <AppTextInput
            style={[styles.searchInput, themed ? styles.searchInputThemed : styles.searchInputLight]}
            value={searchValue}
            onChangeText={onSearchChange}
            placeholder="Search dishes or restaurants..."
            placeholderTextColor={themed ? 'rgba(255,255,255,0.62)' : foodTheme.textMuted}
            autoCorrect={false}
            returnKeyType="search"
            accessibilityLabel="Search dishes and restaurants"
          />
          {hasSearch ? (
            <TouchableOpacity
              onPress={() => onSearchChange?.('')}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityRole="button"
              accessibilityLabel="Clear search"
            >
              <X size={ms(16)} color={themed ? 'rgba(255,255,255,0.82)' : foodTheme.textMuted} strokeWidth={2.2} />
            </TouchableOpacity>
          ) : null}
        </View>

        <FaazioCoinButton onPress={onCoinsPress} size={vs(42)} />
      </View>
    </View>
  );
});

export default FoodHeader;

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: hs(12),
    paddingBottom: vs(10),
    backgroundColor: foodTheme.background,
  },
  containerFlush: { paddingBottom: 0 },
  row: {
    minHeight: vs(48),
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
  },
  iconBtn: {
    width: ms(40),
    height: vs(40),
    borderRadius: ms(20),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
  },
  iconBtnThemed: {
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  searchRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(7),
    minHeight: vs(42),
    borderRadius: ms(999),
    paddingHorizontal: hs(14),
  },
  searchInput: {
    ...SEARCH_FIELD,
    flex: 1,
    fontSize: ms(13),
  },
  searchInputThemed: {
    color: '#FFFFFF',
  },
  searchInputLight: {
    color: foodTheme.textPrimary,
  },
});
