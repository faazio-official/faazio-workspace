import { NextResponse, type NextRequest } from "next/server";
import {
  ACCESS_MAX_AGE,
  activeSlot,
  clearActiveSlot,
  clearAuthCookies,
  getAuthCookies,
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
  const slot = activeSlot(req);
  const result = await refreshTokensSingleflight(getAuthCookies(req, slot).refresh, id, slot);
  if (!result.ok || !result.data) {
    if (!result.terminal) {
      // Transient (gateway blip / timeout): the refresh cookie is still valid — keep it.
      return withRequestID(
        NextResponse.json(
          {
            error: "Gateway is unavailable.",
            code: result.code ?? "gateway_unavailable",
            slot,
            terminal: false,
          },
          { status: 503 },
        ),
        id,
      );
    }
    const out = NextResponse.json(
      { error: "Session expired.", code: result.code ?? "invalid_refresh", slot, terminal: true },
      { status: 401 },
    );
    // Only this account is dead: its tokens go, the other slots stay signed in.
    clearAuthCookies(out, slot);
    clearActiveSlot(out);
    return withRequestID(out, id);
  }
  const out = NextResponse.json({
    user: result.data.user,
    expiresIn: result.data.expiresIn ?? ACCESS_MAX_AGE,
    slot,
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
