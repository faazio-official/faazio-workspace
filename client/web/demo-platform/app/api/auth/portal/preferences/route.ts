import { NextResponse, type NextRequest } from "next/server";
import {
  accessCookie,
  activeSlot,
  callGateway,
  clearAuthCookies,
  forwardedClientHeaders,
  portalEnabled,
  readJSON,
  refreshCookie,
  refreshTokens,
  setAuthCookies,
} from "@/lib/portal/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The console's language, read and written on the seller's own portal account (gateway
 * `/auth/portal/preferences`, migration 0214). One same-origin route for both verbs, so the browser
 * never holds a gateway token and the language card is one call in each direction.
 *
 * On a 401 the access token is rotated once and the call retried, exactly as the password route
 * does: a language switch must never sign the seller out.
 */
async function forward(req: NextRequest, init: { method: "GET" | "PUT"; body?: string }): Promise<NextResponse> {
  if (!portalEnabled()) {
    return NextResponse.json({ error: "Portal auth is disabled.", code: "disabled" }, { status: 503 });
  }
  const slot = activeSlot(req);
  let access = accessCookie(req);
  let rotated: { accessToken: string; refreshToken: string } | null = null;

  const call = () =>
    callGateway("/auth/portal/preferences", {
      method: init.method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${access}`,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
      ...(init.body ? { body: init.body } : {}),
    });

  let res: Response;
  try {
    res = await call();
    if (res.status === 401) {
      const refreshed = await refreshTokens(refreshCookie(req), "", forwardedClientHeaders(req));
      if (!refreshed.ok || !refreshed.data) {
        const expired = NextResponse.json(
          { error: "Session expired.", code: "invalid_refresh" },
          { status: 401 },
        );
        clearAuthCookies(expired);
        return expired;
      }
      access = refreshed.data.accessToken;
      rotated = {
        accessToken: refreshed.data.accessToken,
        refreshToken: refreshed.data.refreshToken,
      };
      res = await call();
    }
  } catch {
    return NextResponse.json(
      { error: "Language service is unavailable.", code: "gateway_unavailable" },
      { status: 503 },
    );
  }

  const out = NextResponse.json(await readJSON(res), { status: res.status });
  if (rotated && slot !== null) setAuthCookies(out, rotated, slot);
  return out;
}

/** The signed-in account's saved console language (`preferredLanguage`). */
export async function GET(req: NextRequest) {
  return forward(req, { method: "GET" });
}

/** Save the console language on the signed-in account, so it follows the seller to another device. */
export async function PUT(req: NextRequest) {
  let body: { preferredLanguage?: unknown };
  try {
    body = (await req.json()) as { preferredLanguage?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid request body.", code: "bad_request" }, { status: 400 });
  }
  const preferredLanguage = typeof body.preferredLanguage === "string" ? body.preferredLanguage.trim() : "";
  if (!preferredLanguage) {
    return NextResponse.json(
      { error: "preferredLanguage is required.", code: "bad_request" },
      { status: 400 },
    );
  }
  return forward(req, { method: "PUT", body: JSON.stringify({ preferredLanguage }) });
}
