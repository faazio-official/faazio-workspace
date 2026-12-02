import { useEffect, useState } from 'react';
import { InteractionManager } from 'react-native';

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
    const handle = InteractionManager.runAfterInteractions(() => {
      if (!cancelled) setSettled(true);
    });
    return () => {
      cancelled = true;
      handle.cancel();
    };
  }, [settled]);

  return settled;
}
