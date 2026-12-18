"use client";
// The single network seam to the Go Chi gateway. Requests go to the same-origin
// /api/gateway proxy, which attaches the HttpOnly portal bearer server-side.
import { toast } from "sonner";
import { remoteConfigured } from "@/lib/config";
import { normalizeMediaUrls } from "@/lib/media/mediaUrl";
import { useConnectivityStore } from "@/lib/connectivityStore";
import { activeAccountSlot } from "@/lib/portal/accountSlots";
import { logoutPortal } from "@/lib/portal/auth";
import { noteServerSlotCleared, onAccountScopedCacheReset } from "@/lib/portal/slotEvents";
import { notifyPortalSessionRefreshed } from "@/lib/portal/sessionEvents";
import { notifyPortalWrite } from "./freshness";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    /** Present on 409 identity conflicts (e.g. the blocked SUPER_ADMIN/SELLER/DISTRICT_ADMIN row). */
    public readonly conflictingRole?: string | undefined,
    public readonly conflictingId?: string | undefined,
    /**
     * The rest of the gateway's error envelope, for a conflict whose fix needs more than a code:
     * the login-email collision names the account that already owns the address.
     */
    public readonly details?: Record<string, unknown> | undefined,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  /** Query string params; undefined/empty values are dropped. */
  query?: Record<string, string | number | boolean | undefined>;
  /** When true, a 404 resolves to null instead of throwing. */
  allow404?: boolean;
  /** Forwarded to fetch: "no-store" for an admin read that must never be served from the HTTP cache. */
  cache?: RequestCache;
  /**
   * Sent as X-Idempotency-Key so the gateway can drop a duplicate submission of the same click.
   * Both writes of one publish carry the same value; a later, separate publish generates a new one.
   */
  idempotencyKey?: string | undefined;
  /** Extra request headers (a conditional read's If-None-Match). */
  headers?: Record<string, string> | undefined;
}

/**
 * Codes that mean the refresh family is *actually* dead (the proxy already cleared the cookies).
 * `session_expired` is the proxy's own verdict for a missing pointer — or one whose slot holds no
 * tokens — so the console lands on /login instead of reading as whichever slot 0 still has.
 * Any other 401, and every 403 (role denial), is an authorization failure — the session is alive
 * and must NOT bounce the user to /login.
 */
const DEAD_SESSION_CODES = new Set([
  "no_refresh_token",
  "invalid_refresh",
  "invalid_refresh_reuse",
  "session_expired",
  "session_expired_absolute",
  "session_expired_idle",
]);

let bounced = false;
let lastReconnectingToast = 0;

/** Deadline for one gateway call. A request that runs past it is aborted and reported as a timeout. */
const REQUEST_TIMEOUT_MS = 15_000;

/** Where the bounce breaker remembers the last dead deep link and how often it died. */
const BOUNCE_STATE_KEY = "faazio.login_bounce_count";
/** The same deep link dying again inside this window is a loop, not a one-off expiry. */
const BOUNCE_WINDOW_MS = 15_000;
/** The second consecutive death of the same deep link clears the stale cookies instead of looping. */
const BOUNCE_LOOP_THRESHOLD = 2;

interface BounceState {
  path: string;
  count: number;
  at: number;
}

function readBounceState(): BounceState | null {
  try {
    const raw = window.sessionStorage.getItem(BOUNCE_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BounceState>;
    if (typeof parsed.path !== "string" || typeof parsed.count !== "number") return null;
    return {
      path: parsed.path,
      count: parsed.count,
      at: typeof parsed.at === "number" ? parsed.at : 0,
    };
  } catch {
    // Storage disabled (private mode) or garbled: behave like a first bounce.
    return null;
  }
}

function writeBounceState(state: BounceState | null): void {
  try {
    if (state) window.sessionStorage.setItem(BOUNCE_STATE_KEY, JSON.stringify(state));
    else window.sessionStorage.removeItem(BOUNCE_STATE_KEY);
  } catch {
    // Storage disabled: the loop breaker degrades to a plain bounce, never a crash.
  }
}

async function bounceToLogin(): Promise<void> {
  // One shot per page load: land the user on /login while preserving the deep link they attempted.
  if (bounced || typeof window === "undefined") return;
  bounced = true;
  // Already on /login: never bounce the form to itself (an endless reload). Clearing the cookies is
  // all that is left to try; the login page's own `?session_reset=1` handling does the rest.
  if (window.location.pathname === "/login") {
    await logoutPortal({ all: true }).catch(() => null);
    return;
  }
  const next = window.location.pathname + window.location.search;
  const now = Date.now();
  const previous = readBounceState();
  const count =
    previous && previous.path === next && now - previous.at <= BOUNCE_WINDOW_MS
      ? previous.count + 1
      : 1;
  if (count >= BOUNCE_LOOP_THRESHOLD) {
    // The same deep link keeps dying with a 401: a stale HttpOnly slot cookie is looping
    // `/seller/orders → 401 → /login?next=… → restore ok → /seller/orders`. JavaScript cannot clear
    // those cookies, so clear them server-side first, then land on the form WITHOUT the `next` that
    // just looped (and tell the form why).
    writeBounceState(null);
    await logoutPortal({ all: true }).catch(() => null);
    window.location.assign("/login?session_reset=1");
    return;
  }
  writeBounceState({ path: next, count, at: now });
  window.location.assign(`/login?next=${encodeURIComponent(next)}`);
}

function reconnectingToast(): void {
  const now = Date.now();
  if (now - lastReconnectingToast < 30_000) return;
  lastReconnectingToast = now;
  toast.error("Reconnecting…", {
    description: "The gateway was briefly unreachable — your session is intact and will retry.",
  });
}

function url(path: string, query?: RequestOptions["query"]): string {
  // The browser talks to the same-origin proxy, which injects the HttpOnly bearer token
  // server-side so the token is never readable by JavaScript.
  const origin = typeof window === "undefined" ? "http://localhost" : window.location.origin;
  const u = new URL(`/api/gateway${path}`, origin);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== "") u.searchParams.set(k, String(v));
  }
  return u.pathname + u.search;
}

async function attempt(path: string, options: RequestOptions): Promise<Response> {
  const headers: Record<string, string> = { Accept: "application/json", ...(options.headers ?? {}) };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.idempotencyKey) headers["X-Idempotency-Key"] = options.idempotencyKey;

  const init: RequestInit = { method: options.method ?? "GET", headers };
  if (options.cache) init.cache = options.cache;
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  // A stalled gateway must settle: without a deadline a cold start or a dropped mobile connection
  // leaves every caller's spinner — and a disabled switch — waiting forever. The abort surfaces as
  // a normal ApiError so callers roll back and say so, instead of hanging.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  init.signal = controller.signal;

  try {
    const res = await fetch(url(path, options.query), init);
    // A route that dropped the active-slot pointer says so on the response: the card it named is
    // dead, and no later read may run as whichever slot the browser still had written down.
    noteServerSlotCleared(res);
    return res;
  } catch (error) {
    if (controller.signal.aborted) {
      throw new ApiError(0, "timeout", "The gateway did not answer in time.");
    }
    // A thrown fetch (offline / DNS failure) is a connectivity signal — reflect it so OfflineGuard
    // can react immediately, then re-throw so callers keep their existing error contract.
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      useConnectivityStore.getState().setOnline(false);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  if (!remoteConfigured()) {
    throw new ApiError(0, "offline", "Gateway is not configured");
  }
  let res = await attempt(path, options);
  // The proxy rotated the access token mid-request — a grant edit (401 token_stale) or a plain
  // expiry. Tell the console so it re-reads the live session and re-renders the sidebar from the
  // new permission set, without waiting for the next focus or a manual sign-out.
  if (res.headers.get("x-portal-refreshed") === "1") notifyPortalSessionRefreshed();
  const method = (options.method ?? "GET").toUpperCase();
  const idempotent = method === "GET" || method === "HEAD";
  if (res.status === 503 && idempotent) {
    // One delayed retry: a gateway cold-start / deploy blip must read as transient, never a
    // signed-out. Only reads are replayed — replaying a PUT/POST would publish twice.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    res = await attempt(path, options);
    if (res.status === 503) reconnectingToast();
  } else if (res.status === 503) {
    reconnectingToast();
  }

  if (options.allow404 && res.status === 404) return null as T;
  if (!res.ok) await failFromResponse(res);
  if ((options.method ?? "GET") !== "GET") {
    // Any landed write moves server rows other slices (and other devices) read: let the store and
    // every live board re-read instead of waiting for a manual refresh.
    notifyPortalWrite();
  }
  if (res.status === 204) return undefined as T;
  return normalizeMediaUrls((await res.json()) as T);
}

/** Throws the ApiError a failed gateway response carries (shared by JSON and binary requests). */
async function failFromResponse(res: Response): Promise<never> {
  let code = "request_failed";
  let message = `Request failed (${res.status})`;
  let conflictingRole: string | undefined;
  let conflictingId: string | undefined;
  let details: Record<string, unknown> | undefined;
  try {
    // The envelope is read whole, not field by field: a 409 whose fix needs more than its code
    // (the login-email collision's existing account) keeps every field it answered with.
    const body = (await res.json()) as {
      error?: string;
      code?: string;
      message?: string;
      conflictingRole?: string;
      conflictingId?: string;
    };
    details = body as Record<string, unknown>;
    if (body.code) code = body.code;
    if (body.error) message = body.error;
    else if (body.message) message = body.message;
    conflictingRole = body.conflictingRole;
    conflictingId = body.conflictingId;
  } catch {
    // non-JSON error body
  }
  if (res.status === 401 && DEAD_SESSION_CODES.has(code)) {
    // The server cleared the HttpOnly cookies; a live UI would lie. Go sign in again.
    await bounceToLogin();
  }
  throw new ApiError(res.status, code, message, conflictingRole, conflictingId, details);
}

/**
 * POSTs a raw binary body (an image blob) through the same-origin proxy. The JSON `request` helper
 * cannot carry binary, and the CORS-free upload path needs it: a presigned PUT to R2 is a
 * cross-origin request whose preflight the bucket can only answer with a CORS rule the gateway's
 * object-scoped credentials cannot create. Failures reject with the same ApiError contract.
 */
async function requestBinary<T>(path: string, body: Blob, contentType: string): Promise<T> {
  if (!remoteConfigured()) {
    throw new ApiError(0, "offline", "Gateway is not configured");
  }
  let res: Response;
  try {
    res = await fetch(url(path), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": contentType },
      body,
    });
  } catch (error) {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      useConnectivityStore.getState().setOnline(false);
    }
    throw error;
  }
  if (!res.ok) await failFromResponse(res);
  notifyPortalWrite();
  return normalizeMediaUrls((await res.json()) as T);
}

export const remote = {
  get: <T>(path: string, opts?: Omit<RequestOptions, "method" | "body">) =>
    request<T>(path, { ...opts, method: "GET" }),
  post: <T>(path: string, body?: unknown, opts?: Omit<RequestOptions, "method" | "body">) =>
    request<T>(path, { ...opts, method: "POST", body }),
  put: <T>(path: string, body?: unknown, opts?: Omit<RequestOptions, "method" | "body">) =>
    request<T>(path, { ...opts, method: "PUT", body }),
  patch: <T>(path: string, body?: unknown, opts?: Omit<RequestOptions, "method" | "body">) =>
    request<T>(path, { ...opts, method: "PATCH", body }),
  delete: <T>(path: string, body?: unknown, opts?: Omit<RequestOptions, "method" | "body">) =>
    request<T>(path, { ...opts, method: "DELETE", ...(body !== undefined ? { body } : {}) }),
  /** Raw binary POST (image uploads): the gateway writes the bytes to R2 server-side. */
  postBinary: <T>(path: string, body: Blob, contentType: string) =>
    requestBinary<T>(path, body, contentType),
};

// Last body per conditional GET, keyed by the signed-in account slot AND the same-origin gateway URL.
// The console boards answer a weak ETag (Valkey read + `httpx.ConditionalJSON`), so a repeated read —
// a poll, a tab focus, a resume — revalidates with If-None-Match and replays the held body on a 304:
// no payload, no parse, no re-render. The slot is part of the key because a body read as one seller
// is not another's: a 304 replay must never hand one account's rows to the next. A read the gateway
// does not ETag stores no validator and behaves exactly as before.
const conditionalBodies = new Map<string, { etag: string; body: unknown }>();

/** Drop every held body (sign-out, account switch): the next read starts clean. */
export function clearConditionalBodies(): void {
  conditionalBodies.clear();
}

// A switch or a sign-in drops both maps through the account-scoped reset event, so a body read as
// the account that just left cannot be replayed — even before the reload that follows the switch.
onAccountScopedCacheReset(clearConditionalBodies);

/** The key segment for the signed-in slot: "none" before a sign-in has been recorded. */
function slotSegment(): string {
  return String(activeAccountSlot() ?? "none");
}

/**
 * GET a gateway path that answers an ETag. On `304 Not Modified` the previously held body is
 * returned unchanged, so the caller keeps its data without a download. Everything else matches
 * `remote.get` (same error envelope, same single 503 retry, same media-URL normalisation).
 */
export async function getConditional<T>(
  path: string,
  opts?: Omit<RequestOptions, "method" | "body">,
): Promise<T> {
  if (!remoteConfigured()) {
    throw new ApiError(0, "offline", "Gateway is not configured");
  }
  const target = url(path, opts?.query);
  const cacheKey = `${slotSegment()}:${target}`;
  const held = conditionalBodies.get(cacheKey);
  const send = () =>
    attempt(path, {
      ...opts,
      method: "GET",
      headers: held?.etag ? { "If-None-Match": held.etag } : undefined,
    });
  let res = await send();
  if (res.status === 503) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    res = await send();
    if (res.status === 503) reconnectingToast();
  }
  if (res.status === 304 && held) return held.body as T;
  if (!res.ok) await failFromResponse(res);
  const body = normalizeMediaUrls((await res.json()) as T);
  conditionalBodies.set(cacheKey, { etag: res.headers.get("etag") ?? "", body });
  return body;
}

/**
 * GET a gateway path and keep the response headers, for reads whose counters ride them: the Super
 * Admin Sellers board's batches carry `X-Next-Cursor` and `X-Total-Count` while the body stays the
 * plain array every existing caller reads. Everything else matches `remote.get` (same error
 * envelope, same single 503 retry, same media-URL normalisation).
 */
export async function getWithHeaders<T>(
  path: string,
  opts?: Omit<RequestOptions, "method" | "body">,
): Promise<{ data: T; headers: Headers }> {
  if (!remoteConfigured()) {
    throw new ApiError(0, "offline", "Gateway is not configured");
  }
  let res = await attempt(path, { ...opts, method: "GET" });
  if (res.status === 503) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    res = await attempt(path, { ...opts, method: "GET" });
    if (res.status === 503) reconnectingToast();
  }
  if (!res.ok) await failFromResponse(res);
  if (res.status === 204) return { data: undefined as T, headers: res.headers };
  const data = normalizeMediaUrls((await res.json()) as T);
  return { data, headers: res.headers };
}

/**
 * Awaited write to the gateway. The returned promise rejects on failure, so a caller can roll back
 * its optimistic state and surface the error. No-op (resolved) in seed mode.
 */
export function writeAwaited(
  method: "post" | "put" | "patch" | "delete",
  path: string,
  body?: unknown,
): Promise<void> {
  if (!remoteConfigured()) return Promise.resolve();
  const pending = method === "delete" ? remote.delete(path, body) : remote[method](path, body);
  return Promise.resolve(pending).then(() => undefined);
}

/**
 * Defensive snack_case -> camelCase normalizer. The gateway already emits
 * camelCase JSON, but handlers that pass DB rows through keep the web honest.
 */
export function toCamel<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => toCamel(v)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const key = k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
      out[key] = toCamel(v);
    }
    return out as unknown as T;
  }
  return value;
}