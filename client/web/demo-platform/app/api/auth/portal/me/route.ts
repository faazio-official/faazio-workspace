import { NextResponse, type NextRequest } from "next/server";
import {
  ACCESS_MAX_AGE,
  activeSlot,
  callGateway,
  clearActiveSlot,
  clearAuthCookies,
  failJSON,
  getAuthCookies,
  ipHash8,
  logRoute,
  occupiedSlots,
  portalEnabled,
  readJSON,
  rememberPersisted,
  forwardedClientHeaders,
  refreshTokensSingleflight,
  requestID,
  setActiveSlot,
  setAuthCookies,
  withRequestID,
} from "@/lib/portal/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/auth/portal/me — the signed-in verdict for the active account slot, plus the server's own
 * account state for the console to align its saved cards with.
 *
 * Every response carries `activeSlot` (the pointer, or null) and `validSlots` (every slot that still
 * holds a refresh token), so a boot, a reload or an expiry recovery re-syncs the console from what
 * the server actually has instead of from localStorage — and prunes the cards whose cookies are gone.
 * `activeSlot` is also the slot this read ran as; the route writes the pointer back when it had to
 * adopt one (a session minted before the switcher shipped holds slot 0's unsuffixed cookies).
 *
 * The slot's access cookie is used first; a missing/expired one restores from that same slot's
 * HttpOnly refresh cookie (single-flight, per slot), so five saved accounts never rotate — or
 * invalidate — each other.
 */
export async function GET(req: NextRequest) {
  const id = requestID(req);
  const started = Date.now();
  const ip = ipHash8(req);
  const log = (code: string, upstreamStatus: number) =>
    logRoute({
      id,
      path: "/api/auth/portal/me",
      upstreamStatus,
      code,
      latencyMs: Date.now() - started,
      ipHash8: ip,
    });

  if (!portalEnabled()) {
    log("not_configured", 0);
    return withRequestID(
      NextResponse.json({
        user: null,
        slot: null,
        activeSlot: null,
        validSlots: [],
        requestId: id,
      }),
      id,
    );
  }

  const validSlots = occupiedSlots(req);
  const pointer = activeSlot(req);
  // The slot this read runs as: the pointer, or — when no pointer is set yet — the lowest signed-in
  // slot, which is the legacy slot 0 session and is re-pointed below. A pointer naming a slot whose
  // tokens are gone is never redirected to another account: that is the honest 401 at the bottom.
  const slot = pointer ?? validSlots[0] ?? null;
  const cookies = slot === null ? null : getAuthCookies(req, slot);
  if (slot === null || cookies === null || (!cookies.access && !cookies.refresh)) {
    // Nothing points anywhere, or the pointer names a slot with no tokens: answer with the accounts
    // that are actually live, clear the dead pointer, and say which slot was cleared — so the console
    // re-syncs (and can switch to one) instead of every later call running as slot 0's seller.
    log("session_expired", 0);
    const out = NextResponse.json(
      {
        user: null,
        slot: null,
        activeSlot: null,
        validSlots: validSlots.filter((candidate) => candidate !== slot),
        code: "session_expired",
        terminal: true,
        requestId: id,
      },
      { status: 401 },
    );
    if (slot !== null) clearAuthCookies(out, slot);
    clearActiveSlot(out, slot);
    return withRequestID(out, id);
  }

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
        log("ok", res.status);
        const out = NextResponse.json({
          user: await readJSON(res),
          // The client only needs a floor for its keep-alive timer; the access token is 15 min.
          expiresIn: ACCESS_MAX_AGE,
          slot,
          activeSlot: slot,
          validSlots,
          requestId: id,
        });
        // An adopted slot (no pointer was set) gets its pointer written back, so every later call
        // runs as the account this answer just described.
        if (pointer !== slot) setActiveSlot(out, slot);
        return withRequestID(out, id);
      }
      if (res.status !== 401) {
        log("upstream_error", res.status);
        const upstream = await readJSON(res);
        const code = typeof upstream["code"] === "string" ? upstream["code"] : "upstream_error";
        // Non-auth upstream errors are transient: keep the cookies, never force logout.
        return withRequestID(
          NextResponse.json(
            { user: null, code, slot, activeSlot: slot, validSlots, terminal: false },
            { status: res.status },
          ),
          id,
        );
      }
    } catch {
      log("gateway_unavailable", 0);
      return withRequestID(failJSON(503, "gateway_unavailable", "Gateway is unavailable.", id), id);
    }
  }

  // Access token missing/expired: restore from this slot's HttpOnly refresh cookie. Concurrent
  // cold-start restores with the same cookie share ONE gateway rotation (single-flight, per slot).
  const refreshed = await refreshTokensSingleflight(cookies.refresh, id, slot, forwardedClientHeaders(req));
  if (!refreshed.ok || !refreshed.data) {
    const code = refreshed.code ?? "invalid_refresh";
    if (!refreshed.terminal) {
      // Transient (gateway blip / timeout / 5xx): the refresh cookie is still valid. Keep it and
      // tell the client to retry — one Cloudflare hiccup must not delete a 30-day-idle session.
      log(code, 503);
      return withRequestID(
        NextResponse.json(
          { user: null, code, slot, activeSlot: slot, validSlots, terminal: false },
          { status: 503 },
        ),
        id,
      );
    }
    log(code, 0);
    const out = NextResponse.json({
      user: null,
      slot: null,
      activeSlot: null,
      validSlots: validSlots.filter((candidate) => candidate !== slot),
      code,
      terminal: true,
      requestId: id,
    });
    // This account is dead; the other slots keep their tokens. Clearing the pointer — and naming
    // the cleared slot — stops every later request from running as another account.
    clearAuthCookies(out, slot);
    clearActiveSlot(out, slot);
    return withRequestID(out, id);
  }
  log("refreshed", 200);
  const out = NextResponse.json({
    user: refreshed.data.user,
    expiresIn: refreshed.data.expiresIn ?? ACCESS_MAX_AGE,
    slot,
    activeSlot: slot,
    validSlots,
    requestId: id,
  });
  // Preserve the "Stay signed in" choice across a silent rotation (remember = session-only cookie).
  setAuthCookies(
    out,
    { accessToken: refreshed.data.accessToken, refreshToken: refreshed.data.refreshToken },
    slot,
    rememberPersisted(req, slot),
  );
  // A slot adopted without a pointer must point at itself from now on.
  if (pointer !== slot) setActiveSlot(out, slot);
  return withRequestID(out, id);
}
