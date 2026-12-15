import React, { memo, useCallback } from 'react';
import { FlatList, StyleSheet } from 'react-native';
import { hs } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { useRailCardWidth } from '@/theme/cards';
import type { Product, SpecialDish } from '@data/types';
import type { DishCard } from '@/services/api/GatewayClient';
import { dishToProduct } from '@data/food/specials';
import { availabilityFields } from '@/lib/availability';
import FoodProductCard from '@/features/food/cards/FoodProductCard';
import { SectionHeader, limitRows, sectionSeeAllHandlers } from './common';
import type { SectionProps } from './common';
import { seeAllHeaderProps } from '@/lib/sduiSeeAll';

interface DishRailSectionProps extends SectionProps {
  /** ACTIVE `directory.menus` dishes the compile pass resolved (`foodSpecials.dishes`). */
  dishes?: DishCard[] | undefined;
}

/**
 * Map one compiled dish card onto the Food `SpecialDish` model, carrying the menu taxonomy the
 * gateway resolved (section → sub-category) so the card and its detail page agree with the
 * restaurant's own menu.
 */
function dishCardToDish(d: DishCard): SpecialDish {
  return {
    id: d.id,
    dishName: d.name,
    ...(d.nameTa ? { dishNameTa: d.nameTa } : {}),
    restaurant: d.venue ?? '',
    restaurantId: d.venueId,
    price: d.price,
    ...(d.originalPrice ? { mrp: d.originalPrice } : {}),
    image: d.image ?? '',
    isVeg: d.isVeg ?? true,
    description: '',
    ...(d.cuisine ? { cuisine: d.cuisine } : {}),
    ...(d.rating ? { rating: d.rating } : {}),
    ...(d.sectionId ? { sectionId: d.sectionId } : {}),
    ...(d.sectionName ? { sectionName: d.sectionName } : {}),
    ...(d.subCategoryId ? { subCategoryId: d.subCategoryId } : {}),
    ...(d.subCategoryName ? { subCategoryName: d.subCategoryName } : {}),
    inStock: d.inStock !== false,
    ...availabilityFields(d),
  };
}

/**
 * A Food dish rail on Main Home or the Food screen: the compiled `directory.menus` rows a
 * `dishRail` resolves, drawn with the Food card (veg mark, restaurant line, price, Add). It is the
 * dish counterpart of `DealsOfDaySection`, so a dish rail never borrows the Mart product skin.
 */
function DishRailSection({
  dishes,
  title,
  subtitle,
  accent,
  limit,
  seeAllLabel,
  seeAllRoute,
  seeAllSection,
  onLaunchSubApp,
  onOpenDeals,
  onOpenFoodCategory,
  onOpenCategoryDrillIn,
  onOpenSectionList,
  onOpenStoreList,
  onProductClick,
  quantityOf,
  onAddToCart,
  onUpdateQuantity,
}: DishRailSectionProps) {
  const rows = limitRows(dishes ?? [], limit).map(dishCardToDish);
  const railWidth = useRailCardWidth();

  const renderCard = useCallback(
    ({ item }: { item: SpecialDish }) => {
      const quantity = quantityOf?.(item.id) ?? 0;
      return (
        <FoodProductCard
          product={dishToProduct(item)}
          variant="rail"
          width={railWidth}
          imageAspect={1}
          showPrice
          showRating={false}
          showBadge={false}
          quantity={quantity}
          isAdded={quantity > 0}
          nameLines={2}
          compactPrice
          subtitle={item.restaurant}
          onPress={() => onProductClick?.(dishToProduct(item) as Product)}
          onAdd={() => onAddToCart?.(dishToProduct(item) as Product)}
          onIncrement={() => onUpdateQuantity?.(item.id, 1)}
          onDecrement={() => onUpdateQuantity?.(item.id, -1)}
        />
      );
    },
    [railWidth, quantityOf, onProductClick, onAddToCart, onUpdateQuantity],
  );

  if (rows.length === 0) return null;

  return (
    <>
      <SectionHeader
        title={title ?? ''}
        subtitle={subtitle}
        accent={accent}
        {...seeAllHeaderProps(
          seeAllSection ?? { title, seeAllLabel, seeAllRoute },
          'FOOD',
          sectionSeeAllHandlers({
            onLaunchSubApp,
            onOpenDeals,
            onOpenFoodCategory,
            onOpenCategoryDrillIn,
            onOpenSectionList,
            onOpenStoreList,
          }),
        )}
      />
      <FlatList
        horizontal
        data={rows}
        keyExtractor={(dish) => dish.id}
        renderItem={renderCard}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scroll}
      />
    </>
  );
}

export default memo(DishRailSection);

const styles = StyleSheet.create({
  scroll: {
    paddingLeft: hs(12),
    paddingRight: hs(4),
    paddingBottom: SPACE.BLOCK,
    gap: hs(8),
  },
});
