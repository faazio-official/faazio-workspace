import React, { memo } from 'react';
import type { Product } from '@data/types';
import MartProductCard from '@/features/ecommerce/cards/MartProductCard';

interface AdProductCardProps {
  product: Product;
  width?: number;
  /** Cart line quantity (0 = not added). */
  quantity?: number;
  onPress?: (product: Product) => void;
  onAdd?: (product: Product) => void;
  onIncrement?: () => void;
  onDecrement?: () => void;
}

// The cart line is read inside MartProductCard (per-card subscription), so the quantity prop is
// accepted only for API compatibility with the AD shelf's `quantityOf` callback.

/**
 * A paid (sponsored) slot on the Home ad shelves. There is no ad-specific card anatomy: the
 * sponsored row is the one `MartProductCard`, rendered without its rating star and discount badge
 * so paid placements never out-shout the organic feed around them. Carrying the pack/unit pill,
 * the struck-through MRP, the "Add ⌃" options entry and the closed-store treatment for free —
 * one card, one behaviour.
 *
 * The AD disclosure is owned by the shelf header (`SponsoredAdsSection`), not by the card.
 */
const AdProductCard = memo(function AdProductCard({
  product,
  width,
  onPress,
  onAdd,
  onIncrement,
  onDecrement,
}: AdProductCardProps) {
  return (
    <MartProductCard
      product={product}
      variant="rail"
      width={width}
      originalPrice={product.originalPrice}
      showRating={false}
      showBadge={false}
      nameLines={2}
      onPress={onPress}
      onAdd={onAdd}
      onIncrement={onIncrement}
      onDecrement={onDecrement}
    />
  );
});

export default AdProductCard;
