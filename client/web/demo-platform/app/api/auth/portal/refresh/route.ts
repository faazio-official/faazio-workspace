import { NextResponse, type NextRequest } from "next/server";
import {
  ACCESS_MAX_AGE,
  activeSlot,
  clearActiveSlot,
  clearAuthCookies,
  forwardedClientHeaders,
  getAuthCookies,
  occupiedSlots,
  portalEnabled,
  refreshTokensSingleflight,
  rememberPersisted,
  requestID,
  setAuthCookies,
  withRequestID,
} from "@/lib/portal/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/auth/portal/refresh — the proactive keep-alive for the active account slot.
 *
 * A silent rotation at ~80% of access life, on tab focus, and after a 401. Single-flight per slot, so
 * N concurrent triggers share one gateway rotation and the other signed-in accounts are never touched.
 */
export async function POST(req: NextRequest) {
  const id = requestID(req);
  if (!portalEnabled()) {
    return NextResponse.json({ error: "Portal auth is disabled.", code: "disabled" }, { status: 503 });
  }
  const validSlots = occupiedSlots(req);
  const slot = activeSlot(req);
  if (slot === null) {
    // Nothing points anywhere: there is no session to keep alive, and rotating "slot 0" would rotate
    // — and potentially invalidate — another seller's tokens. The console re-syncs from `validSlots`.
    const out = NextResponse.json(
      {
        error: "Session expired.",
        code: "session_expired",
        slot: null,
        activeSlot: null,
        validSlots,
        terminal: true,
      },
      { status: 401 },
    );
    clearActiveSlot(out, null);
    return withRequestID(out, id);
  }
  const result = await refreshTokensSingleflight(
    getAuthCookies(req, slot).refresh,
    id,
    slot,
    // The browser/WebView's device + IP headers (0237): every rotation row must name the real
    // client, so the devices board shows the actual surface the session is live on.
    forwardedClientHeaders(req),
  );
  if (!result.ok || !result.data) {
    if (!result.terminal) {
      // Transient (gateway blip / timeout): the refresh cookie is still valid — keep it.
      return withRequestID(
        NextResponse.json(
          {
            error: "Gateway is unavailable.",
            code: result.code ?? "gateway_unavailable",
            slot,
            activeSlot: slot,
            validSlots,
            terminal: false,
          },
          { status: 503 },
        ),
        id,
      );
    }
    const out = NextResponse.json(
      {
        error: "Session expired.",
        code: result.code ?? "invalid_refresh",
        slot: null,
        activeSlot: null,
        validSlots: validSlots.filter((candidate) => candidate !== slot),
        terminal: true,
      },
      { status: 401 },
    );
    // Only this account is dead: its tokens go, the other slots stay signed in. The header names
    // the cleared slot, so the console drops that card instead of pointing at it any longer.
    clearAuthCookies(out, slot);
    clearActiveSlot(out, slot);
    return withRequestID(out, id);
  }
  const out = NextResponse.json({
    user: result.data.user,
    expiresIn: result.data.expiresIn ?? ACCESS_MAX_AGE,
    slot,
    activeSlot: slot,
    validSlots,
    requestId: id,
  });
  setAuthCookies(
    out,
    { accessToken: result.data.accessToken, refreshToken: result.data.refreshToken },
    slot,
    rememberPersisted(req, slot),
  );
  return withRequestID(out, id);
}
