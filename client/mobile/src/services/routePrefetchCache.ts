/**
 * Route prefetch cache — a tiny in-memory promise/result cache that lets a tap (t = 0ms) start the
 * destination's server read before the screen mounts, and lets the destination hook attach to that
 * exact in-flight promise (or read the resolved value synchronously) instead of firing a duplicate
 * request.
 *
 * Contract:
 * - `prefetchRouteData(key, fetcher)` is idempotent for a key while its TTL is fresh: the first call
 *   starts `fetcher`, every later call returns the same promise. A rejected read evicts its entry so
 *   a retry always re-reads.
 * - `consumePrefetchedData(key)` returns the resolved value only when the entry has settled and is
 *   still inside its TTL — safe to call during `useState` initialisation.
 * - `invalidateRouteData(key)` forces the next `prefetchRouteData` to re-read (pull-to-refresh/retry).
 *
 * Deliberately framework-free: no React, no gateway import, so hooks, screens and services can all
 * share it without a cycle.
 */

export const DEFAULT_ROUTE_TTL_MS = 30_000;

interface RoutePrefetchEntry<T = unknown> {
  promise: Promise<T>;
  settled: boolean;
  value?: T;
  startedAt: number;
  ttlMs: number;
}

const entries = new Map<string, RoutePrefetchEntry>();
const listeners = new Map<string, Set<() => void>>();

function isFresh(entry: RoutePrefetchEntry, now: number): boolean {
  return now - entry.startedAt < entry.ttlMs;
}

function notify(key: string): void {
  const subscribers = listeners.get(key);
  if (!subscribers) return;
  for (const listener of subscribers) listener();
}

/** Subscribe to a key's settle/invalidate. Returns an unsubscribe function. */
export function subscribeRoutePrefetch(key: string, listener: () => void): () => void {
  const bucket = listeners.get(key);
  if (bucket) bucket.add(listener);
  else listeners.set(key, new Set([listener]));
  return () => {
    const current = listeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) listeners.delete(key);
  };
}

/**
 * Start (or join) the read for `key`. The fetcher runs immediately on the first call; subsequent
 * calls inside the TTL reuse the same promise/result.
 */
export function prefetchRouteData<T>(
  key: string,
  fetcher: () => Promise<T>,
  ttlMs: number = DEFAULT_ROUTE_TTL_MS,
): Promise<T> {
  const now = Date.now();
  const existing = entries.get(key);
  if (existing && isFresh(existing, now)) return existing.promise as Promise<T>;

  const entry: RoutePrefetchEntry<T> = {
    // Assigned below; the placeholder keeps the reference stable for concurrent readers.
    promise: Promise.resolve() as unknown as Promise<T>,
    settled: false,
    startedAt: now,
    ttlMs,
  };
  entries.set(key, entry);
  entry.promise = Promise.resolve()
    .then(fetcher)
    .then((value) => {
      if (entries.get(key) === entry) {
        entry.value = value;
        entry.settled = true;
        notify(key);
      }
      return value;
    })
    .catch((error: unknown) => {
      // A failed read must never poison the key: drop it so a retry re-reads.
      if (entries.get(key) === entry) {
        entries.delete(key);
        notify(key);
      }
      throw error;
    });
  return entry.promise;
}

/** The resolved value for `key`, or `undefined` while in flight / after the TTL. */
export function consumePrefetchedData<T>(key: string): T | undefined {
  const entry = entries.get(key);
  if (!entry || !entry.settled) return undefined;
  if (!isFresh(entry, Date.now())) {
    entries.delete(key);
    return undefined;
  }
  return entry.value as T;
}

/** The in-flight promise for `key` (settled or not), or `undefined` when no fresh entry exists. */
export function peekRoutePrefetch<T>(key: string): Promise<T> | undefined {
  const entry = entries.get(key);
  if (!entry || !isFresh(entry, Date.now())) return undefined;
  return entry.promise as Promise<T>;
}

/** When the read for `key` started (ms epoch) — used by the transition gate's minimum duration. */
export function routePrefetchStartedAt(key: string): number | undefined {
  const entry = entries.get(key);
  return entry && isFresh(entry, Date.now()) ? entry.startedAt : undefined;
}

/** True when `key` has a settled, fresh value. */
export function isRoutePrefetchSettled(key: string): boolean {
  const entry = entries.get(key);
  return !!entry && entry.settled && isFresh(entry, Date.now());
}

/** Drop one key (or every key) so the next read re-fetches. */
export function invalidateRouteData(key?: string): void {
  if (key === undefined) {
    entries.clear();
    for (const clearKey of listeners.keys()) notify(clearKey);
    return;
  }
  if (entries.delete(key)) notify(key);
}

/** Test helper — resets all state. */
export function clearRoutePrefetchCache(): void {
  invalidateRouteData();
  listeners.clear();
}
