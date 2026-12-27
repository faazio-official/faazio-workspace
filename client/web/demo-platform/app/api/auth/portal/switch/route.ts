import { NextResponse, type NextRequest } from "next/server";
import {
  ACCESS_MAX_AGE,
  callGateway,
  clearActiveSlot,
  clearAuthCookies,
  failJSON,
  getAuthCookies,
  ipHash8,
  logRoute,
  portalEnabled,
  readJSON,
  rememberPersisted,
  forwardedClientHeaders,
  refreshTokensSingleflight,
  requestID,
  setActiveSlot,
  setAuthCookies,
  slotIndex,
  withRequestID,
} from "@/lib/portal/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/auth/portal/switch — make one saved account the active one.
 *
 * Body: { slot: 0..4 }. The slot's HttpOnly token cookies are verified (rotated when the access
 * token has expired) and `faazio_active_slot` is pointed at it, so every later gateway call runs as
 * that seller. Nothing but the user projection comes back: the tokens stay HttpOnly.
 *
 * 401 `slot_expired` means that slot's refresh token is dead — the console marks the account expired
 * and sends the seller to sign in again for it.
 */
export async function POST(req: NextRequest) {
  const id = requestID(req);
  const started = Date.now();
  const ip = ipHash8(req);
  const log = (code: string, upstreamStatus: number) =>
    logRoute({
      id,
      path: "/api/auth/portal/switch",
      upstreamStatus,
      code,
      latencyMs: Date.now() - started,
      ipHash8: ip,
    });

  if (!portalEnabled()) {
    log("not_configured", 0);
    return withRequestID(failJSON(503, "not_configured", "Portal auth is disabled.", id), id);
  }
  let body: { slot?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return withRequestID(failJSON(400, "bad_request", "Invalid request body.", id), id);
  }
  const slot = slotIndex(body.slot);
  if (slot === null) {
    log("bad_request", 0);
    return withRequestID(failJSON(400, "bad_request", "Unknown account slot.", id), id);
  }

  const cookies = getAuthCookies(req, slot);
  if (!cookies.access && !cookies.refresh) {
    // Nothing saved in that slot: clear it (a no-op) and report it as expired so the console asks
    // for a fresh sign-in instead of pointing every request at an empty account.
    const out = failJSON(401, "slot_expired", "Sign in again for this account.", id);
    clearAuthCookies(out, slot);
    clearActiveSlot(out, slot);
    log("slot_expired", 0);
    return withRequestID(out, id);
  }

  // A live access token is enough — no rotation, no extra refresh rows.
  if (cookies.access) {
    try {
      const res = await callGateway("/auth/portal/me", {
        headers: {
          Authorization: `Bearer ${cookies.access}`,
          Accept: "application/json",
          "X-Request-Id": id,
        },
      });
      if (res.ok) {
        const out = NextResponse.json({
          user: await readJSON(res),
          expiresIn: ACCESS_MAX_AGE,
          slot,
          requestId: id,
        });
        setActiveSlot(out, slot);
        log("ok", res.status);
        return withRequestID(out, id);
      }
      if (res.status !== 401) {
        // A non-auth upstream error is transient: keep the slot, never force a re-login.
        log("upstream_error", res.status);
        return withRequestID(
          failJSON(503, "gateway_unavailable", "Gateway is unavailable.", id),
          id,
        );
      }
    } catch {
      log("gateway_unavailable", 0);
      return withRequestID(failJSON(503, "gateway_unavailable", "Gateway is unavailable.", id), id);
    }
  }

  // Access token missing/expired: rotate this slot's own refresh token (single-flight, per slot).
  const refreshed = await refreshTokensSingleflight(cookies.refresh, id, slot, forwardedClientHeaders(req));
  if (!refreshed.ok || !refreshed.data) {
    if (!refreshed.terminal) {
      log(refreshed.code ?? "gateway_unavailable", 503);
      return withRequestID(
        failJSON(503, "gateway_unavailable", "Gateway is unavailable.", id),
        id,
      );
    }
    const out = failJSON(401, "slot_expired", "Sign in again for this account.", id);
    clearAuthCookies(out, slot);
    clearActiveSlot(out, slot);
    log("slot_expired", 0);
    return withRequestID(out, id);
  }
  const out = NextResponse.json({
    user: refreshed.data.user,
    expiresIn: refreshed.data.expiresIn ?? ACCESS_MAX_AGE,
    slot,
    requestId: id,
  });
  setAuthCookies(
    out,
    { accessToken: refreshed.data.accessToken, refreshToken: refreshed.data.refreshToken },
    slot,
    rememberPersisted(req, slot),
  );
  setActiveSlot(out, slot);
  log("refreshed", 200);
  return withRequestID(out, id);
}
