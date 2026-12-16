import React from 'react';
import AddonPickerSheet from '@/features/food/components/AddonPickerSheet';
import DishOptionsSheet from '@/features/food/components/DishOptionsSheet';
import VariantPickerSheet from '@/components/shared/VariantPickerSheet';
import {
  confirmAddons,
  confirmDishOptions,
  confirmVariants,
  useQuickAddStore,
} from '@/services/quickAdd';

/**
 * Mounted once at the app root. Every card's Add goes through `requestQuickAdd`; when the item
 * really has add-ons or sibling SKUs, its prompt lands here and commits through the same service.
 */
export default function QuickAddOverlay() {
  const addonPrompt = useQuickAddStore((s) => s.addonPrompt);
  const variantPrompt = useQuickAddStore((s) => s.variantPrompt);
  const dishOptionsPrompt = useQuickAddStore((s) => s.dishOptionsPrompt);
  const clearAddons = useQuickAddStore((s) => s.setAddonPrompt);
  const clearVariants = useQuickAddStore((s) => s.setVariantPrompt);
  const clearDishOptions = useQuickAddStore((s) => s.setDishOptionsPrompt);

  return (
    <>
      <AddonPickerSheet
        visible={Boolean(addonPrompt)}
        dishName={addonPrompt?.item.name ?? ''}
        basePrice={addonPrompt?.item.price ?? 0}
        addons={addonPrompt?.addons ?? []}
        onClose={() => clearAddons(null)}
        onConfirm={confirmAddons}
      />
      <VariantPickerSheet
        visible={Boolean(variantPrompt)}
        productName={variantPrompt?.item.name ?? ''}
        variants={variantPrompt?.variants ?? []}
        onClose={() => clearVariants(null)}
        onConfirm={confirmVariants}
      />
      <DishOptionsSheet
        visible={Boolean(dishOptionsPrompt)}
        dishName={dishOptionsPrompt?.item.name ?? ''}
        basePrice={dishOptionsPrompt?.item.price ?? 0}
        variantGroups={dishOptionsPrompt?.variantGroups ?? []}
        modifierGroups={dishOptionsPrompt?.modifierGroups ?? []}
        onClose={() => clearDishOptions(null)}
        onConfirm={confirmDishOptions}
      />
    </>
  );
}
