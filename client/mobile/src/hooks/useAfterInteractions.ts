import { useEffect, useState } from 'react';

/**
 * False for the first frame, true once the current navigation transition has settled.
 *
 * Use it to hold a screen's heavy body behind a static shell: the push animation then runs on an
 * idle JS thread instead of competing with a feed mount, and the shell → content swap happens after
 * the transition ends. The deferred value is one-way (`true` stays `true`), so a later navigation
 * never re-blanks an already mounted screen.
 */
export function useAfterInteractions(): boolean {
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    if (settled) return;
    let cancelled = false;
    // InteractionManager.runAfterInteractions is deprecated; requestIdleCallback answers on the
    // same idle-after-navigation moment without registering a task on the interaction handles.
    const idle = globalThis as {
      requestIdleCallback?: (cb: () => void) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof idle.requestIdleCallback === 'function') {
      const handle = idle.requestIdleCallback(() => {
        if (!cancelled) setSettled(true);
      });
      return () => {
        cancelled = true;
        idle.cancelIdleCallback?.(handle);
      };
    }
    const t = setTimeout(() => {
      if (!cancelled) setSettled(true);
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [settled]);

  return settled;
}
