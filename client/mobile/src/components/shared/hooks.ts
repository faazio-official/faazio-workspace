import { useCallback } from 'react';
import { useCartStore } from '@/state/cartStore';
import { requestQuickAdd } from '@/services/quickAdd';
import type { Product } from '@data/types';

/**
 * Quantity of one cart line as a primitive subscription. The store keeps an O(1) `qtyById` index,
 * so a feed of N cards costs N map lookups per cart write instead of N linear scans — and a tap on
 * one card re-renders only that line.
 */
export function useCartLineQuantity(productId: string): number {
  return useCartStore((s) => s.qtyById[productId] ?? 0);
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
    // Every card's Add goes through the one flow: real options first, then the item's own page.
    void requestQuickAdd({
      id: product.id,
      name: product.name,
      price: product.price,
      emoji: product.emoji,
      app: product.app,
      storeId: product.storeId,
      category: product.category,
      hasVariants: product.hasVariants,
    });
  }, [product]);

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
