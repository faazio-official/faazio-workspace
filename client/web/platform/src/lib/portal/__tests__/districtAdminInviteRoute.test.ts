import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/** The mailer is stubbed: this suite covers the route contract, not SMTP. */
const mailer = vi.hoisted(() => ({
  inviteEmailConfigured: vi.fn(),
  sendDistrictAdminInviteEmail: vi.fn(),
}));

vi.mock("@/lib/portal/invite-email", () => ({
  inviteEmailConfigured: mailer.inviteEmailConfigured,
  sendDistrictAdminInviteEmail: mailer.sendDistrictAdminInviteEmail,
}));

const URL_PATH = "https://portal.test/api/internal/email/district-admin-invite";
const SECRET = "test-shared-secret";
const ENV_KEYS = ["OTP_EMAIL_SECRET", "PORTAL_EMAIL_SECRET", "PORTAL_PUBLIC_URL"] as const;
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

/** Fresh module per test: the route keeps a per-instance rate-limit window. */
async function loadRoute(): Promise<typeof import("../../../../app/api/internal/email/district-admin-invite/route")> {
  return await import("../../../../app/api/internal/email/district-admin-invite/route");
}

const PAYLOAD = {
  to: "admin@example.com",
  name: "Ravi Kumar",
  districtName: "Coimbatore",
  districtCode: "TN-COI",
  inviteUrl: "https://app.faazio.com/accept-invite?token=abc123",
  expiresAt: "2027-01-15T10:30:00Z",
  kind: "invite",
};

function post(
  body: unknown = PAYLOAD,
  opts: { key?: string | null; headers?: Record<string, string>; raw?: string } = {},
): NextRequest {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...opts.headers,
  };
  const key = opts.key === undefined ? SECRET : opts.key;
  if (key !== null) headers["x-portal-email-key"] = key;
  return new NextRequest(URL_PATH, {
    method: "POST",
    headers,
    body: opts.raw ?? JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetModules();
  mailer.inviteEmailConfigured.mockReset();
  mailer.sendDistrictAdminInviteEmail.mockReset();
  mailer.inviteEmailConfigured.mockReturnValue(true);
  mailer.sendDistrictAdminInviteEmail.mockResolvedValue({ messageId: "<sent@test>" });
  vi.spyOn(console, "log").mockImplementation(() => {});
  process.env["OTP_EMAIL_SECRET"] = SECRET;
  delete process.env["PORTAL_EMAIL_SECRET"];
  process.env["PORTAL_PUBLIC_URL"] = "https://app.faazio.com";
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("POST /api/internal/email/district-admin-invite", () => {
  it("answers 503 disabled when no shared secret is deployed", async () => {
    delete process.env["OTP_EMAIL_SECRET"];
    delete process.env["PORTAL_EMAIL_SECRET"];
    const { POST } = await loadRoute();

    const res = await POST(post());

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({ code: "disabled" });
    expect(mailer.sendDistrictAdminInviteEmail).not.toHaveBeenCalled();
  });

  it("still accepts the earlier PORTAL_EMAIL_SECRET name", async () => {
    delete process.env["OTP_EMAIL_SECRET"];
    process.env["PORTAL_EMAIL_SECRET"] = SECRET;
    const { POST } = await loadRoute();

    const res = await POST(post());

    expect(res.status).toBe(200);
  });

  it("rejects a missing or wrong key with 401", async () => {
    const { POST } = await loadRoute();

    const missing = await POST(post(PAYLOAD, { key: null }));
    const wrong = await POST(post(PAYLOAD, { key: "not-the-secret" }));

    expect(missing.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(mailer.sendDistrictAdminInviteEmail).not.toHaveBeenCalled();
  });

  it("sends the invite the gateway described and returns the message id", async () => {
    const { POST } = await loadRoute();

    const res = await POST(post());

    expect(res.status).toBe(200);
    expect(res.headers.get("X-Request-Id")).toBeTruthy();
    await expect(res.json()).resolves.toEqual({ sent: true, messageId: "<sent@test>" });
    expect(mailer.sendDistrictAdminInviteEmail).toHaveBeenCalledWith({
      to: "admin@example.com",
      name: "Ravi Kumar",
      districtName: "Coimbatore",
      districtCode: "TN-COI",
      inviteUrl: "https://app.faazio.com/accept-invite?token=abc123",
      expiresAt: "2027-01-15T10:30:00Z",
      kind: "invite",
    });
  });

  it("falls back to the district code and drops an empty expiry", async () => {
    const { POST } = await loadRoute();

    await POST(post({ ...PAYLOAD, districtName: "", expiresAt: "", kind: "resend" }));

    expect(mailer.sendDistrictAdminInviteEmail).toHaveBeenCalledWith(
      expect.objectContaining({ districtName: "TN-COI", expiresAt: undefined, kind: "resend" }),
    );
  });

  it.each([
    ["a non-address recipient", { to: "not-an-address" }],
    ["a one-character name", { name: "R" }],
    ["a missing district", { districtCode: "" }],
    ["a 200-character district name", { districtName: "x".repeat(200) }],
    ["a non-https invite link", { inviteUrl: "http://app.faazio.com/accept-invite?token=abc" }],
    ["an invite link on another host", { inviteUrl: "https://evil.test/accept-invite?token=abc" }],
    ["an invite link with no path", { inviteUrl: "https://app.faazio.com" }],
    ["an unparseable expiry", { expiresAt: "next tuesday" }],
  ])("rejects %s with 400", async (_label, overrides) => {
    const { POST } = await loadRoute();

    const res = await POST(post({ ...PAYLOAD, ...overrides }));

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ code: "bad_request" });
    expect(mailer.sendDistrictAdminInviteEmail).not.toHaveBeenCalled();
  });

  it("rejects a non-object or malformed body with 400", async () => {
    const { POST } = await loadRoute();

    const array = await POST(post([PAYLOAD]));
    const broken = await POST(post(PAYLOAD, { raw: "{not json" }));

    expect(array.status).toBe(400);
    expect(broken.status).toBe(400);
  });

  it("rejects a declared body over 8 KiB with 413", async () => {
    const { POST } = await loadRoute();

    const res = await POST(post(PAYLOAD, { headers: { "content-length": "9000" } }));

    expect(res.status).toBe(413);
    expect(mailer.sendDistrictAdminInviteEmail).not.toHaveBeenCalled();
  });

  it("answers 503 smtp_unconfigured so the gateway keeps the copyable link", async () => {
    mailer.inviteEmailConfigured.mockReturnValue(false);
    const { POST } = await loadRoute();

    const res = await POST(post());

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({ code: "smtp_unconfigured" });
  });

  it("answers 502 when the SMTP send throws", async () => {
    mailer.sendDistrictAdminInviteEmail.mockRejectedValue(new Error("connection refused"));
    const { POST } = await loadRoute();

    const res = await POST(post());

    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ code: "email_failed" });
  });

  it("stops a bulk relay after 30 requests in the window", async () => {
    const { POST } = await loadRoute();

    for (let i = 0; i < 30; i += 1) {
      const res = await POST(post());
      expect(res.status).toBe(200);
    }
    const limited = await POST(post());

    expect(limited.status).toBe(429);
    await expect(limited.json()).resolves.toMatchObject({ code: "rate_limited" });
    expect(mailer.sendDistrictAdminInviteEmail).toHaveBeenCalledTimes(30);
  });
});
