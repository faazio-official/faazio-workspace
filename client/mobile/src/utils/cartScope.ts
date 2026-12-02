import type { CartCategory, CartItem } from '@/state/cartStore';

/**
 * A view over the one durable cart: which vertical, and optionally which vendor.
 * Every pill and the Cart page read the cart through a scope, so one cart can be
 * counted per app (Mart / Food / Pharma) and narrowed to a single vendor inside
 * that app's vendor page.
 */
export interface CartScope {
  app?: CartCategory;
  /** Vendor (store) the user is inside; narrows the view to that vendor's lines. */
  storeId?: string;
}

/** Vendor of a line: catalog-resolved scope first, then the restaurant tag older lines carry. */
export function lineStoreId(item: CartItem): string | undefined {
  return item.storeId || item.restaurantId;
}

export function inScope(item: CartItem, scope: CartScope): boolean {
  if (scope.app && item.category !== scope.app) return false;
  if (scope.storeId && lineStoreId(item) !== scope.storeId) return false;
  return true;
}

export function scopeItems(cart: CartItem[], scope: CartScope): CartItem[] {
  return cart.filter((item) => inScope(item, scope));
}

/** Total units (not lines) inside the scope — adding one unit counts as one item. */
export function scopeCount(cart: CartItem[], scope: CartScope): number {
  return scopeItems(cart, scope).reduce((sum, item) => sum + item.quantity, 0);
}

/** Pill label. Three glyphs wide at most, so the pill never resizes between 1 and 90+. */
export function countLabel(count: number): string {
  if (count <= 0) return '0';
  return count > 99 ? '99+' : String(count);
}

/**
 * Units in one restaurant's food slice. A server-hydrated line carries `category` +
 * `storeId` but no `restaurantId` (see `cartStore.hydrate`), so the restaurant pill
 * counts through the scope — never by the raw `restaurantId` tag, which reads 0 for
 * every previously-added dish until the next add re-tags it.
 */
export function restaurantCartCount(cart: CartItem[], restaurantId: string): number {
  return scopeCount(cart, { app: 'FOOD', storeId: restaurantId });
}
