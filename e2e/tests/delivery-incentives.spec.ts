import { expect, test } from "@playwright/test";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const GATEWAY = process.env.E2E_GATEWAY_URL;
const RIDER_PHONE = "+919000000101";

function requireGateway(): string {
  if (!GATEWAY) throw new Error("E2E setup error: E2E_GATEWAY_URL is not set (source e2e/artifacts/test-env.sh)");
  return GATEWAY;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`E2E setup error: ${name} is not set (source e2e/artifacts/test-env.sh and e2e/artifacts/e2e-roles.env)`);
  return value;
}

function riderToken(): string {
  const secret = requireEnv("E2E_SUPABASE_JWT_SECRET");
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ sub: "e2e-rider-incentives", phone: RIDER_PHONE, iat: now, exp: now + 3600 });
  const sig = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

async function adminToken(request: import("@playwright/test").APIRequestContext): Promise<string> {
  const res = await request.post(`${requireGateway()}/auth/portal/login`, {
    data: { email: requireEnv("E2E_SA_EMAIL"), password: requireEnv("E2E_SA_PW") },
  });
  expect(res.status(), "super admin portal login").toBe(200);
  const body = await res.json();
  const token = body.accessToken ?? body.AccessToken ?? body.token;
  expect(typeof token, "portal login token").toBe("string");
  return token as string;
}

test.describe("Delivery incentives — static wiring", () => {
  test("mobile IncentivesScreen and admin super incentives page call the real endpoints", () => {
    const screen = readFileSync(join(ROOT, "client/mobile/src/delivery/screens/IncentivesScreen.tsx"), "utf8");
    expect(screen).toMatch(/getDeliveryIncentives|delivery\/me\/incentives|delivery\/incentives\/progress/);
    const client = readFileSync(join(ROOT, "client/mobile/src/services/api/GatewayClient.ts"), "utf8");
    expect(client).toContain("/delivery/me/incentives");
    const adminPage = readFileSync(join(ROOT, "client/web/platform/app/admin/super/incentives/page.client.tsx"), "utf8");
    expect(adminPage).toContain("IncentivesBoard");
    const adminBoard = readFileSync(join(ROOT, "client/web/platform/src/components/delivery/IncentivesBoard.tsx"), "utf8");
    expect(adminBoard).toMatch(/Incentive/i);
    const adminApi = readFileSync(join(ROOT, "client/web/platform/src/lib/api/delivery.ts"), "utf8");
    expect(adminApi).toContain("/admin/delivery/incentive-rules");
    const handler = readFileSync(join(ROOT, "server/gateway/internal/delivery/handler.go"), "utf8");
    expect(handler).toContain('g.Get("/admin/delivery/incentive-rules"');
    expect(handler).toContain('g.Post("/admin/delivery/incentive-rules"');
    expect(handler).toContain('g.Put("/admin/delivery/incentive-rules/{ruleId}"');
    expect(handler).toContain('g.Delete("/admin/delivery/incentive-rules/{ruleId}"');
  });
});

test.describe("Delivery incentives — live gateway", () => {
  test("rider progress returns seeded rules, integer paisa and history", async ({ request }) => {
    const gw = requireGateway();
    const auth = { Authorization: `Bearer ${riderToken()}` };
    for (const path of ["/delivery/me/incentives", "/delivery/incentives/progress"]) {
      const res = await request.get(`${gw}${path}`, { headers: auth });
      expect(res.status(), path).toBe(200);
      const body = await res.json();
      expect(Array.isArray(body.rules), `${path} rules`).toBe(true);
      expect(body.rules.length).toBeGreaterThan(0);
      for (const rule of body.rules) {
        expect(typeof rule.ruleId).toBe("string");
        expect(typeof rule.title).toBe("string");
        expect(["DAILY_ORDERS", "WEEKLY_ORDERS"]).toContain(rule.metric);
        expect(Number.isInteger(rule.threshold)).toBe(true);
        expect(Number.isInteger(rule.bonusPaisa)).toBe(true);
        expect(Number.isInteger(rule.current)).toBe(true);
        expect(typeof rule.achieved).toBe("boolean");
        expect(typeof rule.accrued).toBe("boolean");
      }
      expect(Number.isInteger(body.accruedPaisa)).toBe(true);
      expect(Array.isArray(body.history)).toBe(true);
      expect(typeof body.restricted).toBe("boolean");
    }
  });

  test("super admin creates, updates and archives an incentive rule (cleaned up)", async ({ request }) => {
    const gw = requireGateway();
    const token = await adminToken(request);
    const auth = { Authorization: `Bearer ${token}` };
    const marker = `E2E temp rule ${Date.now()}`;
    let ruleId = "";
    try {
      const createRes = await request.post(`${gw}/admin/delivery/incentive-rules`, {
        headers: auth,
        data: {
          title: marker,
          metric: "DAILY_ORDERS",
          threshold: 3,
          bonusPaisa: 1500,
          active: true,
          zoneId: "",
          validFrom: new Date(Date.now() - 60_000).toISOString(),
        },
      });
      expect([200, 201], await createRes.text()).toContain(createRes.status());
      const created = await createRes.json();
      ruleId = created.ruleId ?? created.rule?.ruleId ?? "";
      expect(ruleId, "created ruleId").toBeTruthy();

      const listRes = await request.get(`${gw}/admin/delivery/incentive-rules`, { headers: auth });
      expect(listRes.status()).toBe(200);
      const list = await listRes.json();
      const listText = JSON.stringify(list);
      expect(listText).toContain(marker);

      const updateRes = await request.put(`${gw}/admin/delivery/incentive-rules/${ruleId}`, {
        headers: auth,
        data: {
          title: `${marker} updated`,
          metric: "DAILY_ORDERS",
          threshold: 4,
          bonusPaisa: 2000,
          active: true,
          zoneId: "",
          validFrom: new Date(Date.now() - 60_000).toISOString(),
        },
      });
      expect([200, 204], await updateRes.text()).toContain(updateRes.status());
      const updated = await (await request.get(`${gw}/admin/delivery/incentive-rules/${ruleId}`, { headers: auth })).json();
      const updatedText = JSON.stringify(updated);
      expect(updatedText).toContain(`${marker} updated`);

      const archiveRes = await request.delete(`${gw}/admin/delivery/incentive-rules/${ruleId}`, { headers: auth });
      expect([200, 204], await archiveRes.text()).toContain(archiveRes.status());
      ruleId = "";

      const after = await request.get(`${gw}/admin/delivery/incentive-rules`, { headers: auth });
      expect(after.status()).toBe(200);
      const afterText = JSON.stringify(await after.json());
      expect(afterText).not.toContain(`${marker} updated`);
    } finally {
      if (ruleId) {
        await request.delete(`${gw}/admin/delivery/incentive-rules/${ruleId}`, { headers: auth }).catch(() => undefined);
      }
    }
  });
});
