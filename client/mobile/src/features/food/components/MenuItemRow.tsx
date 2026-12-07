import React, { memo } from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import type { SpecialDish } from '@data/types';
import AppText from '@/components/AppText';
import VegMark from '@/components/shared/VegMark';
import AddToCartControl from '@/components/shared/AddToCartControl';
import { useCartLineQuantity } from '@/components/shared/hooks';
import { ADD_CONTROL } from '@/theme/tokens';
import { localizedDishDesc, localizedDishName } from '@/lib/localizedText';
import { availabilityLabel, isOutsideWindow } from '@/lib/availability';
import { useLanguageStore } from '@/state/languageStore';
import { hs, ms } from '@/utils/responsive';
import { foodTheme } from '../constants/theme';
import { PRICE_COLOR } from '@/theme/brandTokens';
import RemoteImage from './RemoteImage';

interface MenuItemRowProps {
  dish: SpecialDish;
  /** Current quantity of this dish in the active restaurant's cart slice. */
  quantity: number;
  onAdd: () => void;
  onIncrement: () => void;
  onDecrement: () => void;
  /** Open the dish detail page. */
  onPress?: () => void;
  /** Restaurant is outside its active hours (0155): grey the dish image; its Add reads black + disabled. */
  closed?: boolean;
}

/**
 * A single menu list row — thumb, name/description/price and either an outlined
 * "Add" button or a − qty + stepper once added. Shared by the restaurant profile
 * and the full Restaurant Menu page so both render identical rows.
 */
const MenuItemRow = memo(function MenuItemRow({
  dish,
  quantity,
  onAdd,
  onIncrement,
  onDecrement,
  onPress,
  closed = false,
}: MenuItemRowProps) {
  const language = useLanguageStore((s) => s.language);
  const dishName = localizedDishName(dish, language);
  const dishDesc = localizedDishDesc(dish, language);
  // Item window (0195): the gateway evaluated the dish's IST slots on this read; the row only renders.
  const outsideWindow = isOutsideWindow(dish);

  return (
    <View style={styles.listCard}>
      <TouchableOpacity
        style={styles.listDetails}
        onPress={onPress}
        activeOpacity={0.8}
        disabled={!onPress}
        accessibilityRole={onPress ? 'button' : undefined}
        accessibilityLabel={onPress ? `${dishName}, ₹${dish.price}. Opens details` : undefined}
      >
        <View style={styles.vegRow}>
          <View style={styles.vegMark}>
            <VegMark isVeg={dish.isVeg} decorative />
          </View>
          <AppText style={styles.listTitle} numberOfLines={2}>{dishName}</AppText>
        </View>
        {dish.restaurant ? (
          <AppText style={styles.listRestaurant} numberOfLines={1}>{dish.restaurant}</AppText>
        ) : null}
        <AppText numberOfLines={2} style={styles.listDesc}>
          {dishDesc}
        </AppText>
        <View style={styles.listPriceRow}>
          {dish.mrp !== undefined && dish.mrp > dish.price ? (
            <AppText style={styles.listMrp}>₹{dish.mrp}</AppText>
          ) : null}
          <AppText style={styles.listPrice}>₹{dish.price}</AppText>
        </View>
        {outsideWindow ? (
          <AppText style={styles.listWindow} numberOfLines={1}>
            {availabilityLabel(dish.nextAvailableAt)}
          </AppText>
        ) : null}
      </TouchableOpacity>
      <View style={styles.listImageWrapper}>
        <RemoteImage
          uri={dish.image}
          variant="dish"
          style={[styles.listImage, closed ? styles.imageClosed : null]}
        />
        <AddToCartControl
          quantity={useCartLineQuantity(dish.id)}
          onAdd={onAdd}
          onIncrement={onIncrement}
          onDecrement={onDecrement}
          accent={ADD_CONTROL.border}
          onAccent={ADD_CONTROL.text}
          variant="solid"
          closed={closed}
          unavailable={outsideWindow}
          unavailableAt={dish.nextAvailableAt}
          label={dishName}
          style={styles.addControl}
        />
      </View>
    </View>
  );
});

export default MenuItemRow;

const styles = StyleSheet.create({
  listCard: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 24,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
    paddingBottom: 24,
  },
  listDetails: { flex: 1, paddingRight: 16 },
  vegRow: { flexDirection: 'row', alignItems: 'flex-start', gap: hs(6), marginBottom: 4 },
  vegMark: { marginTop: 3 },
  listTitle: { flexShrink: 1, fontSize: ms(16), fontWeight: '600', color: foodTheme.textPrimary, marginBottom: 4 },
  listDesc: { fontSize: ms(13), color: foodTheme.textSecondary, lineHeight: 18, marginBottom: 8 },
  listRestaurant: { fontSize: ms(11), color: foodTheme.textSecondary, marginBottom: 4 },
  listPriceRow: { flexDirection: 'column', alignItems: 'flex-start' },
  listPrice: { fontSize: ms(13), fontWeight: 'bold', color: PRICE_COLOR },
  listWindow: {
    marginTop: 4,
    alignSelf: 'flex-start',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
    backgroundColor: 'rgba(17,24,39,0.08)',
    fontSize: ms(10),
    fontWeight: '700',
    color: '#374151',
  },
  listMrp: {
    fontSize: ms(11),
    fontWeight: '600',
    color: '#999999',
    textDecorationLine: 'line-through',
    marginBottom: 1,
  },
  listImageWrapper: { alignItems: 'center' },
  listImage: { width: 110, height: 110, borderRadius: 16, backgroundColor: '#F3F4F6' },
  imageClosed: { filter: [{ grayscale: 1 }], opacity: 0.6 },
  addControl: { marginTop: -14 },
});
