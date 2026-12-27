import { expect, test } from "@playwright/test";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const GATEWAY = process.env.E2E_GATEWAY_URL;
const RIDER_PHONE = "+919000000101";

function requireGateway(): string {
  if (!GATEWAY) throw new Error("E2E setup error: E2E_GATEWAY_URL is not set (source e2e/artifacts/test-env.sh)");
  return GATEWAY;
}

function riderToken(): string {
  const secret = process.env.E2E_SUPABASE_JWT_SECRET;
  if (!secret) throw new Error("E2E setup error: E2E_SUPABASE_JWT_SECRET is not set");
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ sub: "e2e-rider-foundation", phone: RIDER_PHONE, iat: now, exp: now + 3600 });
  const sig = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "node_modules" || name === "__tests__" || name === ".next") continue;
      walk(p, out);
    } else if (/\.(ts|tsx|go)$/.test(name) && !name.endsWith("_test.go") && !/\.(test|spec)\.tsx?$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}

function matchesIn(dirs: string[], pattern: RegExp): string[] {
  const hits: string[] = [];
  for (const dir of dirs) {
    for (const file of walk(join(ROOT, dir))) {
      const src = readFileSync(file, "utf8");
      if (pattern.test(src)) hits.push(file.slice(ROOT.length + 1));
    }
  }
  return hits;
}

test.describe("Delivery foundation — static contracts", () => {
  test("cockpit has exactly three tabs (Feed, Pocket, Gigs) and no Updates tab", () => {
    const tabDefs = readFileSync(join(ROOT, "client/mobile/src/delivery/tabDefs.ts"), "utf8");
    const names = [...tabDefs.matchAll(/name:\s*'([^']+)'\s*,\s*label:/g)].map((m) => m[1]);
    expect(names).toEqual(["Feed", "Pocket", "Gigs"]);
    expect(tabDefs).not.toMatch(/Updates/);
    const tabs = readFileSync(join(ROOT, "client/mobile/src/delivery/CockpitTabs.tsx"), "utf8");
    expect(tabs).toMatch(/Tab\.Screen name="Feed"/);
    expect(tabs).toMatch(/Tab\.Screen name="Pocket"/);
    expect(tabs).toMatch(/Tab\.Screen name="Gigs"/);
    expect(tabs).not.toMatch(/Tab\.Screen name="Updates"/);
  });

  test("pickup handover is OTP-only (no pickup QR UI) and OTP lives in Valkey cache", () => {
    const hits = matchesIn(
      ["client/mobile/src", "client/web/platform/app", "server/gateway/internal/delivery"],
      /PickupQr|pickup[-_ ]?qr/i,
    );
    expect(hits).toEqual([]);
    expect(existsSync(join(ROOT, "server/gateway/internal/platform/cache/pickup_otp.go"))).toBe(true);
    const otpStore = readFileSync(join(ROOT, "server/gateway/internal/platform/cache/pickup_otp.go"), "utf8");
    expect(otpStore).toMatch(/IssuePickupOTP/);
    expect(otpStore).toMatch(/VerifyPickupOTP/);
    const handover = readFileSync(join(ROOT, "server/gateway/internal/delivery/handover.go"), "utf8");
    expect(handover).toMatch(/PickupOTP|pickupOTP/);
  });

  test("zone go-online QR gate stays removed from live client and gateway code", () => {
    const hits = matchesIn(
      ["client/mobile/src/delivery", "client/mobile/src/features/delivery-partner", "server/gateway/internal/delivery"],
      /QR_SCAN_REQUIRED|qr_scan_required|qrToken|qr_token/,
    );
    expect(hits).toEqual([]);
  });

  test("rider payment QR for COD UPI is kept and dual COD tracking exists", () => {
    expect(existsSync(join(ROOT, "client/mobile/src/delivery/screens/PaymentQrScreen.tsx"))).toBe(true);
    const paymentQr = readFileSync(join(ROOT, "client/mobile/src/delivery/screens/PaymentQrScreen.tsx"), "utf8");
    expect(paymentQr).toMatch(/updateDeliveryUpiQr|delivery\/me\/upi-qr|PaymentQr/);
    const more = readFileSync(join(ROOT, "client/mobile/src/delivery/screens/MoreScreen.tsx"), "utf8");
    expect(more).toContain('label="Payment QR"');
    const client = readFileSync(join(ROOT, "client/mobile/src/services/api/GatewayClient.ts"), "utf8");
    expect(client).toContain("/delivery/me/upi-qr");
    expect(client).toContain("/app-config/delivery-upi-qr");
    expect(existsSync(join(ROOT, "server/supabase/migrations/0271_cod_dual_tracking.sql"))).toBe(true);
    const repo = readFileSync(join(ROOT, "server/gateway/internal/delivery/payout_repo.go"), "utf8");
    expect(repo).toContain("cod_cash_collected_paisa");
    expect(repo).toContain("cod_upi_collected_paisa");
    expect(repo).toMatch(/case "UPI_QR", "UPI":[\s\S]{0,40}collectedMode = "UPI_QR"/);
    expect(repo).toContain("'COD_UPI'");
    expect(repo).toContain("'COD_CASH'");
  });

  test("delivery app supports both light and dark themes with on-brand contrast", () => {
    const store = readFileSync(join(ROOT, "client/mobile/src/delivery/theme/themeStore.ts"), "utf8");
    expect(store).toMatch(/dark:\s*false/);
    expect(store).toMatch(/'light'\s*:\s*'dark'|'dark'\s*:\s*'light'/);
    expect(store).toContain("useCockpitColors");
    const tokens = readFileSync(join(ROOT, "client/mobile/src/delivery/theme/tokens.ts"), "utf8");
    expect(tokens).toContain("onBrand");
    expect(tokens).toMatch(/DARK|dark/);
    expect(tokens).toMatch(/LIGHT|light/);
    const nav = readFileSync(join(ROOT, "client/mobile/src/features/delivery-partner/DeliveryPartnerNavigator.tsx"), "utf8");
    expect(nav).toContain("backgroundColor: C.canvas");
    expect(nav).not.toContain("'#F8F9FC'");
    const face = readFileSync(join(ROOT, "client/mobile/src/delivery/face/FaceGateScreen.tsx"), "utf8");
    expect(face).toContain("primaryCtaText: { color: C.onBrand");
    expect(face).not.toContain("primaryCtaText: { color: '#FFFFFF'");
    expect(face).not.toContain("simButtonPrimaryText: { color: '#FFFFFF'");
  });
});

test.describe("Delivery foundation — live gateway contracts", () => {
  test("public delivery UPI QR fallback config is served", async ({ request }) => {
    const res = await request.get(`${requireGateway()}/app-config/delivery-upi-qr`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(typeof body.qrUrl).toBe("string");
    expect(typeof body.assetId).toBe("string");
  });

  test("rider UPI QR, incentives and admin incentive rules refuse anonymous callers", async ({ request }) => {
    const gw = requireGateway();
    const checks: Array<[string, string, unknown?]> = [
      ["PUT", "/delivery/me/upi-qr", { url: "https://e2e.local/qr.png", assetId: "" }],
      ["GET", "/delivery/me/incentives"],
      ["GET", "/delivery/incentives/progress"],
      ["GET", "/admin/delivery/incentive-rules"],
      ["POST", "/admin/delivery/incentive-rules", { title: "x", metric: "DAILY_ORDERS", threshold: 1, bonusPaisa: 1 }],
    ];
    for (const [method, path, data] of checks) {
      const res = await request.fetch(`${gw}${path}`, { method, data });
      expect(res.status(), `${method} ${path}`).toBe(401);
    }
  });

  test("rider UPI QR rejects invalid URLs with 400, never 500", async ({ request }) => {
    const gw = requireGateway();
    const auth = { Authorization: `Bearer ${riderToken()}` };
    for (const url of ["not-a-url", "javascript:alert(1)", ""]) {
      const res = await request.put(`${gw}/delivery/me/upi-qr`, { headers: auth, data: { url, assetId: "" } });
      expect([400, 422], `url=${JSON.stringify(url)}`).toContain(res.status());
    }
  });

  test("rider profile, COD cash/UPI summary and payouts summary expose real integer fields", async ({ request }) => {
    const gw = requireGateway();
    const auth = { Authorization: `Bearer ${riderToken()}` };

    const meRes = await request.get(`${gw}/delivery/me`, { headers: auth });
    expect(meRes.status()).toBe(200);
    const me = await meRes.json();
    expect(me.riderId).toBe("e2e-rider-a");
    expect(typeof me.upiQrUrl).toBe("string");

    const codRes = await request.get(`${gw}/delivery/cod/summary`, { headers: auth });
    expect(codRes.status()).toBe(200);
    const cod = await codRes.json();
    for (const key of ["codCashCollectedPaisa", "codUpiCollectedPaisa", "pendingPaisa", "limitPaisa"]) {
      expect(Number.isInteger(cod[key]), key).toBe(true);
      expect(cod[key]).toBeGreaterThanOrEqual(0);
    }
    expect(cod.riderId).toBe("e2e-rider-a");

    const payRes = await request.get(`${gw}/delivery/payouts/summary`, { headers: auth });
    expect(payRes.status()).toBe(200);
    const pay = await payRes.json();
    for (const key of ["incentivesAccruedPaisa", "incentivesPaidPaisa", "pendingPaisa", "paidPaisa"]) {
      expect(Number.isInteger(pay[key]), key).toBe(true);
    }
  });

  test("go-online route requires auth and never answers with a QR gate", async ({ request }) => {
    const gw = requireGateway();
    const anon = await request.post(`${gw}/delivery/go-online`, { data: {} });
    expect(anon.status()).toBe(401);
    const text = await anon.text();
    expect(text).not.toContain("QR_SCAN_REQUIRED");
  });
});
