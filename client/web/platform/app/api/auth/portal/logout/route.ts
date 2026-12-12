import { NextResponse, type NextRequest } from "next/server";
import {
  activeSlot,
  callGateway,
  clearActiveSlot,
  clearAuthCookies,
  getAuthCookies,
  occupiedSlots,
  portalEnabled,
  setActiveSlot,
  slotIndex,
} from "@/lib/portal/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/auth/portal/logout
 *
 * Body (optional): { slot?, all? }.
 * - default        → sign out the active slot only, then advance `faazio_active_slot` to the next
 *                    signed-in account and report it as `nextSlot`
 * - `slot: n`      → sign out that saved account
 * - `all: true`    → revoke and clear every slot
 *
 * Only the chosen slots' refresh families are revoked; the other accounts keep their sessions.
 */
export async function POST(req: NextRequest) {
  let body: { slot?: unknown; all?: unknown } = {};
  if (req.body) {
    try {
      body = (await req.json()) as typeof body;
    } catch {
      // An empty body means "log out the active account" — never a malformed-request failure.
      body = {};
    }
  }
  const all = body.all === true || body.all === "true";

  if (portalEnabled()) {
    const requested = slotIndex(body.slot) ?? activeSlot(req);
    const targets = all ? occupiedSlots(req) : requested === null ? [] : [requested];
    for (const slot of targets) {
      const cookies = getAuthCookies(req, slot);
      if (!cookies.access && !cookies.refresh) continue;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json",
      };
      if (cookies.access) headers["Authorization"] = `Bearer ${cookies.access}`;
      try {
        await callGateway("/auth/portal/logout", {
          method: "POST",
          headers,
          body: JSON.stringify({ refreshToken: cookies.refresh }),
        });
      } catch {
        // Local cookies are cleared regardless; the refresh row expires on its own.
      }
    }
  }

  if (all) {
    const out = NextResponse.json({ ok: true, nextSlot: null });
    // Clears every slot's cookies and the active-slot pointer.
    clearAuthCookies(out);
    return out;
  }

  const signedOut = slotIndex(body.slot) ?? activeSlot(req);
  const remaining = occupiedSlots(req).filter((slot) => slot !== signedOut);
  const nextSlot = remaining.length > 0 ? remaining[0]! : null;
  const out = NextResponse.json({ ok: true, nextSlot });
  if (signedOut !== null) clearAuthCookies(out, signedOut);
  // The header names the slot that went (or "all"), so the console drops that card at once.
  if (nextSlot === null) clearActiveSlot(out, signedOut);
  else setActiveSlot(out, nextSlot);
  return out;
}

