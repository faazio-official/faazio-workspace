import { useCallback, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';

/** Pixels of slack that still count as "at the top" (Android reports fractional offsets). */
const AT_TOP_EPS = 2;

export interface PullToRefreshGate {
  /** Pass to `AppRefreshControl`'s `enabled`. */
  enabled: boolean;
  /** True when the gesture in progress began with the list already at the top. */
  atTopOnDragStart: MutableRefObject<boolean>;
  onScrollBeginDrag: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onScrollEndDrag: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
}

/**
 * Stops a scroll back to the top from being read as a pull-to-refresh.
 *
 * Android's `SwipeRefreshLayout` decides per MOVE event, so a fling that reaches the top mid-gesture
 * still holds a finger down when the list can no longer scroll up — it starts pulling, shows the
 * spinner and fires `onRefresh` on release. The pull is only honest when the finger touched down with
 * the list already at the top, so the control is enabled from `onScrollBeginDrag` and nowhere else.
 *
 * Spread the handlers on the scrolling view and pass `enabled` to `AppRefreshControl`.
 */
export function usePullToRefreshGate(): PullToRefreshGate {
  const atTopOnDragStart = useRef(true);
  const [enabled, setEnabled] = useState(true);

  const settle = useCallback((atTop: boolean) => {
    atTopOnDragStart.current = atTop;
    setEnabled((prev) => (prev === atTop ? prev : atTop));
  }, []);

  const onScrollBeginDrag = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => settle(e.nativeEvent.contentOffset.y <= AT_TOP_EPS),
    [settle],
  );

  // Re-arm on release: a drag that settles at the top leaves the control ready for the next pull
  // instead of making it wait for a state update on the following gesture's first frame.
  const onScrollEndDrag = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => settle(e.nativeEvent.contentOffset.y <= AT_TOP_EPS),
    [settle],
  );

  return { enabled, atTopOnDragStart, onScrollBeginDrag, onScrollEndDrag };
}

export default usePullToRefreshGate;
