import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { gateway } from '@/services/api/GatewayClient';

/**
 * How often an open screen re-verifies its shops' pause state. The read is a four-flag JSON body
 * (no catalogue, no PII) and the gateway answers it conditionally, so this is the cheapest way to
 * notice a seller pausing without reloading the screen the shopper is standing on.
 */
export const STORE_STATUS_POLL_MS = 20_000;

/**
 * Keep the shops a screen is showing live while that screen is open: one read on focus, one every
 * 20s, and one on every return to the foreground. `fetchStoreStatus` writes what it read into the
 * shared store-hours store, so the effect is not local to this screen — every card of that shop
 * greys (or reopens) at the same instant, on every mounted surface.
 *
 * A failed read is deliberately swallowed: the last known state stays until the next tick, and a
 * shopper is never blocked by a status probe.
 */
export function useStoreStatus(storeIds?: ReadonlyArray<string | undefined> | undefined): void {
  const focused = useIsFocused();
  // The ids arrive as a fresh array each render; the joined key is what actually changes.
  const key = (storeIds ?? [])
    .map((id) => id?.trim() ?? '')
    .filter((id) => id !== '')
    .join(',');

  useEffect(() => {
    if (!focused || key === '') return;
    const ids = key.split(',');
    const check = () => {
      for (const id of ids) void gateway.fetchStoreStatus(id).catch(() => undefined);
    };
    check();
    const timer = setInterval(check, STORE_STATUS_POLL_MS);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [key, focused]);
}
