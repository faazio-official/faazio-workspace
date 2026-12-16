import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, StyleSheet, ScrollView, TouchableOpacity, TextInput, ActivityIndicator } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Search, X } from 'lucide-react-native';
import { hs, vs, ms } from '@/utils/responsive';
import { SEARCH_FIELD } from '@/theme/tokens';
import AppText from '@/components/AppText';
import { localizedDishName, localizedName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import { useStoreClosed } from '@/state/storeHoursStore';
import AppTextInput from '@/components/AppTextInput';
import FoodDetailTopBar from '../components/FoodDetailTopBar';
import DietToggle from '../components/DietToggle';
import MenuItemRow from '../components/MenuItemRow';
import SectorCartPill from '@/components/shared/SectorCartPill';
import AddonPickerSheet from '../components/AddonPickerSheet';
import DishOptionsSheet, { type DishOptionsSelection } from '../components/DishOptionsSheet';
import { gateway, type DishAddon } from '@/services/api/GatewayClient';
import type { AddonSelection } from '@/services/quickAdd';
import { foodTheme } from '../constants/theme';
import type { FoodStackParamList, RootStackParamList } from '@/navigation/types';
import type { SpecialDish } from '@data/types';
import { getMenuSections } from '../utils/menuSections';
import { dishToProduct } from '@data/food/specials';
import { useRestaurantMenu } from '../hooks/useRestaurantMenu';
import { dishMatches } from '../utils/dietFilter';
import { useCartStore } from '@/state/cartStore';
import { restaurantCartCount as restaurantCartCountOf } from '@/utils/cartScope';
import type { DietFilter } from '@/state/foodFilterStore';

type Props = NativeStackScreenProps<FoodStackParamList, 'RestaurantMenu'>;

/**
 * Full restaurant menu page — the restaurant's complete dish list grouped under
 * cuisine titles like the profile. The autofocused search bar and the diet pill
 * sit in one sticky bar that pins to the top while the title and dishes scroll
 * beneath it. Add/stepper writes to the same restaurant-isolated cart slice as
 * the profile, so the scoped cart pill's count stays in sync between both screens.
 */
export function RestaurantMenuScreen({ navigation, route }: Props) {
  const { restaurant } = route.params;
  const language = useLanguageStore((s) => s.language);
  // Active hours (0155): a kitchen outside its window greys every dish row and hides Add.
  const storeClosed = useStoreClosed(restaurant.id);

  const [searchQuery, setSearchQuery] = useState('');
  const [dietFilter, setDietFilter] = useState<DietFilter>(() => route.params.dietFilter);
  const [picker, setPicker] = useState<{ dish: SpecialDish; addons: DishAddon[] } | null>(null);
  const [optionDish, setOptionDish] = useState<SpecialDish | null>(null);
  const [addonLoadingId, setAddonLoadingId] = useState<string | null>(null);

  const searchRef = useRef<TextInput>(null);

  const addToCart = useCartStore((s) => s.addToCart);
  const updateQuantity = useCartStore((s) => s.updateQuantity);

  /**
   * Primitive selector: the screen repaints only when this restaurant's total changes. Each row
   * reads its own line (`MenuItemRow` → `useCartLineQuantity`), so one tap never re-renders the menu.
   */
  const restaurantCartCount = useCartStore((s) => restaurantCartCountOf(s.cart, restaurant.id));
  const dishQuantity = useCallback((id: string) => {
    const line = useCartStore.getState().cart.find((i) => i.id === id);
    return line?.quantity ?? 0;
  }, []);

  // Focus the search field after the navigation transition settles — `autoFocus`
  // alone is unreliable on Android when the screen animates in.
  useEffect(() => {
    const timer = setTimeout(() => searchRef.current?.focus(), 250);
    return () => clearTimeout(timer);
  }, []);

  const { menu: dishes, loading: menuLoading } = useRestaurantMenu(restaurant);

  const menu = useMemo(
    () => dishes.filter((d) => dishMatches(dietFilter, d)),
    [dishes, dietFilter],
  );

  const filteredMenu = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return menu;
    return menu.filter(
      (d) =>
        d.dishName.toLowerCase().includes(q) ||
        (d.dishNameTa ?? '').toLowerCase().includes(q) ||
        (d.description ?? '').toLowerCase().includes(q) ||
        (d.descriptionTa ?? '').toLowerCase().includes(q),
    );
  }, [menu, searchQuery]);

  const sections = useMemo(() => getMenuSections(filteredMenu), [filteredMenu]);

  const openCart = useCallback(() => {
    navigation
      .getParent<NativeStackNavigationProp<RootStackParamList>>()
      ?.navigate('Cart', {
        restaurantId: restaurant.id,
        restaurantName: restaurant.name,
      });
  }, [navigation, restaurant.id, restaurant.name]);

  const handleAdd = useCallback(
    async (dish: SpecialDish) => {
      if ((dish.variantGroups?.length ?? 0) + (dish.modifierGroups?.length ?? 0) > 0) {
        setOptionDish(dish);
        return;
      }
      if (addonLoadingId === dish.id) return;
      setAddonLoadingId(dish.id);
      try {
        // Only open the extras sheet when the dish actually has approved add-ons; otherwise keep
        // the existing one-tap add. An offline read falls back to the direct add (no extras).
        const addons = await gateway.getDishAddons(restaurant.id, dish.id);
        if (addons.length === 0) {
          void addToCart(dish.id, dish.dishName, dish.price, 'dining', restaurant.id, undefined, undefined, undefined, {
            app: 'FOOD',
            storeId: restaurant.id,
          });
        } else {
          setPicker({ dish, addons });
        }
      } catch {
        void addToCart(dish.id, dish.dishName, dish.price, 'dining', restaurant.id);
      } finally {
        setAddonLoadingId(null);
      }
    },
    [addToCart, addonLoadingId, restaurant.id],
  );

  const confirmAddons = useCallback(
    (selected: AddonSelection[]) => {
      if (!picker) return;
      const addonPrice = selected.reduce((sum, l) => sum + l.addon.price * l.quantity, 0);
      const addonSummary = selected
        .map((l) => (l.quantity > 1 ? `${l.addon.name} ×${l.quantity}` : l.addon.name))
        .join(', ');
      void addToCart(
        picker.dish.id,
        picker.dish.dishName,
        picker.dish.price,
        'dining',
        restaurant.id,
        selected.map((l) => l.addon.id),
        addonPrice,
        addonSummary,
        { app: 'FOOD', storeId: restaurant.id },
      );
      setPicker(null);
    },
    [addToCart, picker, restaurant.id],
  );

  const confirmDishOptions = useCallback(
    (selection: DishOptionsSelection) => {
      if (!optionDish) return;
      void addToCart(
        optionDish.id,
        optionDish.dishName,
        optionDish.price,
        'dining',
        restaurant.id,
        undefined,
        selection.priceDelta,
        selection.summary || undefined,
        { app: 'FOOD', storeId: restaurant.id },
      );
      setOptionDish(null);
    },
    [addToCart, optionDish, restaurant.id],
  );

  return (
    <View style={styles.container}>
      <FoodDetailTopBar onBack={() => navigation.goBack()} />

      <ScrollView
        style={styles.list}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        stickyHeaderIndices={[1]}
      >
        <View style={styles.titleBlock}>
          <AppText style={styles.restaurantName} numberOfLines={2}>
            {localizedName(restaurant, language)}
          </AppText>
        </View>

        <View style={styles.stickyBar}>
          <View style={styles.searchBox}>
            <Search color={foodTheme.textSecondary} size={ms(18)} />
            <AppTextInput
              ref={searchRef}
              placeholder={`Search in ${localizedName(restaurant, language)}`}
              placeholderTextColor={foodTheme.textSecondary}
              style={styles.searchInput}
              value={searchQuery}
              onChangeText={setSearchQuery}
              returnKeyType="search"
              accessibilityLabel={`Search in ${localizedName(restaurant, language)}`}
            />
            {searchQuery.length > 0 ? (
              <TouchableOpacity
                onPress={() => setSearchQuery('')}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel="Clear search"
              >
                <X color={foodTheme.textSecondary} size={ms(18)} />
              </TouchableOpacity>
            ) : null}
          </View>
          <View style={styles.dietRow}>
            <DietToggle value={dietFilter} onChange={setDietFilter} />
          </View>
        </View>

        <View style={styles.productList}>
          {sections.map((section) => (
            <View key={section.title} style={styles.menuSection}>
              <View style={styles.menuSectionHeader}>
                <AppText style={styles.menuSectionTitle}>{section.title}</AppText>
                <AppText style={styles.menuSectionCount}>{section.dishes.length}</AppText>
              </View>
              {section.dishes.map((item) => {
                const qty = dishQuantity(item.id);
                return (
                  <MenuItemRow
                    key={item.id}
                    dish={item}
                    quantity={qty}
                    onAdd={() => handleAdd(item)}
                    onIncrement={() => updateQuantity(item.id, 1)}
                    onDecrement={() => updateQuantity(item.id, -1)}
                    closed={storeClosed}
                    onPress={() =>
                      navigation
                        .getParent<NativeStackNavigationProp<RootStackParamList>>()
                        ?.navigate('ProductDetail', { product: dishToProduct(item) })
                    }
                  />
                );
              })}
            </View>
          ))}
          {sections.length === 0 && (
            menuLoading ? (
              <ActivityIndicator
                color={foodTheme.primary}
                style={styles.menuLoading}
                accessibilityLabel="Loading menu"
              />
            ) : (
              <AppText style={styles.emptyText}>
                {searchQuery.trim()
                  ? 'No dishes match your search.'
                  : dietFilter === 'veg'
                    ? 'No veg dishes in this menu.'
                    : dietFilter === 'nonveg'
                      ? 'No non-veg dishes in this menu.'
                      : 'No dishes available.'}
              </AppText>
            )
          )}
        </View>
      </ScrollView>

      {restaurantCartCount > 0 && (
        <SectorCartPill count={restaurantCartCount} tone="FOOD" dock="screen" onPress={openCart} />
      )}

      <AddonPickerSheet
        visible={picker !== null}
        dishName={picker ? localizedDishName(picker.dish, language) : ''}
        basePrice={picker?.dish.price ?? 0}
        addons={picker?.addons ?? []}
        onClose={() => setPicker(null)}
        onConfirm={confirmAddons}
      />

      <DishOptionsSheet
        visible={optionDish !== null}
        dishName={optionDish ? localizedDishName(optionDish, language) : ''}
        basePrice={optionDish?.price ?? 0}
        variantGroups={optionDish?.variantGroups ?? []}
        modifierGroups={optionDish?.modifierGroups ?? []}
        onClose={() => setOptionDish(null)}
        onConfirm={confirmDishOptions}
      />
    </View>
  );
}

export default RestaurantMenuScreen;

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: foodTheme.background },
  titleBlock: {
    paddingHorizontal: hs(12),
    paddingTop: vs(8),
    paddingBottom: vs(2),
  },
  restaurantName: { fontSize: ms(18), fontWeight: '800', color: foodTheme.textPrimary },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F9FAFB',
    borderRadius: ms(12),
    minHeight: vs(44),
    paddingHorizontal: hs(14),
    marginHorizontal: hs(16),
    marginTop: vs(4),
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  searchInput: {
    ...SEARCH_FIELD,
    flex: 1,
    fontSize: ms(14),
    marginLeft: hs(8),
    color: foodTheme.textPrimary,
  },
  stickyBar: {
    backgroundColor: foodTheme.background,
    paddingBottom: vs(10),
  },
  dietRow: {
    flexDirection: 'row',
    paddingHorizontal: hs(16),
    paddingTop: vs(10),
  },
  list: { flex: 1 },
  listContent: { paddingBottom: vs(100) },
  productList: { paddingHorizontal: hs(16), paddingTop: vs(12) },
  menuSection: { marginBottom: vs(8) },
  menuSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: vs(16),
    paddingBottom: vs(8),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#EEF0F2',
    marginBottom: vs(6),
  },
  menuSectionTitle: {
    fontSize: ms(15),
    fontWeight: '800',
    color: foodTheme.textPrimary,
    letterSpacing: 0.2,
  },
  menuSectionCount: { fontSize: ms(12), fontWeight: '600', color: foodTheme.textSecondary },
  emptyText: { color: foodTheme.textSecondary, textAlign: 'center', marginVertical: 24 },
  menuLoading: { marginVertical: 24 },
});
