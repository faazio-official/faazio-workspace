import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

/** Fake nodemailer: no socket is ever opened, every send is recorded. */
const nm = vi.hoisted(() => ({
  createTransport: vi.fn(),
  sendMail: vi.fn(),
}));

vi.mock("nodemailer", () => ({
  default: { createTransport: nm.createTransport },
}));

/** The shape the mailer hands to sendMail; typed so assertions read without index access. */
interface SentMail {
  from: string;
  to: string;
  replyTo: string;
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
}

function sentMail(index = 0): SentMail {
  const call = nm.sendMail.mock.calls[index] as [SentMail] | undefined;
  if (!call) throw new Error(`sendMail was not called ${index + 1} time(s)`);
  return call[0];
}

const SMTP_KEYS = [
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_SECURE",
  "SMTP_USERNAME",
  "SMTP_USER",
  "SMTP_PASSWORD",
  "SMTP_PASS",
  "SMTP_SENDER",
  "SMTP_FROM",
  "SMTP_REPLY_TO",
] as const;

const saved = Object.fromEntries(SMTP_KEYS.map((k) => [k, process.env[k]]));

function clearSmtp(): void {
  for (const k of SMTP_KEYS) delete process.env[k];
}

function setSmtp(overrides: Record<string, string> = {}): void {
  clearSmtp();
  Object.assign(process.env, {
    SMTP_HOST: "smtp.test",
    SMTP_PORT: "587",
    SMTP_USERNAME: "mailer@test",
    SMTP_PASSWORD: "app-password",
    SMTP_SENDER: "Faazio <mailer@test>",
    ...overrides,
  });
}

/** Fresh module per test so the cached transporter and env reads are not shared. */
async function loadMailer(): Promise<typeof import("@/lib/portal/invite-email")> {
  return await import("@/lib/portal/invite-email");
}

const invite = {
  to: "admin@example.com",
  name: "Ravi Kumar",
  districtName: "Coimbatore",
  districtCode: "TN-COI",
  inviteUrl: "https://app.faazio.com/accept-invite?token=abc123",
  expiresAt: "2027-01-15T10:30:00Z",
  kind: "invite" as const,
};

describe("invite email", () => {
  beforeEach(() => {
    vi.resetModules();
    nm.createTransport.mockReset();
    nm.sendMail.mockReset();
    nm.sendMail.mockResolvedValue({ messageId: "<invite@test>" });
    nm.createTransport.mockReturnValue({ sendMail: nm.sendMail });
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    clearSmtp();
    for (const k of SMTP_KEYS) {
      if (saved[k] !== undefined) process.env[k] = saved[k];
    }
  });

  it("reports unconfigured when any SMTP identity field is missing", async () => {
    const mailer = await loadMailer();

    clearSmtp();
    expect(mailer.inviteEmailConfigured()).toBe(false);

    setSmtp({ SMTP_PASSWORD: "" });
    expect(mailer.inviteEmailConfigured()).toBe(false);

    setSmtp({ SMTP_PORT: "not-a-port" });
    expect(mailer.inviteEmailConfigured()).toBe(false);

    setSmtp();
    expect(mailer.inviteEmailConfigured()).toBe(true);
  });

  it("accepts the legacy SMTP_USER / SMTP_PASS / SMTP_FROM names", async () => {
    setSmtp({
      SMTP_USERNAME: "",
      SMTP_USER: "legacy@test",
      SMTP_PASSWORD: "",
      SMTP_PASS: "legacy-pass",
      SMTP_SENDER: "",
      SMTP_FROM: "Faazio <legacy@test>",
    });
    const mailer = await loadMailer();

    expect(mailer.inviteEmailConfigured()).toBe(true);
    await mailer.sendDistrictAdminInviteEmail(invite);

    expect(sentMail().from).toBe("Faazio <legacy@test>");
    expect(nm.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ auth: { user: "legacy@test", pass: "legacy-pass" } }),
    );
  });

  it("fails closed instead of sending when SMTP is unconfigured", async () => {
    clearSmtp();
    const mailer = await loadMailer();

    await expect(mailer.sendDistrictAdminInviteEmail(invite)).rejects.toThrow(
      "smtp_unconfigured",
    );
    expect(nm.sendMail).not.toHaveBeenCalled();
  });

  it("sends a transactional invite with text, html and anti-auto-reply headers", async () => {
    setSmtp({ SMTP_REPLY_TO: "support@example.com" });
    const mailer = await loadMailer();

    await expect(mailer.sendDistrictAdminInviteEmail(invite)).resolves.toEqual({
      messageId: "<invite@test>",
    });

    expect(nm.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "smtp.test",
        port: 587,
        secure: false,
        tls: { minVersion: "TLSv1.2" },
      }),
    );
    const mail = sentMail();
    expect(mail.to).toBe("admin@example.com");
    expect(mail.from).toBe("Faazio <mailer@test>");
    expect(mail.replyTo).toBe("support@example.com");
    expect(mail.subject).toBe("Set up your Faazio district admin access — Coimbatore");
    expect(mail.text).toContain("Hi Ravi Kumar,");
    expect(mail.text).toContain(invite.inviteUrl);
    expect(mail.text).toContain("15 Jan 2027");
    expect(mail.text).not.toContain("7 days from now");
    expect(mail.html).toContain('href="https://app.faazio.com/accept-invite?token=abc123"');
    expect(mail.html).toContain("You're invited to administer Coimbatore");
    expect(mail.headers).toMatchObject({
      "Auto-Submitted": "auto-generated",
      "X-Auto-Response-Suppress": "All",
    });
    expect(mail.headers["X-Entity-Ref-ID"]).toMatch(/^district-admin-invite-\d+$/);
  });

  it("defaults reply-to and the expiry wording when they are not supplied", async () => {
    setSmtp();
    const mailer = await loadMailer();

    await mailer.sendDistrictAdminInviteEmail({ ...invite, expiresAt: "not-a-date" });

    const mail = sentMail();
    expect(mail.replyTo).toBe("support@faazio.com");
    expect(mail.text).toContain("7 days from now");
  });

  it("uses implicit TLS on port 465 and marks a resend as replacing the old link", async () => {
    setSmtp({ SMTP_PORT: "465" });
    const mailer = await loadMailer();

    await mailer.sendDistrictAdminInviteEmail({ ...invite, kind: "resend" });

    expect(nm.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ port: 465, secure: true }),
    );
    const mail = sentMail();
    expect(mail.subject).toBe("Your new Faazio district admin invite link — Coimbatore");
    expect(mail.text).toContain("Your previous link has been replaced");
  });

  it("escapes recipient-supplied values so they cannot inject markup", async () => {
    setSmtp();
    const mailer = await loadMailer();

    await mailer.sendDistrictAdminInviteEmail({
      ...invite,
      name: '<img src=x onerror="alert(1)">',
      districtName: "Coimbatore & <b>Nilgiris</b>",
    });

    const mail = sentMail();
    expect(mail.html).not.toContain("<img src=x");
    expect(mail.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(mail.html).toContain("Coimbatore &amp; &lt;b&gt;Nilgiris&lt;/b&gt;");
    expect(mail.subject).toContain("Coimbatore & <b>Nilgiris</b>");
  });

  it("rejects an address carrying header-injection characters", async () => {
    setSmtp();
    const mailer = await loadMailer();

    await expect(
      mailer.sendDistrictAdminInviteEmail({
        ...invite,
        to: "admin@example.com\r\nBcc: victim@example.com",
      }),
    ).rejects.toThrow("invalid recipient address");
    expect(nm.sendMail).not.toHaveBeenCalled();
  });
});
