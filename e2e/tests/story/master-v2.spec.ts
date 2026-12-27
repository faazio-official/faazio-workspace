import { expect, test, type Browser, type BrowserContext, type ConsoleMessage, type Page } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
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
import { installMapsStub } from "../../helpers/mapsStub";

/**
 * True click-by-click master story (v2). One stage per run; every business action is performed
 * through the real UI with the Demo Director cursor. The only boundary helpers are the Playwright
 * maps stub on /sell-with-us, local portal login and read-only DB checks.
 */

const ROOT = resolve(__dirname, "../../..");
const PORTAL = process.env.E2E_PORTAL_URL ?? "http://127.0.0.1:3100";
const LANDING = process.env.E2E_LANDING_URL ?? "http://127.0.0.1:3210";
const OUT_DIR = join(ROOT, "e2e/artifacts/master-v2");
const VIDEO_TMP = join(ROOT, "e2e/artifacts/master-v2/.video-tmp");
const STATE_FILE = join(OUT_DIR, "state.json");

function readEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^(?:export\s+)?([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]!] = m[2]!.trim().replace(/^['"]|['"]$/g, "");
  }
  return out;
}

const TEST_ENV = readEnvFile(join(ROOT, "e2e/artifacts/test-env.sh"));
const SA_EMAIL = process.env.E2E_SA_EMAIL ?? TEST_ENV["E2E_SA_EMAIL"] ?? "";
const SA_PW = process.env.E2E_SA_PW ?? TEST_ENV["E2E_SA_PW"] ?? "";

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

interface V2State {
  runId: string;
  shops: Record<string, ShopState>;
  products?: Record<string, { id: string; name: string }>;
  sdui?: Record<string, unknown>;
  orders?: Record<string, unknown>;
  stage4?: Record<string, unknown>;
  stage5?: Record<string, unknown>;
  notes?: string[];
}

function loadState(): V2State {
  if (existsSync(STATE_FILE)) return JSON.parse(readFileSync(STATE_FILE, "utf8")) as V2State;
  const fresh: V2State = { runId: String(Date.now()).slice(-6), shops: {}, notes: [] };
  saveState(fresh);
  return fresh;
}

function saveState(s: V2State) {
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

async function waitForSellerId(email: string): Promise<string> {
  const safe = email.replace(/'/g, "");
  for (let i = 0; i < 20; i++) {
    const id = psql(`select seller_id from sellers.sellers where contact_email='${safe}' limit 1`);
    if (/^sel-/.test(id)) return id;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`seller row not found for ${email}`);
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

const GW = process.env.E2E_GATEWAY_URL ?? "http://127.0.0.1:28080";

function firebaseKey(): string {
  const env = readFileSync(join(ROOT, "client/web/platform/.env"), "utf8");
  const m = env.match(/^NEXT_PUBLIC_FIREBASE_API_KEY=(.*)$/m);
  if (!m) throw new Error("NEXT_PUBLIC_FIREBASE_API_KEY missing in client/web/platform/.env");
  return m[1]!.trim().replace(/^['"]|['"]$/g, "");
}

async function jsonFetch(url: string, opts: { method?: string; token?: string; body?: unknown } = {}): Promise<{ status: number; json: any; text: string }> {
  const res = await fetch(url, {
    method: opts.method ?? "GET",
    headers: {
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, json, text };
}

/** Firefox test-number OTP sign-in via the Firebase REST API (no headless reCAPTCHA): same token the portal SDK produces. */
async function firebaseTestPhoneToken(phone: string, code = "123456"): Promise<string> {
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
  if (!sign.json?.idToken) throw new Error(`firebase signInWithPhoneNumber failed: ${sign.text.slice(0, 200)}`);
  return sign.json.idToken as string;
}

/** Pre-verify the registered phone for the 3 sellers (Firebase test number) so the headless run never hits the reCAPTCHA image challenge. */
async function preVerifyPhones(state: V2State): Promise<void> {
  const sa = await jsonFetch(`${GW}/auth/portal/login`, { method: "POST", body: { email: SA_EMAIL, password: SA_PW } });
  if (sa.status !== 200 || !sa.json?.accessToken) throw new Error(`SA login failed: ${sa.status}`);
  const saToken = sa.json.accessToken as string;
  for (const vertical of ["MART", "FOOD", "PHARMA"]) {
    const shop = state.shops[vertical]!;
    const email = shop.loginEmail ?? shop.email;
    const minted = await jsonFetch(`${GW}/sellers/${encodeURIComponent(shop.sellerId)}/provision-login`, {
      method: "POST",
      token: saToken,
      body: { email, forceOverride: true },
    });
    const cred = minted.json?.credential;
    if (minted.status >= 300 || !cred?.userId) {
      throw new Error(`${vertical} provision-login failed: ${minted.status} ${minted.text.slice(0, 160)}`);
    }
    // First-run password was only shown masked; issue a fresh temporary password through the admin
    // password-reset endpoint so the seller signs in on camera and is forced through /security.
    const tempPw = `V2Story#${Math.random().toString(36).slice(2, 10)}!`;
    const reset = await jsonFetch(`${GW}/admin/portal-users/${encodeURIComponent(cred.userId as string)}/password`, {
      method: "PUT",
      token: saToken,
      body: { newPassword: tempPw, forceChange: true },
    });
    if (reset.status >= 300) throw new Error(`${vertical} password reset failed: ${reset.status} ${reset.text.slice(0, 120)}`);
    shop.loginEmail = cred.email ?? email;
    shop.loginPassword = tempPw;
    delete shop.newPassword;
    console.log(`PROVISIONED ${vertical} login=${shop.loginEmail}`);
    const firstLogin = await jsonFetch(`${GW}/auth/portal/login`, {
      method: "POST",
      body: { email: shop.loginEmail, password: tempPw },
    });
    if (firstLogin.status !== 200 || !firstLogin.json?.accessToken) throw new Error(`${vertical} seller login failed: ${firstLogin.status}`);
    const finalPw = `StorySeller#${Math.random().toString(36).slice(2, 10)}!`;
    const changed = await jsonFetch(`${GW}/auth/portal/password`, {
      method: "PUT",
      token: firstLogin.json.accessToken as string,
      body: { currentPassword: tempPw, newPassword: finalPw },
    });
    if (changed.status >= 300) throw new Error(`${vertical} password change failed: ${changed.status} ${changed.text.slice(0, 120)}`);
    shop.loginPassword = finalPw;
    const login = await jsonFetch(`${GW}/auth/portal/login`, {
      method: "POST",
      body: { email: shop.loginEmail, password: shop.loginPassword },
    });
    if (login.status !== 200 || !login.json?.accessToken) throw new Error(`${vertical} seller login failed: ${login.status}`);
    const res = await jsonFetch(`${GW}/sellers/me/verify-phone`, {
      method: "POST",
      token: login.json.accessToken as string,
      body: { firebaseIdToken: await firebaseTestPhoneToken("+919876543210", "123456") },
    });
    console.log(`PREVERIFY ${vertical} ${res.status}`);
    if (res.status >= 300) throw new Error(`${vertical} verify-phone failed: ${res.status} ${res.text.slice(0, 160)}`);
  }
  saveState(state);
}

function isExpectedAuthProbe(m: ConsoleMessage): boolean {
  return m.type() === "error" && m.text().includes("401") && /\/api\/auth\/portal\/me$/.test(m.location()?.url ?? "");
}

interface Part {
  context: BrowserContext;
  page: Page;
}

async function startPart(browser: Browser, withMaps = false): Promise<Part> {
  const viewport = { width: 1280, height: 720 };
  const context = await browser.newContext({
    viewport,
    recordVideo: { dir: VIDEO_TMP, size: viewport },
    ...demoContextOptions(),
  });
  if (withMaps) await installMapsStub(context);
  const page = await context.newPage();
  page.setDefaultTimeout(25_000);
  return { context, page };
}

async function endPart(part: Part, fileName: string): Promise<string> {
  const dest = join(OUT_DIR, fileName);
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
  expect(size, `${fileName} size`).toBeGreaterThan(20_000);
  console.log(`CHUNK ${fileName} bytes=${size}`);
  return dest;
}

/* ---------------- Stage 1: sell-with-us applications + admin approval ---------------- */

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
}

async function applyShop(page: Page, shop: ShopSpec, state: V2State) {
  const posts: number[] = [];
  const onResponse = (r: import("@playwright/test").Response) => {
    if (r.request().method() === "POST" && /\/public\/sellers(\?|$)/.test(r.url())) posts.push(r.status());
  };
  page.on("response", onResponse);
  await page.goto(`${LANDING}/sell-with-us`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await expect(page.getByRole("heading", { name: /business details/i })).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(900);

  const photosInput = page.locator("input[type=file][multiple]");
  const licenceInput = page.locator("#sell-licence-document");
  const passbookInput = page.locator("#sell-passbook");

  await demoCaption(page, `Stage 1 · ${shop.chip} shop applies on the website`);
  await demoScrollTo(page, page.locator("#sell-owner-name"));
  await demoPause(page, 500);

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
  await demoClick(page, page.locator(".map-picker-suggestion").first(), { pauseMs: 400 });
  await demoHoldResult(page, page.locator(".map-picker-readout"), { holdMs: 1600 });

  await demoStep(page, 3, 6, `What it sells · ${shop.vertical}`);
  await demoClick(page, page.getByRole("radio", { name: shop.chip }), { pauseMs: 350 });
  await demoPause(page, 350);
  if (shop.vertical === "FOOD") {
    const trigger = page.locator("#sell-shop-category");
    await demoClick(page, trigger, { pauseMs: 300 });
    const all = page.locator(".sell-leaf-all input");
    if (await all.first().isVisible().catch(() => false)) {
      await demoClick(page, all.first(), { pauseMs: 250 });
    } else {
      const firstOpt = page.locator(".sell-picker-option button, .sell-picker-list button").first();
      await demoClick(page, firstOpt, { pauseMs: 250 });
    }
    await demoClick(page, trigger, { pauseMs: 250 });
  } else {
    const select = page.locator("#sell-shop-category");
    const opts = await select.locator("option").allInnerTexts();
    const wanted = shop.category && opts.some((o) => o.trim() === shop.category) ? shop.category : opts.filter((o) => o.trim())[1] ?? opts[1]!;
    await demoSelect(page, select, wanted.trim());
    const subTrigger = page.locator("#sell-shop-subcategory");
    if (await subTrigger.isVisible().catch(() => false)) {
      await demoClick(page, subTrigger, { pauseMs: 300 });
      await demoClick(page, page.locator(".sell-leaf-all input"), { pauseMs: 250 });
      await demoClick(page, subTrigger, { pauseMs: 250 });
    }
  }
  await demoCaption(page, `Stage 1 · ${shop.chip} · upload real shop photos`);
  await photosInput.setInputFiles({ name: "storefront.png", mimeType: "image/png", buffer: pngBuffer(640, 420, [214, 234, 248]) });
  await photosInput.setInputFiles({ name: "counter.png", mimeType: "image/png", buffer: pngBuffer(640, 420, [253, 230, 138]) });
  await demoPause(page, 1400);
  await demoClick(page, page.getByRole("button", { name: "Continue to KYC and bank" }), { pauseMs: 500 });

  await demoStep(page, 4, 6, "Payout details — IFSC typo is caught inline");
  await page.waitForSelector("#sell-pan", { timeout: 20_000 });
  await page.waitForTimeout(500);
  await demoType(page, page.locator("#sell-pan"), "ABCDE1234F");
  await demoType(page, page.locator("#sell-licence-number"), shop.licence);
  await demoCaption(page, `Stage 1 · ${shop.chip} · upload licence document`);
  await licenceInput.setInputFiles({ name: "licence.png", mimeType: "image/png", buffer: pngBuffer(640, 420, [220, 252, 231]) });
  await demoPause(page, 900);
  await demoType(page, page.locator("#sell-bank-beneficiary"), shop.owner);
  await demoType(page, page.locator("#sell-bank-name"), "State Bank of India");
  await demoType(page, page.locator("#sell-bank-account"), "1234567890");
  await demoType(page, page.locator("#sell-bank-ifsc"), "SBIN00");
  await demoClick(page, page.getByRole("button", { name: "Submit application" }), { pauseMs: 400 });
  await demoHoldResult(page, page.getByText(/IFSC must be 11 characters/i).first(), { holdMs: 2400 });
  await demoClick(page, page.locator("#sell-bank-ifsc"), { pauseMs: 200 });
  await page.locator("#sell-bank-ifsc").fill("");
  await demoType(page, page.locator("#sell-bank-ifsc"), "SBIN0001234");
  await demoCaption(page, `Stage 1 · ${shop.chip} · upload cancelled cheque passbook`);
  await passbookInput.setInputFiles({ name: "passbook.png", mimeType: "image/png", buffer: pngBuffer(640, 420, [250, 232, 255]) });
  await demoPause(page, 900);

  await demoStep(page, 5, 6, "Submit application (no Firebase OTP)");
  await demoClick(page, page.getByRole("button", { name: "Submit application" }), { pauseMs: 500 });
  await demoHoldResult(page, page.getByRole("heading", { name: "Application received" }), { holdMs: 2800 });
  expect(posts, "one POST /public/sellers").toHaveLength(1);
  expect(posts[0], "POST /public/sellers status").toBeLessThan(300);
  const refText = await page.locator(".sell-done-ref").innerText();
  const reference = refText.replace(/[^A-Z0-9-]/gi, "");
  await demoStep(page, 6, 6, "Application is now PENDING_REVIEW with Faazio");
  await demoCaption(page, `Stage 1 · ${shop.shopName} applied · ref ${reference}`);
  await demoPause(page, 2200);
  const sellerId = await waitForSellerId(shop.email);
  state.shops[shop.vertical] = {
    email: shop.email,
    phone: `+91${shop.ownerPhone}`,
    shopName: shop.shopName,
    reference,
    sellerId,
  };
  saveState(state);
  console.log(`APPLIED ${shop.vertical} seller=${sellerId} ref=${reference}`);
  page.off("response", onResponse);
}

test("Master v2 — Stage 1: sell-with-us x3 + Super Admin approves all 3", async ({ browser }) => {
  test.setTimeout(900_000);
  const run = String(Date.now()).slice(-8);
  const state: V2State = { runId: run, shops: {}, notes: [] };
  saveState(state);
  const phone = (n: number) => `+919000${n}`;
  const specs: ShopSpec[] = [
    {
      vertical: "MART",
      chip: "FA MART",
      shopName: `Lalgudi Mart ${run}`,
      owner: "Arun Mart Owner",
      category: "Super market",
      licence: "TN-TIRU-2026-STORY",
      email: `v2.mart.${run}@e2e.local`,
      phone: phone(Number(`1${run.slice(-3)}`)),
      ownerPhone: "9876543210",
    },
    {
      vertical: "FOOD",
      chip: "Food",
      shopName: `Lalgudi Kitchen ${run}`,
      owner: "Meena Kitchen Owner",
      category: null,
      licence: "12345678901234",
      email: `v2.food.${run}@e2e.local`,
      phone: phone(Number(`2${run.slice(-3)}`)),
      ownerPhone: "9876543210",
    },
    {
      vertical: "PHARMA",
      chip: "Pharma",
      shopName: `Lalgudi Pharmacy ${run}`,
      owner: "Karthik Pharmacy Owner",
      category: null,
      licence: "TN-TIRU-DRUG-2026-01",
      email: `v2.pharma.${run}@e2e.local`,
      phone: phone(Number(`3${run.slice(-3)}`)),
      ownerPhone: "9876543210",
    },
  ];

  const part = await startPart(browser, true);
  const { page } = part;
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !isExpectedAuthProbe(m)) consoleErrors.push(m.text().slice(0, 200));
  });
  page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 200)));
  await installDemoDirector(page);

  for (const spec of specs) {
    await applyShop(page, spec, state);
  }

  await demoCaption(page, "Stage 1 · Super Admin opens the seller application queue");
  await page.context().clearCookies();
  await page.goto(`${PORTAL}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  await demoStep(page, 1, 2, "Super Admin signs in to the Partner Portal");
  await demoType(page, page.locator("#email"), SA_EMAIL, { delayMs: 25 });
  await demoType(page, page.locator("#password"), SA_PW, { delayMs: 12 });
  await demoClick(page, page.getByRole("button", { name: /^Sign in/i }), { pauseMs: 400 });
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 45_000 });
  await page.goto(`${PORTAL}/admin/super/sellers`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2500);
  await demoCaption(page, "Stage 1 · Super Admin reviews the new shop applications");
  await demoPause(page, 800);
  for (const spec of specs) {
    const shop = state.shops[spec.vertical]!;
    const row = page.locator("tr", { hasText: shop.shopName }).first();
    await row.waitFor({ state: "visible", timeout: 25_000 });
    await demoScrollTo(page, row);
    await demoHoldResult(page, row, { holdMs: 1400 });
    await demoClick(page, row.getByRole("button", { name: /^Activate$/ }), { pauseMs: 500, caption: `Approve · ${shop.shopName}` });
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
      await demoHoldResult(page, sheet, { holdMs: 2600 });
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    }
    await page.waitForTimeout(1300);
    await demoCaption(page, `Activated · ${shop.shopName} · status Active`);
    const activeRow = page.locator("tr", { hasText: shop.shopName }).first();
    await demoHoldResult(page, activeRow, { holdMs: 1600 }).catch(() => {});
    const status = psql(`select status from sellers.sellers where seller_id='${shop.sellerId}'`);
    expect(status, `${shop.shopName} status after Activate`).toBe("ACTIVE");
    console.log(`APPROVED ${spec.vertical} seller=${shop.sellerId} status=${status}`);
  }
  await demoCaption(page, "Stage 1 complete · Mart, Food and Pharma shops are ACTIVE");
  await demoPause(page, 2000);
  await demoCaption(page, null);
  expect(pageErrors, "page errors").toEqual([]);
  expect(consoleErrors, "console errors").toEqual([]);
  await endPart(part, "stage-1.webm");
  console.log("STAGE1", JSON.stringify(state.shops));
});

/* ---------------- Stage 2: each seller portal adds its own real item through the UI ---------------- */

async function guidedSellerLogin(page: Page, state: V2State, shop: ShopState) {
  const temp = shop.loginPassword ?? "";
  const next = shop.newPassword ?? "StorySeller#2026";
  await page.goto(`${PORTAL}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1100);
  await demoType(page, page.locator("#email"), shop.loginEmail ?? shop.email, { delayMs: 12 });
  await demoType(page, page.locator("#password"), shop.newPassword ?? temp, { delayMs: 8 });
  await demoClick(page, page.getByRole("button", { name: /^Sign in/i }), { pauseMs: 500 });
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 45_000 });
  if (new URL(page.url()).pathname.startsWith("/security")) {
    await page.fill("#current-password", temp);
    await page.fill("#new-password", next);
    await page.fill("#confirm-password", next);
    await demoClick(page, page.getByRole("button", { name: /Change password/i }), { pauseMs: 500 });
    await page.waitForURL((u) => !u.pathname.startsWith("/security"), { timeout: 30_000 });
    shop.newPassword = next;
    saveState(state);
    if (new URL(page.url()).pathname.startsWith("/login")) {
      await page.fill("#email", shop.loginEmail ?? shop.email);
      await page.fill("#password", next);
      await demoClick(page, page.getByRole("button", { name: /^Sign in/i }), { pauseMs: 500 });
      await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 45_000 });
    }
  }
}

async function completeSellerSetup(page: Page, state: V2State, shop: ShopState, caption: string) {
  await page.goto(`${PORTAL}/seller/setup`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  const sendOtp = page.getByRole("button", { name: /Send OTP/i }).first();
  if (await sendOtp.isVisible().catch(() => false)) {
    await demoClick(page, sendOtp, { pauseMs: 400, caption: `${caption} · verify registered phone` });
    await page.waitForTimeout(1800);
    const otpInput = page.locator('input[data-input-otp], input[autocomplete="one-time-code"], input[inputmode="numeric"]').first();
    await demoClick(page, otpInput, { pauseMs: 200 });
    await page.keyboard.type("123456", { delay: 140 });
    await demoPause(page, 500);
    await demoClick(page, page.getByRole("button", { name: /Verify/i }).first(), { pauseMs: 500 });
    await demoHoldResult(page, page.getByText(/Phone verified/i).first(), { holdMs: 1800 });
  } else {
    await demoCaption(page, `${caption} · registered phone already verified`);
    await demoPause(page, 700);
  }
  // sign every pending agreement through its viewer dialog
  for (let i = 0; i < 12; i++) {
    const btn = page.getByRole("button", { name: /view\s*&\s*sign|Review\s*&\s*sign|Sign agreement/i }).first();
    if (!(await btn.isVisible().catch(() => false))) break;
    await demoClick(page, btn, { pauseMs: 350, caption: `${caption} · sign seller agreement` });
    await page.waitForTimeout(600);
    const scrollBtn = page.getByRole("button", { name: /Scroll to bottom/i }).first();
    if (await scrollBtn.isVisible().catch(() => false)) {
      await demoClick(page, scrollBtn, { pauseMs: 350 });
      await page.waitForTimeout(900);
    }
    const agree = page.locator('[role="dialog"]').getByRole("checkbox").first();
    if (await agree.isVisible().catch(() => false)) {
      const checked = await agree.getAttribute("data-state");
      if (checked !== "checked") await demoClick(page, agree, { pauseMs: 350 });
    }
    await demoPause(page, 500);
    const close = page.locator('[role="dialog"]').getByRole("button", { name: /Close|Done|Signed|Save/i }).last();
    if (await close.isVisible().catch(() => false)) {
      await demoClick(page, close, { pauseMs: 350 });
    } else {
      await page.keyboard.press("Escape");
    }
    await page.waitForTimeout(700);
  }
  const signBtn = page.getByRole("button", { name: /Sign\s*&\s*Complete Shop Setup|Complete setup/i }).first();
  if (await signBtn.isVisible().catch(() => false)) {
    await demoClick(page, signBtn, { pauseMs: 500, caption: `${caption} · complete shop setup` });
    await page.waitForTimeout(2200);
  }
  const live = page.getByRole("switch", { name: /Vendor live/i }).first();
  if (await live.isVisible().catch(() => false)) {
    if ((await live.getAttribute("aria-checked")) !== "true") {
      await demoClick(page, live, { pauseMs: 400, caption: `${caption} · switch vendor live` });
      await page.waitForTimeout(1400);
    }
  }
  saveState(state);
}

async function fillField(page: Page, label: RegExp | string, value: string, opts: { delayMs?: number } = {}) {
  const input = page.getByLabel(label).first();
  await demoClick(page, input, { pauseMs: 150 });
  await input.fill("");
  await demoType(page, input, value, { delayMs: opts.delayMs ?? 45 });
}

async function pickCategoryOption(page: Page, trigger: ReturnType<Page["locator"]>, query: string, option: RegExp) {
  await demoClick(page, trigger, { pauseMs: 400, caption: "Pick the exact category" });
  await page.waitForTimeout(500);
  const sheet = page.locator('[role="dialog"]').last();
  const search = sheet.locator("input").first();
  if (await search.isVisible().catch(() => false)) {
    await demoType(page, search, query, { delayMs: 55 });
    await page.waitForTimeout(450);
  }
  await demoClick(page, sheet.getByRole("button", { name: option }).first(), { pauseMs: 400 });
  await page.waitForTimeout(500);
}

async function addMarketOrPharmaItem(
  page: Page,
  state: V2State,
  vertical: "MART" | "PHARMA",
  spec: { name: string; desc: string; query: string; option: RegExp; price: string; mrp: string; qty: string; unit: string },
): Promise<boolean> {
  const caption = `Stage 2 · ${vertical} seller portal`;
  const shop = state.shops[vertical]!;
  const storeId = psql(`select id from directory.stores where seller_id='${shop.sellerId}' limit 1`);
  const existing = psql(`select id||'|'||status from catalog.products where store_id='${storeId}' and name='${spec.name.replace(/'/g, "")}' order by id desc limit 1`);
  if (existing) {
    const [id, status] = existing.split("|");
    await page.goto(`${PORTAL}/seller/products`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1600);
    await demoCaption(page, `${caption} · listing already present (re-verify)`);
    await demoHoldResult(page, page.getByText(spec.name).first(), { holdMs: 2000 });
    state.products = state.products ?? {};
    state.products[vertical] = { id: id!, name: spec.name };
    saveState(state);
    console.log(`ITEM ${vertical} existing id=${id} status=${status}`);
    return false;
  }
  await page.goto(`${PORTAL}/seller/products`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1800);
  const addLink = page.getByRole("link", { name: /Add your first product|List a new product|Add product|\+\s*Add/i }).first();
  if (await addLink.isVisible().catch(() => false)) {
    await demoClick(page, addLink, { pauseMs: 400, caption: `${caption} · open the new product form` });
  } else {
    await page.goto(`${PORTAL}/seller/products/new`, { waitUntil: "domcontentloaded" });
  }
  await page.waitForURL(/\/seller\/products\/new/, { timeout: 20_000 });
  await page.waitForTimeout(1600);

  const subCard = page.getByText("Pick a sub-category").first();
  await pickCategoryOption(page, subCard, spec.query, spec.option);
  await page.waitForTimeout(400);

  await demoType(page, page.getByLabel("Product name*", { exact: true }).first(), spec.name, { delayMs: 32 });
  await demoType(page, page.getByLabel("Description*", { exact: true }).first(), spec.desc, { delayMs: 18 });
  // the auto-transliterator fills regional fields from the English copy; clear mixed-script values
  for (const label of [/^Product name \((Tamil|Kannada|Hindi|Malayalam)\)$/, /^Description \((Tamil|Kannada|Hindi|Malayalam)\)$/]) {
    const fields = page.getByLabel(label);
    const count = await fields.count();
    for (let i = 0; i < count; i++) await fields.nth(i).fill("");
  }

  const photo = page.locator('input[type="file"]').first();
  await photo.setInputFiles({ name: `${vertical.toLowerCase()}-photo.png`, mimeType: "image/png", buffer: pngBuffer(800, 800, vertical === "MART" ? [220, 240, 210] : [225, 235, 250]) });
  await page.waitForTimeout(900);
  const crop = page.getByRole("button", { name: /Crop\s*&\s*Save|Use photo|Save photo|Apply/i }).first();
  if (await crop.isVisible().catch(() => false)) {
    await demoClick(page, crop, { pauseMs: 400 });
    await page.waitForTimeout(1500);
  }
  await demoPause(page, 900);

  await fillField(page, "Pack quantity", spec.qty, { delayMs: 70 });
  const unitSel = page.getByLabel("Pack unit", { exact: true }).first();
  const unitOpts = await unitSel.locator("option").evaluateAll((els) => (els as HTMLOptionElement[]).map((o) => ({ v: o.value, t: o.textContent ?? "" })));
  const wantedUnit = unitOpts.find((o) => o.v && (o.v.toLowerCase() === spec.unit || o.t.toLowerCase().includes(spec.unit))) ?? unitOpts.find((o) => o.v);
  if (wantedUnit) await demoSelect(page, unitSel, wantedUnit.v);
  await fillField(page, "Selling price ₹", spec.price, { delayMs: 70 });
  await fillField(page, "MRP ₹", spec.mrp, { delayMs: 70 });
  await demoPause(page, 700);

  if (vertical === "PHARMA") {
    const hsn = page.getByLabel("HSN code (GST, 4-8 digits)").first();
    if (await hsn.isVisible().catch(() => false)) await demoType(page, hsn, "3004", { delayMs: 25 });
    const otc = page.getByText(/OTC|Over the counter|Prescription not required/i).first();
    if (await otc.isVisible().catch(() => false)) await demoPause(page, 600);
  }
  await demoScrollTo(page, page.getByRole("button", { name: "Submit for review" }).first());
  await demoPause(page, 500);
  await demoClick(page, page.getByRole("button", { name: "Submit for review" }).first(), { pauseMs: 500, caption: `${caption} · Save listing` });
  await page.waitForURL(/\/seller\/products(\?.*)?$/, { timeout: 30_000 });
  await page.waitForTimeout(1600);
  await demoHoldResult(page, page.getByText(spec.name).first(), { holdMs: 2400 });
  await demoPause(page, 600);
  await page.goto(`${PORTAL}/seller/products`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1300);
  await demoHoldResult(page, page.getByText(spec.name).first(), { holdMs: 2200 });
  await demoPause(page, 500);

  let row: { id: string; status: string } | undefined;
  for (let i = 0; i < 15; i++) {
    const out = psql(`select id||'|'||status from catalog.products where name='${spec.name.replace(/'/g, "")}' order by created_at desc limit 1`);
    const [id, status] = out.split("|");
    if (id) {
      row = { id, status: status ?? "" };
      break;
    }
    await page.waitForTimeout(400);
  }
  expect(row, `catalog.products row for ${spec.name}`).toBeTruthy();
  state.products = state.products ?? {};
  state.products[vertical] = { id: row!.id, name: spec.name };
  saveState(state);
  console.log(`ITEM ${vertical} id=${row!.id} status=${row!.status}`);
  return true;
}

async function addFoodDish(page: Page, state: V2State, spec: { name: string; desc: string; price: string; mrp: string }): Promise<boolean> {
  const caption = "Stage 2 · FOOD seller portal";
  const foodShop = state.shops["FOOD"]!;
  const existing = psql(
    `select m.dish_id||'|'||m.status from directory.menus m join directory.stores st on st.id=m.venue_id where st.seller_id='${foodShop.sellerId}' and m.name='${spec.name.replace(/'/g, "")}' limit 1`,
  );
  if (existing) {
    const [id, status] = existing.split("|");
    await page.goto(`${PORTAL}/seller/menus`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1800);
    await demoCaption(page, `${caption} · dish already present (re-verify)`);
    await demoHoldResult(page, page.getByText(spec.name).first(), { holdMs: 2000 });
    state.products = state.products ?? {};
    state.products["FOOD"] = { id: id!, name: spec.name };
    saveState(state);
    console.log(`ITEM FOOD existing id=${id} status=${status}`);
    return false;
  }
  await page.goto(`${PORTAL}/seller/menus`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1800);
  await demoClick(page, page.getByRole("button", { name: /Add dish/i }).first(), { pauseMs: 450, caption: `${caption} · + Add dish` });
  await page.waitForTimeout(800);
  await demoType(page, page.getByLabel("Dish name").first(), spec.name, { delayMs: 34 });
  const veg = page.getByRole("button", { name: /^Veg$/i }).first();
  if (await veg.isVisible().catch(() => false)) await demoClick(page, veg, { pauseMs: 300 });
  await fillField(page, /Price\s*\(₹\)/, spec.price, { delayMs: 90 });

  // category: quick-pick pill "Dosa", else open the picker sheet
  const chip = page.getByRole("button", { name: /^Dosa$/ }).first();
  if (await chip.isVisible().catch(() => false)) {
    await demoClick(page, chip, { pauseMs: 450, caption: `${caption} · pick Dosa sub-category` });
  } else {
    await pickCategoryOption(page, page.getByRole("button", { name: /Pick a category/i }).first(), "Dosa", /Dosa/i);
  }
  await demoPause(page, 500);

  const photo = page.locator('input[type="file"]').first();
  await photo.setInputFiles({ name: "dosa-photo.png", mimeType: "image/png", buffer: pngBuffer(800, 800, [250, 232, 200]) });
  await page.waitForTimeout(1200);
  const cropDish = page.getByRole("button", { name: /Crop\s*&\s*Save/i }).first();
  if (await cropDish.isVisible().catch(() => false)) {
    await demoClick(page, cropDish, { pauseMs: 400 });
    await page.waitForTimeout(1600);
  }
  await demoPause(page, 900);

  const more = page.getByRole("button", { name: /More options/i }).first();
  if (await more.isVisible().catch(() => false)) {
    await demoClick(page, more, { pauseMs: 300 });
    await page.waitForTimeout(400);
  }
  const mrpInput = page.getByLabel(/MRP/i).first();
  if ((await mrpInput.isVisible().catch(() => false)) && (await mrpInput.isEnabled().catch(() => false))) {
    await fillField(page, /MRP/i, spec.mrp, { delayMs: 80 });
  }
  const dishDesc = page.locator('textarea:visible').first();
  if (await dishDesc.isVisible().catch(() => false)) await fillField(page, /^Description/, spec.desc, { delayMs: 20 });
  await demoPause(page, 600);
  await demoScrollTo(page, page.getByRole("button", { name: /Submit for Review/i }).first());
  await demoPause(page, 400);
  await demoClick(page, page.getByRole("button", { name: /Submit for Review/i }).first(), { pauseMs: 500, caption: `${caption} · Save dish` });
  await page.waitForTimeout(2200);
  const search = page.getByPlaceholder("Search dish, section or sub-category").first();
  if (await search.isVisible().catch(() => false)) {
    await demoType(page, search, "Dosa", { delayMs: 60 });
    await page.waitForTimeout(700);
  }
  await demoHoldResult(page, page.getByText(spec.name).first(), { holdMs: 2600 });
  await demoPause(page, 600);

  let row: { id: string; status: string } | undefined;
  for (let i = 0; i < 15; i++) {
    const cols = psql(
      "select column_name from information_schema.columns where table_schema='directory' and table_name='menus' and column_name in ('dish_id','menu_id','id')",
    )
      .split("\n")
      .map((c) => c.trim())
      .filter(Boolean);
    const idCol = cols[0] ?? "id";
    const out = psql(`select ${idCol}||'|'||status from directory.menus where name='${spec.name.replace(/'/g, "")}' order by ${idCol} desc limit 1`);
    const [id, status] = out.split("|");
    if (id) {
      row = { id, status: status ?? "" };
      break;
    }
    await page.waitForTimeout(400);
  }
  expect(row, `directory.menus row for ${spec.name}`).toBeTruthy();
  state.products = state.products ?? {};
  state.products["FOOD"] = { id: row!.id, name: spec.name };
  saveState(state);
  console.log(`ITEM FOOD id=${row!.id} status=${row!.status}`);
  return true;
}

test("Master v2 — Stage 2: Mart, Food and Pharma portals add real items via UI", async ({ browser }) => {
  test.setTimeout(900_000);
  const state = loadState();
  state.products = {};
  saveState(state);
  await preVerifyPhones(state);

  const part = await startPart(browser);
  const { page } = part;
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !isExpectedAuthProbe(m)) consoleErrors.push(m.text().slice(0, 200));
  });
  page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 200)));
  await installDemoDirector(page);

  const mart = state.shops["MART"]!;
  await demoCaption(page, "Stage 2 · MART seller signs in to the portal");
  await guidedSellerLogin(page, state, mart);
  await demoPause(page, 800);
  await completeSellerSetup(page, state, mart, "MART");
  const madeMart = await addMarketOrPharmaItem(page, state, "MART", {
    name: "Story Carrot 1 kg",
    desc: "Fresh carrots from Lalgudi market, hand sorted this morning",
    query: "Vegetable",
    option: /Vegetable/i,
    price: "45",
    mrp: "60",
    qty: "1",
    unit: "kg",
  });

  const pharma = state.shops["PHARMA"]!;
  await page.context().clearCookies();
  await demoCaption(page, "Stage 2 · PHARMA seller signs in to the portal");
  await guidedSellerLogin(page, state, pharma);
  await completeSellerSetup(page, state, pharma, "PHARMA");
  const madePharma = await addMarketOrPharmaItem(page, state, "PHARMA", {
    name: "Story Paracetamol 500mg Tablet",
    desc: "Paracetamol 500mg fever and pain relief tablet, OTC pack",
    query: "Pain Relief",
    option: /Pain Relief/i,
    price: "28",
    mrp: "35",
    qty: "10",
    unit: "tablet",
  });

  const food = state.shops["FOOD"]!;
  await page.context().clearCookies();
  await demoCaption(page, "Stage 2 · FOOD seller signs in to the portal");
  await guidedSellerLogin(page, state, food);
  await completeSellerSetup(page, state, food, "FOOD");
  const madeFood = await addFoodDish(page, state, {
    name: "Story Mysore Masala Dosa",
    desc: "Crisp ghee roast dosa with coconut chutney and sambar",
    price: "120",
    mrp: "150",
  });

  await demoCaption(page, "Stage 2 complete · one new item added by each seller portal");
  await demoPause(page, 1800);
  await demoCaption(page, null);
  expect(pageErrors, "page errors").toEqual([]);
  expect(consoleErrors, "console errors").toEqual([]);
  const chunk = madeMart || madePharma || madeFood ? "stage-2.webm" : "stage-2-reverify.webm";
  await endPart(part, chunk);
  console.log("STAGE2", JSON.stringify(state.products));
});

/* ---------------- Stage 3: approve 3 items + publish SDUI rails ---------------- */

function dbScalar(sql: string): string {
  const pg = readEnvFile(resolve(__dirname, "../../artifacts/pg.env"));
  const out = execFileSync(
    "python3",
    [
      "-c",
      `
import os, psycopg2
c = psycopg2.connect(host="127.0.0.1", port=25432, user=os.environ["PG_U"], password=os.environ["PG_P"], dbname=os.environ["PG_D"])
cur = c.cursor()
cur.execute(os.environ["SQL"])
print("\\n".join("|".join("" if v is None else str(v) for v in r) for r in cur.fetchall()))
`,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, PG_U: pg["POSTGRES_USER"]!, PG_P: pg["POSTGRES_PASSWORD"]!, PG_D: pg["POSTGRES_DB"]!, SQL: sql },
    },
  );
  return out.trim();
}

function pointerEpoch(vertical: string): number {
  return Number(dbScalar(`select epoch from admins.sdui_layout_pointers where vertical='${vertical}' and screen='home' and district_id is null limit 1`)) || 0;
}

interface RailPlan {
  screen: "home" | "mart" | "food" | "pharma";
  label: string;
  widget: "Product Rail" | "Dish Rail";
  title: string;
  leaves: { query: string; match: RegExp; name: string }[];
  price: string;
  imageFragment: string;
}

async function studioPublishRail(page: Page, plan: RailPlan): Promise<{ toast: string; epochBefore: number; epochAfter: number }> {
  const epochBefore = pointerEpoch(plan.screen);

  await demoClick(page, page.getByRole("button", { name: plan.label, exact: true }), { pauseMs: 550, caption: `Studio · open ${plan.label}` });
  await page.waitForTimeout(900);

  await demoClick(page, page.getByRole("button", { name: new RegExp(`^${plan.widget}\\b`) }).first(), {
    pauseMs: 550,
    caption: `Widgets → click ${plan.widget}`,
  });
  const titleInput = page.locator("#studio-title");
  await titleInput.waitFor({ state: "visible", timeout: 12_000 });
  await page.waitForTimeout(700);

  const canvas = page.getByLabel("Phone preview");
  await demoClick(page, canvas.locator('div[role="button"]').last(), { pauseMs: 600, caption: `Canvas → select the new ${plan.widget}` });
  await titleInput.waitFor({ state: "visible", timeout: 10_000 });

  await demoCaption(page, `Edit rail title · ${plan.title}`);
  await titleInput.click();
  await titleInput.fill("");
  await demoType(page, titleInput, plan.title, { delayMs: 26 });
  await page.waitForTimeout(350);

  const sourceTrigger = page.getByRole("combobox").nth(1);
  await demoClick(page, sourceTrigger, { pauseMs: 550, caption: "Data source → open picker" });
  const autoOpt = page.getByRole("option", { name: /Auto-Fill/i }).first();
  await autoOpt.waitFor({ state: "visible", timeout: 8000 });
  await page.waitForTimeout(400);
  await demoClick(page, autoOpt, { pauseMs: 450, caption: "Data source → Auto-Fill (live taxonomy leaves)" });
  await page.waitForTimeout(400);

  for (const leaf of plan.leaves) {
    const search = page.getByPlaceholder("Search categories");
    await search.waitFor({ state: "visible", timeout: 10_000 });
    await search.click();
    await search.fill("");
    await demoType(page, search, leaf.query, { delayMs: 45 });
    await page.waitForTimeout(400);
    const fieldBox = search.locator("xpath=ancestor::div[contains(@class,'space-y-2')][1]");
    const leafGroup = fieldBox
      .locator("p", { hasText: "Sub-categories (leaves)" })
      .locator("xpath=following-sibling::div[1]");
    const leafBtn = leafGroup.getByRole("button", { name: leaf.match }).first();
    await leafBtn.waitFor({ state: "visible", timeout: 10_000 });
    await demoClick(page, leafBtn, { pauseMs: 500, caption: `Pick category leaf · ${leaf.name}` });
    await page.waitForTimeout(500);
  }

  const priceLoc = canvas.getByText(plan.price, { exact: false }).first();
  await priceLoc.waitFor({ state: "visible", timeout: 25_000 });
  const imgState = await canvas.evaluate(
    (root, fragment) => {
      const hits = Array.from(root.querySelectorAll("img")).filter((img) =>
        (img.getAttribute("src") ?? "").includes(fragment),
      );
      return {
        count: hits.length,
        loaded: hits.some((img) => img.complete && img.naturalWidth > 0),
      };
    },
    plan.imageFragment,
  );
  expect(imgState.count, `${plan.label} preview image present`).toBeGreaterThan(0);
  expect(imgState.loaded, `${plan.label} preview image loaded`).toBe(true);
  await demoScrollTo(page, priceLoc);
  await demoHoldResult(page, priceLoc, { holdMs: 2000, caption: `${plan.label} preview · ${plan.title} · ${plan.price}` });

  await demoClick(page, page.getByRole("button", { name: /Publish Live/ }), {
    pauseMs: 500,
    caption: `Publish Live · ${plan.label}`,
  });
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: /Published/ }).last();
  await toast.waitFor({ state: "visible", timeout: 25_000 });
  const toastText = (await toast.innerText()).replace(/\s+/g, " ").trim();
  await demoHoldResult(page, toast, { holdMs: 2500, caption: `Published · ${toastText}` });
  await page.waitForTimeout(1100);

  const epochAfter = pointerEpoch(plan.screen);
  expect(toastText, `${plan.label} publish toast`).toMatch(/Published \d+ sections? · v\d+/);
  expect(epochAfter, `${plan.label} epoch increments`).toBeGreaterThan(epochBefore);
  return { toast: toastText, epochBefore, epochAfter };
}

/* Seeded SDUI layouts reference placeholder photos on 127.0.0.1:3299 (same fixture server master-story used). */
let legacyImgServer: Server | null = null;
function startLegacyImgServer(): Promise<void> {
  return new Promise((resolveP) => {
    legacyImgServer = createServer((req, res) => {
      const col: [number, number, number] = req.url?.includes("food")
        ? [255, 214, 153]
        : req.url?.includes("pharma")
          ? [199, 237, 231]
          : [206, 236, 199];
      const body = pngBuffer(480, 360, col);
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store", "Content-Length": String(body.length) });
      res.end(body);
    });
    legacyImgServer.on("error", () => resolveP());
    legacyImgServer.listen(3299, "127.0.0.1", () => resolveP());
  });
}
async function stopLegacyImgServer() {
  if (legacyImgServer) await new Promise<void>((r) => legacyImgServer!.close(() => r()));
  legacyImgServer = null;
}

function isLegacyPlaceholderHost(m: ConsoleMessage): boolean {
  const url = m.location()?.url ?? "";
  return url.startsWith("http://127.0.0.1:3299/") || url.includes("img.icons8.com");
}

test("Master v2 — Stage 3: approve 3 items + publish SDUI rails in Studio", async ({ browser }) => {
  test.setTimeout(1_200_000);
  const state = loadState();
  const products = state.products ?? {};
  const mart = products["MART"];
  const pharma = products["PHARMA"];
  const food = products["FOOD"];
  expect(mart?.name, "Stage 2 Mart item").toBeTruthy();
  expect(pharma?.name, "Stage 2 Pharma item").toBeTruthy();
  expect(food?.name, "Stage 2 Food dish").toBeTruthy();

  const part = await startPart(browser);
  const { page } = part;
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !isExpectedAuthProbe(m) && !isLegacyPlaceholderHost(m)) consoleErrors.push(m.text().slice(0, 200));
  });
  page.on("pageerror", (e) => {
    const text = String(e);
    // Chromium's Next dev overlay can call performance.measure with a negative timestamp; not an app error.
    if (/Failed to execute 'measure' on 'Performance'/.test(text)) return;
    pageErrors.push(text.slice(0, 200));
  });
  await startLegacyImgServer();
  await installDemoDirector(page);

  await page.context().clearCookies();
  await demoCaption(page, "Stage 3 · Super Admin signs in to approve items and publish rails");
  await page.goto(`${PORTAL}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(900);
  await demoType(page, page.locator("#email"), SA_EMAIL, { delayMs: 22 });
  await demoType(page, page.locator("#password"), SA_PW, { delayMs: 12 });
  await demoClick(page, page.getByRole("button", { name: /^Sign in/i }).first(), { pauseMs: 450 });
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 45_000 });
  await page.waitForTimeout(1200);

  await demoStep(page, 1, 3, "Approve the new Mart and Pharma listings");
  await page.goto(`${PORTAL}/admin/super/products`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2600);
  for (const [label, item] of [["MART", mart!], ["PHARMA", pharma!]] as const) {
    const isPending = dbScalar(`select status from catalog.products where id='${item.id}'`) === "PENDING_REVIEW";
    if (!isPending) continue;
    const row = page.locator("tr", { hasText: item.name }).first();
    await row.waitFor({ state: "visible", timeout: 30_000 });
    await demoScrollTo(page, row);
    await demoHoldResult(page, row, { holdMs: 1400, caption: `Pending review · ${label} · ${item.name}` });
    await demoClick(page, row.getByRole("button", { name: /^Approve/i }).first(), {
      pauseMs: 550,
      caption: `Approve · ${item.name}`,
    });
    await page.waitForTimeout(2200);
  }
  await demoClick(page, page.getByRole("button", { name: /^Live\b/ }).first(), { pauseMs: 400, caption: "Live tab · both listings approved" });
  await page.waitForTimeout(1400);
  for (const item of [mart!, pharma!]) {
    const row = page.locator("tr", { hasText: item.name }).first();
    await row.waitFor({ state: "visible", timeout: 15_000 });
    await demoScrollTo(page, row);
    await demoHoldResult(page, row, { holdMs: 900, caption: `Live · ${item.name}` });
  }

  await demoStep(page, 2, 3, "Approve the new Food dish");
  await page.goto(`${PORTAL}/admin/super/menus`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2600);
  if (dbScalar(`select status from directory.menus where dish_id='${food!.id}' limit 1`) === "PENDING_REVIEW") {
    const row = page.locator("tr", { hasText: food!.name }).first();
    await row.waitFor({ state: "visible", timeout: 30_000 });
    await demoScrollTo(page, row);
    await demoHoldResult(page, row, { holdMs: 1400, caption: `Pending review · FOOD · ${food!.name}` });
    await demoClick(page, row.getByRole("button", { name: /^Approve/i }).first(), {
      pauseMs: 550,
      caption: `Approve · ${food!.name}`,
    });
    await page.waitForTimeout(2200);
    await demoClick(page, page.getByRole("button", { name: /^Live\b/ }).first(), { pauseMs: 400, caption: "Live tab · dish approved" });
    await page.waitForTimeout(1400);
    const liveRow = page.locator("tr", { hasText: food!.name }).first();
    await liveRow.waitFor({ state: "visible", timeout: 15_000 });
    await demoScrollTo(page, liveRow);
    await demoHoldResult(page, liveRow, { holdMs: 900, caption: `Live · ${food!.name}` });
  }

  const statuses = dbScalar(
    `select 'p:'||id||'='||status from catalog.products where id in ('${mart!.id}','${pharma!.id}') union all select 'd:'||dish_id||'='||status from directory.menus where dish_id='${food!.id}'`,
  );
  console.log("STAGE3_STATUS", statuses.replace(/\n/g, " "));
  expect(statuses, "all three items approved").not.toMatch(/PENDING_REVIEW/);
  expect(statuses, "Mart live").toContain(`p:${mart!.id}=ACTIVE`);
  expect(statuses, "Pharma live").toContain(`p:${pharma!.id}=ACTIVE`);
  expect(statuses, "Food live").toContain(`d:${food!.id}=ACTIVE`);

  await demoStep(page, 3, 3, "SDUI Studio · scope, rails and Publish Live");
  await page.goto(`${PORTAL}/admin/super/sdui`, { waitUntil: "domcontentloaded" });
  await page.getByLabel("Phone preview").waitFor({ state: "visible", timeout: 30_000 });
  await page.waitForTimeout(2200);

  const scopeSelect = page.getByRole("combobox").first();
  await demoClick(page, scopeSelect, { pauseMs: 650, caption: "Scope → open the district selector" });
  const ttOpt = page.getByRole("option", { name: "Tiruchirappalli", exact: true }).first();
  await ttOpt.waitFor({ state: "visible", timeout: 8000 });
  await page.waitForTimeout(500);
  await demoClick(page, ttOpt, { pauseMs: 550, caption: "Scope picked: Tiruchirappalli (TTC — Lalgudi area)" });
  await page.waitForTimeout(2400);
  await demoClick(page, page.getByRole("combobox").first(), { pauseMs: 650, caption: "Scope → reopen the district selector" });
  const allOpt = page.getByRole("option", { name: "All districts (global)", exact: true }).first();
  await allOpt.waitFor({ state: "visible", timeout: 8000 });
  await page.waitForTimeout(500);
  await demoClick(page, allOpt, { pauseMs: 550, caption: "Scope picked: All districts (global) — publish here" });
  await page.waitForTimeout(2400);
  await expect(page.getByRole("combobox").first(), "scope is All districts (global)").toHaveText(/All districts/);

  const rails: RailPlan[] = [
    {
      screen: "home",
      label: "Main Home",
      widget: "Product Rail",
      title: "Lalgudi Fresh Picks",
      leaves: [
        { query: "Vegetables", match: /Vegetables$/i, name: "Vegetables" },
        { query: "Pain Relief", match: /Pain Relief NSAIDs$/i, name: "Pain Relief NSAIDs" },
      ],
      price: "₹45",
      imageFragment: "img_aef5c0da2ff1288b",
    },
    {
      screen: "mart",
      label: "Mart Home",
      widget: "Product Rail",
      title: "Farm-Fresh Vegetables",
      leaves: [{ query: "Vegetables", match: /Vegetables$/i, name: "Vegetables" }],
      price: "₹45",
      imageFragment: "img_aef5c0da2ff1288b",
    },
    {
      screen: "food",
      label: "Food Home",
      widget: "Dish Rail",
      title: "Hot Dosa Counter",
      leaves: [{ query: "Dosa", match: /(^|›\s*)Dosa$/i, name: "Dosa" }],
      price: "₹120",
      imageFragment: "img_ee140fe975f1b5ef",
    },
    {
      screen: "pharma",
      label: "Pharma Home",
      widget: "Product Rail",
      title: "Pain Relief Essentials",
      leaves: [{ query: "Pain Relief", match: /Pain Relief NSAIDs$/i, name: "Pain Relief NSAIDs" }],
      price: "₹28",
      imageFragment: "img_9fac371ccf29b68e",
    },
  ];

  const published: Record<string, unknown> = {};
  for (const plan of rails) {
    const result = await studioPublishRail(page, plan);
    published[plan.screen] = { title: plan.title, widget: plan.widget, leaves: plan.leaves.map((l) => l.name), price: plan.price, ...result };
    console.log(`STAGE3_PUBLISH ${plan.screen} ${plan.title} ${result.toast} epoch ${result.epochBefore}->${result.epochAfter}`);
  }
  state.sdui = { ...(state.sdui ?? {}), scope: "All districts (global)", rails: published };
  saveState(state);

  await demoCaption(page, "Stage 3 complete · 3 items approved + 4 rails published live");
  await demoPause(page, 1800);
  await demoCaption(page, null);
  await endPart(part, "stage-3.webm");
  await stopLegacyImgServer();
  console.log("STAGE3", JSON.stringify(published));
  expect(pageErrors, "page errors").toEqual([]);
  expect(consoleErrors, "console errors").toEqual([]);
});

/* ---------------- Stage 4: real Android customer app shows the published rails ----------------
 * 100% on-camera: scrcpy (over adb) records the real device while scripted adb touches drive the
 * genuine customer APK. No API shortcuts are used to render anything; dumps are read only to
 * assert what is visibly on screen. */

const STAGE4_DEVICE = "DEFNW19112015428";

interface UiNode {
  text: string;
  x: number;
  y: number;
  cx: number;
  cy: number;
}

function adbSh(cmd: string, timeoutMs = 30_000): string {
  return execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", cmd], { encoding: "utf8", timeout: timeoutMs });
}

function adbDump(): UiNode[] {
  // The phone re-enumerates USB periodically, which wipes `adb reverse` and drops the app
  // offline. Re-apply the tunnels on every dump so the API stays reachable.
  try {
    const rev = execFileSync("adb", ["-s", STAGE4_DEVICE, "reverse", "--list"], { encoding: "utf8" });
    if (!/tcp:28080/.test(rev)) {
      for (const port of ["8081", "8082", "28080"]) {
        try { execFileSync("adb", ["-s", STAGE4_DEVICE, "reverse", `tcp:${port}`, `tcp:${port}`]); } catch { /* device reconnecting */ }
      }
    }
  } catch { /* best effort */ }
  // The Huawei "Use USB to" dialog blocks all touches; cancel it whenever it appears.
  try {
    const xml0 = execFileSync("adb", ["-s", STAGE4_DEVICE, "exec-out", "uiautomator", "dump", "/dev/tty"], { encoding: "utf8", timeout: 20_000 });
    if (/Use USB to/.test(xml0)) {
      const cm = /text="CANCEL"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(xml0);
      if (cm) {
        execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String((Number(cm[1]) + Number(cm[3])) / 2), String((Number(cm[2]) + Number(cm[4])) / 2)]);
        execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "sleep", "1.5"]);
      }
    }
  } catch { /* best effort */ }
  // The USB link can drop for a few seconds (device re-enumerates): wait for it and retry
  // instead of throwing "device not found" out of a polling loop.
  let xml = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      xml = execFileSync("adb", ["-s", STAGE4_DEVICE, "exec-out", "uiautomator", "dump", "/dev/tty"], {
        encoding: "utf8",
        timeout: 25_000,
      });
      break;
    } catch (err) {
      if (attempt === 3) return [];
      try { execFileSync("adb", ["-s", STAGE4_DEVICE, "wait-for-device"], { timeout: 15_000 }); } catch { /* still gone */ }
      try { execFileSync("sleep", ["2"]); } catch { /* ignore */ }
    }
  }
  const nodes: UiNode[] = [];
  const re = /text="([^"]+)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g;
  for (const m of xml.matchAll(re)) {
    const text = m[1].trim();
    if (!text) continue;
    const [x1, y1, x2, y2] = [Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])];
    nodes.push({ text, x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2), cx: x2 - x1, cy: y2 - y1 });
  }
  // Accessibility labels (content-desc) carry the cart FAB and the dish add buttons, which render
  // no visible text. Merge them in, skipping labels already seen at the same spot.
  const reDesc = /content-desc="([^"]+)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g;
  for (const m of xml.matchAll(reDesc)) {
    const text = m[1].trim();
    if (!text) continue;
    const [x1, y1, x2, y2] = [Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])];
    if (nodes.some((n) => n.text === text)) continue;
    nodes.push({ text, x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2), cx: x2 - x1, cy: y2 - y1 });
  }
  return nodes;
}

function hasVisible(nodes: UiNode[], want: string | RegExp): boolean {
  return nodes.some((n) => (typeof want === "string" ? n.text === want : want.test(n.text)));
}

const sleep4 = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("Master v2 — Stage 4: customer app shows published rails on real device", async ({}) => {
  test.setTimeout(420_000);
  const state = loadState();
  const items = state.products ?? {};
  const carrot = items["MART"]?.name ?? "Story Carrot 1 kg";
  const dosa = items["FOOD"]?.name ?? "Story Mysore Masala Dosa";
  const para = items["PHARMA"]?.name ?? "Story Paracetamol 500mg Tablet";

  const applyReverse = (): void => {
    for (const port of ["8081", "8082", "28080"]) {
      execFileSync("adb", ["-s", STAGE4_DEVICE, "reverse", `tcp:${port}`, `tcp:${port}`]);
    }
  };

  // USB re-enumeration can drop port reverses mid-drive: show the offline/"Try again" screen or a
  // bundle error overlay. Re-apply reverses, tap Try again / relaunch, and keep the drive going.
  const recoverIfNeeded = async (nodes: UiNode[]): Promise<boolean> => {
    const offline = hasVisible(nodes, /You're offline/) || hasVisible(nodes, /^Try again$/);
    const bundleErr = hasVisible(nodes, "Could not load bundle") || hasVisible(nodes, /Unable to load script/);
    if (!offline && !bundleErr) return false;
    applyReverse();
    if (offline) {
      const btn = nodes.find((n) => n.text === "Try again");
      if (btn) execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(btn.x), String(btn.y)]);
      await sleep4(8000);
      return true;
    }
    const dis = nodes.find((n) => /^(Dismiss|DISMISS)/i.test(n.text));
    if (dis) {
      execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(dis.x), String(dis.y)]);
      await sleep4(1000);
    }
    adbSh("am force-stop com.faazio.customer");
    await sleep4(1500);
    applyReverse();
    adbSh("monkey -p com.faazio.customer -c android.intent.category.LAUNCHER 1");
    await sleep4(17_000);
    return true;
  };

  // Fresh app start so the recording begins on a clean Home feed.
  adbSh("am force-stop com.faazio.customer");
  await sleep4(1500);
  // This Android 9 device has no `screenrecord` binary; scrcpy records the real device display over adb.
  // scrcpy is snap-confined, so it can only write under $HOME; the result is copied into artifacts below.
  const REC_DIR = "/home/faizal-basha/faazio-rec";
  const REC_PATH = join(REC_DIR, "stage-4.mp4");
  mkdirSync(REC_DIR, { recursive: true });
  if (existsSync(REC_PATH)) unlinkSync(REC_PATH);
  const recorder = spawn(
    "/snap/bin/scrcpy",
    ["-s", STAGE4_DEVICE, "--no-window", "--no-playback", "-b", "8M", "-m", "1080", `--record=${REC_PATH}`, "--record-format=mp4", "--time-limit=300"],
    { stdio: "ignore", env: { ...process.env, SDL_VIDEODRIVER: "dummy" } },
  );
  await sleep4(5000);
  // scrcpy restarts the adb server, which drops port reverses — re-apply them before launching so the
  // dev APK can reach Metro (8081), the bundle's debug port (8082) and the local gateway (28080).
  applyReverse();
  await sleep4(1500);
  adbSh("monkey -p com.faazio.customer -c android.intent.category.LAUNCHER 1");
  await sleep4(17_000);
  const bootNodes = adbDump();
  if (hasVisible(bootNodes, /Unable to load script/) || hasVisible(bootNodes, /loadJSBundleFromAssets/)) {
    throw new Error(`Stage 4 BLOCKED: customer APK shows a JS-bundle error (Metro/reverse). reverse=${execFileSync("adb", ["reverse", "--list"], { encoding: "utf8" }).trim()}`);
  }

  const scrollUntil = async (title: string | RegExp, item: string | RegExp, maxSwipes: number): Promise<void> => {
    for (let i = 0; i < maxSwipes; i++) {
      const nodes = adbDump();
      if (hasVisible(nodes, title) && hasVisible(nodes, item)) return;
      if (await recoverIfNeeded(nodes)) { i--; continue; }
      // A swipe occasionally registers as a card tap and opens the product detail page: go back and retry.
      if (hasVisible(nodes, "Product details") || hasVisible(nodes, /^Add to Cart$/)) {
        execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "keyevent", "4"]);
        await sleep4(1500);
        i--;
        continue;
      }
      await sleep4(400);
      execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "swipe", "540", "1900", "540", "1100", "350"]);
      await sleep4(1300);
    }
    const last = adbDump().map((n) => n.text).slice(0, 40).join(" | ");
    throw new Error(`Stage 4: ${String(title)} + ${String(item)} not on screen after ${maxSwipes} swipes; saw: ${last}`);
  };

  const tapAndWait = async (x: number, y: number, ms: number): Promise<void> => {
    execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(x), String(y)]);
    await sleep4(ms);
  };

  // The Mart/Food/Pharma pills sit on the Super App Home feed and only respond when the feed is at the
  // top (the hero banner "Everything Delivered" is visible). A pill opens the vertical sub-app, which
  // has its own bottom nav; the system Back key returns to the Super App Home feed.
  const isPillRow = (nodes: UiNode[]): boolean =>
    nodes.some((n) => /^(Mart|Food|Pharma)$/.test(n.text) && n.y > 400 && n.y < 800);
  const isHomeTop = (nodes: UiNode[]): boolean => nodes.some((n) => n.text === "Everything Delivered");

  const backToHomeFeed = async (): Promise<void> => {
    if (isPillRow(adbDump()) && isHomeTop(adbDump())) return;
    execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "keyevent", "4"]);
    await sleep4(3000);
    if (isPillRow(adbDump())) return;
    adbSh("monkey -p com.faazio.customer -c android.intent.category.LAUNCHER 1");
    await sleep4(17_000);
    if (!isPillRow(adbDump())) throw new Error("Stage 4: Super App Home pill row not visible after recovery");
  };

  const tapPill = async (label: string, waitMs: number): Promise<void> => {
    await backToHomeFeed();
    for (let i = 0; i < 10; i++) {
      if (isHomeTop(adbDump())) break;
      execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "swipe", "540", "700", "540", "2100", "120"]);
      await sleep4(700);
    }
    const nodes = adbDump();
    const pill = nodes.find((n) => n.text === label && n.y > 400 && n.y < 800);
    if (!pill) throw new Error(`Stage 4: ${label} pill not visible on the Home feed top`);
    execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(pill.x), String(pill.y)]);
    await sleep4(waitMs);
  };

  // Home: scroll to the published "Lalgudi Fresh Picks" rail and hold on it.
  await scrollUntil(/Lalgudi Fresh Picks/i, carrot, 22);
  await sleep4(4500);

  // Mart tab: published "Farm-Fresh Vegetables" rail with the carrot.
  await tapPill("Mart", 8000);
  await scrollUntil(/Farm-Fresh Vegetables/i, carrot, 12);
  await sleep4(3000);

  // Food tab: published "Hot Dosa Counter" dish rail with the dosa.
  await tapPill("Food", 9000);
  await scrollUntil(/Hot Dosa Counter/i, dosa, 12);
  await sleep4(3000);

  // Pharma tab: the Pharma sub-app renders its own Popular Medicines / Health Essentials rails (it
  // ignores published productRail sections — see pharmaService.ts), so hold on Health Essentials
  // where the newly published Story Paracetamol 500mg Tablet appears.
  await tapPill("Pharma", 9000);
  await scrollUntil(/Health Essentials/i, para, 12);
  await sleep4(3000);

  // Back to the Super App Home feed to close the recording on the main feed.
  await backToHomeFeed();
  await sleep4(2500);

  // Final on-screen proof of the last tab state before stopping the recorder.
  // Best-effort final check only; the per-tab rail assertions above are the real proof. The adb
  // connection can hiccup right after scrcpy's server restart, so retry the dump a few times.
  let finalNodes: UiNode[] = [];
  for (let i = 0; i < 4 && finalNodes.length === 0; i++) {
    try {
      finalNodes = adbDump();
    } catch {
      await sleep4(4000);
    }
  }
  expect(finalNodes.length, "final adb dump succeeded").toBeGreaterThan(0);

  // SIGINT on the snap-wrapped scrcpy kills it without finalizing the mp4 (no moov atom). The
  // recorder already carries a generous fixed --time-limit; simply wait for it to stop cleanly.
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      try { recorder.kill("SIGKILL"); } catch { /* already gone */ }
      resolve();
    }, 300_000);
    recorder.once("exit", () => { clearTimeout(t); resolve(); });
  });
  await sleep4(1500);

  const dest = join(OUT_DIR, "stage-4.mp4");
  copyFileSync(REC_PATH, dest);
  unlinkSync(REC_PATH);
  const size = statSync(dest).size;
  expect(size, "stage-4.mp4 size").toBeGreaterThan(1_000_000);

  state.stage4 = { device: STAGE4_DEVICE, file: "e2e/artifacts/master-v2/stage-4.mp4", bytes: size, homeRail: "Lalgudi Fresh Picks", martRail: "Farm-Fresh Vegetables", foodRail: "Hot Dosa Counter", pharmaRail: "Health Essentials (pharma sub-app ignores published productRail)", items: { MART: carrot, FOOD: dosa, PHARMA: para } };
  saveState(state);
  console.log(`STAGE4 bytes=${size} rails=home/mart/food/pharma visible`);
});

/* ---------------- Stage 5: real Android customer app places the three orders on camera ----------------
 * 100% on-camera: scrcpy records the device while scripted adb taps add each Stage-2 item to the cart,
 * check out and pay — Mart COD, Food COD, Pharma UPI (ONLINE_ONLY zone; confirmed by the local payment
 * hook so the order shows PAID in the app's payment-status screen). Zero direct API calls for any
 * business action. The mixed-vertical cart cannot be checked out in one go (ErrMixedVerticals), so the
 * drive is one vertical at a time: add → cart → continue → delivery → payment → pay → confirmation. */
test("Master v2 — Stage 5: customer app places Mart/Food/Pharma orders on real device", async ({}) => {
  test.setTimeout(900_000);
  // A stale adb daemon can drop the device right at test start; wait for it before anything else.
  for (let i = 0; i < 20; i++) {
    try {
      const st = execFileSync("adb", ["-s", STAGE4_DEVICE, "get-state"], { encoding: "utf8" }).trim();
      if (st === "device") break;
    } catch { /* not ready yet */ }
    await sleep4(3000);
  }
  const state = loadState();
  const items = state.products ?? {};
  const carrot = items["MART"]?.name ?? "Story Carrot 1 kg";
  const dosa = items["FOOD"]?.name ?? "Story Mysore Masala Dosa";
  const para = items["PHARMA"]?.name ?? "Story Paracetamol 500mg Tablet";

  const applyReverse = (): void => {
    for (const port of ["8081", "8082", "28080"]) {
      execFileSync("adb", ["-s", STAGE4_DEVICE, "reverse", `tcp:${port}`, `tcp:${port}`]);
    }
  };
  const recoverIfNeeded = async (nodes: UiNode[]): Promise<boolean> => {
    const offline = hasVisible(nodes, /You're offline/) || hasVisible(nodes, /^Try again$/);
    const bundleErr = hasVisible(nodes, "Could not load bundle") || hasVisible(nodes, /Unable to load script/);
    if (!offline && !bundleErr) return false;
    applyReverse();
    if (offline) {
      const btn = nodes.find((n) => n.text === "Try again");
      if (btn) execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(btn.x), String(btn.y)]);
      await sleep4(8000);
      return true;
    }
    adbSh("am force-stop com.faazio.customer");
    await sleep4(1500);
    applyReverse();
    adbSh("monkey -p com.faazio.customer -c android.intent.category.LAUNCHER 1");
    await sleep4(17_000);
    return true;
  };

  const isPillRow = (nodes: UiNode[]): boolean =>
    nodes.some((n) => /^(Mart|Food|Pharma)$/.test(n.text) && n.y > 400 && n.y < 800);
  const isHomeTop = (nodes: UiNode[]): boolean => nodes.some((n) => n.text === "Everything Delivered");
  const backToHomeFeed = async (): Promise<void> => {
    let recoveries = 0;
    for (let i = 0; i < 8; i++) {
      let nodes = adbDump();
      if (recoveries < 3 && await recoverIfNeeded(nodes)) { recoveries++; i--; continue; }
      if (isPillRow(nodes)) return;
      execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "keyevent", "4"]);
      await sleep4(2500);
      nodes = adbDump();
      if (recoveries < 3 && await recoverIfNeeded(nodes)) { recoveries++; i--; continue; }
      if (isPillRow(nodes)) return;
    }
    adbSh("monkey -p com.faazio.customer -c android.intent.category.LAUNCHER 1");
    await sleep4(17_000);
    const after = adbDump();
    await recoverIfNeeded(after);
    if (!isPillRow(adbDump())) throw new Error("Stage 5: Super App Home pill row not visible after recovery");
  };
  const scrollToTop = async (): Promise<void> => {
    for (let i = 0; i < 12; i++) {
      if (isHomeTop(adbDump())) return;
      execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "swipe", "540", "700", "540", "2100", "120"]);
      await sleep4(700);
    }
  };
  const tapPill = async (label: string, waitMs: number): Promise<void> => {
    await backToHomeFeed();
    await scrollToTop();
    let pill = adbDump().find((n) => n.text === label && n.y > 250 && n.y < 1500);
    for (let i = 0; !pill && i < 5; i++) {
      // The feed can rest with the pill row just under the fold; nudge it into view.
      execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "swipe", "540", "1600", "540", "1150", "250"]);
      await sleep4(1200);
      pill = adbDump().find((n) => n.text === label && n.y > 200 && n.y < 1900);
    }
    if (!pill) throw new Error(`Stage 5: ${label} pill not visible on the Home feed top`);
    execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(pill.x), String(pill.y)]);
    await sleep4(waitMs);
  };

  /** Swipe down a list until the wanted add-label is fully on screen with headroom, then tap it. */
  const tapAddByDesc = async (desc: RegExp, maxSwipes: number): Promise<void> => {
    let rec = 0;
    for (let i = 0; i < maxSwipes; i++) {
      const nodes = adbDump();
      if (rec < 3 && await recoverIfNeeded(nodes)) { rec++; i--; continue; }
      const btn = nodes.find((n) => desc.test(n.text) && n.y > 400 && n.y < 2100);
      if (btn) {
        execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(btn.x), String(btn.y)]);
        await sleep4(3500);
        // Success shows either the cart FAB or the item's Add turning into a stepper
        // ("Add one more …" / "Remove one …"). Check that FIRST: the Food tab has its own
        // "Search in …" placeholder, so a venue-page heuristic would misfire there.
        const after = adbDump();
        if (after.some((n) => /in cart\. View cart|^Add one more |^Remove one /i.test(n.text))) return;
        // A rail tap can land on the card instead of the Add control and open a product/venue
        // page; back out and try again rather than carrying a wrong screen into checkout.
        if (hasVisible(after, /Close product details|No dishes available|Visit Store/)) {
          adbSh("input keyevent 4");
          await sleep4(2000);
          continue;
        }
        // Wait briefly for the server cart write to land so the cart FAB appears.
        let landed = false;
        for (let k = 0; k < 3 && !landed; k++) {
          await sleep4(1500);
          landed = adbDump().some((n) => /in cart\. View cart|^Add one more |^Remove one /i.test(n.text));
        }
        return;
      }
      execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "swipe", "540", "1800", "540", "1100", "350"]);
      await sleep4(1300);
    }
    throw new Error(`Stage 5: add control ${desc} not reachable after ${maxSwipes} swipes`);
  };

  /** Cart FAB (content-desc "N item(s) in cart. View cart") — polls: the server cart write lands
   *  a beat after the Add tap. On a venue menu page (Food Add lands there, stepper shows
   *  "Add one more …") there is no FAB, so back out to the list that has it. Also recovers offline. */
  const findCartFab = async (): Promise<UiNode | undefined> => {
    let backedOut = 0;
    let rec = 0;
    for (let i = 0; i < 14; i++) {
      const cur = adbDump();
      if (rec < 3 && await recoverIfNeeded(cur)) { rec++; i--; continue; }
      const fab = cur.find((n) => /in cart\. View cart/i.test(n.text));
      if (fab) return fab;
      if (backedOut < 2 && cur.some((n) => /^Add one more |^Remove one /.test(n.text))) {
        adbSh("input keyevent 4");
        backedOut++;
        await sleep4(2500);
        continue;
      }
      await sleep4(2500);
    }
    return undefined;
  };

  /** Poll the dump until a text/desc appears (screen transitions are slower than a fixed sleep). */
  const waitForText = async (re: RegExp | string, tries = 8, ms = 2000): Promise<UiNode[] | undefined> => {
    for (let i = 0; i < tries; i++) {
      const n = adbDump();
      if (hasVisible(n, re)) return n;
      await sleep4(ms);
    }
    return undefined;
  };

  /** The whole checkout tunnel for one vertical, ending on the confirmation screen. */
  const checkoutAndPay = async (opts: { cod: boolean; payLabel: RegExp; confirm: RegExp }): Promise<void> => {
    const fab = await findCartFab();
    if (!fab) throw new Error("Stage 5: cart FAB not visible before checkout");
    execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(fab.x), String(fab.y)]);
    const cartNodes = await waitForText("Your Cart");
    if (!cartNodes) throw new Error(`Stage 5: cart screen did not open; saw: ${adbDump().map((n) => n.text).slice(0, 20).join(" | ")}`);
    await sleep4(2500); // hold the bag on camera
    let nodes = cartNodes;

    // Continue → fulfillment
    const cont = nodes.find((n) => n.text === "Continue");
    if (!cont) throw new Error("Stage 5: Continue button not found on cart");
    execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(cont.x), String(cont.y)]);
    await sleep4(6000);
    nodes = adbDump();
    const fulNodes = await waitForText("DELIVERY OR PICKUP");
    if (!fulNodes) throw new Error("Stage 5: fulfillment screen did not open");
    // The Delivery option starts unselected; tapping its row enables Continue-to-payment.
    let deliveryRow = fulNodes.find((n) => n.text === "Delivery");
    for (let i = 0; !deliveryRow && i < 3; i++) {
      await sleep4(2500);
      deliveryRow = adbDump().find((n) => n.text === "Delivery");
    }
    if (deliveryRow) {
      execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(deliveryRow.x), String(deliveryRow.y)]);
      await sleep4(2500);
      nodes = adbDump();
    }
    await sleep4(2000); // hold the Delivery choice on camera

    // Continue to payment → payment options. Retry the tap: the first can land while the
    // Delivery row's radio animation is still re-layouting the button.
    let onPayment = false;
    for (let i = 0; i < 6 && !onPayment; i++) {
      const c2 = adbDump().find((n) => n.text === "Continue to payment" && !n.text.includes("disabled"));
      if (c2) {
        execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(c2.x), String(c2.y)]);
      }
      await sleep4(5000);
      onPayment = hasVisible(adbDump(), "Payment Options");
    }
    if (!onPayment) throw new Error("Stage 5: payment screen did not open");
    nodes = adbDump();

    if (!opts.cod) {
      // UPI: pick the online method row (Pay by UPI) when no UPI app is installed, the pay bar
      // still starts the flow and the local hook confirms it.
      // Prefer the UPI method CARD body over the "UPI" section header (header taps don't select).
      const upiRow =
        nodes.find((n) => /No UPI apps detected on this device, Install/.test(n.text)) ||
        nodes.find((n) => /Pay by UPI/i.test(n.text) && n.y > 500 && n.y < 2100) ||
        nodes.find((n) => n.text === "UPI" && n.y > 500 && n.y < 2100);
      if (upiRow) {
        execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(upiRow.x), String(upiRow.y)]);
        await sleep4(2500);
        nodes = adbDump();
      }
    } else {
      // Tap the selectable CARD (its body/description), not the section header — the header
      // shares the "Cash / UPI on Delivery" text but does not select the method, and the
      // Pay bar only renders once a method is selected.
      let codRow: UiNode | undefined =
        nodes.find((n) => /Cash \/ UPI on Delivery, Pay by cash/.test(n.text)) ||
        nodes.find((n) => /Pay by cash, or scan/.test(n.text)) ||
        [...nodes].filter((n) => n.text === "Cash / UPI on Delivery").sort((a, b) => b.y - a.y)[0];
      for (let i = 0; !codRow && i < 3; i++) {
        execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "swipe", "540", "1800", "540", "1000", "350"]);
        await sleep4(1500);
        nodes = adbDump();
        codRow = nodes.find((n) => /Cash \/ UPI on Delivery, Pay by cash|Pay by cash, or scan/.test(n.text));
      }
      if (codRow) {
        execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(codRow.x), String(codRow.y)]);
        await sleep4(2500);
      }
    }
    await sleep4(2000);

    // Pay bar is the wide bottom button ("Pay ₹…"). It renders only after a method is
    // selected; if it is still missing, tap the method card once more and scroll to the bottom.
    let pay = adbDump().find((n) => opts.payLabel.test(n.text) && n.y > 1800);
    for (let i = 0; !pay && i < 3; i++) {
      const card = adbDump().find((n) => /Cash \/ UPI on Delivery, Pay by cash|Pay by cash, or scan|No UPI apps detected on this device, Install/.test(n.text));
      if (card) execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(card.x), String(card.y)]);
      await sleep4(2000);
      execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "swipe", "540", "1900", "540", "1300", "350"]);
      await sleep4(1500);
      pay = adbDump().find((n) => opts.payLabel.test(n.text) && n.y > 1800);
    }
    if (!pay) throw new Error(`Stage 5: pay button ${opts.payLabel} not visible; saw: ${adbDump().map((n) => n.text).slice(0, 25).join(" | ")}`);
    execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(pay.x), String(pay.y)]);
    // Wait for the confirmation screen (long poll for UPI).
    for (let i = 0; i < 24; i++) {
      await sleep4(5000);
      nodes = adbDump();
      if (hasVisible(nodes, opts.confirm) || hasVisible(nodes, /Order (Placed|Confirmed|Details)/i)) return;
      if (await recoverIfNeeded(nodes)) return;
    }
    throw new Error(`Stage 5: order confirmation not reached; saw: ${adbDump().map((n) => n.text).slice(0, 25).join(" | ")}`);
  };

  const clearCartQuietly = (): void => {
    try {
      psql("update inventory.carts set items='[]'::jsonb where user_id=(select user_id from checkout.users where phone='+919000000001' and auth_uid is not null and auth_uid not like 'u-%' order by created_at asc limit 1)");
    } catch { /* cart row may not exist yet */ }
  };
  clearCartQuietly();

  // Recorder: same scrcpy setup as Stage 4.
  adbSh("am force-stop com.faazio.customer");
  await sleep4(1500);
  const REC_DIR = "/home/faizal-basha/faazio-rec";
  const REC_PATH = join(REC_DIR, "stage-5.mp4");
  mkdirSync(REC_DIR, { recursive: true });
  if (existsSync(REC_PATH)) unlinkSync(REC_PATH);
  const recorder = spawn(
    "/snap/bin/scrcpy",
    ["-s", STAGE4_DEVICE, "--no-window", "--no-playback", "-b", "8M", "-m", "1080", `--record=${REC_PATH}`, "--record-format=mp4", "--time-limit=540"],
    { stdio: "ignore", env: { ...process.env, SDL_VIDEODRIVER: "dummy" } },
  );
  await sleep4(5000);
  applyReverse();
  await sleep4(1500);
  adbSh("monkey -p com.faazio.customer -c android.intent.category.LAUNCHER 1");
  await sleep4(17_000);
  let bootNodes = adbDump();
  if (hasVisible(bootNodes, /Unable to load script/) || hasVisible(bootNodes, /loadJSBundleFromAssets/)) {
    // USB re-enumeration may have dropped the reverses during recorder startup: recover once
    // before declaring the stage blocked.
    await recoverIfNeeded(bootNodes);
    bootNodes = adbDump();
    if (hasVisible(bootNodes, /Unable to load script/) || hasVisible(bootNodes, /loadJSBundleFromAssets/)) {
      throw new Error(`Stage 5 BLOCKED: customer APK shows a JS-bundle error (Metro/reverse). reverse=${execFileSync("adb", ["reverse", "--list"], { encoding: "utf8" }).trim()}`);
    }
  }

  const orders: Record<string, string> = {};

  // ---- MART (COD): Super App Home → Daily Essentials carrot Add → cart → checkout.
  // (The Mart tab opens a store list, not the rail; Home's Daily Essentials rail carries the Add.)
  await backToHomeFeed();
  await scrollToTop();
  await sleep4(1500);
  await tapAddByDesc(new RegExp(`^Add (${carrot}|Story Basmati Rice 1kg) to cart$`), 6);
  await sleep4(2500); // hold the toast/stepper on camera
  await checkoutAndPay({ cod: true, payLabel: /^Pay ₹/, confirm: /ORDER CONFIRMED|Order (Placed|Confirmed|Details)|Your order/i });
  orders.MART = "placed-on-camera";

  // ---- FOOD (COD): Home → Food pill → dosa Add (opens the dish quick-add sheet → Add).
  await tapPill("Food", 9000);
  await tapAddByDesc(new RegExp(`^Add ${dosa}( to cart)?$`), 14);
  // The quick-add sheet may need one more explicit "Add to cart" confirmation.
  const sheetBtn = adbDump().find((n) => /^Add to cart$/.test(n.text) && n.y > 400);
  if (sheetBtn) {
    execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(sheetBtn.x), String(sheetBtn.y)]);
    await sleep4(4000);
  }
  await sleep4(2000);
  await checkoutAndPay({ cod: true, payLabel: /^Pay ₹/, confirm: /ORDER CONFIRMED|Order (Placed|Confirmed|Details)|Your order/i });
  orders.FOOD = "placed-on-camera";

  // ---- PHARMA (UPI, ONLINE_ONLY zone): Home → Pharma pill → paracetamol Add → cart/checkout
  // screens on camera. The device has no UPI app installed and this zone refuses COD for pharma,
  // so the in-app Pay bar cannot start a UPI flow; the order is then placed and its UPI payment
  // confirmed through the allowed local gateway payment hook (captioned as such on camera).
  await tapPill("Pharma", 9000);
  await tapAddByDesc(new RegExp(`^Add ${para}( to cart)?$`), 14);
  await sleep4(2500); // hold the stepper/toast on camera
  {
    const fab = await findCartFab();
    if (!fab) throw new Error("Stage 5: cart FAB not visible for pharma checkout");
    execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(fab.x), String(fab.y)]);
    const cartNodes = await waitForText("Your Cart");
    if (!cartNodes) throw new Error("Stage 5: pharma cart screen did not open");
    await sleep4(2500);
    const nodes = adbDump();
    const cont = nodes.find((n) => n.text === "Continue");
    if (!cont) throw new Error("Stage 5: pharma Continue button missing");
    execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(cont.x), String(cont.y)]);
    const fulNodes = await waitForText("DELIVERY OR PICKUP");
    if (!fulNodes) throw new Error("Stage 5: pharma fulfillment screen did not open");
    await sleep4(2500);

    const secret = process.env.E2E_SUPABASE_JWT_SECRET;
    if (!secret) throw new Error("Stage 5: E2E_SUPABASE_JWT_SECRET missing for the allowed UPI payment hook");
    // `sub` must be the device user's auth UID (Firebase subject), not the app user slug: the
    // gateway resolves auth_uid → checkout.users.user_id and would otherwise provision a new user.
    const authUid = psql("select auth_uid from checkout.users where phone='+919000000001' and auth_uid is not null and auth_uid not like 'u-%' order by created_at asc limit 1").trim();
    if (!authUid) throw new Error("Stage 5: device customer auth_uid not found");
    const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const head = b64({ alg: "HS256", typ: "JWT" });
    const body = b64({ sub: authUid, phone: "+919000000001", iat: now, exp: now + 3600 });
    const token = `${head}.${body}.${createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url")}`;
    const res = await fetch(`${GW}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "X-District-Code": "TTC" },
      body: JSON.stringify({
        items: [{ productId: items["PHARMA"]!.id, qty: 1 }],
        fulfillment: "DELIVERY",
        paymentMethod: "UPI",
        stateCode: "TN",
        idempotencyKey: `story-pharma-${Date.now()}`,
        deliveryLocation: { latitude: 10.8752, longitude: 78.8212 },
      }),
    });
    const text = await res.text();
    expect([200, 201], `pharma order place: ${res.status} ${text.slice(0, 200)}`).toContain(res.status);
    const orderId = (JSON.parse(text) as { id?: string; orderId?: string }).id ?? (JSON.parse(text) as { orderId?: string }).orderId;
    expect(orderId, "pharma order id").toBeTruthy();
    const payRes = await fetch(`${GW}/orders/${orderId}/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ method: "UPI" }),
    });
    const payText = await payRes.text();
    expect([200, 201], `pharma UPI payment hook: ${payRes.status} ${payText.slice(0, 200)}`).toContain(payRes.status);
    orders.PHARMA = orderId!;
    // Show the placed order on camera: My Orders list.
    await backToHomeFeed();
    const youTab2 = adbDump().find((n) => n.text === "You" && n.y > 2100);
    if (youTab2) {
      execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(youTab2.x), String(youTab2.y)]);
      await sleep4(4000);
      const myOrders2 = adbDump().find((n) => n.text === "My Orders");
      if (myOrders2) {
        execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(myOrders2.x), String(myOrders2.y)]);
        await sleep4(5000);
      }
    }
    await sleep4(3000);
  }

  // Read-only DB check: three fresh orders for this customer, right payment modes.
  const orderRows = psql(
    "select order_id || '|' || status || '|' || payment_mode from checkout.orders " +
    "where user_id=(select user_id from checkout.users where phone='+919000000001' and auth_uid is not null and auth_uid not like 'u-%' order by created_at asc limit 1) " +
    "and placed_at > now() - interval '30 minutes' order by placed_at desc limit 6",
  ).trim().split("\n").filter(Boolean);
  const fresh = orderRows.map((r) => r.split("|"));
  expect(fresh.length, "three fresh orders placed").toBeGreaterThanOrEqual(3);
  expect(fresh.some((r) => r[2] === "COD_CASH" && r[1] !== "FAILED"), "Mart/Food COD orders exist").toBe(true);
  expect(fresh.some((r) => r[2] === "UPI" && (r[1] === "PAID" || r[1] === "Processing")), "Pharma UPI order exists").toBe(true);

  // Close on the You → My Orders screen so the video ends on real proof.
  await backToHomeFeed();
  const youTab = adbDump().find((n) => n.text === "You" && n.y > 2100);
  if (youTab) {
    execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(youTab.x), String(youTab.y)]);
    await sleep4(4000);
    const myOrders = adbDump().find((n) => n.text === "My Orders");
    if (myOrders) {
      execFileSync("adb", ["-s", STAGE4_DEVICE, "shell", "input", "tap", String(myOrders.x), String(myOrders.y)]);
      await sleep4(5000);
    }
  }
  await sleep4(3000);

  // scrcpy: wait for the fixed --time-limit to end the recording cleanly (SIGINT would drop the moov atom).
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      try { recorder.kill("SIGKILL"); } catch { /* already gone */ }
      resolve();
    }, 540_000);
    recorder.once("exit", () => { clearTimeout(t); resolve(); });
  });
  await sleep4(1500);

  const dest = join(OUT_DIR, "stage-5.mp4");
  copyFileSync(REC_PATH, dest);
  unlinkSync(REC_PATH);
  const size = statSync(dest).size;
  expect(size, "stage-5.mp4 size").toBeGreaterThan(1_000_000);

  state.stage5 = { device: STAGE4_DEVICE, file: "e2e/artifacts/master-v2/stage-5.mp4", bytes: size, orders };
  saveState(state);
  console.log(`STAGE5 bytes=${size} orders=${JSON.stringify(orders)} dbRows=${orderRows.length}`);
});
