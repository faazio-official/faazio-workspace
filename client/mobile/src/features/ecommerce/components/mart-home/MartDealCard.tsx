import React, { memo, useMemo } from 'react';
import ProductCardBase from '@/components/shared/ProductCardBase';
import type { Product } from '@data/types';

interface MartDealCardProps {
  image: string;
  name: string;
  price: number;
  originalPrice?: number;
  /** Pack size shown in the pill on the image's bottom-left (e.g. "500 g", "Pack of 6"). */
  unit?: string;
  width?: number;
  quantity?: number;
  onPress?: () => void;
  onAdd?: () => void;
  onIncrement?: () => void;
  onDecrement?: () => void;
}

/**
 * Mart deal/essential card. A thin adapter over `ProductCardBase` so the home
 * rails render the exact same anatomy as every other product card: pack pill
 * and Add on the image's bottom edge, price + % off, then a 2-line name.
 */
const MartDealCard = memo(function MartDealCard({
  image,
  name,
  price,
  originalPrice,
  unit,
  width,
  quantity = 0,
  onPress,
  onAdd,
  onIncrement,
  onDecrement,
}: MartDealCardProps) {
  const product = useMemo(
    () =>
      ({
        id: name,
        name,
        price,
        emoji: '',
        image,
        desc: '',
        rating: 0,
        app: 'MART',
        category: 'mart',
        unit,
      }) satisfies Product,
    [image, name, price, unit],
  );

  return (
    <ProductCardBase
      product={product}
      appBrand="MART"
      variant="rail"
      imageAspect={1}
      width={width}
      quantity={quantity}
      originalPrice={originalPrice}
      showBadge={false}
      showRating={false}
      onPress={onPress}
      onAdd={onAdd}
      onIncrement={onIncrement}
      onDecrement={onDecrement}
    />
  );
});

export default MartDealCard;
