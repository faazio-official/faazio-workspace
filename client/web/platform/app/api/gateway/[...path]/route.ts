import { NextResponse, type NextRequest } from "next/server";
import {
  activeSlot,
  callGateway,
  clearActiveSlot,
  clearAuthCookies,
  failJSON,
  forwardedClientHeaders,
  gatewayBase,
  getAuthCookies,
  ipHash8,
  logRoute,
  portalEnabled,
  refreshTokensSingleflight,
  rememberPersisted,
  requestID,
  setAuthCookies,
  withRequestID,
} from "@/lib/portal/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A stalled upstream must fail as a readable 503 well inside the host's function limit, instead of
// the platform killing the function mid-request (which the browser reports as ERR_CONNECTION_CLOSED).
export const maxDuration = 30;

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

/**
 * Every reply this proxy returns is per-account. What these headers buy is a browser, a corporate
 * proxy, and a Cloudflare Cache Rule whose Edge TTL is "Use cache-control header if present": on
 * those the `Cloudflare-CDN-Cache-Control: no-store` Cloudflare evaluates is honoured. They do NOT
 * beat an override-mode rule: "Ignore cache-control header and use this TTL" ignores the
 * response's cache-control header (`Cloudflare-CDN-Cache-Control` included), and Cloudflare ignores
 * `Vary` unless the Cache Rules Vary setting is configured — which is how the cross-tenant
 * `/api/gateway/seller/stores` read was served from the edge. The guarantee is the dashboard's
 * Cache Rule with `Cache eligibility: Bypass cache` for `/api/gateway/*`, placed last (Cache Rules
 * stack, last match wins) — see docs/architecture/caching-cloudflare-valkey.md §2a. This block
 * stays as the respect-origin / browser tier's guard.
 */
const NO_STORE_HEADERS: Record<string, string> = {
  "Cache-Control": "private, no-store, no-cache, must-revalidate, max-age=0",
  "CDN-Cache-Control": "no-store",
  "Cloudflare-CDN-Cache-Control": "no-store",
  Pragma: "no-cache",
  Expires: "0",
  Vary: "Authorization, Cookie, If-None-Match, Accept-Encoding",
};

/** Enforces the no-store header block on every response the handler returns (errors included). */
function noStore(res: NextResponse): NextResponse {
  for (const [name, value] of Object.entries(NO_STORE_HEADERS)) res.headers.set(name, value);
  return res;
}

/**
 * Same-origin gateway proxy for portal mode. The browser never receives the bearer token: it lives
 * in an HttpOnly cookie that this handler reads, so an XSS payload cannot exfiltrate it. A 401 is
 * retried once after rotating the refresh token.
 */
async function handle(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const id = requestID(req);
  const started = Date.now();
  const ip = ipHash8(req);
  const log = (code: string, upstreamStatus: number) =>
    logRoute({
      id,
      path: "/api/gateway",
      upstreamStatus,
      code,
      latencyMs: Date.now() - started,
      ipHash8: ip,
    });

  if (!portalEnabled() || !gatewayBase()) {
    log("offline", 0);
    return withRequestID(failJSON(503, "offline", "Gateway not configured", id), id);
  }
  if (!METHODS.has(req.method)) {
    log("method_not_allowed", 0);
    return withRequestID(failJSON(405, "method_not_allowed", "Method not allowed", id), id);
  }
  const { path } = await ctx.params;
  if (!path.length || path.some((segment) => !segment || segment === ".." || segment.includes("/"))) {
    log("not_found", 0);
    return withRequestID(failJSON(404, "not_found", "Not found", id), id);
  }
  const target = `/${path.map(encodeURIComponent).join("/")}${req.nextUrl.search}`;
  const body = req.method === "GET" ? undefined : await req.arrayBuffer();
  const contentType = req.headers.get("content-type") ?? "";

  // Every call runs as the account the switcher made active; its own slot's tokens are used and
  // rotated, so a second signed-in seller never borrows — or invalidates — the first one's session.
  // A pointer that is missing, or that names a slot with no tokens left, is answered honestly: running
  // the call as slot 0 instead would serve another seller's data under this console's chrome.
  const slot = activeSlot(req);
  const cookies = slot === null ? null : getAuthCookies(req, slot);
  if (slot === null || cookies === null || (!cookies.access && !cookies.refresh)) {
    const expired = failJSON(401, "session_expired", "Session expired. Please sign in again.", id);
    // The header names the dead slot (or "all"), so the console drops that card at once and never
    // keeps pointing at an account the server has stopped running as.
    clearActiveSlot(expired, slot);
    if (slot !== null) clearAuthCookies(expired, slot);
    log("session_expired", 0);
    return withRequestID(expired, id);
  }
  let access = cookies.access;
  let rotated: { accessToken: string; refreshToken: string } | null = null;

  // Only these client headers ride upstream (0237): the User-Agent the gateway parses into the
  // device label, `x-faazio-client-ip` for the visitor's real IP (never the Cloudflare-rejected
  // cf-connecting-ip / x-forwarded-for), the UA client hints and the shell/browser device
  // telemetry. Cookies never cross — auth is the bearer token below.
  const clientHeaders = forwardedClientHeaders(req);

  const call = (token: string) => {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "X-Request-Id": id,
      ...clientHeaders,
    };
    if (token) headers["Authorization"] = `Bearer ${token}`;
    if (contentType) headers["Content-Type"] = contentType;
    // Conditional read: the browser holds the last body and polls with its ETag, so an unchanged
    // dashboard read answers 304 instead of re-sending the payload.
    const ifNoneMatch = req.headers.get("if-none-match");
    if (ifNoneMatch) headers["If-None-Match"] = ifNoneMatch;
    const init: RequestInit = { method: req.method, headers };
    if (body && body.byteLength > 0) init.body = body;
    return callGateway(target, init);
  };

  let upstream: Response;
  try {
    upstream = await call(access);
    if (upstream.status === 401) {
      const refreshed = await refreshTokensSingleflight(cookies.refresh, id, slot, clientHeaders);
      if (!refreshed.ok || !refreshed.data) {
        if (!refreshed.terminal) {
          // Transient (gateway blip / timeout): keep the long-lived refresh cookie and surface a
          // retryable 503 so the client can retry instead of being logged out.
          log(refreshed.code ?? "gateway_unavailable", 503);
          return withRequestID(
            failJSON(503, "gateway_unavailable", "Gateway is unavailable.", id),
            id,
          );
        }
        const code = refreshed.code ?? "invalid_refresh";
        log(code, 401);
        const expired = failJSON(401, code, "Session expired.", id);
        // Only the active account died: its slot is cleared, the other signed-in accounts stay.
        clearAuthCookies(expired, slot);
        clearActiveSlot(expired, slot);
        return withRequestID(expired, id);
      }
      access = refreshed.data.accessToken;
      rotated = {
        accessToken: refreshed.data.accessToken,
        refreshToken: refreshed.data.refreshToken,
      };
      upstream = await call(access);
    }
  } catch {
    log("gateway_unavailable", 0);
    return withRequestID(
      failJSON(503, "gateway_unavailable", "Gateway is unavailable.", id),
      id,
    );
  }
  log(upstream.ok || upstream.status === 304 ? "ok" : "upstream_error", upstream.status);

  // Only these upstream headers are copied: an upstream `Age`/`Cache-Control` never reaches the
  // client, and every reply leaves with the no-store block below (the wrapper re-applies it to the
  // error paths too).
  const headers: Record<string, string> = {
    ...NO_STORE_HEADERS,
    "Content-Type": upstream.headers.get("content-type") ?? "application/json",
  };
  const nextCursor = upstream.headers.get("x-next-cursor");
  if (nextCursor) headers["X-Next-Cursor"] = nextCursor;
  const etag = upstream.headers.get("etag");
  if (etag) headers["ETag"] = etag;

  // A 304 carries no body; NextResponse rejects a stream on that status.
  if (upstream.status === 304) {
    const empty = new NextResponse(null, { status: 304, headers });
    if (rotated) setAuthCookies(empty, rotated, slot, rememberPersisted(req, slot));
    return withRequestID(empty, id);
  }

  // A 204 (DELETE replies) likewise rejects any body, even an empty buffer.
  if (upstream.status === 204) {
    const empty = new NextResponse(null, { status: 204, headers });
    if (rotated) setAuthCookies(empty, rotated, slot, rememberPersisted(req, slot));
    return withRequestID(empty, id);
  }

  // Small JSON reads are buffered before the response starts. Streaming `upstream.body` means a
  // gateway socket dropped mid-payload reaches the browser as ERR_CONNECTION_CLOSED (headers are
  // already out, so no status can be sent); buffering turns that into a retryable 503 instead.
  // Binary/media responses keep streaming.
  let payload: ArrayBuffer | ReadableStream<Uint8Array> | null = upstream.body;
  if ((headers["Content-Type"] ?? "").includes("application/json")) {
    try {
      payload = await upstream.arrayBuffer();
    } catch {
      log("gateway_unavailable", 0);
      return withRequestID(
        failJSON(503, "gateway_unavailable", "Gateway is unavailable.", id),
        id,
      );
    }
  }

  const out = new NextResponse(payload, {
    status: upstream.status,
    headers,
  });
  if (rotated) {
    setAuthCookies(out, rotated, slot, rememberPersisted(req, slot));
    // The token was rotated mid-request (a 401 token_stale from a grant edit, or a plain
    // expiry): tell the browser the live session moved, so it re-reads its capabilities and
    // re-renders the sidebar without a manual sign-out.
    headers["X-Portal-Refreshed"] = "1";
  }
  return withRequestID(out, id);
}

async function proxy(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return noStore(await handle(req, ctx));
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;