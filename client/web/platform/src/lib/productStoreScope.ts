export interface ProductStoreOption {
  storeId: string;
  isLive: boolean;
}

export function resolveLiveProductStoreId(
  stores: ProductStoreOption[],
  preferredIds: Array<string | undefined>,
): string {
  for (const preferredId of preferredIds) {
    if (preferredId && stores.some((store) => store.storeId === preferredId && store.isLive)) {
      return preferredId;
    }
  }
  return stores.find((store) => store.isLive)?.storeId ?? "";
}
