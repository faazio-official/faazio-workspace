import nodemailer, { type Transporter } from "nodemailer";

/**
 * District-admin invite email, sent with nodemailer from the portal deployment because the Render
 * gateway's egress blocks outbound SMTP. The gateway POSTs the invite facts to
 * /api/internal/email/district-admin-invite and this module owns the SMTP transport and the
 * deliverability-shaped content (multipart text + HTML, transactional headers, no remote images).
 */

const CONNECT_TIMEOUT_MS = 8000;
const SOCKET_TIMEOUT_MS = 12000;

export interface DistrictAdminInviteEmail {
  to: string;
  name: string;
  districtName: string;
  districtCode: string;
  inviteUrl: string;
  /** RFC 3339 timestamp; the email shows it in IST. */
  expiresAt?: string | undefined;
  kind: "invite" | "resend";
}

interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  replyTo: string;
}

function env(name: string): string {
  return (process.env[name] ?? "").trim();
}

/** First non-empty value among key aliases, so both current and legacy names resolve. */
function envFirst(...names: string[]): string {
  for (const name of names) {
    const value = env(name);
    if (value) return value;
  }
  return "";
}

function smtpConfig(): SmtpConfig | null {
  const host = envFirst("SMTP_HOST");
  const user = envFirst("SMTP_USERNAME", "SMTP_USER");
  const pass = envFirst("SMTP_PASSWORD", "SMTP_PASS");
  const from = envFirst("SMTP_SENDER", "SMTP_FROM");
  if (!host || !user || !pass || !from) return null;
  const port = Number(env("SMTP_PORT") || "587");
  if (!Number.isInteger(port) || port <= 0) return null;
  return {
    host,
    port,
    secure: env("SMTP_SECURE").toLowerCase() === "true" || port === 465,
    user,
    pass,
    from,
    replyTo: env("SMTP_REPLY_TO") || "support@faazio.com",
  };
}

/** True only when a complete SMTP identity is configured — the route fails closed otherwise. */
export function inviteEmailConfigured(): boolean {
  return smtpConfig() !== null;
}

let cached: Transporter | null = null;
let cachedKey = "";

function transport(cfg: SmtpConfig): Transporter {
  const key = `${cfg.host}:${cfg.port}:${cfg.user}:${cfg.from}`;
  if (cached && cachedKey === key) return cached;
  cached = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
    tls: { minVersion: "TLSv1.2" },
  });
  cachedKey = key;
  return cached;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function prettyExpiry(iso?: string | undefined): string {
  if (!iso) return "7 days from now";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "7 days from now";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZoneName: "short",
  }).format(at);
}

/** HTML local-parts are already validated by the gateway; this guards header injection. */
function assertSafeAddress(value: string): string {
  if (/[\r\n<>,;"]/.test(value)) throw new Error("invalid recipient address");
  return value;
}

function subjectFor(m: DistrictAdminInviteEmail): string {
  const district = m.districtName || m.districtCode;
  return m.kind === "resend"
    ? `Your new Faazio district admin invite link — ${district}`
    : `Set up your Faazio district admin access — ${district}`;
}

function buildText(m: DistrictAdminInviteEmail): string {
  const district = m.districtName || m.districtCode;
  const lead =
    m.kind === "resend"
      ? "Your previous link has been replaced. Use the new one below to set your password."
      : "Set your password to activate your sign-in.";
  return [
    `Hi ${m.name},`,
    "",
    `You have been invited to administer ${district} on the Faazio Partner Portal.`,
    "",
    `${lead} The link is single use and expires on ${prettyExpiry(m.expiresAt)}.`,
    "",
    m.inviteUrl,
    "",
    `Once you are signed in you can review sellers, catalogue and payouts for ${district} only.`,
    "",
    "If you were not expecting this invite, you can ignore this email. No account becomes active",
    "until the link above is used.",
    "",
    "Faazio Partner Team",
    "https://app.faazio.com",
  ].join("\n");
}

function buildHtml(m: DistrictAdminInviteEmail): string {
  const district = escapeHtml(m.districtName || m.districtCode);
  const name = escapeHtml(m.name);
  const url = escapeHtml(m.inviteUrl);
  const expiry = escapeHtml(prettyExpiry(m.expiresAt));
  const lead =
    m.kind === "resend"
      ? "Your previous link has been replaced. Use the new one below to set your password."
      : "Set your password to activate your sign-in.";
  const preheader = `One-time link to set up Faazio district admin access for ${district}.`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(subjectFor(m))}</title>
</head>
<body style="margin:0;padding:0;background:#f6f8fb;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#f6f8fb;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f8fb;padding:32px 12px;">
<tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #e4e9f2;border-radius:12px;">
<tr><td style="padding:28px 32px 8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<p style="margin:0 0 24px;font-size:16px;font-weight:700;letter-spacing:-0.01em;color:#1627e9;">Faazio</p>
<h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;font-weight:700;letter-spacing:-0.02em;color:#0f172a;">You're invited to administer ${district}</h1>
<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#334155;">Hi ${name}, a Faazio super admin added you as the district admin for ${district} on the Partner Portal.</p>
<p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#334155;">${escapeHtml(lead)} The link is single use and expires on ${expiry}.</p>
<table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td style="border-radius:8px;background:#1627e9;">
<a href="${url}" style="display:inline-block;padding:13px 22px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">Set up your account</a>
</td></tr></table>
<p style="margin:24px 0 8px;font-size:13px;line-height:1.6;color:#64748b;">If the button does not work, copy this address into your browser:</p>
<p style="margin:0 0 24px;font-size:13px;line-height:1.6;word-break:break-all;"><a href="${url}" style="color:#1627e9;text-decoration:underline;">${url}</a></p>
<p style="margin:0 0 24px;font-size:13px;line-height:1.6;color:#64748b;">Once you are signed in you can review sellers, catalogue and payouts for ${district} only.</p>
</td></tr>
<tr><td style="padding:0 32px 28px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<hr style="border:0;border-top:1px solid #e4e9f2;margin:0 0 16px;">
<p style="margin:0 0 6px;font-size:12px;line-height:1.6;color:#64748b;">You received this because a super admin invited this address. If that was not expected, ignore this email — no account becomes active until the link is used.</p>
<p style="margin:0;font-size:12px;line-height:1.6;color:#64748b;">Faazio Partner Portal · <a href="https://app.faazio.com" style="color:#64748b;">app.faazio.com</a></p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

export async function sendDistrictAdminInviteEmail(
  m: DistrictAdminInviteEmail,
): Promise<{ messageId: string }> {
  const cfg = smtpConfig();
  if (!cfg) throw new Error("smtp_unconfigured");
  const to = assertSafeAddress(m.to.trim());
  const info = await transport(cfg).sendMail({
    from: cfg.from,
    to,
    replyTo: cfg.replyTo,
    subject: subjectFor(m),
    text: buildText(m),
    html: buildHtml(m),
    headers: {
      "Auto-Submitted": "auto-generated",
      "X-Auto-Response-Suppress": "All",
      "X-Entity-Ref-ID": `district-admin-invite-${Date.now()}`,
    },
  });
  return { messageId: info.messageId };
}
