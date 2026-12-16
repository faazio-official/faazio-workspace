// Server-only helpers for the gateway-native portal session. Tokens live in HttpOnly cookies set
// by these route handlers — never in localStorage — and every gateway call is proxied same-origin so
// the browser never holds a bearer token that XSS could read.
import { createHash, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SLOT_CLEARED_HEADER } from "@/lib/portal/slotEvents";

export const ACCESS_COOKIE = "faazio_pat";
export const REFRESH_COOKIE = "faazio_prt";
export const ACCESS_MAX_AGE = 15 * 60;
export const REFRESH_MAX_AGE = 30 * 24 * 60 * 60;
/**
 * Marks the GCP-style "don't stay signed in on this shared computer" decision. Absent / "1" →
 * persistent 30-day refresh cookie; "0" → the refresh cookie is browser-session-only (still 30-day
 * idle server-side, but forgotten when the tab/window closes). Kept separate from the tokens so the
 * HttpOnly invariant never weakens for a preference.
 */
export const REMEMBER_COOKIE = "faazio_remember";
/** Which account slot (0..4) every route reads. Holds only the index, never a token. */
export const ACTIVE_SLOT_COOKIE = "faazio_active_slot";
/**
 * Up to five seller accounts can stay signed in side by side in one browser (an Instagram-style
 * switcher). Slot 0 keeps the legacy unsuffixed cookie names, so a session minted before this shipped —
 * and every older build — stays signed in; slots 1..4 use `faazio_pat.<slot>` / `faazio_prt.<slot>` /
 * `faazio_remember.<slot>`. Tokens stay HttpOnly in every slot; the browser only ever learns the slot
 * index.
 */
export const MAX_ACCOUNT_SLOTS = 5;

/** A slot index, or null when the value is not one of the five account slots. */
export function slotIndex(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  return Number.isInteger(n) && n >= 0 && n < MAX_ACCOUNT_SLOTS ? n : null;
}

/** Every slot index, lowest first. */
export function allSlots(): number[] {
  return Array.from({ length: MAX_ACCOUNT_SLOTS }, (_, i) => i);
}

/** The cookie name for a slot. Slot 0 is the legacy, unsuffixed name. */
export function slotCookieName(base: string, slot: number): string {
  return slot === 0 ? base : `${base}.${slot}`;
}

/**
 * The account every route reads and every gateway call runs as, or `null` when no pointer is set.
 *
 * There is deliberately no default: falling back to slot 0 here is what let a pointer the server had
 * already dropped keep running the console as slot 0's cookies — another seller's live session. A
 * caller that genuinely starts a session decides the slot itself (the login route allocates one).
 */
export function activeSlot(req: NextRequest): number | null {
  return slotIndex(req.cookies.get(ACTIVE_SLOT_COOKIE)?.value);
}

/** One slot's cookies. Empty strings mean "this slot is not signed in". */
export interface SlotCookies {
  slot: number;
  access: string;
  refresh: string;
  remember: boolean;
}

export function getAuthCookies(req: NextRequest, slot: number): SlotCookies {
  return {
    slot,
    access: req.cookies.get(slotCookieName(ACCESS_COOKIE, slot))?.value ?? "",
    refresh: req.cookies.get(slotCookieName(REFRESH_COOKIE, slot))?.value ?? "",
    remember: req.cookies.get(slotCookieName(REMEMBER_COOKIE, slot))?.value !== "0",
  };
}

/** The slots that hold a refresh token right now, lowest first. */
export function occupiedSlots(req: NextRequest): number[] {
  return allSlots().filter((slot) => getAuthCookies(req, slot).refresh !== "");
}

/** Who a slot's own access token was minted for. */
export interface SlotIdentity {
  /** The portal credential (`sub`), so a phone or alias email resolves to the same one. */
  userId: string;
  /** The seller account the credential is scoped to; empty for an admin login. */
  sellerId: string;
}

/**
 * The identity a slot's HttpOnly access token was minted for.
 *
 * The signature is deliberately NOT re-verified: this cookie is ours, it never leaves the server, and
 * the answer is only used to notice that a second sign-in is the SAME account — the gateway stays the
 * sole authority on what that account may read or write. A malformed/absent token is `null`, and the
 * caller then simply cannot dedupe against that slot.
 */
export function slotIdentity(req: NextRequest, slot: number): SlotIdentity | null {
  const payload = getAuthCookies(req, slot).access.split(".")[1];
  if (!payload) return null;
  try {
    const json = Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64")
      .toString("utf8");
    const claims = JSON.parse(json) as { sub?: unknown; seller_id?: unknown };
    const userId = typeof claims.sub === "string" ? claims.sub : "";
    if (!userId) return null;
    return { userId, sellerId: typeof claims.seller_id === "string" ? claims.seller_id : "" };
  } catch {
    return null;
  }
}

export interface PortalUserPayload {
  id: string;
  email: string;
  name: string;
  role: string;
  mustChange: boolean;
  subRole?: "STAFF" | "VIEWER";
  sellerId?: string;
}

export interface PortalTokenPayload {
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  expiresIn: number;
  user: PortalUserPayload;
}

/** Gateway origin only; invalid values fail closed so a path prefix cannot turn routes into 404s. */
export function gatewayBase(): string {
  const configured = process.env["NEXT_PUBLIC_GATEWAY_URL"]?.trim() ?? "";
  if (!configured) return "";
  try {
    const parsed = new URL(configured);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return "";
    if (parsed.pathname !== "/" && parsed.pathname !== "") return "";
    return parsed.origin;
  } catch {
    return "";
  }
}

function cookieOptions(maxAge: number, persist: boolean): {
  httpOnly: true;
  secure: boolean;
  sameSite: "lax";
  path: string;
  maxAge?: number;
} {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    // A non-persistent cookie has no Max-Age/Expires, so the browser drops it on close (the
    // GCP "stay signed in" checkbox off). The access cookie is always short-lived anyway.
    ...(persist ? { maxAge } : {}),
  };
}

export interface SlotTokens {
  accessToken?: string | undefined;
  refreshToken?: string | undefined;
}

/** Writes one slot's cookies. Other slots are untouched, so signing in a second account is additive. */
export function setAuthCookies(
  res: NextResponse,
  tokens: SlotTokens,
  slot = 0,
  persist = true,
): void {
  if (tokens.accessToken) {
    res.cookies.set(
      slotCookieName(ACCESS_COOKIE, slot),
      tokens.accessToken,
      cookieOptions(ACCESS_MAX_AGE, true),
    );
  }
  if (tokens.refreshToken) {
    res.cookies.set(
      slotCookieName(REFRESH_COOKIE, slot),
      tokens.refreshToken,
      cookieOptions(REFRESH_MAX_AGE, persist),
    );
  }
}

/**
 * Clears one slot, or every slot when `slot` is omitted (a full sign-out). Clearing a single slot
 * leaves the other signed-in accounts and their refresh tokens intact.
 */
export function clearAuthCookies(res: NextResponse, slot?: number): void {
  for (const s of slot === undefined ? allSlots() : [slot]) {
    res.cookies.set(slotCookieName(ACCESS_COOKIE, s), "", cookieOptions(0, true));
    res.cookies.set(slotCookieName(REFRESH_COOKIE, s), "", cookieOptions(0, true));
    res.cookies.set(slotCookieName(REMEMBER_COOKIE, s), "", cookieOptions(0, true));
  }
  if (slot === undefined) clearActiveSlot(res, null);
}

/** Points every route at a slot. Long-lived like the refresh cookie: a reload keeps the account. */
export function setActiveSlot(res: NextResponse, slot: number): void {
  res.cookies.set(ACTIVE_SLOT_COOKIE, String(slot), cookieOptions(REFRESH_MAX_AGE, true));
}

/**
 * Drops the active-slot pointer so no later request runs as the slot it named, and reports which
 * slot was cleared in `X-Portal-Slot-Cleared`: the console drops that card — and its own written-down
 * pointer — the moment it sees the header, instead of waiting for a read that would have run as slot 0.
 * `null` means every slot was cleared.
 */
export function clearActiveSlot(res: NextResponse, slot: number | null = null): void {
  res.cookies.set(ACTIVE_SLOT_COOKIE, "", cookieOptions(0, true));
  res.headers.set(SLOT_CLEARED_HEADER, slot === null ? "all" : String(slot));
}

/** True unless the user explicitly un-checked "Stay signed in" for that slot ("0"). */
export function rememberPersisted(req: NextRequest, slot: number): boolean {
  return getAuthCookies(req, slot).remember;
}

export function setRememberCookie(res: NextResponse, remember: boolean, slot = 0): void {
  // The flag is only read server-side (rememberPersisted), so HttpOnly is fine — it is a
  // preference, never a secret.
  const name = slotCookieName(REMEMBER_COOKIE, slot);
  if (remember) {
    res.cookies.set(name, "", cookieOptions(0, true));
  } else {
    res.cookies.set(name, "0", cookieOptions(REFRESH_MAX_AGE, true));
  }
}

/** The active slot's access token (shortcut for the single-slot routes); "" when no slot is active. */
export function accessCookie(req: NextRequest): string {
  const slot = activeSlot(req);
  return slot === null ? "" : getAuthCookies(req, slot).access;
}

/** The active slot's refresh token (shortcut for the single-slot routes); "" when no slot is active. */
export function refreshCookie(req: NextRequest): string {
  const slot = activeSlot(req);
  return slot === null ? "" : getAuthCookies(req, slot).refresh;
}

/** True when the gateway origin is configured (portal auth is the only auth mode). */
export function portalEnabled(): boolean {
  return gatewayBase().length > 0;
}

export async function callGateway(path: string, init: RequestInit = {}): Promise<Response> {
  const base = gatewayBase();
  if (!base) throw new Error("gateway_not_configured");
  // Abort the upstream call at 25s (inside the route's 30s maxDuration) so a hung gateway answers
  // as a structured 503 instead of the platform tearing the connection down mid-response.
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 25_000);
  try {
    return await fetch(`${base}${path}`, { ...init, cache: "no-store", signal: timeout.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function readJSON(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * The real client headers the browser or the Seller WebView sent (0237): the User-Agent the
 * gateway parses into the device label and ua_hash, the UA client hints, and the shell/browser
 * device telemetry. The visitor IP rides as `x-faazio-client-ip`: `cf-connecting-ip` and
 * `x-forwarded-for` are never forwarded to the Cloudflare-proxied gateway, whose edge rejects
 * origin requests carrying them with a 403. Nothing else crosses — cookies, accept-language and
 * every other browser header stay at this hop.
 */
export function forwardedClientHeaders(req: NextRequest): Record<string, string> {
  const forwarded: Record<string, string> = {};
  for (const name of [
    "user-agent",
    "sec-ch-ua",
    "sec-ch-ua-mobile",
    "sec-ch-ua-platform",
    "sec-ch-ua-model",
    "sec-ch-ua-platform-version",
    "x-faazio-device",
  ]) {
    const value = req.headers.get(name);
    if (value) forwarded[name] = value;
  }
  const ip = visitorIP(req);
  if (ip) forwarded["x-faazio-client-ip"] = ip;
  return forwarded;
}

/** The visitor's IP from the browser-facing proxy headers, validated before it crosses the hop. */
function visitorIP(req: NextRequest): string {
  const forwardedFor = req.headers.get("x-forwarded-for") ?? "";
  const candidate =
    req.headers.get("cf-connecting-ip")?.trim() || forwardedFor.split(",")[0]?.trim() || "";
  if (!candidate) return "";
  let ip = candidate;
  if (ip.startsWith("[")) {
    const end = ip.indexOf("]");
    if (end > 0) ip = ip.slice(1, end);
  } else if (ip.split(":").length === 2) {
    ip = ip.slice(0, ip.indexOf(":"));
  }
  return isIP(ip) !== 0 ? ip : "";
}

/** Request id for correlation: reuse the inbound id (or a fresh UUID) and echo it to the client. */
export function requestID(req: NextRequest): string {
  const inbound = req.headers.get("x-request-id")?.trim();
  return inbound && inbound.length <= 128 ? inbound : randomUUID();
}

/** Short, non-reversible client-IP hash for logs (never the raw IP; AGENTS.md PII rule). */
export function ipHash8(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
  const ip = req.headers.get("cf-connecting-ip")?.trim() || fwd || "unknown";
  return createHash("sha256").update(ip).digest("hex").slice(0, 8);
}

/** One structured JSON log line per route call — no bodies, secrets or PII. */
export function logRoute(fields: Record<string, string | number | boolean>): void {
  console.log(JSON.stringify({ at: "portal-route", ...fields }));
}

export function withRequestID<T extends NextResponse>(res: T, id: string): T {
  res.headers.set("X-Request-Id", id);
  return res;
}

export function failJSON(
  status: number,
  code: string,
  message: string,
  id: string,
): NextResponse {
  const res = NextResponse.json({ error: message, code, requestId: id }, { status });
  return withRequestID(res, id);
}

export interface RefreshResult {
  ok: boolean;
  data: PortalTokenPayload | null;
  /**
   * true only when the refresh is genuinely dead (gateway 401 invalid_refresh / 400) — callers must
   * clear the cookies. false on network / timeout / 5xx / malformed: the long-lived refresh cookie
   * is still valid, so callers must keep it and treat the failure as transient.
   */
  terminal: boolean;
  /** gateway error code when present (e.g. invalid_refresh, session_expired_idle). */
  code: string | undefined;
}

/** A gateway cold-start / Cloudflare blip must never delete a valid 30-day-idle session, so a refresh
 *  call that cannot be answered is transient — never terminal. */
const REFRESH_TIMEOUT_MS = 5000;

/** Rotates the opaque refresh token through the gateway, classifying failures (see RefreshResult).
 *  `clientHeaders` are the browser/WebView's own device+IP headers (0237) so the rotation records
 *  the real client — never the Next.js server. */
export async function refreshTokens(
  refreshToken: string,
  reqId = "",
  clientHeaders: Record<string, string> = {},
): Promise<RefreshResult> {
  if (!refreshToken) {
    // No cookie = nothing to keep: report terminal so routes clear (a no-op) and the client lands
    // on the sign-in gate instead of a "Reconnecting…" retry loop for a brand-new visitor.
    return { ok: false, data: null, terminal: true, code: "no_refresh_token" };
  }
  let res: Response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REFRESH_TIMEOUT_MS);
  try {
    res = await callGateway("/auth/portal/refresh", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(reqId ? { "X-Request-Id": reqId } : {}),
        ...clientHeaders,
      },
      body: JSON.stringify({ refreshToken }),
      signal: controller.signal,
    });
  } catch {
    return { ok: false, data: null, terminal: false, code: "gateway_unavailable" };
  } finally {
    clearTimeout(timer);
  }
  const data = await readJSON(res);
  if (res.ok) {
    const token = data as unknown as PortalTokenPayload;
    if (!token.accessToken || !token.refreshToken) {
      return { ok: false, data: null, terminal: false, code: "bad_gateway_response" };
    }
    return { ok: true, data: token, terminal: false, code: undefined };
  }
  const code = typeof data["code"] === "string" ? data["code"] : undefined;
  if (res.status === 401 || res.status === 400) {
    return { ok: false, data: null, terminal: true, code };
  }
  return { ok: false, data: null, terminal: false, code };
}

/**
 * Server-side single-flight rotation (P3.1): N concurrent request handlers that hit a 401 with the
 * same slot's refresh cookie coalesce onto ONE upstream /auth/portal/refresh. This removes the
 * rotation race from the Next layer entirely — and even with the gateway's 30 s reuse-grace (0038),
 * fewer rotations means fewer rows and less DB/Valkey churn. The key is the slot plus a 16-hex sha256
 * of that slot's token (never the raw token), so five signed-in accounts rotate independently and can
 * never share — or steal — each other's session.
 */
const singleFlight = new Map<string, Promise<RefreshResult>>();
const SINGLE_FLIGHT_TTL_MS = 10_000;

export function refreshTokensSingleflight(
  refreshToken: string,
  reqId = "",
  slot = 0,
  clientHeaders: Record<string, string> = {},
): Promise<RefreshResult> {
  if (!refreshToken) return refreshTokens("", reqId);
  const key = `${slot}:${createHash("sha256").update(refreshToken).digest("hex").slice(0, 16)}`;
  const inflight = singleFlight.get(key);
  if (inflight) return inflight;
  const promise = refreshTokens(refreshToken, reqId, clientHeaders);
  singleFlight.set(key, promise);
  const ttl = setTimeout(() => {
    // Fallback sweep: drop the entry even if settle was missed. refreshTokens already aborts at 5 s,
    // so this only fires on an edge the AbortSignal cannot see.
    if (singleFlight.get(key) === promise) singleFlight.delete(key);
  }, SINGLE_FLIGHT_TTL_MS);
  void promise.finally(() => {
    clearTimeout(ttl);
    if (singleFlight.get(key) === promise) singleFlight.delete(key);
  });
  return promise;
}
