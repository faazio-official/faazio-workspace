import { expect, test } from "@playwright/test";

// Pricing control-plane API contract through the real gateway:
// - super-admin control routes must refuse anonymous callers (401/403, never 200);
// - the public contract-tier list must stay free of internal columns (notes, actorId, reason);
// - the simulate endpoint is super-admin only.
// `scripts/verify-e2e.sh` starts the gateway on 127.0.0.1:8080 and exports E2E_GATEWAY_URL.
const gateway = process.env.E2E_GATEWAY_URL ?? "http://127.0.0.1:8080";

test.describe("pricing control plane API guardrails", () => {
  test("anonymous callers are refused on admin control routes", async ({ request }) => {
    for (const path of [
      "/admin/tax/simulate",
      "/admin/tax/rule-versions",
      "/admin/weather/overrides",
      "/admin/weather/usage",
      "/admin/sellers/contract-tiers",
      "/admin/sellers/contract-assignments",
      "/admin/store-offers/governance",
    ]) {
      const res = await request.get(`${gateway}${path}`);
      expect([401, 403], `${path} answered ${res.status()}`).toContain(res.status());
    }
  });

  test("public contract tiers expose no internal fields", async ({ request }) => {
    const res = await request.get(`${gateway}/public/sellers/contract-tiers`);
    expect(res.status()).toBe(200);
    const body = await res.text();
    for (const forbidden of ["notes", "actorId", "actor_id", "reason"]) {
      expect(body.includes(`"${forbidden}"`), `public payload leaked ${forbidden}`).toBe(false);
    }
  });
});
