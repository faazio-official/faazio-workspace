#!/usr/bin/env node
// Portal env guard. NEXT_PUBLIC_* values are inlined by `next build`, not read at request time, so a
// missing gateway URL ships a build whose every auth route 503s with `not_configured`. This warns in
// dev (`predev`) and blocks malformed or missing config during builds (`prebuild --strict`). No dependencies; never prints values.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const strict = process.argv.includes("--strict");

function load(file) {
  const map = {};
  const path = join(root, file);
  if (!existsSync(path)) return map;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    let value = match[2];
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    map[match[1]] = value;
  }
  return map;
}

const env = { ...load(".env"), ...load(".env.local"), ...process.env };
const gateway = (env.NEXT_PUBLIC_GATEWAY_URL ?? "").trim();
const cdn = (env.NEXT_PUBLIC_MEDIA_CDN_BASE ?? "").trim();
const hasLocal = existsSync(join(root, ".env.local"));

const blockers = [];
if (!gateway) {
  blockers.push(
    "NEXT_PUBLIC_GATEWAY_URL is unset — portal auth returns 503 not_configured. Set it in the portal deploy build variables (GitHub Actions repository variable) and .env.local locally, then rebuild.",
  );
}

const warnings = [];
if (gateway) {
  try {
    const parsed = new URL(gateway);
    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
      parsed.username ||
      parsed.password ||
      (parsed.pathname !== "/" && parsed.pathname !== "") ||
      parsed.search ||
      parsed.hash
    ) {
      blockers.push(
        "NEXT_PUBLIC_GATEWAY_URL must be a bare http(s) origin without credentials, path, query or fragment; otherwise proxied API routes can point to the wrong endpoint.",
      );
    }
  } catch {
    blockers.push("NEXT_PUBLIC_GATEWAY_URL must be a valid http(s) origin.");
  }
}
// Canonical origin is https://img.faazio.com (the R2 custom domain); img.faazio.in is the retired
// host that old records still carry and that normalizeMediaUrl rewrites at render time.
if (cdn.includes("img.faazio.in")) {
  warnings.push(
    "NEXT_PUBLIC_MEDIA_CDN_BASE uses retired img.faazio.in — use https://img.faazio.com and redeploy; the build-time compatibility rewrite is temporary.",
  );
}
if (cdn.endsWith("/assets")) {
  warnings.push(
    "NEXT_PUBLIC_MEDIA_CDN_BASE points at the gateway /assets path — leave it empty unless a real CDN custom domain exists.",
  );
}
// Aliases: the deployment uses SMTP_USERNAME/SMTP_PASSWORD/SMTP_SENDER; SMTP_USER/SMTP_PASS/SMTP_FROM
// still resolve at runtime. `envAliases[k]` lists every key that satisfies field `k`.
const envAliases = {
  SMTP_HOST: ["SMTP_HOST"],
  SMTP_USERNAME: ["SMTP_USERNAME", "SMTP_USER"],
  SMTP_PASSWORD: ["SMTP_PASSWORD", "SMTP_PASS"],
  SMTP_SENDER: ["SMTP_SENDER", "SMTP_FROM"],
};
const smtpKeys = Object.keys(envAliases);
const smtpSet = smtpKeys.filter((key) => envAliases[key].some((name) => (env[name] ?? "").trim()));
if (smtpSet.length > 0 && smtpSet.length < smtpKeys.length) {
  warnings.push(
    `Invite email SMTP is partial (${smtpSet.join(", ")} set; need all of ${smtpKeys.join(", ")}) — /api/internal/email/district-admin-invite returns 503 smtp_unconfigured.`,
  );
}
const inviteSecret = (env.OTP_EMAIL_SECRET ?? env.PORTAL_EMAIL_SECRET ?? "").trim();
if (smtpSet.length === smtpKeys.length && !inviteSecret) {
  warnings.push(
    "OTP_EMAIL_SECRET is unset — the gateway cannot authenticate to the invite email endpoint, so invites fall back to the copyable link.",
  );
}
if (!hasLocal && /^https:\/\//.test(gateway) && !strict) {
  warnings.push(
    "No .env.local — copy .env.example to .env.local and use http://localhost:8080 for local dev; keep https://api.faazio.com for prod preview only (and redeploy after changing it).",
  );
}
// Web push is optional (the browser Notification API still carries in-app alerts), but a
// configured Firebase project without a Web Push certificate key can never register an FCM web
// token. Warn instead of blocking: the portal keeps loading, the banner still explains the toggle.
const firebaseConfigured = Boolean(
  (env.NEXT_PUBLIC_FIREBASE_API_KEY ?? "").trim() &&
    (env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "").trim() &&
    (env.NEXT_PUBLIC_FIREBASE_APP_ID ?? "").trim(),
);
if (firebaseConfigured && !(env.NEXT_PUBLIC_FIREBASE_VAPID_KEY ?? "").trim()) {
  warnings.push(
    "NEXT_PUBLIC_FIREBASE_VAPID_KEY is unset — browser/portal FCM token registration is disabled. Create a Web Push certificate in Firebase Console → Cloud Messaging and add its public key to the portal build.",
  );
}

if (blockers.length > 0 || warnings.length > 0) {
  console.error(`[portal env] ${blockers.length > 0 ? (strict ? "BUILD BLOCKED" : "error") : "warning"}:`);
  for (const problem of [...blockers, ...warnings]) console.error(`  - ${problem}`);
  if (blockers.length > 0 && (strict || process.env["NODE_ENV"] === "production")) process.exit(1);
} else {
  console.log("[portal env] NEXT_PUBLIC_GATEWAY_URL is configured.");
}
