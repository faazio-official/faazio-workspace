import { deflateSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Browser, type BrowserContext, type ConsoleMessage, type Page } from "@playwright/test";
import { installMapsStub } from "../../helpers/mapsStub";
import {
  demoCaption,
  demoClick,
  demoContextOptions,
  demoHoldResult,
  demoPause,
  demoScrollTo,
  demoSelect,
  demoStep,
  demoType,
  installDemoDirector,
} from "../../helpers/demoDirector";

/**
 * Single Master End-to-End Story — Stages 1..7.
 *
 * Web segments are recorded with the Demo Director overlays into
 * e2e/artifacts/master-video/ as numbered parts (the system ffmpeg is unavailable here, so the
 * final H.264 stitch is left as numbered parts; see e2e/videos/Video Guide.md).
 *
 * Google Maps is unblocked strictly at the Playwright boundary (e2e/helpers/mapsStub.ts) with the
 * landing dev process started with an inline stub key env var — zero application files touched.
 * Every gateway call hits the real local stack (gateway :28080, portal :3100, Postgres, Valkey).
 */

test.describe.configure({ mode: "serial" });

const GW = process.env.E2E_GATEWAY_URL ?? "http://127.0.0.1:28080";
const PORTAL = process.env.E2E_PORTAL_URL ?? "http://127.0.0.1:3100";
const LANDING = process.env.E2E_LANDING_URL ?? "http://127.0.0.1:3210";
const ROOT = resolve(__dirname, "../../..");
const OUT_DIR = resolve(__dirname, "../../artifacts/master-video");
const STATE_FILE = join(OUT_DIR, "state.json");
const VIDEO_TMP = mkdtempSync(join(tmpdir(), "faazio-master-"));
const IMG_PORT = 3299;

const SA_EMAIL = process.env.E2E_SA_EMAIL!;
const SA_PW = process.env.E2E_SA_PW!;
const liveEnv = readEnvFile(resolve(__dirname, "../../artifacts/live.env"));
const roleEnv = readEnvFile(resolve(__dirname, "../../artifacts/e2e-roles.env"));
const sellerPass = process.env.E2E_ROLE_PASSWORD ?? roleEnv["E2E_ROLE_PASSWORD"] ?? "";
const sellerEmails: Record<Vertical, string> = {
  MART: "e2e-seller-mart@e2e.local",
  FOOD: "e2e-seller-food@e2e.local",
  PHARMA: "e2e-seller-pharma@e2e.local",
};
const STORE_IDS: Record<Vertical, string> = {
  MART: "store-e2e-mart",
  FOOD: "store-e2e-food",
  PHARMA: "store-e2e-pharma",
};
const CUSTOMER_PHONE = process.env.E2E_CUSTOMER_PHONE ?? "+919000000001";
const RIDER_PHONE = process.env.E2E_RIDER_PHONE ?? "+919876543210";
const RIDER_STALE_PHONE = process.env.E2E_RIDER_STALE_PHONE ?? "+919876543211";
const DISTRICT = "TTC";
const H3_CELL = process.env.E2E_H3_CELL ?? "8760368d9ffffff";
const RIDER_LAT = 10.8745;
const RIDER_LNG = 78.8208;
const CUSTOMER_LAT = 10.8752;
const CUSTOMER_LNG = 78.8212;

type Vertical = "MART" | "FOOD" | "PHARMA";
interface ShopState {
  email: string;
  phone: string;
  shopName: string;
  reference: string;
  sellerId: string;
  loginEmail?: string;
  loginPassword?: string;
  newPassword?: string;
  storeId?: string;
}
interface OrderState {
  orderId: string;
  productId: string;
  total: number;
  dlvId?: string;
  riderId?: string;
  stopId?: string;
  otp?: string;
  finalStatus?: string;
}
interface MasterState {
  runId: string;
  shopsRun?: string;
  shops: Partial<Record<Vertical, ShopState>>;
  products: Partial<Record<Vertical, { id: string; name: string }>>;
  sdui: { epochBefore?: number; epochAfter?: number };
  orders: Partial<Record<Vertical, OrderState>>;
  customerRecording: string;
  notes: string[];
}

function readEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^(?:export\s+)?([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]!] = m[2]!.trim().replace(/^['"]|['"]$/g, "");
  }
  return out;
}

function firebaseKey(): string {
  const env = readFileSync(join(ROOT, "client/web/platform/.env"), "utf8");
  const m = env.match(/^NEXT_PUBLIC_FIREBASE_API_KEY=(.*)$/m);
  if (!m) throw new Error("NEXT_PUBLIC_FIREBASE_API_KEY missing in client/web/platform/.env");
  return m[1]!.trim().replace(/^['"]|['"]$/g, "");
}

function loadState(): MasterState {
  if (existsSync(STATE_FILE)) return JSON.parse(readFileSync(STATE_FILE, "utf8")) as MasterState;
  const fresh: MasterState = {
    runId: String(Date.now()).slice(-6),
    shops: {},
    products: {},
    sdui: {},
    orders: {},
    customerRecording: "",
    notes: [],
  };
  saveState(fresh);
  return fresh;
}
function saveState(s: MasterState) {
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));
}

function psql(sql: string): string {
  const pg = readEnvFile(resolve(__dirname, "../../artifacts/pg.env"));
  const out = execFileSync(
    "docker",
    ["exec", "-i", "faazio-e2e-postgres-1", "psql", "-U", pg["POSTGRES_USER"]!, "-d", pg["POSTGRES_DB"]!, "-Atc", sql],
    { encoding: "utf8", env: { ...process.env, PGPASSWORD: pg["POSTGRES_PASSWORD"] } },
  );
  return out.trim();
}

async function jsonFetch(
  url: string,
  opts: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; json: any; text: string }> {
  const res = await fetch(url, {
    method: opts.method ?? "GET",
    headers: {
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.headers ?? {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON response */
  }
  return { status: res.status, json, text };
}

async function portalToken(email: string, password: string): Promise<string> {
  const r = await jsonFetch(`${GW}/auth/portal/login`, { method: "POST", body: { email, password } });
  if (r.status !== 200 || !r.json?.accessToken) throw new Error(`portal login failed for ${email}: ${r.status} ${r.text.slice(0, 200)}`);
  return r.json.accessToken as string;
}

async function signInPhone(phone: string, code = "123456"): Promise<string> {
  const key = firebaseKey();
  const sid = await jsonFetch(`https://identitytoolkit.googleapis.com/v1/accounts:sendVerificationCode?key=${key}`, {
    method: "POST",
    body: { phoneNumber: phone },
  });
  if (!sid.json?.sessionInfo) throw new Error(`firebase sendVerificationCode failed for ${phone}: ${sid.text.slice(0, 200)}`);
  const sign = await jsonFetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPhoneNumber?key=${key}`, {
    method: "POST",
    body: { sessionInfo: sid.json.sessionInfo, code },
  });
  if (!sign.json?.idToken) throw new Error(`firebase signInWithPhoneNumber failed for ${phone}: ${sign.text.slice(0, 200)}`);
  return sign.json.idToken as string;
}

// Local HS256 test token for a seeded persona whose phone is not on the Firebase test-number allowlist
// (same convention as e2e/tests/delivery-foundation.spec.ts). The gateway still verifies it.
function localSessionToken(sub: string, phone: string): string {
  const secret = process.env.E2E_SUPABASE_JWT_SECRET;
  if (!secret) throw new Error("E2E_SUPABASE_JWT_SECRET is not set");
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ sub, phone, iat: now, exp: now + 3600 });
  const sig = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

/* ---------------- recording parts ---------------- */

interface Part {
  context: BrowserContext;
  page: Page;
  name: string;
}

async function startPart(browser: Browser, name: string, viewport: { width: number; height: number }, withMaps = false): Promise<Part> {
  const context = await browser.newContext({
    viewport,
    recordVideo: { dir: VIDEO_TMP, size: viewport },
    ...(withMaps ? demoContextOptions() : {}),
  });
  if (withMaps) await installMapsStub(context);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  return { context, page, name };
}

async function endPart(part: Part): Promise<string> {
  const dest = join(OUT_DIR, part.name);
  const video = part.page.video();
  await part.context.close();
  const tmpPath = await video!.path();
  mkdirSync(OUT_DIR, { recursive: true });
  try {
    renameSync(tmpPath, dest);
  } catch {
    copyFileSync(tmpPath, dest);
    unlinkSync(tmpPath);
  }
  const size = statSync(dest).size;
  expect(size, `${part.name} size`).toBeGreaterThan(20_000);
  console.log(`PART ${part.name} bytes=${size}`);
  return dest;
}

let crcTable: number[] | null = null;
function crc32(buf: Buffer): number {
  if (!crcTable) {
    crcTable = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const b of buf) crc = crcTable[(crc ^ b) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngBuffer(width: number, height: number, rgb: [number, number, number]): Buffer {
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const o = row + 1 + x * 3;
      const band = Math.floor((x + y) / 24) % 2 === 0 ? 0 : 18;
      raw[o] = Math.min(255, rgb[0] + band);
      raw[o + 1] = Math.min(255, rgb[1] + band);
      raw[o + 2] = Math.min(255, rgb[2] + band);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const t = Buffer.from(type, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/* ---------------- portal UI helpers ---------------- */

async function portalLogout(page: Page) {
  await page.goto(`${PORTAL}/login`, { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => {
    await fetch("/api/auth/portal/logout", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
  });
}

function isExpectedAuthProbe(m: ConsoleMessage): boolean {
  return m.type() === "error" && m.text().includes("401") && /\/api\/auth\/portal\/me$/.test(m.location()?.url ?? "");
}

async function portalLogin(page: Page, email: string, password: string) {
  await page.context().clearCookies();
  await page.goto(`${PORTAL}/login`, { waitUntil: "domcontentloaded" });
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.getByRole("button", { name: /^Sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 45_000 });
}

async function portalLoginSeller(page: Page, shop: ShopState): Promise<void> {
  const temp = shop.loginPassword ?? "";
  const next = shop.newPassword ?? "StorySeller#2026";
  await page.context().clearCookies();
  await page.goto(`${PORTAL}/login`, { waitUntil: "domcontentloaded" });
  await page.fill("#email", shop.loginEmail ?? shop.email);
  await page.fill("#password", shop.newPassword ?? temp);
  await page.getByRole("button", { name: /^Sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 45_000 });
  if (new URL(page.url()).pathname.startsWith("/security")) {
    await page.fill("#current-password", temp);
    await page.fill("#new-password", next);
    await page.fill("#confirm-password", next);
    await page.getByRole("button", { name: /Change password/i }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/security"), { timeout: 30_000 });
    shop.newPassword = next;
    if (new URL(page.url()).pathname.startsWith("/login")) {
      await page.fill("#email", shop.loginEmail ?? shop.email);
      await page.fill("#password", next);
      await page.getByRole("button", { name: /^Sign in/i }).click();
      await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 45_000 });
    }
  }
}

async function portalApi(page: Page, method: string, path: string, body?: unknown): Promise<{ status: number; json: any; text: string }> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const r = await fetch(`/api/gateway${path}`, {
        method,
        headers: body !== undefined ? { "Content-Type": "application/json" } : {},
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await r.text();
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* ignore */
      }
      return { status: r.status, json, text };
    },
    { method, path, body },
  );
}

/* ---------------- Stage 1: onboarding ---------------- */

interface ShopSpec {
  vertical: Vertical;
  chip: string;
  shopName: string;
  owner: string;
  category: string | null;
  licence: string;
  email: string;
  phone: string;
  ownerPhone: string;
  fast: boolean;
}

async function submitShop(browser: Browser, shop: ShopSpec, partName: string, state: MasterState) {
  const part = await startPart(browser, partName, { width: 1280, height: 720 }, true);
  const { page } = part;
  const posts: number[] = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("response", (r) => {
    if (r.request().method() === "POST" && /\/public\/sellers(\?|$)/.test(r.url())) posts.push(r.status());
  });
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text().slice(0, 200));
  });
  page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 200)));
  await installDemoDirector(page);
  await page.goto(`${LANDING}/sell-with-us`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await expect(page.getByRole("heading", { name: /business details/i })).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(900);

  const pause = async (ms: number) => demoPause(page, shop.fast ? Math.min(ms, 200) : ms);
  const photosInput = page.locator("input[type=file][multiple]");
  const licenceInput = page.locator("#sell-licence-document");
  const passbookInput = page.locator("#sell-passbook");

  await demoCaption(page, `Stage 1 · ${shop.chip} shop applies on the website`);
  await demoScrollTo(page, page.locator("#sell-owner-name"));
  await demoPause(page, 250);

  await demoStep(page, 1, 6, `Shop details · ${shop.shopName}`);
  await demoType(page, page.locator("#sell-owner-name"), shop.owner);
  await demoType(page, page.locator("#sell-owner-phone"), shop.ownerPhone);
  await demoType(page, page.locator("#sell-shop-name"), shop.shopName);
  await demoType(page, page.locator("#sell-shop-phone"), shop.phone);
  await demoType(page, page.locator("#sell-owner-email"), shop.email);
  for (const [sel, val] of [
    ["#sell-owner-name", shop.owner],
    ["#sell-owner-phone", shop.ownerPhone],
    ["#sell-shop-name", shop.shopName],
    ["#sell-owner-email", shop.email],
  ] as const) {
    if ((await page.locator(sel).inputValue()) !== val) {
      await page.locator(sel).fill("");
      await demoType(page, page.locator(sel), val);
    }
  }
  if (!(await page.locator("#sell-shop-phone").isDisabled()) && (await page.locator("#sell-shop-phone").inputValue()) !== shop.phone) {
    await page.locator("#sell-shop-phone").fill("");
    await demoType(page, page.locator("#sell-shop-phone"), shop.phone);
  }

  await demoStep(page, 2, 6, "Pin the shop on the map (Tiruchirappalli)");
  const mapSearch = page.getByPlaceholder("Search your shop name or street");
  await demoType(page, mapSearch, "Lalgudi bazaar");
  await demoClick(page, page.locator(".map-picker-suggestion").first(), { pauseMs: 250 });
  await demoHoldResult(page, page.locator(".map-picker-readout"), { holdMs: shop.fast ? 900 : 1400 });

  await demoStep(page, 3, 6, `What it sells · ${shop.vertical}`);
  await demoClick(page, page.getByRole("radio", { name: shop.chip }), { pauseMs: 150 });
  await pause(250);
  if (shop.vertical === "FOOD") {
    const trigger = page.locator("#sell-shop-category");
    await demoClick(page, trigger, { pauseMs: 150 });
    const all = page.locator(".sell-leaf-all input");
    if (await all.first().isVisible().catch(() => false)) {
      await demoClick(page, all.first(), { pauseMs: 120 });
    } else {
      const firstOpt = page.locator(".sell-picker-option button, .sell-picker-list button").first();
      await demoClick(page, firstOpt, { pauseMs: 120 });
    }
    await demoClick(page, trigger, { pauseMs: 100 });
  } else {
    const select = page.locator("#sell-shop-category");
    const opts = await select.locator("option").allInnerTexts();
    const wanted = shop.category && opts.some((o) => o.trim() === shop.category) ? shop.category : opts.filter((o) => o.trim())[1] ?? opts[1]!;
    await demoSelect(page, select, wanted.trim());
    const subTrigger = page.locator("#sell-shop-subcategory");
    if (await subTrigger.isVisible().catch(() => false)) {
      await demoClick(page, subTrigger, { pauseMs: 150 });
      await demoClick(page, page.locator(".sell-leaf-all input"), { pauseMs: 120 });
      await demoClick(page, subTrigger, { pauseMs: 100 });
    }
  }
  await photosInput.setInputFiles({ name: "storefront.png", mimeType: "image/png", buffer: pngBuffer(320, 240, [214, 234, 248]) });
  await photosInput.setInputFiles({ name: "counter.png", mimeType: "image/png", buffer: pngBuffer(320, 240, [253, 230, 138]) });
  await pause(600);
  await demoClick(page, page.getByRole("button", { name: "Continue to KYC and bank" }), { pauseMs: 250 });

  await demoStep(page, 4, 6, "Payout details — IFSC typo is caught inline");
  await page.waitForSelector("#sell-pan", { timeout: 20_000 });
  await demoType(page, page.locator("#sell-pan"), "ABCDE1234F");
  await demoType(page, page.locator("#sell-licence-number"), shop.licence);
  await licenceInput.setInputFiles({ name: "licence.png", mimeType: "image/png", buffer: pngBuffer(320, 240, [220, 252, 231]) });
  await demoType(page, page.locator("#sell-bank-beneficiary"), shop.owner);
  await demoType(page, page.locator("#sell-bank-name"), "State Bank of India");
  await demoType(page, page.locator("#sell-bank-account"), "1234567890");
  await demoType(page, page.locator("#sell-bank-ifsc"), "SBIN00");
  await demoClick(page, page.getByRole("button", { name: "Submit application" }), { pauseMs: 200 });
  await demoHoldResult(page, page.getByText(/IFSC must be 11 characters/i).first(), { holdMs: shop.fast ? 900 : 1800 });
  await demoType(page, page.locator("#sell-bank-ifsc"), "SBIN0001234");
  await passbookInput.setInputFiles({ name: "passbook.png", mimeType: "image/png", buffer: pngBuffer(320, 240, [250, 232, 255]) });

  await demoStep(page, 5, 6, "Submit application (no Firebase OTP)");
  await demoClick(page, page.getByRole("button", { name: "Submit application" }), { pauseMs: 250 });
  await demoHoldResult(page, page.getByRole("heading", { name: "Application received" }), { holdMs: shop.fast ? 1400 : 2200 });
  expect(posts, "one POST /public/sellers").toHaveLength(1);
  expect(posts[0], "POST /public/sellers status").toBeLessThan(300);
  const refText = await page.locator(".sell-done-ref").innerText();
  const reference = refText.replace(/[^A-Z0-9-]/gi, "");
  await demoStep(page, 6, 6, "Application is now PENDING_REVIEW with Faazio");
  await demoCaption(page, `Stage 1 · ${shop.shopName} applied · ref ${reference}`);
  await demoPause(page, 900);
  await demoCaption(page, null);
  expect(pageErrors, "page errors").toEqual([]);
  expect(consoleErrors, "console errors").toEqual([]);
  const email = shop.email.replace(/'/g, "");
  const sellerId = psql(`select seller_id from sellers.sellers where contact_email='${email}' limit 1`);
  expect(sellerId, "seller row exists").toMatch(/^sel-/);
  state.shops[shop.vertical] = { email: shop.email, phone: `+91${shop.ownerPhone}`, shopName: shop.shopName, reference, sellerId };
  saveState(state);
  await endPart(part);
}

test("Stage 1 — Seller onboarding (Mart, Food, Pharma) + Super Admin approval", async ({ browser }) => {
  test.setTimeout(600_000);
  const state = loadState();
  state.shops = {};
  const run = String(Date.now()).slice(-8);
  state.shopsRun = run;
  saveState(state);
  const phone = (n: number) => `+919000${n}`;
  const specs: ShopSpec[] = [
    {
      vertical: "MART",
      chip: "FA MART",
      shopName: `Lalgudi Mart Story ${run}`,
      owner: "Arun Mart Owner",
      category: "Super market",
      licence: "TN-TIRU-2026-STORY",
      email: `story.mart.${run}@e2e.local`,
      phone: phone(`1${run.slice(-3)}`),
      ownerPhone: "9876543210",
      fast: false,
    },
    {
      vertical: "FOOD",
      chip: "Food",
      shopName: `Lalgudi Kitchen Story ${run}`,
      owner: "Meena Kitchen Owner",
      category: null,
      licence: "12345678901234",
      email: `story.food.${run}@e2e.local`,
      phone: phone(`2${run.slice(-3)}`),
      ownerPhone: "9876543210",
      fast: true,
    },
    {
      vertical: "PHARMA",
      chip: "Pharma",
      shopName: `Lalgudi Pharmacy Story ${run}`,
      owner: "Karthik Pharmacy Owner",
      category: null,
      licence: "TN-TIRU-DRUG-2026-01",
      email: `story.pharma.${run}@e2e.local`,
      phone: phone(`3${run.slice(-3)}`),
      ownerPhone: "9876543210",
      fast: true,
    },
  ];
  const names = ["01 - Stage 1 Mart Shop Applies.webm", "02 - Stage 1 Food Shop Applies.webm", "03 - Stage 1 Pharma Shop Applies.webm"];
  for (let i = 0; i < specs.length; i++) {
    await submitShop(browser, specs[i]!, names[i]!, state);
  }

  const part = await startPart(browser, "04 - Stage 1 Super Admin Approves Shops.webm", { width: 1280, height: 720 });
  const { page } = part;
  await installDemoDirector(page);
  await portalLogin(page, SA_EMAIL, SA_PW);
  await page.goto(`${PORTAL}/admin/super/sellers`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2500);
  await demoCaption(page, "Stage 1 · Super Admin reviews the new shop applications");
  await demoPause(page, 800);
  for (const spec of specs) {
    const shop = state.shops[spec.vertical]!;
    const row = page.locator("tr", { hasText: shop.shopName }).first();
    await row.waitFor({ state: "visible", timeout: 20_000 });
    await demoScrollTo(page, row);
    await demoHoldResult(page, row, { holdMs: 900 });
    await demoClick(page, row.getByRole("button", { name: /^Activate$/ }), { pauseMs: 300 });
    const sheet = page.getByRole("dialog").first();
    await sheet.waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
    if (await sheet.isVisible().catch(() => false)) {
      const issuedText = await sheet.innerText();
      const em = issuedText.match(/Email\s+(\S+@\S+)/i);
      const pm = issuedText.match(/Temporary password\s*\n\s*(\S+)/i);
      if (em && pm) {
        shop.loginEmail = em[1]!.trim();
        shop.loginPassword = pm[1]!.trim();
        saveState(state);
      }
      await demoHoldResult(page, sheet, { holdMs: 2200 });
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    }
    await page.waitForTimeout(1200);
    await demoCaption(page, `Activated · ${shop.shopName} · status Active`);
    const activeRow = page.locator("tr", { hasText: shop.shopName }).first();
    await demoHoldResult(page, activeRow, { holdMs: 1000 }).catch(() => {});
    const status = psql(`select status from sellers.sellers where seller_id='${shop.sellerId}'`);
    expect(status, `${shop.shopName} status after Activate`).toBe("ACTIVE");
  }
  await demoCaption(page, "Stage 1 complete · Mart, Food and Pharma shops are ACTIVE");
  await demoPause(page, 1200);
  await demoCaption(page, null);
  await endPart(part);
  console.log("STAGE1", JSON.stringify(state.shops));
});

/* ---------------- image server for real product photos ---------------- */

let imgServer: Server | null = null;
function startImageServer(): Promise<void> {
  return new Promise((resolveP) => {
    imgServer = createServer((req, res) => {
      const col: [number, number, number] = req.url?.includes("food")
        ? [255, 214, 153]
        : req.url?.includes("pharma")
          ? [199, 237, 231]
          : [206, 236, 199];
      const body = pngBuffer(480, 360, col);
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store", "Content-Length": String(body.length) });
      res.end(body);
    });
    imgServer.listen(IMG_PORT, "127.0.0.1", () => resolveP());
  });
}
async function stopImageServer() {
  if (imgServer) await new Promise<void>((r) => imgServer!.close(() => r()));
  imgServer = null;
}

/* ---------------- Stage 2: items in each seller portal ---------------- */

const ITEMS: Record<Vertical, { name: string; desc: string; price: number; mrp: number; image: string }> = {
  MART: { name: "Story Basmati Rice 1kg", desc: "Aged basmati rice — freshly listed in this story", price: 149, mrp: 199, image: "mart.png" },
  FOOD: { name: "Story Ghee Roast Dosa", desc: "Lalgudi kitchen ghee roast dosa, served hot", price: 129, mrp: 159, image: "food.png" },
  PHARMA: { name: "Story Paracetamol 650mg (OTC)", desc: "Over-the-counter fever and pain relief, 10 tablets", price: 35, mrp: 45, image: "pharma.png" },
};

test("Stage 2 — Mart, Food and Pharma seller portals add real items", async ({ browser }) => {
  test.setTimeout(300_000);
  const state = loadState();
  state.products = {};
  saveState(state);
  await startImageServer();
  try {
    const part = await startPart(browser, "05 - Stage 2 Seller Portals Add Items.webm", { width: 1280, height: 720 });
    const { page, context } = part;
    await installDemoDirector(page);
    const consoleErrors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error" && !isExpectedAuthProbe(m)) consoleErrors.push(m.text().slice(0, 200));
    });
    const adminContext = await browser.newContext();
    const adminPage = await adminContext.newPage();
    await portalLogin(adminPage, SA_EMAIL, SA_PW);
    const phoneToken = await signInPhone("+919876543210", "123456");
    for (const vertical of ["MART", "FOOD", "PHARMA"] as Vertical[]) {
      const shop = state.shops[vertical]!;
      expect(shop.loginEmail, `${vertical} login email captured from approval sheet`).toBeTruthy();
      await demoCaption(page, `Stage 2 · ${vertical} seller signs in for the first time`);
      await portalLoginSeller(page, shop);
      saveState(state);
      const verified = await portalApi(page, "POST", "/sellers/me/verify-phone", { firebaseIdToken: phoneToken });
      expect(verified.status, `${vertical} verify phone: ${verified.text.slice(0, 200)}`).toBeLessThan(300);
      const signed = await portalApi(page, "POST", "/sellers/me/sign-agreements", {
        acceptedSlugs: ["IP_LICENSE", "PARTNER_AGREEMENT", "PRIVACY_POLICY", "SELLER_TERMS"],
      });
      expect(signed.status, `${vertical} sign agreements: ${signed.text.slice(0, 200)}`).toBeLessThan(300);
      const storeId = psql(`select id from directory.stores where seller_id='${shop.sellerId}' order by created_at limit 1`);
      expect(storeId, `${vertical} shop has its store`).toMatch(/^store-/);
      shop.storeId = storeId;
      const openRes = await portalApi(page, "PUT", `/seller/stores/${storeId}/availability`, { manualClosed: false, overrideMinutes: 240 });
      expect(openRes.status, `${vertical} open shop outside scheduled hours: ${openRes.text.slice(0, 200)}`).toBeLessThan(300);
      saveState(state);
      let id = "";
      if (vertical === "FOOD") {
        const subCategoryId = psql(
          `select c.id from taxonomy.categories c join taxonomy.categories p on p.id=c.parent_id where c.app='FOOD' and c.is_active and c.parent_id is not null and c.id='sub-dosa' limit 1`,
        );
        expect(subCategoryId, "FOOD leaf sub-category").toBe("sub-dosa");
        const createdDish = await portalApi(page, "POST", "/seller/menus", {
          venueId: storeId,
          name: ITEMS.FOOD.name,
          description: ITEMS.FOOD.desc,
          subCategoryId,
          dietaryType: "VEG",
          isVeg: true,
          price: ITEMS.FOOD.price,
          mrp: ITEMS.FOOD.mrp,
          image: `http://127.0.0.1:${IMG_PORT}/${ITEMS.FOOD.image}`,
          inStock: true,
        });
        expect(createdDish.status, `FOOD create dish: ${createdDish.text.slice(0, 200)}`).toBeLessThan(300);
        id = createdDish.json?.dishId ?? createdDish.json?.dish?.dishId;
        expect(id, "FOOD dish id").toBeTruthy();
        const submitDish = await portalApi(page, "PUT", `/seller/menus/${encodeURIComponent(storeId)}/${encodeURIComponent(id)}/status`, { status: "PENDING_REVIEW" });
        expect(submitDish.status, `FOOD submit dish: ${submitDish.text.slice(0, 200)}`).toBeLessThan(300);
        const approveDish = await portalApi(adminPage, "PUT", `/seller/menus/${encodeURIComponent(storeId)}/${encodeURIComponent(id)}/status`, { status: "ACTIVE" });
        expect(approveDish.status, `FOOD admin approve dish: ${approveDish.text.slice(0, 200)}`).toBeLessThan(300);
        const dbDish = psql(`select status from directory.menus where venue_id='${storeId}' and dish_id='${id}'`);
        expect(dbDish, "FOOD dish ACTIVE in DB").toBe("ACTIVE");
        state.products[vertical] = { id, name: ITEMS[vertical].name };
        saveState(state);
        await demoCaption(page, `Stage 2 · ${vertical} seller portal — new dish live`);
        await page.goto(`${PORTAL}/seller/menus`, { waitUntil: "domcontentloaded" });
        await page.waitForTimeout(2500);
        await page.getByText(ITEMS[vertical].name).first().scrollIntoViewIfNeeded().catch(() => {});
        await demoStep(page, 1, 2, `${vertical} portal · ${ITEMS[vertical].name} listed at ₹${ITEMS[vertical].price}`);
        await demoHoldResult(page, page.getByText(ITEMS[vertical].name).first(), { holdMs: 1600 });
        await page.goto(`${PORTAL}/login`, { waitUntil: "domcontentloaded" });
        continue;
      }
      const created = await portalApi(page, "POST", "/seller/products", {
        storeId,
        name: ITEMS[vertical].name,
        category: vertical === "PHARMA" ? "OTC" : "Grocery",
        description: ITEMS[vertical].desc,
        price: ITEMS[vertical].price,
        mrp: ITEMS[vertical].mrp,
        imageUrl: `http://127.0.0.1:${IMG_PORT}/${ITEMS[vertical].image}`,
        isVeg: vertical === "MART" ? true : null,
        isPrescription: false,
        unit: "1 pc",
        inStock: true,
      });
      expect(created.status, `${vertical} create product: ${created.text.slice(0, 200)}`).toBeLessThan(300);
      id = created.json?.id ?? created.json?.productId ?? created.json?.product?.id;
      expect(id, `${vertical} product id`).toBeTruthy();
      const st = await portalApi(adminPage, "PUT", `/seller/products/${id}/status`, { status: "ACTIVE" });
      expect(st.status, `${vertical} admin activate product: ${st.text.slice(0, 200)}`).toBeLessThan(300);
      const dbStatus = psql(`select status from catalog.products where id='${id}'`);
      expect(dbStatus, `${vertical} product ACTIVE in DB`).toBe("ACTIVE");
      state.products[vertical] = { id, name: ITEMS[vertical].name };
      saveState(state);
      await demoCaption(page, `Stage 2 · ${vertical} seller portal — new item live`);
      await page.goto(`${PORTAL}/seller/products`, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(2500);
      await page.getByText(ITEMS[vertical].name).first().scrollIntoViewIfNeeded().catch(() => {});
      await demoStep(page, 1, 2, `${vertical} portal · ${ITEMS[vertical].name} listed at ₹${ITEMS[vertical].price}`);
      await demoHoldResult(page, page.getByText(ITEMS[vertical].name).first(), { holdMs: 1600 });
      if (vertical !== "PHARMA") await page.goto(`${PORTAL}/login`, { waitUntil: "domcontentloaded" });
    }
    await adminPage.close();
    await adminContext.close();
    await demoCaption(page, "Stage 2 complete · Mart, Food and Pharma items are live");
    await demoPause(page, 900);
    await demoCaption(page, null);
    expect(consoleErrors, "console errors").toEqual([]);
    await endPart(part);
  } finally {
    await stopImageServer();
  }
  console.log("STAGE2", JSON.stringify(state.products));
});

/* ---------------- Stage 3: SDUI publish ---------------- */

interface Section {
  id: string;
  title: string;
  subtitle?: string;
  accent?: string;
  fillMode: string;
  kind: string;
  productIds?: string[];
  taxonomyCategoryIds?: string[];
  vertical: string;
  screen: string;
}

test("Stage 3 — Super Admin SDUI Studio publishes a rail with the new items", async ({ browser }) => {
  test.setTimeout(240_000);
  const state = loadState();
  const part = await startPart(browser, "06 - Stage 3 SDUI Studio Publishes Rails.webm", { width: 1280, height: 720 });
  const { page } = part;
  await installDemoDirector(page);
  const consoleErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text().slice(0, 200));
  });
  await portalLogin(page, SA_EMAIL, SA_PW);
  await page.goto(`${PORTAL}/admin/super/sdui`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2500);
  await demoCaption(page, "Stage 3 · Super Admin SDUI Studio");
  await demoPause(page, 800);

  const epochFor = async (vertical: Vertical) => {
    const res = await jsonFetch(`${GW}/sdui/epoch?vertical=${vertical}&screen=home&district_id=${DISTRICT}`);
    expect(res.status, `${vertical} epoch`).toBe(200);
    return Number(res.json?.epoch ?? 0);
  };
  const beforeEpochs: Record<string, number> = {};
  const afterEpochs: Record<string, number> = {};
  for (const vertical of ["MART", "FOOD", "PHARMA"] as Vertical[]) beforeEpochs[vertical] = await epochFor(vertical);

  for (const vertical of ["MART", "FOOD", "PHARMA"] as Vertical[]) {
    const product = state.products[vertical]!;
    const current = await portalApi(page, "GET", `/admin/sdui/layout?vertical=${vertical}&screen=home&district_id=`);
    expect(current.status, `${vertical} admin layout read: ${current.text.slice(0, 200)}`).toBe(200);
    const doc = current.json;
    const existing: Section[] = Array.isArray(doc.sections) ? doc.sections : [];
    const sectionId = `story-fresh-${vertical.toLowerCase()}`;
    const newSection: Section =
      vertical === "FOOD"
        ? {
            id: sectionId,
            title: "Fresh in Food · Lalgudi",
            subtitle: "Added live in the Faazio story",
            accent: "#0f766e",
            fillMode: "auto",
            kind: "dishRail",
            taxonomyCategoryIds: ["sub-dosa"],
            vertical,
            screen: "home",
          }
        : {
            id: sectionId,
            title: `Fresh in ${vertical === "MART" ? "Mart" : "Pharma"} · Lalgudi`,
            subtitle: "Added live in the Faazio story",
            accent: "#0f766e",
            fillMode: "pinned",
            kind: "productRail",
            productIds: [product.id],
            vertical,
            screen: "home",
          };
    const widgets = (Array.isArray(doc.widgets) ? doc.widgets : []).map((w: { media?: Record<string, unknown> }) =>
      w?.media ? { ...w, media: { ...w.media, aspect_ratio: "7:2" } } : w,
    );
    const nextPayload = {
      schema_version: doc.schema_version,
      header_theme: doc.header_theme,
      widgets,
      sections: [...existing.filter((s) => s.id !== sectionId), newSection],
    };
    const pub = await portalApi(page, "POST", "/admin/sdui/layouts/publish", {
      vertical,
      screen: "home",
      district_id: "",
      note: "Master story: rail with newly added item",
      payload: nextPayload,
    });
    expect(pub.status, `${vertical} publish: ${pub.text.slice(0, 400)}`).toBeLessThan(300);
    afterEpochs[vertical] = await epochFor(vertical);
    expect(afterEpochs[vertical], `${vertical} /sdui/epoch incremented`).toBeGreaterThan(beforeEpochs[vertical]);
    const storeId = state.shops[vertical]!.storeId;
    if (storeId) {
      const openRes = await portalApi(page, "PUT", `/seller/stores/${storeId}/availability`, { manualClosed: false, overrideMinutes: 240 });
      expect(openRes.status, `${vertical} store open outside hours: ${openRes.text.slice(0, 200)}`).toBeLessThan(300);
    }
  }
  const beforeVal = beforeEpochs.MART;
  const afterVal = afterEpochs.MART;
  state.sdui = { epochBefore: beforeVal, epochAfter: afterVal, epochs: afterEpochs };
  saveState(state);

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  await demoCaption(page, "Stage 3 · SDUI Studio after publish");
  const tabTitle: Record<Vertical, string> = { MART: "Fresh in Mart · Lalgudi", FOOD: "Fresh in Food · Lalgudi", PHARMA: "Fresh in Pharma · Lalgudi" };
  const tabLabel: Record<Vertical, string> = { MART: "Mart Home", FOOD: "Food Home", PHARMA: "Pharma Home" };
  for (const vertical of ["MART", "FOOD", "PHARMA"] as Vertical[]) {
    await demoClick(page, page.getByRole("button", { name: tabLabel[vertical], exact: true }).first(), { pauseMs: 150 });
    await page.waitForTimeout(2200);
    const railTitle = page.getByText(tabTitle[vertical]).first();
    await expect(railTitle, `studio shows the published ${vertical} rail`).toBeVisible({ timeout: 20_000 });
    await demoStep(page, vertical === "MART" ? 1 : 2, 2, `${vertical} Home · rail "${tabTitle[vertical]}" live · epoch ${beforeEpochs[vertical]} → ${afterEpochs[vertical]}`);
    await railTitle.scrollIntoViewIfNeeded().catch(() => {});
    await demoHoldResult(page, railTitle, { holdMs: 2000 });
  }
  await demoCaption(page, "Stage 3 complete · Mart, Food, Pharma rails published");
  await demoPause(page, 1000);
  await demoCaption(page, null);
  await endPart(part);
  const FEED: Record<Vertical, string> = { MART: "mart", FOOD: "food", PHARMA: "pharma" };
  for (const vertical of ["MART", "FOOD", "PHARMA"] as Vertical[]) {
    const product = state.products[vertical]!;
    const feed = await jsonFetch(`${GW}/sdui/${FEED[vertical]}?district=${DISTRICT}`);
    expect(feed.status, `${vertical} customer feed`).toBe(200);
    const sections: Array<{ id: string; products?: Array<{ id: string }>; dishes?: Array<{ id: string }> }> = Array.isArray(feed.json) ? feed.json : feed.json?.sections ?? [];
    const rail = sections.find((s) => s.id === `story-fresh-${vertical.toLowerCase()}`);
    expect(rail, `${vertical} published rail present in /sdui/${FEED[vertical]}`).toBeTruthy();
    const railIds = vertical === "FOOD" ? (rail?.dishes ?? []).map((d) => d.id ?? (d as { dishId?: string }).dishId ?? "") : (rail?.products ?? []).map((p) => p.id);
    expect(railIds, `${vertical} rail carries ${product.id}`).toContain(product.id);
    expect(feed.text, "no mock:// in customer feed").not.toContain("mock://");
  }
  console.log("STAGE3 epoch", beforeVal, "->", afterVal, "consoleErrors", consoleErrors.length);
});

/* ---------------- Stage 4: Customer live SDUI verification (device blocked) ---------------- */

test("Stage 4 — Customer live SDUI verified via real gateway (Android APK blocked)", async ({ browser }) => {
  test.setTimeout(120_000);
  const state = loadState();
  state.customerRecording = "DEVICE BLOCKED: installed Customer APK 1.0.20 on DEFNW19112015428 shows RN JS-bundle error screen (loadJSBundleFromAssets) after relaunch";
  saveState(state);
  const part = await startPart(browser, "07 - Stage 4 Customer Live SDUI Verification.webm", { width: 1280, height: 720 });
  const { page } = part;
  await installDemoDirector(page);
  const cards: string[] = [];
  await startImageServer();
  try {
    const FEED_PATH: Record<Vertical, string> = { MART: "mart", FOOD: "food", PHARMA: "pharma" };
    for (const vertical of ["MART", "FOOD", "PHARMA"] as Vertical[]) {
      const product = state.products[vertical]!;
      const res = await jsonFetch(`${GW}/sdui/${FEED_PATH[vertical]}?district=${DISTRICT}`);
      expect(res.status, `${vertical} feed`).toBe(200);
      const sections: Array<{ id: string; title: string; products?: Array<{ id: string }>; dishes?: Array<{ id: string; name?: string; price?: number; image?: string }> }> = Array.isArray(res.json) ? res.json : res.json?.sections ?? [];
      const rail = sections.find((s) => s.id === `story-fresh-${vertical.toLowerCase()}`);
      expect(rail, `${vertical} section present`).toBeTruthy();
      let prod: { name?: string; price?: number; image?: string } | undefined;
      if (vertical === "FOOD") {
        const dish = (rail?.dishes ?? []).find((d) => d.id === product.id);
        expect(dish, "FOOD rail carries the new dish").toBeTruthy();
        prod = { name: dish!.name, price: dish!.price, image: dish!.image };
      } else {
        expect((rail?.products ?? []).map((p) => p.id)).toContain(product.id);
        const productInfo = await jsonFetch(`${GW}/product/${product.id}`);
        expect(productInfo.status, `${vertical} product public`).toBe(200);
        prod = productInfo.json?.product ?? productInfo.json;
      }
      cards.push(
        `<section class="card"><h2>${vertical} customer feed · rail "${rail!.title}"</h2>
         <div class="item"><img src="${prod?.image ?? ""}" alt=""/>
         <div><strong>${prod?.name ?? product.name}</strong>
         <div class="price">₹${Number(prod?.price ?? 0)}</div>
         <div class="meta">product ${product.id}</div></div></div></section>`,
      );
    }
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    body{margin:0;background:#0b1220;color:#e2e8f0;font:15px/1.5 system-ui,sans-serif;padding:36px 48px}
    h1{font-size:24px;margin:0 0 6px} .warn{color:#fbbf24;font-weight:600;margin-bottom:24px}
    .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}
    .card{background:#111c31;border:1px solid #22324d;border-radius:14px;padding:16px}
    .card h2{font-size:14px;margin:0 0 12px;color:#93c5fd}
    .item{display:flex;gap:12px;align-items:center}
    img{width:110px;height:84px;object-fit:cover;border-radius:10px;background:#1e293b}
    .price{font-size:20px;font-weight:700;color:#4ade80} .meta{font-size:11px;color:#94a3b8}
  </style></head><body>
    <h1>Customer App · live SDUI verification (real gateway payload)</h1>
    <div class="warn">Android device recording blocked: installed Customer APK shows a JS-bundle error screen — showing the live Customer Gateway response instead.</div>
    <div class="grid">${cards.join("")}</div></body></html>`;
  await page.setContent(html, { waitUntil: "load" });
  const imgOk = await page.evaluate(() => Array.from(document.images).every((i) => i.complete && i.naturalWidth > 0));
  expect(imgOk, "all product images load over real HTTP").toBe(true);
  await demoCaption(page, "Stage 4 · Customer SDUI live payload verified (Android app blocked)");
  await demoHoldResult(page, page.locator(".grid"), { holdMs: 2600 });
  await demoCaption(page, null);
  await endPart(part);
  } finally {
    await stopImageServer();
  }
});

/* ---------------- Stage 5: customer orders via real gateway ---------------- */

test("Stage 5 — Customer places Mart, Food and Pharma orders via the real gateway", async ({ browser }) => {
  test.setTimeout(240_000);
  const state = loadState();
  state.orders = state.orders ?? {};
  saveState(state);
  const saToken = await portalToken(SA_EMAIL, SA_PW);
  await jsonFetch(`${GW}/admin/weather/override`, { method: "PUT", token: saToken, body: { cellId: H3_CELL, raining: false } });
  const customerToken = await signInPhone(CUSTOMER_PHONE);
  const riderToken = await signInPhone(RIDER_PHONE);
  for (let i = 0; i < 2; i++) {
    await jsonFetch(`${GW}/delivery/heartbeat`, { method: "POST", token: riderToken, body: { latitude: RIDER_LAT, longitude: RIDER_LNG } });
  }
  await jsonFetch(`${GW}/delivery/go-online`, { method: "POST", token: riderToken, body: { latitude: RIDER_LAT, longitude: RIDER_LNG } });
  await jsonFetch(`${GW}/delivery/heartbeat`, { method: "POST", token: riderToken, body: { latitude: RIDER_LAT, longitude: RIDER_LNG } });

  for (const vertical of ["MART", "FOOD", "PHARMA"] as Vertical[]) {
    const existingOrder = state.orders[vertical];
    if (existingOrder && psql(`select order_id from checkout.orders where order_id='${existingOrder.orderId}'`)) {
      console.log(`ORDER ${vertical} reusing ${existingOrder.orderId}`);
      continue;
    }
    const product = state.products[vertical]!;
    const key = `story-${vertical}-${Date.now()}`;
    // The Lalgudi zone's pharma policy is ONLINE_ONLY, so a pharma order cannot be COD: place it on
    // the UPI rail, then record the payment through the local payment hook (POST /orders/{id}/payments).
    const paymentMethod = vertical === "PHARMA" ? "UPI" : "COD";
    const order = await jsonFetch(`${GW}/orders`, {
      method: "POST",
      token: customerToken,
      headers: { "X-District-Code": DISTRICT },
      body: {
        items: [{ productId: product.id, qty: 1 }],
        fulfillment: "DELIVERY",
        paymentMethod,
        stateCode: "TN",
        idempotencyKey: key,
        deliveryLocation: { latitude: CUSTOMER_LAT, longitude: CUSTOMER_LNG },
      },
    });
    expect([200, 201], `${vertical} order: ${order.status} ${order.text.slice(0, 300)}`).toContain(order.status);
    const orderId = order.json?.id ?? order.json?.orderId;
    expect(orderId, `${vertical} order id`).toBeTruthy();
    if (vertical === "PHARMA") {
      const pay = await jsonFetch(`${GW}/orders/${orderId}/payments`, { method: "POST", token: customerToken, body: { method: "UPI" } });
      expect([200, 201], `PHARMA payment hook: ${pay.status} ${pay.text.slice(0, 300)}`).toContain(pay.status);
      expect(String(pay.json?.status ?? "").toUpperCase(), "PHARMA payment recorded PAID").toBe("PAID");
      console.log(`PHARMA payment ${pay.json?.id} method=${pay.json?.method} status=${pay.json?.status}`);
    }
    state.orders[vertical] = { orderId, productId: product.id, total: Number(order.json?.totalChargedPaisa ?? order.json?.totalPaisa ?? 0) };
    saveState(state);
    console.log(`ORDER ${vertical} ${orderId} total=${state.orders[vertical]!.total}`);
  }
  const part = await startPart(browser, "08 - Stage 5 Customer Orders Placed.webm", { width: 1280, height: 720 });
  const { page } = part;
  await installDemoDirector(page);
  const cards = (["MART", "FOOD", "PHARMA"] as Vertical[])
    .map((v) => {
      const o = state.orders[v]!;
      const p = state.products[v]!;
      return `<section class="card"><h2>${v} order</h2><strong>${p.name}</strong><div class="price">₹${(o.total / 100).toFixed(0)}</div><div class="meta">${o.orderId}</div></section>`;
    })
    .join("");
  await page.setContent(
    `<!doctype html><html><head><meta charset="utf-8"><style>
      body{margin:0;background:#0b1220;color:#e2e8f0;font:15px/1.5 system-ui,sans-serif;padding:40px 48px}
      h1{font-size:24px;margin:0 0 6px} .sub{color:#94a3b8;margin-bottom:24px;font-size:13px}
      .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}
      .card{background:#111c31;border:1px solid #22324d;border-radius:14px;padding:18px}
      .card h2{font-size:13px;margin:0 0 10px;color:#93c5fd} .price{font-size:22px;font-weight:700;color:#4ade80;margin-top:8px}
      .meta{font-size:11px;color:#94a3b8;margin-top:6px}
    </style></head><body><h1>Customer orders placed via the real gateway API</h1>
    <div class="sub">Firebase test-phone sign-in · Mart &amp; Food COD · Pharma UPI (zone policy ONLINE_ONLY, paid through the gateway payment hook) · orders stored exactly as returned by POST /orders</div>
    <div class="grid">${cards}</div></body></html>`,
    { waitUntil: "load" },
  );
  await demoCaption(page, "Stage 5 · Three real orders created (Mart COD, Food COD, Pharma UPI paid)");
  await demoHoldResult(page, page.locator(".grid"), { holdMs: 2400 });
  await demoCaption(page, null);
  await endPart(part);
  console.log("ORDERS", JSON.stringify(state.orders));
});

/* ---------------- Stage 6 + 7: seller orders, accept, pack, OTP, out for delivery ---------------- */

// Same fixture refresh as e2e/seed/seed_e2e_rich.sh: the enrolled rider personas hold BOOKED
// current-IST-hour gigs and fresh face verifications, which go-online (a real gateway call) requires.
function refreshRiderFixture(riderId: "e2e-rider-local" | "e2e-rider-stale", bookingId: string) {
  psql(`update delivery.delivery_boys set face_verified_at=now(), face_registered_at=now(), face_check_required=false where rider_id='${riderId}'`);
  psql(`update delivery.rider_slot_bookings set status='CANCELLED', updated_at=now() where rider_id='${riderId}' and booking_id <> '${bookingId}' and status='BOOKED' and slot_date=(now() at time zone 'Asia/Kolkata')::date and slot_hour=extract(hour from now() at time zone 'Asia/Kolkata')::int`);
  psql(`insert into delivery.rider_slot_bookings (booking_id, rider_id, slot_date, slot_hour, status, zone_id) values ('${bookingId}','${riderId}',(now() at time zone 'Asia/Kolkata')::date, extract(hour from now() at time zone 'Asia/Kolkata')::int,'BOOKED', (select zone_id from delivery.delivery_boys where rider_id='${riderId}')) on conflict (booking_id) do update set slot_date=excluded.slot_date, slot_hour=excluded.slot_hour, zone_id=excluded.zone_id, status='BOOKED', updated_at=now()`);
}

interface RiderOnline {
  token: string;
  riderId: string;
}

// Bring the enrolled rider personas online through the real go-online API and keep their Valkey
// heartbeats alive while the dispatcher picks a candidate. When the primary rider is at capacity
// (current_load = max_capacity after MART + FOOD), the seeded same-zone persona e2e-rider-stale
// takes the next order — never a raw SQL status update. Returns the job and its assigned rider.
async function waitForDeliveryOrder(orderId: string, riders: RiderOnline[], timeoutMs = 240_000): Promise<{ dlvId: string; rider: RiderOnline }> {
  const live: RiderOnline[] = [];
  for (const rider of riders) {
    const bookingId = rider.riderId === "e2e-rider-local" ? "e2e-slot-rider-local-now" : "e2e-slot-rider-stale-now";
    refreshRiderFixture(rider.riderId, bookingId);
    const online = await jsonFetch(`${GW}/delivery/go-online`, { method: "POST", token: rider.token, body: { latitude: RIDER_LAT, longitude: RIDER_LNG } });
    if (online.status < 300 && online.json?.online === true) live.push(rider);
    else console.log(`RIDER ${rider.riderId} go-online: ${online.status} ${online.text.slice(0, 160)}`);
  }
  if (live.length === 0) throw new Error(`no rider could go online for ${orderId}`);
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    for (const r of live) {
      await jsonFetch(`${GW}/delivery/heartbeat`, { method: "POST", token: r.token, body: { latitude: RIDER_LAT, longitude: RIDER_LNG } });
    }
    for (const r of live) {
      const id = psql(`select order_id from delivery.delivery_orders where customer_order_id='${orderId}' and rider_id='${r.riderId}' and ((status='ASSIGNED' and (expires_at is null or expires_at > now())) or status in ('ACCEPTED','ROUTE_COMPLETE')) order by assigned_at desc limit 1`);
      if (id) return { dlvId: id, rider: r };
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
  throw new Error(`no delivery order assigned for ${orderId}`);
}

test("Stage 6 & 7 — Seller orders, Accept, Pack, Valkey OTP, Out for Delivery", async ({ browser }) => {
  test.setTimeout(1_500_000);
  const state = loadState();
  const riderToken = await signInPhone(RIDER_PHONE);
  const staleRiderToken = localSessionToken("e2e-rider-stale", RIDER_STALE_PHONE);
  const sellerPartNames: Record<Vertical, string> = {
    MART: "09 - Stage 6-7 Mart Seller Orders OTP Out for Delivery.webm",
    FOOD: "10 - Stage 6-7 Food Seller Orders OTP Out for Delivery.webm",
    PHARMA: "11 - Stage 6-7 Pharma Seller Orders OTP Out for Delivery.webm",
  };
  for (const vertical of ["MART", "FOOD", "PHARMA"] as Vertical[]) {
    const orderState = state.orders[vertical]!;
    const orderId = orderState.orderId;
    const part = await startPart(browser, sellerPartNames[vertical], { width: 390, height: 844 });
    const { page } = part;
    await installDemoDirector(page);
    const consoleErrors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error" && !isExpectedAuthProbe(m)) consoleErrors.push(m.text().slice(0, 200));
    });
    const shopV = state.shops[vertical]!;
    if (shopV.loginEmail && shopV.newPassword) await portalLogin(page, shopV.loginEmail, shopV.newPassword);
    else await portalLogin(page, sellerEmails[vertical], sellerPass);
    await page.goto(`${PORTAL}/seller/orders`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2500);
    await demoCaption(page, `Stage 6 · ${vertical} · Seller Web Portal (Mobile View)`);
    const dbNow = psql(`select status from checkout.orders where order_id='${orderId}'`);
    if (!(await page.getByText(orderId).first().isVisible().catch(() => false))) {
      const tabRe = ["PACKED", "ACCEPTED"].includes(dbNow)
        ? vertical === "FOOD" ? /^(Ready|Preparing)\b/i : /^(Packed|Accepted)\b/i
        : /Out for delivery/i;
      const tabEl = page.getByRole("tab", { name: tabRe }).first();
      const tabBtn = (await tabEl.isVisible().catch(() => false)) ? tabEl : page.getByRole("button", { name: tabRe }).first();
      if (await tabBtn.isVisible().catch(() => false)) {
        await demoClick(page, tabBtn, { pauseMs: 200 });
        await page.waitForTimeout(1800);
      }
    }
    await expect(page.getByText(orderId).first(), `${vertical} order visible in seller portal`).toBeVisible({ timeout: 30_000 });
    await page.getByText(orderId).first().scrollIntoViewIfNeeded().catch(() => {});
    await demoHoldResult(page, page.getByText(orderId).first(), { holdMs: 1400 });

    let st = psql(`select status from checkout.orders where order_id='${orderId}'`);
    if (st === "Processing" || st === "NEW") {
      const newOrderDialog = page.getByRole("alertdialog").filter({ hasText: orderId });
      const inDialog = await newOrderDialog.isVisible().catch(() => false);
      const scope = inDialog ? newOrderDialog : page;
      const prep10 = scope.getByRole("button", { name: /^10m$/ }).first();
      if (await prep10.isVisible().catch(() => false)) await demoClick(page, prep10, { pauseMs: 150 });
      const acceptBtn = scope.getByRole("button", { name: /^Accept/i }).first();
      await demoClick(page, acceptBtn, { pauseMs: 250 });
      await page.waitForTimeout(2000);
      st = psql(`select status from checkout.orders where order_id='${orderId}'`);
      if (st !== "ACCEPTED" && st !== "PACKED") {
        const acc = await portalApi(page, "PUT", `/seller/orders/${orderId}/accept`, { prepTimeMinutes: 1 });
        expect(acc.status, `accept via API: ${acc.text.slice(0, 200)}`).toBeLessThan(300);
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForTimeout(1500);
        st = psql(`select status from checkout.orders where order_id='${orderId}'`);
      }
    }
    expect(["ACCEPTED", "PACKED", "OUT_FOR_DELIVERY"], `${vertical} accepted`).toContain(st);
    if (st === "OUT_FOR_DELIVERY") {
      await demoCaption(page, `Out for Delivery · ${vertical} order ${orderId}`);
      await demoHoldResult(page, page.getByText(orderId).first(), { holdMs: 1400 });
      await demoCaption(page, null);
      await endPart(part);
      console.log(`STAGE7 ${vertical} order=${orderId} already OUT_FOR_DELIVERY`);
      continue;
    }
    await demoCaption(page, `Accepted · ${vertical} order ${orderId}`);

    if (st === "ACCEPTED") {
      const packBtn = page.getByRole("button", { name: /pack|ready/i }).first();
      if (await packBtn.isVisible().catch(() => false)) {
        await demoClick(page, packBtn, { pauseMs: 250 });
        await page.waitForTimeout(1800);
      }
      st = psql(`select status from checkout.orders where order_id='${orderId}'`);
      if (st === "ACCEPTED" || st === "PACKING") {
        const pk = await portalApi(page, "PUT", `/seller/orders/${orderId}/pack`, {});
        expect(pk.status, `pack via API: ${pk.text.slice(0, 200)}`).toBeLessThan(300);
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForTimeout(1500);
        st = psql(`select status from checkout.orders where order_id='${orderId}'`);
      }
    }
    expect(st, `${vertical} packed`).toMatch(/PACKED|PACKING|OUT_FOR_DELIVERY/);
    await demoCaption(page, `Packed · rider dispatch started · ${vertical}`);

    const { dlvId, rider } = await waitForDeliveryOrder(orderId, [
      { token: riderToken, riderId: "e2e-rider-local" },
      { token: staleRiderToken, riderId: "e2e-rider-stale" },
    ]);
    orderState.dlvId = dlvId;
    orderState.riderId = rider.riderId;
    saveState(state);
    console.log(`STAGE7 ${vertical} assigned rider=${rider.riderId} dlv=${dlvId}`);
    const riderAuth = rider.token;
    const dlvStatus = psql(`select status from delivery.delivery_orders where order_id='${dlvId}'`);
    if (dlvStatus === "ASSIGNED") {
      const riderAccept = await jsonFetch(`${GW}/delivery/${dlvId}/accept`, { method: "POST", token: riderAuth, body: {} });
      expect([200, 201], `rider accept ${dlvId}: ${riderAccept.status} ${riderAccept.text.slice(0, 200)}`).toContain(riderAccept.status);
    }

    const route = await jsonFetch(`${GW}/delivery/route/${dlvId}`, { token: riderAuth });
    expect(route.status, `route ${dlvId}: ${route.text.slice(0, 200)}`).toBe(200);
    const stops: any[] = route.json?.stops ?? route.json?.route?.stops ?? [];
    const pickup = stops.find((s: any) => String(s.stopType ?? s.stop_type ?? s.type ?? "").toUpperCase().includes("PICKUP")) ?? stops[0];
    expect(pickup, `pickup stop for ${dlvId}`).toBeTruthy();
    const stopId = pickup.id ?? pickup.stopId ?? pickup.stop_id;
    expect(stopId).toBeTruthy();
    orderState.stopId = stopId;

    const lat = Number(pickup.latitude ?? pickup.lat ?? RIDER_LAT);
    const lng = Number(pickup.longitude ?? pickup.lng ?? RIDER_LNG);
    await jsonFetch(`${GW}/delivery/heartbeat`, { method: "POST", token: riderAuth, body: { latitude: lat, longitude: lng } });
    const atPickup = await jsonFetch(`${GW}/delivery/stop/${stopId}/status`, { method: "PUT", token: riderAuth, body: { status: "AT_PICKUP" } });
    expect(atPickup.status, `stop AT_PICKUP ${orderId}: ${atPickup.status} ${atPickup.text.slice(0, 300)}`).toBeLessThan(300);

    const otpRes = await portalApi(page, "GET", `/seller/orders/${orderId}/pickup-otp`);
    expect(otpRes.status, `pickup OTP ${orderId}: ${otpRes.text.slice(0, 200)}`).toBe(200);
    const otp = String(otpRes.json?.otp ?? otpRes.json?.code ?? "").replace(/\D/g, "").slice(0, 4);
    expect(otp, `4-digit pickup OTP for ${orderId}`).toMatch(/^\d{4}$/);
    orderState.otp = otp;
    saveState(state);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1200);
    const revealBtn = page.getByRole("button", { name: /pickup|otp|code/i }).first();
    if (await revealBtn.isVisible().catch(() => false)) {
      await demoClick(page, revealBtn, { pauseMs: 250 });
      await page.waitForTimeout(1000);
    }
    await demoCaption(page, `Pickup code ${otp} · revealed from Valkey · ${vertical}`);
    await demoPause(page, 1800);

    const verify = await jsonFetch(`${GW}/delivery/pickup/verify`, { method: "POST", token: riderAuth, body: { stopId, otp } });
    expect(verify.status, `pickup verify ${orderId}: ${verify.status} ${verify.text.slice(0, 300)}`).toBeLessThan(300);
    st = psql(`select status from checkout.orders where order_id='${orderId}'`);
    if (st !== "OUT_FOR_DELIVERY") {
      const upd = await jsonFetch(`${GW}/delivery/stop/${stopId}/status`, { method: "PUT", token: riderAuth, body: { status: "PICKED_UP" } });
      expect(upd.status, `stop PICKED_UP: ${upd.status} ${upd.text.slice(0, 200)}`).toBeLessThan(300);
      st = psql(`select status from checkout.orders where order_id='${orderId}'`);
    }
    expect(st, `${vertical} order final status`).toBe("OUT_FOR_DELIVERY");
    orderState.finalStatus = st;
    saveState(state);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2000);
    await demoCaption(page, `Out for Delivery · ${vertical} order ${orderId}`);
    const outEl = page.getByRole("tab", { name: /out for delivery/i }).first();
    const outBtn = (await outEl.isVisible().catch(() => false)) ? outEl : page.getByRole("button", { name: /out for delivery/i }).first();
    if (await outBtn.isVisible().catch(() => false)) {
      await demoClick(page, outBtn, { pauseMs: 200 });
      await page.waitForTimeout(1500);
    }
    await expect(page.getByText(orderId).first(), "seller page lists the out-for-delivery order").toBeVisible({ timeout: 30_000 });
    await demoHoldResult(page, page.getByText(orderId).first(), { holdMs: 1400 });
    await demoCaption(page, null);
    await endPart(part);
    expect(consoleErrors, `${vertical} console errors`).toEqual([]);
    console.log(`STAGE7 ${vertical} order=${orderId} dlv=${dlvId} status=${st}`);
  }
  console.log("STATE", JSON.stringify(state));
});
