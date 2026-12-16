import { NextResponse, type NextRequest } from "next/server";
import {
  allSlots,
  callGateway,
  clearActiveSlot,
  clearAuthCookies,
  failJSON,
  forwardedClientHeaders,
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
  slotIdentity,
  slotIndex,
  withRequestID,
  type PortalTokenPayload,
} from "@/lib/portal/server";
import { RESET_OTHER_SLOTS_HEADER } from "@/lib/portal/slotEvents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Every slot already signed in as this account, lowest first.
 *
 * The credential id (`sub`) is the identity, so a phone or an alias email that resolves to the same
 * login is still the same account; the seller id catches the two credentials one seller may hold (an
 * owner and a staff login). A slot whose access cookie cannot be read is skipped — it simply is not a
 * dedupe target.
 */
function matchingSlots(req: NextRequest, user: PortalTokenPayload["user"]): number[] {
  const identities = occupiedSlots(req).map((slot) => ({
    slot,
    identity: slotIdentity(req, slot),
  }));
  const byUser = identities
    .filter((row) => row.identity?.userId === user.id)
    .map((row) => row.slot);
  if (byUser.length > 0) return byUser;
  const sellerId = user.sellerId ?? "";
  if (sellerId === "") return [];
  return identities.filter((row) => row.identity?.sellerId === sellerId).map((row) => row.slot);
}

/**
 * POST /api/auth/portal/login
 *
 * Body: { email, password, remember?, addAccount?, slot? }.
 * - plain sign-in            → slot 0, every other slot cleared (a clean single-account session)
 * - `addAccount: true`       → the account's OWN slot when it is already signed in (never a second
 *                              one), else the first free slot (0..4), other accounts untouched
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

  let res: Response;
  try {
    res = await callGateway("/auth/portal/login", {
      method: "POST",
      // The browser/WebView's own device + IP headers ride along (0237): without them every
      // session row would record this server's User-Agent and IP instead of the real client's.
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Request-Id": id,
        ...forwardedClientHeaders(req),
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

  // Slot choice. The account is known only now, so the duplicate check runs here, before a slot is
  // allocated: signing in again to an account that is already signed in joins its own slot instead
  // of opening a second session (two cards, two token families for one seller).
  const matches = addAccount && requestedSlot === null ? matchingSlots(req, token.user) : [];
  const alreadyLoggedIn = matches.length > 0;
  let slot: number;
  let resetOthers = false;
  if (alreadyLoggedIn) {
    slot = matches[0]!;
  } else if (requestedSlot !== null) {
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

  const out = NextResponse.json({
    user: token.user,
    expiresIn: token.expiresIn,
    slot,
    ...(alreadyLoggedIn ? { alreadyLoggedIn: true } : {}),
    requestId: id,
  });
  if (resetOthers) {
    // A clean sign-in replaces the whole browser session: every slot's cookies (0..4) are cleared
    // explicitly, so no refresh cookie for the account that signed in earlier can survive under a
    // slot the new session does not own. The pointer is dropped before slot 0 names the new
    // session, and the reset header tells the console to purge every stale saved card.
    for (const stale of allSlots()) clearAuthCookies(out, stale);
    clearActiveSlot(out, null);
    out.headers.set(RESET_OTHER_SLOTS_HEADER, "1");
  }
  // A duplicate of the same account left in another slot (an older build allocated a second one) is
  // cleared: one seller, one live slot — and the card it owned is gone with it.
  for (const stale of matches) {
    if (stale !== slot) clearAuthCookies(out, stale);
  }
  setAuthCookies(
    out,
    { accessToken: token.accessToken, refreshToken: token.refreshToken },
    slot,
    remember,
  );
  setRememberCookie(out, remember, slot);
  setActiveSlot(out, slot);
  return done(out, alreadyLoggedIn ? "already_logged_in" : "ok", res.status);
}
