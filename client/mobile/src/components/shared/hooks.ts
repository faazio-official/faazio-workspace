import { useCallback } from 'react';
import { useCartStore } from '@/state/cartStore';
import type { Product } from '@data/types';

/**
 * Quantity of one cart line as a primitive subscription. Because the selector returns a number,
 * a card that renders one product re-renders only when *that* line's quantity changes — a tap on
 * one card no longer repaints every other card in the feed.
 */
export function useCartLineQuantity(productId: string): number {
  return useCartStore((s) => {
    const line = s.cart.find((i) => i.id === productId);
    return line ? line.quantity : 0;
  });
}

/**
 * Turn a Product into cart actions (quantity, add, +/− stepper). Kept in
 * shared/ so any card (search results, catalog grids, favourites) can wire
 * add-to-cart without duplicating the store plumbing.
 *
 * The write is optimistic: `cartStore.addToCart`/`updateQuantity` set the new line synchronously and
 * reconcile with the gateway in the background, so the pill flips on the press frame and the screen
 * does not wait for the network.
 */
export function useCartProductActions(product: Product) {
  const quantity = useCartLineQuantity(product.id);
  const addToCart = useCartStore((s) => s.addToCart);
  const updateQuantity = useCartStore((s) => s.updateQuantity);

  const onAdd = useCallback(() => {
    const vertical =
      product.app === 'FOOD' || product.app === 'MART' || product.app === 'PHARMA' ? product.app : undefined;
    void addToCart(
      product.id,
      product.name,
      product.price,
      product.emoji,
      undefined,
      undefined,
      undefined,
      undefined,
      vertical ? { app: vertical } : undefined,
    );
  }, [addToCart, product.id, product.name, product.price, product.emoji, product.app]);

  const onIncrement = useCallback(() => {
    void updateQuantity(product.id, 1);
  }, [updateQuantity, product.id]);

  const onDecrement = useCallback(() => {
    void updateQuantity(product.id, -1);
  }, [updateQuantity, product.id]);

  return {
    quantity,
    isAdded: quantity > 0,
    onAdd,
    onIncrement,
    onDecrement,
  };
}
