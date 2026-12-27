import { NextResponse, type NextRequest } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";

import { failJSON, logRoute, withRequestID } from "@/lib/portal/server";
import {
  inviteEmailConfigured,
  sendDistrictAdminInviteEmail,
  type DistrictAdminInviteEmail,
} from "@/lib/portal/invite-email";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 8 * 1024;
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60_000;

let windowStart = 0;
let windowCount = 0;

/** Per-instance guard so a leaked shared secret cannot be turned into a bulk relay. */
function rateLimited(now: number): boolean {
  if (now - windowStart > RATE_WINDOW_MS) {
    windowStart = now;
    windowCount = 0;
  }
  windowCount += 1;
  return windowCount > RATE_LIMIT;
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function portalHost(): string {
  const raw = (process.env["PORTAL_PUBLIC_URL"] ?? "").trim();
  if (!raw) return "";
  try {
    return new URL(raw).host.toLowerCase();
  } catch {
    return "";
  }
}

function validInviteUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = portalHost();
  if (host && url.host.toLowerCase() !== host) return false;
  return url.pathname.length > 1;
}

/** Narrows the request body to a mail payload; returns null when any field is unusable. */
function parseBody(raw: Record<string, unknown>): DistrictAdminInviteEmail | null {
  const to = str(raw["to"]);
  const name = str(raw["name"]);
  const districtCode = str(raw["districtCode"]);
  const districtName = str(raw["districtName"]);
  const inviteUrl = str(raw["inviteUrl"]);
  const expiresAt = str(raw["expiresAt"]);
  const kind = str(raw["kind"]) === "resend" ? "resend" : "invite";

  if (!EMAIL_RE.test(to) || to.length > 254) return null;
  if (name.length < 2 || name.length > 120) return null;
  if (!districtCode || districtCode.length > 32) return null;
  if (districtName.length > 80) return null;
  if (!validInviteUrl(inviteUrl) || inviteUrl.length > 2048) return null;
  if (expiresAt && Number.isNaN(Date.parse(expiresAt))) return null;

  return {
    to,
    name,
    districtCode,
    districtName: districtName || districtCode,
    inviteUrl,
    expiresAt: expiresAt || undefined,
    kind,
  };
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const id = crypto.randomUUID();
  const started = Date.now();

  // OTP_EMAIL_SECRET is the deployment name; PORTAL_EMAIL_SECRET is the earlier alias.
  const secret = (
    process.env["OTP_EMAIL_SECRET"] ??
    process.env["PORTAL_EMAIL_SECRET"] ??
    ""
  ).trim();
  if (!secret) {
    logRoute({ route: "internal/email/district-admin-invite", status: 503, code: "disabled" });
    return withRequestID(
      failJSON(503, "disabled", "Invite email is not configured.", id),
      id,
    );
  }
  if (rateLimited(started)) {
    logRoute({ route: "internal/email/district-admin-invite", status: 429, code: "rate_limited" });
    return withRequestID(
      failJSON(429, "rate_limited", "Too many requests.", id),
      id,
    );
  }

  const presented = req.headers.get("x-portal-email-key") ?? "";
  if (!presented || !constantTimeEqual(presented, secret)) {
    logRoute({ route: "internal/email/district-admin-invite", status: 401, code: "unauthorized" });
    return withRequestID(failJSON(401, "unauthorized", "Unauthorized.", id), id);
  }

  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) {
    return withRequestID(
      failJSON(413, "too_large", "Request body is too large.", id),
      id,
    );
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return withRequestID(failJSON(400, "bad_request", "Invalid request body.", id), id);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return withRequestID(failJSON(400, "bad_request", "Invalid request body.", id), id);
  }

  const mail = parseBody(raw as Record<string, unknown>);
  if (!mail) {
    return withRequestID(failJSON(400, "bad_request", "Invalid request body.", id), id);
  }

  if (!inviteEmailConfigured()) {
    logRoute({ route: "internal/email/district-admin-invite", status: 503, code: "smtp_unconfigured" });
    return withRequestID(
      failJSON(503, "smtp_unconfigured", "SMTP is not configured.", id),
      id,
    );
  }

  try {
    const { messageId } = await sendDistrictAdminInviteEmail(mail);
    logRoute({
      route: "internal/email/district-admin-invite",
      status: 200,
      kind: mail.kind,
      ms: Date.now() - started,
    });
    return withRequestID(NextResponse.json({ sent: true, messageId }), id);
  } catch (err) {
    const code = err instanceof Error ? err.name || "email_failed" : "email_failed";
    logRoute({
      route: "internal/email/district-admin-invite",
      status: 502,
      code,
      ms: Date.now() - started,
    });
    return withRequestID(
      failJSON(502, "email_failed", "The invite email could not be sent.", id),
      id,
    );
  }
}
