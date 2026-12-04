import { create } from 'zustand';
import { gateway } from '@/services/api/GatewayClient';
import { useAuthStore } from '@/state/authStore';
import { inScope, type CartScope } from '@/utils/cartScope';

export interface CartItem {
  id: string;
  name: string;
  price: number;
  quantity: number;
  imageUrl?: string;
  emoji: string;
  originalPrice?: number;
  qtyDesc?: string;
  category?: 'MART' | 'FOOD' | 'PHARMA';
  /**
   * Vendor that sells this line, resolved from the product's `storeId`. Combined with `category`
   * it gives every pill/cart view its scope: mart home = all MART lines, a vendor page = that
   * vendor's lines only.
   */
  storeId?: string;
  /**
   * Owning restaurant when this line was added from a restaurant page (profile
   * or its offers page). Untagged lines (search, product detail, Mart/Pharma,
   * seeds) belong to the common cart only. Enables the restaurant-isolated
   * cart view without a second store.
   */
  restaurantId?: string;
  /** Selected add-on ids for this line (validated + re-priced by checkout). */
  addonIds?: string[];
  /** Per-unit add-on total in whole rupees (display only; checkout is authoritative). */
  addonPrice?: number;
  /** Human summary of the selected extras, shown under the line in the cart. */
  addonSummary?: string;
}

export type CartCategory = 'MART' | 'FOOD' | 'PHARMA';

const SYNC_ERROR = 'Could not sync your cart. Please try again.';

/**
 * Serialises the gateway cart writes. Each mutation computes its own optimistic patch, but the
 * remote calls must land in tap order: the gateway SETs the absolute quantity (never increments),
 * so two overlapping `updateCartItem` calls carrying stale totals can finish out of order and the
 * last writer wins with the wrong quantity. It also keeps a failed write's rollback from clobbering
 * a newer successful one. Local optimistic state stays untouched — only the remote writes queue.
 */
let cartWriteChain: Promise<void> = Promise.resolve();
function enqueueCartWrite(run: () => Promise<void>): Promise<void> {
  const next = cartWriteChain.then(run, run);
  cartWriteChain = next.catch(() => {});
  return next;
}

interface CartState {
  cart: CartItem[];
  /**
   * `quantity` per product id, rebuilt with `cart` on every write. Cards read it through
   * `useCartLineQuantity`, so rendering a line is an O(1) lookup instead of a linear scan of the
   * whole cart for every mounted card on every mutation.
   */
  qtyById: Record<string, number>;
  /** True once the durable cart has been pulled from the gateway (remote mode only). */
  hydrated: boolean;
  /** A server write is in flight. */
  syncing: boolean;
  /** Last failed write, cleared on the next successful one. */
  syncError: string | null;
  addToCart: (
    id: string,
    name: string,
    price: number,
    emoji: string,
    restaurantId?: string,
    addonIds?: string[],
    addonPrice?: number,
    addonSummary?: string,
    /**
     * Where the add happened (vertical + vendor). Used for the line's scope until the gateway
     * resolves it from the catalog; guests have no server line, so this is their only scope.
     */
    scope?: { app?: CartCategory; storeId?: string },
    /** Units added in this call (a quantity chosen in an options sheet). Defaults to 1. */
    units?: number,
  ) => Promise<void>;
  removeFromCart: (itemId: string) => Promise<void>;
  updateQuantity: (itemId: string, delta: number) => Promise<void>;
  clearCart: () => Promise<void>;
  /** Remove only the lines owned by a restaurant (leaves common/other lines). */
  clearRestaurantCart: (restaurantId: string) => Promise<void>;
  /** Remove every line inside a scope (a vertical, or one vendor inside it). */
  clearScope: (scope: CartScope) => Promise<void>;
  replaceCart: (items: CartItem[]) => void;
  /** Pull the durable cart from the gateway and resolve product details (remote mode only). */
  hydrate: () => Promise<void>;
  /** Drop the device cache on sign-out without touching the server cart. */
  resetLocal: () => void;
  totalQty: () => number;
}

/**
 * Server-authoritative cart for signed-in users. The gateway (`inventory.carts`) is the source of
 * truth; the local array is an optimistic cache. Every mutation awaits the server write and rolls
 * the UI back on failure. In mock/offline mode (`remoteEnabled === false`) the store degrades to
 * device-local state instead of fabricating a successful server write.
 *
 * Signed-out guest browsing is deliberately device-local: a guest can add/remove/update lines, but
 * `/cart` is auth-scoped, so calling it would 401 and roll the line back. `hydrateUserStores()`
 * merges this local cart into the account when the guest signs in.
 */
function canSyncCart(): boolean {
  return gateway.remoteEnabled && useAuthStore.getState().isAuthenticated;
}

/** Rebuild the O(1) quantity index from the cart array. */
function qtyMap(cart: CartItem[]): Record<string, number> {
  const map: Record<string, number> = {};
  for (const line of cart) map[line.id] = line.quantity;
  return map;
}

/** Cart writes go through here so `cart` and `qtyById` can never drift apart. */
function cartPatch(cart: CartItem[], extra: Partial<CartState> = {}): Partial<CartState> {
  return { cart, qtyById: qtyMap(cart), ...extra };
}

/**
 * Take the vertical/vendor the gateway resolved from the catalog for the lines it just returned.
 * The server is the authority on where a product is sold, so its scope wins over the caller's hint.
 */
function adoptServerScope(
  set: (update: (state: CartState) => Partial<CartState>) => void,
  remote: { productId: string; app?: CartItem['category']; storeId?: string }[],
) {
  const byId = new Map(remote.map((line) => [line.productId, line]));
  set((state) =>
    cartPatch(
      state.cart.map((item) => {
        const line = byId.get(item.id);
        if (!line || (line.app === undefined && !line.storeId)) return item;
        return {
          ...item,
          category: line.app ?? item.category,
          // The server's `coalesce(store_id, '')` can hand back an empty string for a
          // catalog row with no store: never let it overwrite a real vendor tag.
          storeId: line.storeId || item.storeId,
        };
      }),
    ),
  );
}
export const useCartStore = create<CartState>()((set, get) => ({
  cart: [],
  qtyById: {},
  hydrated: false,
  syncing: false,
  syncError: null,

  addToCart: async (
    id,
    name,
    price,
    emoji,
    restaurantId,
    addonIds,
    addonPrice,
    addonSummary,
    scope,
    units = 1,
  ) => {
    const add = Math.max(1, Math.floor(units));
    const prev = get().cart;
    const existing = prev.find((i) => i.id === id);
    const nextQty = (existing?.quantity ?? 0) + add;
    const nextCart = existing
      ? prev.map((i) =>
          i.id === id
            ? {
                ...i,
                quantity: nextQty,
                // Adopt an untagged line into the restaurant that re-adds it.
                restaurantId: i.restaurantId ?? restaurantId,
                category: i.category ?? scope?.app,
                storeId: i.storeId ?? scope?.storeId,
                // A new add-on selection replaces the line's extras; omitted keeps them.
                addonIds: addonIds ?? i.addonIds,
                addonPrice: addonPrice ?? i.addonPrice,
                addonSummary: addonSummary ?? i.addonSummary,
              }
            : i,
        )
      : [
          ...prev,
          {
            id,
            name,
            price,
            quantity: add,
            emoji,
            restaurantId,
            category: scope?.app,
            storeId: scope?.storeId,
            ...(addonIds ? { addonIds } : {}),
            ...(addonPrice !== undefined ? { addonPrice } : {}),
            ...(addonSummary ? { addonSummary } : {}),
          },
        ];
    set(cartPatch(nextCart, { syncError: null }));

    if (!canSyncCart()) return;

    await enqueueCartWrite(async () => {
      set({ syncing: true });
      try {
        // The gateway's POST/PUT both SET the absolute quantity (not increment), so an existing line
        // must send its next total — otherwise re-adding an item would reset it to 1.
        const written = existing
          ? await gateway.updateCartItem(id, nextQty, addonIds, addonPrice, addonSummary)
          : await gateway.addToCart(id, add, addonIds, addonPrice, addonSummary);
        adoptServerScope(set, written.items);
        void gateway.trackEvent(id, 'cart_add').catch(() => {});
      } catch {
        set(cartPatch(prev, { syncError: SYNC_ERROR }));
      } finally {
        set({ syncing: false });
      }
    });
  },

  removeFromCart: async (itemId) => {
    const prev = get().cart;
    if (!prev.some((i) => i.id === itemId)) return;
    set(cartPatch(prev.filter((i) => i.id !== itemId), { syncError: null }));

    if (!canSyncCart()) return;

    set({ syncing: true });
    try {
      await gateway.removeCartItem(itemId);
    } catch {
      set(cartPatch(prev, { syncError: SYNC_ERROR }));
    } finally {
      set({ syncing: false });
    }
  },

  updateQuantity: async (itemId, delta) => {
    const prev = get().cart;
    const current = prev.find((i) => i.id === itemId);
    if (!current) return;
    const nextQty = current.quantity + delta;
    const nextCart =
      nextQty > 0
        ? prev.map((i) => (i.id === itemId ? { ...i, quantity: nextQty } : i))
        : prev.filter((i) => i.id !== itemId);
    set(cartPatch(nextCart, { syncError: null }));

    if (!canSyncCart()) return;

    await enqueueCartWrite(async () => {
      set({ syncing: true });
      try {
        if (nextQty > 0)
          await gateway.updateCartItem(itemId, nextQty, current.addonIds, current.addonPrice, current.addonSummary);
        else await gateway.removeCartItem(itemId);
      } catch {
        set(cartPatch(prev, { syncError: SYNC_ERROR }));
      } finally {
        set({ syncing: false });
      }
    });
  },

  clearCart: async () => {
    const prev = get().cart;
    if (prev.length === 0) return;
    const ids = prev.map((i) => i.id);
    set(cartPatch([], { syncError: null }));

    if (!canSyncCart()) return;

    await enqueueCartWrite(async () => {
      set({ syncing: true });
      try {
        const results = await Promise.allSettled(ids.map((id) => gateway.removeCartItem(id)));
        const failed = new Set(
          ids.filter((_, i) => results[i].status === 'rejected'),
        );
        if (failed.size > 0) {
          // Re-add only the lines the server refused to delete; successfully deleted lines stay gone.
          set(cartPatch(prev.filter((i) => failed.has(i.id)), { syncError: SYNC_ERROR }));
        }
      } finally {
        set({ syncing: false });
      }
    });
  },

  clearRestaurantCart: async (restaurantId) => {
    await get().clearScope({ storeId: restaurantId });
  },

  clearScope: async (scope) => {
    const prev = get().cart;
    const ids = prev.filter((i) => inScope(i, scope)).map((i) => i.id);
    if (ids.length === 0) return;
    set(cartPatch(prev.filter((i) => !inScope(i, scope)), { syncError: null }));

    if (!canSyncCart()) return;

    await enqueueCartWrite(async () => {
      set({ syncing: true });
      try {
        const results = await Promise.allSettled(ids.map((id) => gateway.removeCartItem(id)));
        const failed = new Set(
          ids.filter((_, i) => results[i].status === 'rejected'),
        );
        if (failed.size > 0) {
          set(
            cartPatch(prev.filter((i) => !inScope(i, scope) || failed.has(i.id)), {
              syncError: SYNC_ERROR,
            }),
          );
        }
      } finally {
        set({ syncing: false });
      }
    });
  },

  replaceCart: (items) => set(cartPatch(items)),

  hydrate: async () => {
    if (!canSyncCart()) {
      // A guest (or an offline build) has no server cart to pull; the device-local guest cart
      // stays exactly as the user left it.
      set({ hydrated: true });
      return;
    }
    try {
      const remote = await gateway.getCart();
      if (!remote.items.length) {
        // A successful empty response is authoritative: never keep fixture/previous-user lines.
        set(cartPatch([], { hydrated: true, syncError: null }));
        return;
      }
      const products = await gateway.getProductsByIds(remote.items.map((i) => i.productId));
      const items: CartItem[] = remote.items.map((ci) => {
        const p = products.find((pp) => pp.id === ci.productId);
        return {
          id: ci.productId,
          name: p?.name ?? ci.productId,
          price: p?.price ?? 0,
          quantity: ci.qty,
          emoji: p?.emoji ?? 'cart',
          imageUrl: p?.image || undefined,
          originalPrice: p?.originalPrice,
          category: ci.app ?? p?.app,
          storeId: ci.storeId ?? p?.storeId,
          addonIds: ci.addonIds,
          addonPrice: ci.addonPrice,
          addonSummary: ci.addonSummary,
        };
      });
      set(cartPatch(items, { hydrated: true, syncError: null }));
    } catch {
      // Keep the current cache (stale-but-honest) and surface the failed refresh.
      set({ hydrated: true, syncError: 'Could not load your cart.' });
    }
  },

  resetLocal: () =>
    set(cartPatch([], { hydrated: false, syncing: false, syncError: null })),

  totalQty: () => get().cart.reduce((acc, curr) => acc + curr.quantity, 0),
}));
