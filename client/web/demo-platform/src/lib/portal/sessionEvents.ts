// Cross-module signal: the gateway answered 401 token_stale, the proxy rotated the access token
// and replayed the request. The console re-reads /api/auth/portal/me so the sidebar and every
// `can()` guard pick up the new permission set on the spot (no manual logout).
type Listener = () => void;

const listeners = new Set<Listener>();

/** Subscribe to a silent session refresh. Returns the unsubscribe function. */
export function onPortalSessionRefreshed(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Tell the console the bearer token was rotated, so it re-reads the live session. */
export function notifyPortalSessionRefreshed(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // One failing listener never blocks the rest.
    }
  }
}
