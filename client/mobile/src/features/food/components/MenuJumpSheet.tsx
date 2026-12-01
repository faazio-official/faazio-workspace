import React, { memo, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, TextInput, TouchableOpacity, View } from 'react-native';
import { ChevronRight, Search, X } from 'lucide-react-native';
import type { SpecialDish } from '@data/types';
import AppText from '@/components/AppText';
import SlideUpSheet from '@/components/shared/SlideUpSheet';
import { neutral } from '@/theme/brandTokens';
import { hs, vs, ms } from '@/utils/responsive';
import { foodTheme } from '../constants/theme';
import type { MenuSection } from '../utils/menuSections';

interface Props {
  visible: boolean;
  sections: MenuSection[];
  onClose: () => void;
  /** Jump the host page to a section title (the sheet closes first). */
  onSelect: (title: string) => void;
}

function dishMatches(dish: SpecialDish, query: string): boolean {
  return `${dish.dishName} ${dish.dishNameTa ?? ''} ${dish.description ?? ''}`
    .toLowerCase()
    .includes(query);
}

/** Menu disc sheet — the section index for a restaurant page: a search box over the menu and the
 *  list of cuisine sections. Tapping a section closes the sheet and scrolls the page to it. */
const MenuJumpSheet = memo(function MenuJumpSheet({ visible, sections, onClose, onSelect }: Props) {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (visible) setQuery('');
  }, [visible]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sections;
    return sections
      .map((section) => {
        if (section.title.toLowerCase().includes(q)) return section;
        const dishes = section.dishes.filter((dish) => dishMatches(dish, q));
        return dishes.length > 0 ? { title: section.title, dishes } : null;
      })
      .filter((section): section is MenuSection => section !== null);
  }, [sections, query]);

  return (
    <SlideUpSheet visible={visible} onRequestClose={onClose}>
      <View style={styles.header}>
        <AppText style={styles.title}>Menu</AppText>
        <TouchableOpacity
          style={styles.closeButton}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close menu"
        >
          <X color={foodTheme.textPrimary} size={ms(18)} />
        </TouchableOpacity>
      </View>

      <View style={styles.searchBox}>
        <Search color={foodTheme.textSecondary} size={ms(16)} />
        <TextInput
          style={styles.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="Search the menu"
          placeholderTextColor={foodTheme.textSecondary}
          returnKeyType="search"
          accessibilityLabel="Search the menu"
        />
        {query.length > 0 ? (
          <TouchableOpacity
            onPress={() => setQuery('')}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel="Clear search"
          >
            <X color={foodTheme.textSecondary} size={ms(16)} />
          </TouchableOpacity>
        ) : null}
      </View>

      <ScrollView
        style={styles.list}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {results.map((section) => (
          <TouchableOpacity
            key={section.title}
            style={styles.row}
            onPress={() => onSelect(section.title)}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={`Jump to ${section.title}, ${section.dishes.length} dishes`}
          >
            <AppText style={styles.rowTitle} numberOfLines={1}>
              {section.title}
            </AppText>
            <AppText style={styles.rowCount}>
              {section.dishes.length} {section.dishes.length === 1 ? 'dish' : 'dishes'}
            </AppText>
            <ChevronRight color={foodTheme.textSecondary} size={ms(16)} />
          </TouchableOpacity>
        ))}
        {results.length === 0 ? (
          <AppText style={styles.emptyText}>
            {query.trim() ? 'No dishes match your search.' : 'No categories in this menu yet.'}
          </AppText>
        ) : null}
      </ScrollView>
    </SlideUpSheet>
  );
});

export default MenuJumpSheet;

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: vs(12),
  },
  title: { fontSize: ms(18), fontWeight: '800', color: foodTheme.textPrimary },
  closeButton: {
    width: vs(36),
    height: vs(36),
    borderRadius: vs(18),
    backgroundColor: neutral.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: neutral.surface,
    borderRadius: ms(12),
    minHeight: vs(44),
    paddingHorizontal: hs(14),
    borderWidth: 1,
    borderColor: neutral.border,
  },
  searchInput: { flex: 1, fontSize: ms(14), marginLeft: hs(8), color: foodTheme.textPrimary, padding: 0 },
  list: { maxHeight: vs(380), marginTop: vs(8) },
  listContent: { paddingBottom: vs(8) },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: vs(48),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: foodTheme.divider,
  },
  rowTitle: { flex: 1, fontSize: ms(14), fontWeight: '600', color: foodTheme.textPrimary },
  rowCount: { fontSize: ms(12), color: foodTheme.textSecondary, marginRight: hs(6) },
  emptyText: { color: foodTheme.textSecondary, textAlign: 'center', marginVertical: 24 },
});
