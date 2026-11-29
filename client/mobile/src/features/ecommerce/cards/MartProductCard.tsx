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
  ratingOnImage?: boolean;
}

const MartProductCard = memo(function MartProductCard({
  variant = 'grid2',
  roundedImageBottom = true,
  showAdLabel = false,
  showDescription = false,
  imageAspect = 1,
  showHeart = false,
  nameLines = 2,
  showRating = false,
  showBadge = false,
  ...props
}: Props) {
  // Own cart line: the tap repaints this card only, never the whole grid behind it.
  const quantity = useCartLineQuantity(props.product.id);
  return (
    <ProductCardBase
      {...props}
      quantity={quantity}
      product={props.product}
      appBrand="MART"
      variant={variant}
      showHeart={showHeart}
      roundedImageBottom={roundedImageBottom}
      showAdLabel={showAdLabel}
      showDescription={showDescription}
      imageAspect={imageAspect}
      nameLines={nameLines}
      showRating={showRating}
      showBadge={showBadge}
    />
  );
});

export default MartProductCard;
