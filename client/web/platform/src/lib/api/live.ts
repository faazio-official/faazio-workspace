"use client";
// SWR polling for the portal consoles. No socket, no manual refresh: each live read keeps the last
// body the browser saw and re-polls the same-origin gateway proxy, which attaches the HttpOnly
// bearer server-side. Polls stop while the tab is hidden and resume the moment it is focused.
//
// Revalidation is conditional: the previous response's ETag travels back as If-None-Match, so an
// unchanged read answers 304 with no body — the client keeps its data object by reference and React
// skips the subtree, which is what keeps charts from re-animating on every tick.
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { remoteConfigured } from "@/lib/config";
import { useConnectivityStore } from "@/lib/connectivityStore";
import { activeAccountSlot } from "@/lib/portal/accountSlots";
import { noteServerSlotCleared, onAccountScopedCacheReset } from "@/lib/portal/slotEvents";
import { ApiError } from "./http";
import { clearSessionExpired, markSessionExpired } from "./sessionExpired";

/** Poll cadence while a read is still moving. */
const LIVE_INTERVAL_MS = 8_000;
/** Cadence once several consecutive polls came back unchanged. */
const LIVE_IDLE_MS = 30_000;
/** Unchanged polls in a row before the cadence stretches. */
const IDLE_AFTER = 6;
/** Cap on retry backoff after a failed poll. */
const RETRY_CAP_MS = 60_000;

interface Held {
  etag: string;
  data: unknown;
}

// Last successful body per URL **and account slot**. The slot leads the key because a body read as
// one seller is not another's: a 304 answered for the account that is live now must never hand the
// previous account's rows to the panel.
const held = new Map<string, Held>();

/** Drop every cached body (sign-out, account switch): the next read starts clean. */
export function clearLiveCache(): void {
  held.clear();
}

// A switch or a sign-in clears this map through the account-scoped reset event, so a body read as
// the account that just left cannot be replayed — even before the reload that follows the switch.
onAccountScopedCacheReset(clearLiveCache);

/** The map key for one URL, as the account that is signed in now. */
function heldKey(url: string): string {
  return `${activeAccountSlot() ?? "none"}:${url}`;
}

/**
 * True while the browser reports itself offline (airplane mode, Wi-Fi handover). Pollers consult it
 * instead of firing requests that can only fail, and the window `online` event resumes them.
 */
function browserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

async function liveFetcher<T>(key: string): Promise<T> {
  if (!remoteConfigured()) {
    throw new ApiError(0, "offline", "Gateway is not configured");
  }
  const previous = held.get(heldKey(key));
  const headers: Record<string, string> = { Accept: "application/json" };
  if (previous?.etag) headers["If-None-Match"] = previous.etag;

  let res: Response;
  try {
    res = await fetch(key, { headers, cache: "no-store", credentials: "same-origin" });
  } catch {
    // A thrown fetch (offline / DNS / Wi-Fi handover) is a connectivity signal, not a gateway
    // answer: OfflineGuard reacts to the store, and the caller sees a statusless error it can treat
    // as transient instead of the browser's raw `TypeError: Failed to fetch`.
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      useConnectivityStore.getState().setOnline(false);
    }
    throw new ApiError(0, "network", "Could not reach the gateway");
  }
  // A route that dropped the active-slot pointer says so on the response: the card it named is
  // dead, and no later read may run as whichever slot the browser still had written down.
  noteServerSlotCleared(res);

  if (res.status === 304 && previous) return previous.data as T;

  if (!res.ok) {
    let code = "request_failed";
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string; code?: string; message?: string };
      if (body.code) code = body.code;
      if (body.error) message = body.error;
      else if (body.message) message = body.message;
    } catch {
      // non-JSON error body
    }
    throw new ApiError(res.status, code, message);
  }

  const data = (await res.json()) as T;
  held.set(heldKey(key), { etag: res.headers.get("etag") ?? "", data });
  return data;
}

export interface LiveRead<T> {
  data: T | undefined;
  /** Message for an empty shell; only the latest failure, cleared by the next success. */
  error: string | null;
  /** True only while there is no body for this key yet (first load, or a new window/filter). */
  loading: boolean;
  /** A background poll is in flight over data already on screen. */
  refreshing: boolean;
  /** Revalidate now — call after a write so the panel shows the new value immediately. */
  refresh: () => Promise<T | undefined>;
}

/**
 * Live read of a gateway path (`/admin/sellers/x/ledger`). Pass `null` to pause.
 *
 * Delivery guarantee: eventual, within one cadence, on the poll that observes the change. Ordering
 * is irrelevant — every response is a full server snapshot, so the newest answer always wins and a
 * poll that lands late cannot resurrect an older state.
 */
export function useLiveJson<T>(
  path: string | null,
  opts: {
    /** Poll cadence while the read keeps changing. */
    intervalMs?: number;
    /** Cadence once the read has been idle for a while. */
    idleIntervalMs?: number;
    /** Skip polling for records that never change on their own (archived ledgers, closed orders). */
    poll?: boolean;
    /** Keep polling and accept focus revalidation while the tab is hidden (new-order alarms). */
    refreshWhenHidden?: boolean;
  } = {},
): LiveRead<T> {
  const { intervalMs = LIVE_INTERVAL_MS, idleIntervalMs = LIVE_IDLE_MS, poll = true, refreshWhenHidden = false } = opts;
  const key = path ? `/api/gateway${path}` : null;

  const [cadence, setCadence] = useState(intervalMs);
  // A terminal answer (dead session or nonexistent record) stops both the interval poll and the
  // exponential retry: re-asking would only answer 401/403/404 forever.
  const [terminal, setTerminal] = useState(false);
  const lastEtag = useRef<string | null>(null);
  const unchanged = useRef(0);
  const isOnline = useConnectivityStore((s) => s.isOnline);
  const offline = isOnline === false || browserOffline();

  const isTerminal = (err: unknown): boolean =>
    err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404);

  // A new path (new seller id, window, filter) is a fresh question: clear the stop flag and the
  // ETag baseline so the next read is a full GET rather than an error carried across records.
  useEffect(() => {
    setTerminal(false);
    lastEtag.current = null;
    unchanged.current = 0;
  }, [key]);

  const { data, error, isLoading, isValidating, mutate } = useSWR<T>(key, liveFetcher, {
    // A function-free number keeps SWR's interval timer in sync with the stored cadence.
    refreshInterval: poll && !terminal ? cadence : 0,
    refreshWhenHidden,
    refreshWhenOffline: false,
    // Offline ticks are skipped outright: a request fired without a network can only fail.
    isPaused: browserOffline,
    revalidateOnFocus: true,
    revalidateOnReconnect: true,
    focusThrottleInterval: 5_000,
    dedupingInterval: 2_000,
    keepPreviousData: true,
    onSuccess: (_next, url) => {
      clearSessionExpired();
      const etag = url ? (held.get(heldKey(url))?.etag ?? "") : "";
      if (etag !== lastEtag.current) {
        // Data moved (or this is the first body): stay on the fast cadence.
        lastEtag.current = etag;
        unchanged.current = 0;
        if (cadence !== intervalMs) setCadence(intervalMs);
        return;
      }
      unchanged.current += 1;
      if (unchanged.current >= IDLE_AFTER && cadence !== idleIntervalMs) setCadence(idleIntervalMs);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 401) markSessionExpired();
      if (isTerminal(err)) setTerminal(true);
    },
    onErrorRetry: (err, _url, _config, revalidate, { retryCount }) => {
      // A dead session or a purged record never heals by polling: stop and let the caller (or
      // the auth gate) take over. 404 joins 401/403 — the seller no longer exists.
      if (isTerminal(err)) {
        setTerminal(true);
        return;
      }
      // No network, no timer: the `online` listener below revalidates the instant it returns.
      if (browserOffline()) return;
      const base = Math.min(RETRY_CAP_MS, 2_000 * 2 ** retryCount);
      // Jitter stops every open console from retrying in lockstep after a gateway blip.
      const delay = base / 2 + Math.random() * (base / 2);
      setTimeout(() => void revalidate({ retryCount }), delay);
    },
  });

  // Resume the moment the network is back, without waiting for the next poll tick.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOnline = () => {
      useConnectivityStore.getState().setOnline(true);
      void mutate(undefined, { revalidate: true });
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [mutate]);

  return {
    data,
    // While offline a transient failure is not an answer worth showing: the panel keeps its last
    // body and OfflineGuard owns the messaging, so no "Failed to fetch" reaches the UI.
    error: offline
      ? null
      : error instanceof Error
        ? error.message
        : error
          ? "Could not reach the gateway"
          : null,
    loading: isLoading && data === undefined,
    refreshing: isValidating && data !== undefined,
    refresh: () => mutate(undefined, { revalidate: true }),
  };
}
