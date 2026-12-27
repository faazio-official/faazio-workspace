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

/**
 * Set by a clean sign-in that replaced every slot: the login route cleared every other slot,
 * wrote the new session to slot 0 and pointed `faazio_active_slot` at it. The console purges every
 * saved card but the one the session belongs to, so a reload can never boot into the account that
 * signed in earlier.
 */
export const RESET_OTHER_SLOTS_HEADER = "X-Portal-Reset-Other-Slots";

type SlotClearedListener = (value: string) => void;
type SlotResetListener = () => void;

const clearedListeners = new Set<SlotClearedListener>();
const resetListeners = new Set<SlotResetListener>();
const cacheResetListeners = new Set<() => void>();

/** Called for every response carrying `X-Portal-Slot-Cleared`, with the value it carried. */
export function subscribeServerSlotCleared(listener: SlotClearedListener): () => void {
  clearedListeners.add(listener);
  return () => {
    clearedListeners.delete(listener);
  };
}

/** Called for every clean sign-in that replaced every slot (`X-Portal-Reset-Other-Slots`). */
export function subscribeServerResetOtherSlots(listener: SlotResetListener): () => void {
  resetListeners.add(listener);
  return () => {
    resetListeners.delete(listener);
  };
}

/** Called whenever the console changes account, so a cache holding the old account's bodies clears. */
export function onAccountScopedCacheReset(listener: () => void): () => void {
  cacheResetListeners.add(listener);
  return () => {
    cacheResetListeners.delete(listener);
  };
}

/** Reads the headers off a response and publishes them. A response without one is a no-op. */
export function noteServerSlotCleared(res: Response): void {
  const value = res.headers.get(SLOT_CLEARED_HEADER) ?? "";
  if (value) {
    for (const listener of clearedListeners) listener(value);
  }
  // A clean sign-in replaced every slot: every card saved for the previous accounts is stale, so
  // the console keeps only the one card the new session belongs to.
  if (res.headers.get(RESET_OTHER_SLOTS_HEADER) === "1") {
    for (const listener of resetListeners) listener();
  }
}

/** Drop every cache that holds a body read as the account that just left. */
export function resetAccountScopedCaches(): void {
  for (const listener of cacheResetListeners) listener();
}
