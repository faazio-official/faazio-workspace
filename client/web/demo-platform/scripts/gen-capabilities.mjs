#!/usr/bin/env node
// Generates client/web/platform/src/lib/auth/capabilities.generated.ts from the gateway's
// capability registry (server/gateway/internal/platform/auth/capabilities.json), so the portal can
// never gate on a capability the server does not know, or miss one it does.
//
// Usage: node scripts/gen-capabilities.mjs   (also run by `npm run gen:capabilities`)
// Drift is a test failure: src/lib/auth/capabilities.generated.test.ts.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const registryPath = resolve(here, "../../../../server/gateway/internal/platform/auth/capabilities.json");
const outPath = resolve(here, "../src/lib/auth/capabilities.generated.ts");

const registry = JSON.parse(readFileSync(registryPath, "utf8"));

const badgeOf = (c) =>
  c.riskBadge ?? (c.risk === "owner-only" ? "owner_only" : c.dualControl ? "approval_required" : "standard");

// One compact line per capability: key, plain-English label, description, example, the console
// section it belongs to, scope/risk, the badge the editor renders and the exact admin pages it
// unlocks. The raw key stays the identity; every other field is presentation.
const caps = registry.capabilities.map((c) => ({
  key: c.key,
  label: c.label,
  description: c.description,
  example: c.example ?? "",
  category: c.category ?? "Other",
  scope: c.scope,
  risk: c.risk,
  riskBadge: badgeOf(c),
  dualControl: Boolean(c.dualControl),
  pages: Array.isArray(c.pages) ? c.pages : [],
  ...(c.dependsOn ? { dependsOn: c.dependsOn } : {}),
}));

const lines = [];
lines.push("// GENERATED FILE — do not edit. Source of truth: server/gateway/internal/platform/auth/capabilities.json");
lines.push("// Regenerate with: node scripts/gen-capabilities.mjs (or npm run gen:capabilities)");
lines.push("");
lines.push("export const CAPABILITIES = [");
for (const c of caps) lines.push(`  ${JSON.stringify(c)},`);
lines.push("];");
lines.push("");
lines.push("export type CapabilityKey = (typeof CAPABILITIES)[number][\"key\"];");
lines.push("");
lines.push("export const CAPABILITY_KEYS = CAPABILITIES.map((c) => c.key) as CapabilityKey[];");
lines.push("");
lines.push("/** Role baseline resolved by the gateway (internal/platform/auth); \"*\" means every capability. */");
lines.push(`export const ROLE_BASELINE = {`);
for (const [role, keys] of Object.entries(registry.roles)) {
  lines.push(`  ${JSON.stringify(role)}: ${JSON.stringify(keys)},`);
}
lines.push("} as const;");
lines.push("");
lines.push("export type PortalRole = keyof typeof ROLE_BASELINE;");
lines.push("");
lines.push("/** Canonical capability keys, deduped and sorted, for menus and permission matrices. */");
lines.push("export const OWNER_ONLY_CAPABILITIES = CAPABILITIES.filter((c) => c.risk === \"owner-only\").map((c) => c.key);");
lines.push("");

// `make gen-types` compares the regenerated file byte for byte with the one in git, so a final
// newline added or lost by an editor would read as registry drift that is not drift at all. The
// committed file's own end-of-file convention is therefore preserved.
const body = lines.join("\n").replace(/\n+$/, "");
let existing = "";
try {
  existing = readFileSync(outPath, "utf8");
} catch {
  existing = "";
}
const tail = existing.endsWith("\n") ? "\n" : "";

writeFileSync(outPath, body + tail, "utf8");
console.log(`wrote ${outPath} (${caps.length} capabilities, ${Object.keys(registry.roles).length} roles)`);
