import React, { memo } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { ArrowLeft, Search, X } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { hs, ms, vs } from '@/utils/responsive';
import AppTextInput from '@/components/AppTextInput';
import { foodTheme } from '../constants/theme';
import DietToggle from './DietToggle';
import ScheduleToggle from './ScheduleToggle';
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
}

/**
 * Dedicated Food header — back chevron + centered diet toggle. Renders below
 * the status-bar inset. The toggle is uncontrolled, so it reads/writes the
 * shared `foodFilterStore` like the rest of the Food home.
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

        <View style={styles.toggleWrap}>
          <View style={styles.toggleRow}>
            <DietToggle />
            <View style={styles.scheduleWrap}>
              <ScheduleToggle />
            </View>
          </View>
        </View>

        <View style={styles.spacer} />
      </View>

      <View
        style={[
          styles.searchRow,
          themed
            ? { backgroundColor: theme.search_bar_bg_hex }
            : { backgroundColor: foodTheme.primarySoft },
          flushBottom ? styles.searchRowFlush : null,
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
    minHeight: vs(72),
    flexDirection: 'row',
    alignItems: 'center',
  },
  iconBtn: {
    width: ms(40),
    height: vs(40),
    borderRadius: ms(20),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
  },
  toggleWrap: {
    flex: 1,
    alignItems: 'center',
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  scheduleWrap: {
    marginLeft: hs(6),
  },
  spacer: {
    width: ms(40),
  },
  iconBtnThemed: {
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(7),
    minHeight: vs(42),
    borderRadius: ms(999),
    paddingHorizontal: hs(14),
    marginBottom: vs(8) + 2,
  },
  searchRowFlush: { marginBottom: 2 },
  searchInput: {
    flex: 1,
    fontSize: ms(13),
    padding: 0,
  },
  searchInputThemed: {
    color: '#FFFFFF',
  },
  searchInputLight: {
    color: foodTheme.textPrimary,
  },
});
