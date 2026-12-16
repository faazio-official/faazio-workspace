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

export async function PUT(req: NextRequest) {
  if (!portalEnabled()) {
    return NextResponse.json({ error: "Portal auth is disabled.", code: "disabled" }, { status: 503 });
  }
  let body: { currentPassword?: unknown; newPassword?: unknown };
  try {
    body = (await req.json()) as { currentPassword?: unknown; newPassword?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid request body.", code: "bad_request" }, { status: 400 });
  }
  const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
  const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
  if (!currentPassword || !newPassword) {
    return NextResponse.json(
      { error: "Current and new passwords are required.", code: "bad_request" },
      { status: 400 },
    );
  }

  const out = NextResponse.json({ ok: true });
  const slot = activeSlot(req);
  let access = accessCookie(req);
  let rotated: { accessToken: string; refreshToken: string } | null = null;

  const call = () =>
    callGateway("/auth/portal/password", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${access}`,
      },
      body: JSON.stringify({ currentPassword, newPassword }),
    });

  // A 401 from the gateway is not always an expired session: a wrong current password is also 401.
  // Only refresh the access token when the failure is an auth-token problem, otherwise surface the
  // real error (and avoid needlessly rotating the refresh token / resending the password).
  const isSessionExpiry = async (response: Response): Promise<boolean> => {
    try {
      const data = (await response.clone().json()) as { code?: unknown };
      return data.code !== "invalid_current_password";
    } catch {
      return true;
    }
  };

  let res: Response;
  try {
    res = await call();
    if (res.status === 401 && (await isSessionExpiry(res))) {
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
      { error: "Password service is unavailable.", code: "gateway_unavailable" },
      { status: 503 },
    );
  }

  if (!res.ok) {
    const data = await readJSON(res);
    const failed = NextResponse.json(data, { status: res.status });
    if (rotated && slot !== null) setAuthCookies(failed, rotated, slot);
    return failed;
  }
  // Password change revokes every refresh session server-side and denylists the current access
  // token; clear this browser's cookies so the user signs in again with the new password.
  clearAuthCookies(out);
  return out;
}
