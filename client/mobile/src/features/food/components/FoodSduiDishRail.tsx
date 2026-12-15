import React, { memo, useCallback } from 'react';
import { FlatList, StyleSheet, TouchableOpacity, View } from 'react-native';
import { hs, ms, vs } from '@/utils/responsive';
import { GUTTER, SPACE } from '@/theme/spacing';
import { useRailCardWidth } from '@/theme/cards';
import { PRICE_COLOR } from '@/theme/brandTokens';
import AppText from '@/components/AppText';
import VegMark from '@/components/shared/VegMark';
import AddToCartControl from '@/components/shared/AddToCartControl';
import { useCartLineQuantity } from '@/components/shared/hooks';
import { isOutsideWindow } from '@/lib/availability';
import { localizedDishName } from '@/lib/localizedText';
import { useLanguageStore } from '@/state/languageStore';
import { foodTheme } from '../constants/theme';
import type { SpecialDish } from '../types';
import FoodSectionHeader from './FoodSectionHeader';
import RemoteImage from './RemoteImage';

interface FoodSduiDishRailProps {
  title: string;
  subtitle?: string;
  /** The section's compiled dish cards, in the Studio's order (capped at 10–12 by the gateway). */
  dishes: SpecialDish[];
  /** Trailing CTA copy ("View all"); drawn only when `onSeeAll` is set. */
  actionLabel?: string;
  onSeeAll?: () => void;
  onDishPress: (dish: SpecialDish) => void;
  onAdd: (dish: SpecialDish) => void;
  onIncrement: (dish: SpecialDish) => void;
  onDecrement: (dish: SpecialDish) => void;
}

interface DishCardProps {
  dish: SpecialDish;
  width: number;
  onPress: (dish: SpecialDish) => void;
  onAdd: (dish: SpecialDish) => void;
  onIncrement: (dish: SpecialDish) => void;
  onDecrement: (dish: SpecialDish) => void;
}

/** One compact dish card: photo + veg mark, price/discount, name, restaurant, Add stepper. */
const FoodDishRailCard = memo(function FoodDishRailCard({
  dish,
  width,
  onPress,
  onAdd,
  onIncrement,
  onDecrement,
}: DishCardProps) {
  const language = useLanguageStore((s) => s.language);
  const quantity = useCartLineQuantity(dish.id);
  const name = localizedDishName(dish, language);
  const soldOut = dish.inStock === false;
  const mrp = dish.mrp !== undefined && dish.mrp > dish.price ? dish.mrp : undefined;
  const discount = mrp ? Math.round(((mrp - dish.price) * 100) / mrp) : 0;

  return (
    <TouchableOpacity
      style={[styles.card, { width }]}
      onPress={() => onPress(dish)}
      activeOpacity={0.9}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ₹${dish.price}${dish.restaurant ? `, ${dish.restaurant}` : ''}${
        soldOut ? ', sold out' : ''
      }`}
    >
      <View style={styles.imageWrap}>
        <RemoteImage uri={dish.image} variant="dish" style={styles.image} />
        <View style={styles.vegMark}>
          <VegMark isVeg={dish.isVeg !== false} decorative />
        </View>
        {soldOut ? (
          <View style={styles.soldOutBadge}>
            <AppText style={styles.soldOutText}>Sold out</AppText>
          </View>
        ) : null}
        <View style={styles.addSlot}>
          <AddToCartControl
            quantity={quantity}
            onAdd={() => onAdd(dish)}
            onIncrement={() => onIncrement(dish)}
            onDecrement={() => onDecrement(dish)}
            accent={foodTheme.primary}
            onAccent={foodTheme.white}
            variant="solid"
            addedAccent={foodTheme.primary}
            compact
            elevated
            disabled={soldOut}
            unavailable={isOutsideWindow(dish)}
            unavailableAt={dish.nextAvailableAt}
            label={name}
          />
        </View>
      </View>
      <View style={styles.body}>
        <View style={styles.priceRow}>
          {mrp !== undefined ? (
            <AppText style={styles.mrp} numberOfLines={1}>
              ₹{mrp}
            </AppText>
          ) : null}
          <AppText style={styles.price} numberOfLines={1}>
            ₹{dish.price}
          </AppText>
          {discount > 0 ? (
            <View style={styles.discountPill}>
              <AppText style={styles.discountText} numberOfLines={1}>
                {discount}% OFF
              </AppText>
            </View>
          ) : null}
        </View>
        <AppText style={styles.name} numberOfLines={2}>
          {name}
        </AppText>
        {dish.restaurant ? (
          <AppText style={styles.restaurant} numberOfLines={1}>
            {dish.restaurant}
          </AppText>
        ) : null}
      </View>
    </TouchableOpacity>
  );
});

/**
 * A horizontal Food SDUI dish rail — the Food counterpart of Mart's `DealsOfDayRail`: the section
 * header with its "View all" CTA, then a horizontally scrolling strip of compact dish cards (10–12
 * rows, as compiled by the gateway). Tapping "View all" opens the full vertical list.
 */
function FoodSduiDishRail({
  title,
  subtitle,
  dishes,
  actionLabel,
  onSeeAll,
  onDishPress,
  onAdd,
  onIncrement,
  onDecrement,
}: FoodSduiDishRailProps) {
  const cardWidth = useRailCardWidth();

  const renderCard = useCallback(
    ({ item }: { item: SpecialDish }) => (
      <FoodDishRailCard
        dish={item}
        width={cardWidth}
        onPress={onDishPress}
        onAdd={onAdd}
        onIncrement={onIncrement}
        onDecrement={onDecrement}
      />
    ),
    [cardWidth, onDishPress, onAdd, onIncrement, onDecrement],
  );

  if (dishes.length === 0) return null;

  return (
    <View style={styles.wrap}>
      <FoodSectionHeader
        title={title}
        subtitle={subtitle}
        actionLabel={actionLabel}
        onSeeAll={onSeeAll}
      />
      <FlatList
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scroll}
        testID="food-sdui-dish-rail"
        data={dishes}
        keyExtractor={(dish) => dish.id}
        renderItem={renderCard}
        initialNumToRender={4}
        maxToRenderPerBatch={6}
        windowSize={5}
      />
    </View>
  );
}

export default memo(FoodSduiDishRail);

const styles = StyleSheet.create({
  wrap: {
    marginBottom: SPACE.ITEM,
  },
  scroll: {
    paddingHorizontal: GUTTER,
    paddingBottom: vs(4),
    gap: hs(12),
  },
  card: {
    backgroundColor: foodTheme.card,
    borderRadius: ms(16),
    overflow: 'hidden',
    ...foodTheme.shadowSoft,
  },
  imageWrap: {
    position: 'relative',
  },
  image: {
    width: '100%',
    aspectRatio: 1,
    borderRadius: ms(16),
    backgroundColor: foodTheme.divider,
  },
  vegMark: {
    position: 'absolute',
    top: vs(6),
    left: hs(6),
    backgroundColor: foodTheme.white,
    borderRadius: ms(4),
    paddingHorizontal: hs(4),
    paddingVertical: vs(2),
  },
  soldOutBadge: {
    position: 'absolute',
    top: vs(6),
    right: hs(6),
    backgroundColor: foodTheme.scrimHeavy,
    borderRadius: ms(6),
    paddingHorizontal: hs(6),
    paddingVertical: vs(2),
  },
  soldOutText: {
    fontSize: ms(9),
    fontWeight: '700',
    color: foodTheme.white,
  },
  addSlot: {
    position: 'absolute',
    right: hs(6),
    bottom: -ms(6),
  },
  body: {
    paddingHorizontal: hs(8),
    paddingTop: ms(12),
    paddingBottom: hs(10),
  },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(5),
    marginBottom: vs(2),
  },
  mrp: {
    fontSize: ms(10.5),
    fontWeight: '500',
    color: foodTheme.textMuted,
    textDecorationLine: 'line-through',
  },
  price: {
    fontSize: ms(13),
    fontWeight: '700',
    color: PRICE_COLOR,
  },
  discountPill: {
    backgroundColor: foodTheme.primarySoft,
    borderRadius: ms(4),
    paddingHorizontal: hs(4),
    paddingVertical: vs(1),
  },
  discountText: {
    fontSize: ms(9),
    fontWeight: '800',
    color: foodTheme.primaryDeep,
  },
  name: {
    fontSize: ms(12),
    fontWeight: '700',
    color: foodTheme.textPrimary,
    lineHeight: ms(16),
    minHeight: ms(32),
  },
  restaurant: {
    fontSize: ms(11),
    fontWeight: '400',
    color: foodTheme.textSecondary,
    marginTop: vs(2),
  },
});
