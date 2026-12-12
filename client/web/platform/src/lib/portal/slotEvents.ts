// The server tells the console when it drops the active-account pointer: every route that clears it
// (an expired slot, a full sign-out, a password change) sets `X-Portal-Slot-Cleared` on its response,
// and each read hands that header here. Two things follow, and both are what stop one seller's
// account from being painted — or read — as another's:
//
//   - the dead slot's card is marked expired and the pointer is dropped, so no later call runs as
//     whichever slot the browser still had written down (slot 0's cookies are another seller's);
//   - the HTTP body caches are dropped, because a body read as the account that just left is not
//     this account's data, whatever its ETag says.
//
// This module imports nothing on purpose: server route handlers set the header from the same
// constant, and the browser seam, the live boards and the account-card module all subscribe here.

/** Set by a route that cleared the active-slot pointer; its value is the slot index or "all". */
export const SLOT_CLEARED_HEADER = "X-Portal-Slot-Cleared";

type SlotClearedListener = (value: string) => void;

const clearedListeners = new Set<SlotClearedListener>();
const resetListeners = new Set<() => void>();

/** Called for every response carrying `X-Portal-Slot-Cleared`, with the value it carried. */
export function subscribeServerSlotCleared(listener: SlotClearedListener): () => void {
  clearedListeners.add(listener);
  return () => {
    clearedListeners.delete(listener);
  };
}

/** Called whenever the console changes account, so a cache holding the old account's bodies clears. */
export function onAccountScopedCacheReset(listener: () => void): () => void {
  resetListeners.add(listener);
  return () => {
    resetListeners.delete(listener);
  };
}

/** Reads the header off a response and publishes it. A response without one is a no-op. */
export function noteServerSlotCleared(res: Response): void {
  const value = res.headers.get(SLOT_CLEARED_HEADER) ?? "";
  if (!value) return;
  for (const listener of clearedListeners) listener(value);
}

/** Drop every cache that holds a body read as the account that just left. */
export function resetAccountScopedCaches(): void {
  for (const listener of resetListeners) listener();
}
