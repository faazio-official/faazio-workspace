import React, { memo } from 'react';
import ProductCardBase from '@/components/shared/ProductCardBase';
import { useCartLineQuantity } from '@/components/shared/hooks';
import type { Product } from '@data/types';
import type { CardVariant } from '@data/schema';

interface Props {
  product: Product;
  quantity?: number;
  isAdded?: boolean;
  onPress?: (product: Product) => void;
  onAdd?: (product: Product) => void;
  onIncrement?: () => void;
  onDecrement?: () => void;
  variant?: Extract<CardVariant, 'grid2' | 'rail' | 'stack' | 'tile' | 'detail-row' | 'flash'>;
  roundedImageBottom?: boolean;
  showAdLabel?: boolean;
  showDescription?: boolean;
  originalPrice?: number;
  width?: number;
  imageAspect?: number;
  nameLines?: number;
  showPrice?: boolean;
  showAddButton?: boolean;
  showRating?: boolean;
  showBadge?: boolean;
  showHeart?: boolean;
  compactPrice?: boolean;
  /** Overrides the restaurant line; defaults to the dish's `shop`. */
  subtitle?: string;
}

const FoodProductCard = memo(function FoodProductCard({
  variant = 'grid2',
  roundedImageBottom = true,
  showAdLabel = false,
  showDescription = false,
  imageAspect = 1,
  showBadge = false,
  showHeart = false,
  ...props
}: Props) {
  return (
    <ProductCardBase
      {...props}
      quantity={useCartLineQuantity(props.product.id)}
      product={props.product}
      subtitle={props.subtitle ?? props.product.shop}
      appBrand="FOOD"
      variant={variant}
      showBadge={showBadge}
      showHeart={showHeart}
      roundedImageBottom={roundedImageBottom}
      showAdLabel={showAdLabel}
      showDescription={showDescription}
      imageAspect={imageAspect}
    />
  );
});

export default FoodProductCard;
