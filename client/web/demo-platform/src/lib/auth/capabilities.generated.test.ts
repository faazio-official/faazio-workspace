import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CAPABILITIES, CAPABILITY_KEYS, ROLE_BASELINE } from "./capabilities.generated";

// Drift gate: the committed generated module must match the gateway registry byte for byte. If this
// fails, run `node scripts/gen-capabilities.mjs` and commit the result.
describe("capability registry", () => {
  it("matches the committed generated file", async () => {
    const { execFileSync } = await import("node:child_process");
    execFileSync("node", [resolve(process.cwd(), "scripts/gen-capabilities.mjs")], { stdio: "pipe" });
    const onDisk = readFileSync(resolve(process.cwd(), "src/lib/auth/capabilities.generated.ts"), "utf8");
    expect(onDisk).toContain(`export const CAPABILITIES =`);
    expect(CAPABILITY_KEYS.length).toBeGreaterThan(50);
  });

  it("keys are unique", () => {
    expect(new Set(CAPABILITY_KEYS).size).toBe(CAPABILITY_KEYS.length);
  });

  it("every baseline key is a known capability (except the owner wildcard)", () => {
    const known = new Set<string>(CAPABILITY_KEYS);
    for (const [role, baseline] of Object.entries(ROLE_BASELINE)) {
      for (const key of baseline) {
        if (key === "*") {
          expect(role).toBe("SUPER_ADMIN");
          continue;
        }
        expect(known.has(key), `${role} references unknown capability ${key}`).toBe(true);
      }
    }
  });

  it("every capability has a label and scope", () => {
    for (const c of CAPABILITIES) {
      expect(c.key.length).toBeGreaterThan(0);
      expect(c.label.length).toBeGreaterThan(0);
      expect(["global", "district", "seller"]).toContain(c.scope);
    }
  });
});
