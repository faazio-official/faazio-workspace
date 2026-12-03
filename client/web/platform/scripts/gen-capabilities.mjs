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

const quote = (v) => JSON.stringify(v);
const caps = registry.capabilities.map((c) => ({
  key: c.key,
  label: c.label,
  description: c.description,
  scope: c.scope,
  risk: c.risk,
}));

const lines = [];
lines.push("// GENERATED FILE — do not edit. Source of truth: server/gateway/internal/platform/auth/capabilities.json");
lines.push("// Regenerate with: node scripts/gen-capabilities.mjs (or npm run gen:capabilities)");
lines.push("");
lines.push(`export const CAPABILITIES = ${JSON.stringify(caps, null, 2)} as const;`);
lines.push("");
lines.push("export type CapabilityKey = (typeof CAPABILITIES)[number][\"key\"];");
lines.push("");
lines.push("export const CAPABILITY_KEYS = CAPABILITIES.map((c) => c.key) as CapabilityKey[];");
lines.push("");
lines.push("/** Role baseline resolved by the gateway (internal/platform/auth); \"*\" means every capability. */");
lines.push(`export const ROLE_BASELINE = ${JSON.stringify(registry.roles, null, 2)} as const;`);
lines.push("");
lines.push("export type PortalRole = keyof typeof ROLE_BASELINE;");
lines.push("");
lines.push("/** Canonical capability keys, deduped and sorted, for menus and permission matrices. */");
lines.push("export const OWNER_ONLY_CAPABILITIES = CAPABILITIES.filter((c) => c.risk === \"owner-only\").map((c) => c.key);");
lines.push("");

writeFileSync(outPath, lines.join("\n"), "utf8");
console.log(`wrote ${outPath} (${caps.length} capabilities, ${Object.keys(registry.roles).length} roles)`);
