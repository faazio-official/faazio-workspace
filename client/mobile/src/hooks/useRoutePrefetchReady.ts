import { useEffect, useState } from 'react';
import {
  isRoutePrefetchSettled,
  peekRoutePrefetch,
  subscribeRoutePrefetch,
} from '@/services/routePrefetchCache';

/**
 * True once the route's tap-time prefetch has settled (either way) — the signal a
 * `RouteTransitionGate` uses to lift the white loader.
 *
 * A route with no prefetch entry (cold deep link, app relaunch) counts as ready at once: the
 * destination screen is then already mounting and fetching, so the gate must not sit on a loader
 * waiting for a read that will never start.
 */
export function useRoutePrefetchReady(key: string | undefined): boolean {
  const [ready, setReady] = useState(() => !key || !peekRoutePrefetch(key));

  useEffect(() => {
    if (!key) {
      setReady(true);
      return;
    }
    const pending = peekRoutePrefetch(key);
    if (!pending) {
      setReady(true);
      return;
    }
    let active = true;
    const settle = () => {
      if (active) setReady(true);
    };
    if (isRoutePrefetchSettled(key)) {
      settle();
      return;
    }
    const unsubscribe = subscribeRoutePrefetch(key, settle);
    void pending.then(settle, settle);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [key]);

  return ready;
}

export default useRoutePrefetchReady;
