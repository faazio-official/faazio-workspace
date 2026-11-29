import React, { memo } from 'react';
import ProductCardBase from '@/components/shared/ProductCardBase';
import { useCartLineQuantity } from '@/components/shared/hooks';
import type { Product } from '@data/types';
import type { CardVariant } from '@data/schema';

interface Props {
  product: Product;
  quantity?: number;
  isAdded?: boolean;
  isFavorite?: boolean;
  onPress?: (product: Product) => void;
  onAdd?: (product: Product) => void;
  onIncrement?: () => void;
  onDecrement?: () => void;
  onFavorite?: () => void;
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
}

const PharmaProductCard = memo(function PharmaProductCard({
  variant = 'grid2',
  roundedImageBottom = true,
  showAdLabel = false,
  showDescription = false,
  imageAspect = 1,
  showHeart = true,
  ...props
}: Props) {
  return (
<ProductCardBase
       {...props}
       quantity={useCartLineQuantity(props.product.id)}
       product={props.product}
       appBrand="PHARMA"
       variant={variant}
       showHeart={showHeart}
       roundedImageBottom={roundedImageBottom}
       showAdLabel={showAdLabel}
       showDescription={showDescription}
       imageAspect={imageAspect}
       priceLabel="Price on prescription"
     />
  );
});

export default PharmaProductCard;
