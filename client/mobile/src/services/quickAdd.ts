import { create } from 'zustand';
import type { AppBrand, DishOptionGroup, ProductVariant } from '@data/types';
import type { DishOptionsSelection } from '@/features/food/components/DishOptionsSheet';
import { gateway, type DishAddon } from '@/services/api/GatewayClient';
import { useCartStore } from '@/state/cartStore';
import { navigationRef } from '@/navigation/navigationRef';
import { storeProfileToFoodRestaurant } from '@/features/food/utils/restaurantForProduct';

/** The minimum a card knows about the item under its Add pill. */
export interface QuickAddInput {
  id: string;
  name: string;
  price: number;
  emoji?: string;
  /** Vertical the card belongs to — decides which cart scope and which vendor page open. */
  app?: AppBrand;
  /** Owning vendor (store / restaurant / medical shop); absent → no redirect, no invented one. */
  storeId?: string;
  /** FOOD only: the restaurant a dish belongs to, when the card carries it instead of a store id. */
  restaurantId?: string;
  /** Category label shown on the card; preselects the vendor page's sub-category filter. */
  category?: string;
  /** List reads set this when a sibling SKU exists, so the size sheet opens without a refetch. */
  hasVariants?: boolean;
}

/** One ticked add-on and how many of it the shopper wants. */
export interface AddonSelection {
  addon: DishAddon;
  quantity: number;
}

interface AddonPrompt {
  item: QuickAddInput;
  addons: DishAddon[];
}

interface VariantPrompt {
  item: QuickAddInput;
  variants: ProductVariant[];
}

interface DishOptionsPrompt {
  item: QuickAddInput;
  variantGroups: DishOptionGroup[];
  modifierGroups: DishOptionGroup[];
}

interface QuickAddState {
  addonPrompt: AddonPrompt | null;
  variantPrompt: VariantPrompt | null;
  dishOptionsPrompt: DishOptionsPrompt | null;
  setAddonPrompt: (prompt: AddonPrompt | null) => void;
  setVariantPrompt: (prompt: VariantPrompt | null) => void;
  setDishOptionsPrompt: (prompt: DishOptionsPrompt | null) => void;
}

/**
 * The one Add flow's prompt state. `QuickAddOverlay` renders the two sheets from here; every card
 * reaches it through `requestQuickAdd`, so no surface can add a line while skipping the options.
 */
export const useQuickAddStore = create<QuickAddState>((set) => ({
  addonPrompt: null,
  variantPrompt: null,
  dishOptionsPrompt: null,
  setAddonPrompt: (addonPrompt) => set({ addonPrompt }),
  setVariantPrompt: (variantPrompt) => set({ variantPrompt }),
  setDishOptionsPrompt: (dishOptionsPrompt) => set({ dishOptionsPrompt }),
}));

const cartVertical = (app?: AppBrand): 'FOOD' | 'MART' | 'PHARMA' | undefined =>
  app === 'FOOD' ? 'FOOD' : app === 'MART' ? 'MART' : app === 'PHARMA' ? 'PHARMA' : undefined;

/** Put the line in the cart without navigating, so one prompt can commit several lines. */
function addLine(
  item: QuickAddInput,
  extra?: { addonIds?: string[]; addonPrice?: number; summary?: string; units?: number },
) {
  void useCartStore.getState().addToCart(
    item.id,
    item.name,
    item.price + (extra?.addonPrice ?? 0),
    item.emoji || 'cart',
    undefined,
    extra?.addonIds,
    extra?.addonPrice,
    extra?.summary,
    { app: cartVertical(item.app), storeId: item.storeId },
    extra?.units ?? 1,
  );
}

function openVendor(item: QuickAddInput) {
  const storeId = item.storeId ?? item.restaurantId;
  if (!storeId || !navigationRef.isReady()) return;
  const nav = navigationRef as unknown as {
    navigate: (name: string, params?: object) => void;
  };
  // Already on that vendor's own page → adding must not push a second copy of it.
  const current = navigationRef.getCurrentRoute();
  const params = current?.params as
    | { storeId?: string; initialVendorStoreId?: string }
    | undefined;
  if (params?.storeId === storeId || params?.initialVendorStoreId === storeId) return;
  if (item.app === 'FOOD') {
    void gateway
      .getStore(storeId)
      .then((row) => {
        if (!row) return;
        nav.navigate('FoodApp', {
          screen: 'RestaurantProfile',
          params: {
            restaurant: storeProfileToFoodRestaurant(row),
            focusDish: { id: item.id, name: item.name },
          },
        });
      })
      .catch(() => {});
    return;
  }
  if (item.app === 'PHARMA') {
    nav.navigate('MedicalShopDetails', { storeId, initialQuery: item.category });
    return;
  }
  nav.navigate('SubApp', { subAppId: 'FA_MART', initialVendorStoreId: storeId });
}

/** Add the line, then open the item's own vendor page — never a stand-in for it. */
function commit(
  item: QuickAddInput,
  extra?: { addonIds?: string[]; addonPrice?: number; summary?: string; units?: number },
) {
  addLine(item, extra);
  openVendor(item);
}

/**
 * The single add path. Reads the item's real options from the gateway, prompts when it has any,
 * and commits immediately when it has none. A failed options read adds the base item — it never
 * blocks the shopper and never invents options.
 */
export async function requestQuickAdd(item: QuickAddInput): Promise<void> {
  const detail = await gateway.getProduct(item.id).catch(() => undefined);
  const product = detail?.product;
  const variants = product?.variants ?? [];
  const storeId = item.storeId ?? product?.storeId;

  if (variants.length > 1) {
    useQuickAddStore.getState().setVariantPrompt({ item: { ...item, storeId }, variants });
    return;
  }
  // The card already knows this SKU has siblings, but the detail read failed: adding the base row
  // would put a guessed size/price in the cart. Send the shopper to the vendor page to choose
  // instead of inventing an option.
  if (!detail && item.hasVariants) {
    openVendor({ ...item, storeId });
    return;
  }
  if (item.app === 'FOOD' && storeId) {
    const options = await gateway
      .getDishOptions(storeId, item.id)
      .catch(() => ({ variantGroups: [] as DishOptionGroup[], modifierGroups: [] as DishOptionGroup[] }));
    if (options.variantGroups.length > 0 || options.modifierGroups.length > 0) {
      useQuickAddStore.getState().setDishOptionsPrompt({
        item: { ...item, storeId },
        variantGroups: options.variantGroups,
        modifierGroups: options.modifierGroups,
      });
      return;
    }
    const addons = await gateway.getDishAddons(storeId, item.id).catch(() => [] as DishAddon[]);
    if (addons.length > 0) {
      useQuickAddStore.getState().setAddonPrompt({ item: { ...item, storeId }, addons });
      return;
    }
  }
  commit({ ...item, storeId });
}

/** One chosen sibling SKU and how many units of it. */
export interface VariantSelection {
  variant: ProductVariant;
  quantity: number;
}

/**
 * Sheet confirmation: every chosen sibling SKU lands as its own cart line with its own quantity,
 * then the vendor page opens once — so a 500 ml + two 1 L adds in a single pass.
 */
export function confirmVariants(selections: VariantSelection[]): void {
  const prompt = useQuickAddStore.getState().variantPrompt;
  if (!prompt) return;
  useQuickAddStore.getState().setVariantPrompt(null);
  const lines = selections.filter((s) => s.quantity > 0);
  if (lines.length === 0) return;
  lines.forEach(({ variant, quantity }) =>
    addLine(
      {
        ...prompt.item,
        id: variant.id,
        name: variant.label ? `${prompt.item.name} (${variant.label})` : prompt.item.name,
        price: variant.price,
      },
      { units: Math.max(1, quantity) },
    ),
  );
  openVendor(prompt.item);
}

export function confirmAddons(selected: AddonSelection[]): void {
  const prompt = useQuickAddStore.getState().addonPrompt;
  if (!prompt) return;
  useQuickAddStore.getState().setAddonPrompt(null);
  const addonPrice = selected.reduce((sum, l) => sum + l.addon.price * l.quantity, 0);
  commit(prompt.item, {
    addonIds: selected.map((l) => l.addon.id),
    addonPrice,
    summary: selected
      .map((l) => (l.quantity > 1 ? `${l.addon.name} ×${l.quantity}` : l.addon.name))
      .join(', '),
  });
}

/** Sheet confirmation for seller-defined variant/modifier groups (0234). */
export function confirmDishOptions(selection: DishOptionsSelection): void {
  const prompt = useQuickAddStore.getState().dishOptionsPrompt;
  if (!prompt) return;
  useQuickAddStore.getState().setDishOptionsPrompt(null);
  commit(prompt.item, {
    summary: selection.summary,
    addonPrice: selection.priceDelta,
  });
}

/** Exposed for surfaces that already hold the parsed detail and want to skip the refetch. */
export function promptVariant(item: QuickAddInput, variants: ProductVariant[]): void {
  useQuickAddStore.getState().setVariantPrompt({ item, variants });
}
