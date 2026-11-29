import React, { memo, useCallback } from 'react';
import type { Product } from '@data/types';
import type { SponsoredProduct } from '@/services/api/GatewayClient';
import SponsoredRail from '@/components/shared/SponsoredRail';
import UniversalFeedCard from '@/features/home/cards/UniversalFeedCard';
import { PRODUCT_CARD_WIDTH } from '@/theme/cards';
import { useCartStore } from '@/state/cartStore';

interface SponsoredRailSectionProps {
  /** The placement this rail reads (`GET /ads/live?slot=…`). Defaults to the Home rail. */
  placement?: string;
  onProductClick?: (product: any) => void;
}

/**
 * Home's paid shelf. The ad-server fill, impression/click events, last-click attribution and the
 * AD disclosure all live in the shared `SponsoredRail`; Home only supplies its card.
 */
function SponsoredRailSection({ placement = 'HOME_TOP', onProductClick }: SponsoredRailSectionProps) {
  const quantityOf = useCallback(
    (productId: string) => {
      // Non-reactive on purpose: each card reads its own line (`useCartLineQuantity`), so a tap does
      // not re-render this rail (or the feed around it).
      const line = useCartStore.getState().cart.find((entry) => entry.id === productId);
      return line?.quantity ?? 0;
    },
    [],
  );
  const addToCart = useCartStore((s) => s.addToCart);
  const updateQuantity = useCartStore((s) => s.updateQuantity);

  return (
    <SponsoredRail
      placement={placement}
      onProductClick={onProductClick}
      addToCart={addToCart}
      quantityOf={quantityOf}
      onIncrement={(id) => void updateQuantity(id, 1)}
      onDecrement={(id) => void updateQuantity(id, -1)}
      renderCard={(product: SponsoredProduct, h) => (
        <UniversalFeedCard
          key={product.id}
          product={product as unknown as Product}
          variant="rail"
          width={PRODUCT_CARD_WIDTH}
          imageAspect={1}
          showAdLabel
          showAddButton
          quantity={h.quantity}
          isAdded={h.isAdded}
          showRating={false}
          showBadge={false}
          nameLines={2}
          compactPrice
          onPress={h.onPress}
          onAdd={h.onAdd}
          onIncrement={h.onIncrement}
          onDecrement={h.onDecrement}
        />
      )}
    />
  );
}

export default memo(SponsoredRailSection);
