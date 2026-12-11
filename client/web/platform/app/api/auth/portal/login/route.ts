import { NextResponse, type NextRequest } from "next/server";
import {
  allSlots,
  callGateway,
  clearAuthCookies,
  failJSON,
  gatewayBase,
  ipHash8,
  logRoute,
  occupiedSlots,
  portalEnabled,
  readJSON,
  requestID,
  setActiveSlot,
  setAuthCookies,
  setRememberCookie,
  slotIndex,
  withRequestID,
  type PortalTokenPayload,
} from "@/lib/portal/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/auth/portal/login
 *
 * Body: { email, password, remember?, addAccount?, slot? }.
 * - plain sign-in            → slot 0, every other slot cleared (a clean single-account session)
 * - `addAccount: true`       → the first free slot (0..4), other accounts untouched
 * - `slot: n`                → that slot (re-authenticating an expired account the console saved)
 *
 * Tokens never reach the browser: they are written into the slot's HttpOnly cookies and
 * `faazio_active_slot` points every later request at it.
 */
export async function POST(req: NextRequest) {
  const id = requestID(req);
  const started = Date.now();
  const ip = ipHash8(req);

  const done = (res: NextResponse, code: string, upstreamStatus: number) => {
    logRoute({
      id,
      path: "/api/auth/portal/login",
      upstreamStatus,
      code,
      latencyMs: Date.now() - started,
      ipHash8: ip,
    });
    return withRequestID(res, id);
  };

  if (!portalEnabled() || !gatewayBase()) {
    return done(
      NextResponse.json(
        { error: "Portal auth is not configured.", code: "not_configured", requestId: id },
        { status: 503 },
      ),
      "not_configured",
      0,
    );
  }
  let body: { email?: unknown; password?: unknown; remember?: unknown; addAccount?: unknown; slot?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return done(failJSON(400, "bad_request", "Invalid request body.", id), "bad_request", 400);
  }
  const email = typeof body.email === "string" ? body.email : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password) {
    return done(
      failJSON(400, "bad_request", "Email and password are required.", id),
      "bad_request",
      400,
    );
  }
  // GCP-style "Stay signed in" (default on): unchecked → the refresh cookie is browser-session-only.
  const remember = body.remember !== false && body.remember !== "false";
  const addAccount = body.addAccount === true || body.addAccount === "true";
  const requestedSlot = slotIndex(body.slot);

  // Slot choice. An explicit `slot` re-authenticates that saved account; `addAccount` takes the first
  // free slot so the accounts already signed in keep their own tokens; a plain sign-in starts over on
  // slot 0 with every other slot cleared.
  let slot: number;
  let resetOthers = false;
  if (requestedSlot !== null) {
    slot = requestedSlot;
  } else if (addAccount) {
    const taken = occupiedSlots(req);
    const free = allSlots().find((candidate) => !taken.includes(candidate));
    if (free === undefined) {
      return done(
        withRequestID(
          NextResponse.json(
            {
              error: "You are signed in to 5 accounts. Log one out first.",
              code: "account_limit",
              requestId: id,
            },
            { status: 409 },
          ),
          id,
        ),
        "account_limit",
        409,
      );
    }
    slot = free;
  } else {
    slot = 0;
    resetOthers = true;
  }

  let res: Response;
  try {
    res = await callGateway("/auth/portal/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Request-Id": id,
      },
      body: JSON.stringify({ email, password }),
    });
  } catch {
    return done(
      failJSON(503, "gateway_unavailable", "Sign-in service is unavailable.", id),
      "gateway_unavailable",
      0,
    );
  }
  const data = await readJSON(res);
  if (!res.ok) {
    const code = typeof data["code"] === "string" ? data["code"] : "upstream_error";
    return done(
      NextResponse.json({ ...data, requestId: id }, { status: res.status }),
      code,
      res.status,
    );
  }
  const token = data as unknown as PortalTokenPayload;
  if (!token.accessToken || !token.refreshToken || !token.user) {
    return done(
      failJSON(502, "bad_gateway_response", "Sign-in service returned an invalid session.", id),
      "bad_gateway_response",
      res.status,
    );
  }
  const out = NextResponse.json({
    user: token.user,
    expiresIn: token.expiresIn,
    slot,
    requestId: id,
  });
  if (resetOthers) clearAuthCookies(out);
  setAuthCookies(out, { accessToken: token.accessToken, refreshToken: token.refreshToken }, slot, remember);
  setRememberCookie(out, remember, slot);
  setActiveSlot(out, slot);
  return done(out, "ok", res.status);
}
