import { deflateSync } from "node:zlib";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GEOMETRY_VIEWPORTS, auditGeometry } from "../../helpers/geometryAudit";
import { finalizeStoryVideo, isWebmFile, MIN_STORY_VIDEO_BYTES } from "../../helpers/storyRecorder";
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

const LANDING = process.env.E2E_LANDING_URL || "http://127.0.0.1:3210";
const GATEWAY = process.env.E2E_GATEWAY_URL || "http://127.0.0.1:28080";
const CLIP = "2 - New Shops Joining Faazio/01 - Shop Applies From the Website.webm";
const SHOP_NAME = "E2E Story Mart";
const CONTACT_EMAIL = "story.shop@e2e.local";
const CONTACT_PHONE = "9000000777";
const ADDRESS = "12 Story Beach Road, Lalgudi, Tiruchirappalli 621601";
const PIN_SEARCH = "Lalgudi";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`E2E setup error: ${name} is required (source e2e/artifacts/test-env.sh)`);
  return value;
}

type Capture = {
  consoleErrors: string[];
  pageErrors: string[];
  badResponses: string[];
  mockUrls: string[];
  sellerSubmissions: { url: string; body: string }[];
};

function attachCapture(page: Page, captured: Capture) {
  page.on("console", (msg) => {
    if (msg.type() === "error") captured.consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => captured.pageErrors.push(`${page.url()} :: ${String(err)}`));
  page.on("response", (res) => {
    if (res.status() >= 400) captured.badResponses.push(`${res.status()} ${res.request().method()} ${res.url()}`);
  });
  page.on("request", (req) => {
    if (req.url().startsWith("mock://")) captured.mockUrls.push(req.url());
    if (req.method() === "POST" && req.url().includes("/public/sellers")) {
      captured.sellerSubmissions.push({ url: req.url(), body: req.postData() ?? "" });
    }
  });
}

/**
 * The clip records a real pin drop and a real submission: if the map is unconfigured the form
 * degrades to the manual fallback and the story would lie. Fail before recording with the fix
 * (environment config, not a code bug — never record a clip on the degraded fallback).
 */
async function assertMapConfigured(page: Page) {
  const unconfigured = page.locator(".map-picker-unconfigured");
  if (await unconfigured.isVisible({ timeout: 3_000 }).catch(() => false)) {
    throw new Error(
      "BLOCKED: VITE_GOOGLE_MAPS_API_KEY is missing or a placeholder in client/web/landingpage/.env.local, " +
        "so the /sell-with-us map panel cannot drop a real pin and the form refuses to submit. " +
        "Add a browser-restricted Google Maps key (Maps JavaScript + Geocoding + Places API (New)), " +
        "restart the landing dev server on 3210 (see docs/RUNBOOKS/TROUBLESHOOTING.md 'Google Maps shows " +
        "an empty panel'), then re-run this spec.",
    );
  }
}

/** Minimal valid PNG built in Node (no image deps): solid colour, enough pixels for the AVIF pipeline. */
function pngBuffer(width: number, height: number, rgb: [number, number, number]): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      raw[row + 1 + x * 3] = rgb[0];
      raw[row + 2 + x * 3] = rgb[1];
      raw[row + 3 + x * 3] = rgb[2];
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "ascii");
    const crcTable = (() => {
      const table: number[] = [];
      for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
      }
      return table;
    })();
    const crc = Buffer.concat([head.subarray(4, 8), data]);
    let crcValue = 0xffffffff;
    for (const byte of crc) crcValue = (crcValue >>> 8) ^ crcTable[(crcValue ^ byte) & 0xff];
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE((crcValue ^ 0xffffffff) >>> 0, 0);
    return Buffer.concat([head, data, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function newRecordedContext(browser: Browser) {
  const tmpVideoDir = mkdtempSync(join(tmpdir(), "faazio-story-ch2-01-"));
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: tmpVideoDir, size: { width: 1440, height: 900 } },
    ...demoContextOptions(),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  return { context, page };
}

async function assertImagesLoaded(page: Page, label: string) {
  await page.waitForTimeout(120);
  const broken: string[] = await page.evaluate(() =>
    Array.from(document.images)
      .filter((img) => !img.complete || img.naturalWidth === 0)
      .map((img) => img.currentSrc || img.src || "(no src)"),
  );
  expect(broken, `${label}: broken images`).toEqual([]);
}

test("Ch2-01 public shop application from the website, guided clip and 5-viewport geometry", async ({ browser }) => {
  test.setTimeout(480_000);
  requireEnv("E2E_GATEWAY_URL");
  const captured: Capture = {
    consoleErrors: [],
    pageErrors: [],
    badResponses: [],
    mockUrls: [],
    sellerSubmissions: [],
  };

  // Preflight outside the recording: the page must be fully wired (map key present) before a clip.
  const preflight = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const prePage = await preflight.newPage();
  prePage.setDefaultTimeout(20_000);
  await prePage.goto(`${LANDING}/sell-with-us`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await expect(prePage.getByRole("heading", { name: /business details/i })).toBeVisible({ timeout: 60_000 });
  await assertMapConfigured(prePage);
  await preflight.close();

  const { context, page } = await newRecordedContext(browser);
  await installDemoDirector(page);
  await page.goto(`${LANDING}/sell-with-us`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  attachCapture(page, captured);
  await expect(page.getByRole("heading", { name: /business details/i })).toBeVisible({ timeout: 60_000 });
  await assertMapConfigured(page);

  const photosInput = page.locator("input[type=file][multiple]");
  const licenceInput = page.locator("#sell-licence-document input[type=file]");
  const passbookInput = page.locator("#sell-passbook input[type=file]");

  await demoCaption(page, "Chapter 2 · Clip 01 — Shop Applies From the Website");
  await demoPause(page, 600);
  await assertImagesLoaded(page, "sell-with-us");

  // 1. Landing — glide down the marketing page into the application form.
  await demoStep(page, 1, 7, "The shop lands on Sell with us");
  await demoScrollTo(page, page.locator("#sell-owner-name"));
  await demoPause(page, 250);

  // 2. Business details typed at a human pace.
  await demoStep(page, 2, 7, "Telling Faazio about the shop");
  await demoType(page, page.locator("#sell-owner-name"), "Story Shop Owner");
  await demoType(page, page.locator("#sell-owner-phone"), CONTACT_PHONE);
  await demoType(page, page.locator("#sell-shop-name"), SHOP_NAME);
  await demoType(page, page.locator("#sell-shop-phone"), CONTACT_PHONE);
  await demoType(page, page.locator("#sell-owner-email"), CONTACT_EMAIL);
  await demoType(page, page.locator("#sell-shop-address"), ADDRESS);

  // 3. Drop a real pin on the map — the served district is read from the pin, never teleported.
  await demoStep(page, 3, 7, "Dropping the shop's pin on the map");
  const mapSearch = page.getByPlaceholder("Search your shop name or street");
  await demoType(page, mapSearch, PIN_SEARCH);
  const suggestion = page.locator(".map-picker-suggestion").first();
  await demoClick(page, suggestion, { pauseMs: 350 });
  await demoHoldResult(page, page.locator(".map-picker-readout"), { holdMs: 1_600 });

  // 4. What you sell — Mart category, every sub-category, the required shop photos.
  await demoStep(page, 4, 7, "Choosing what the shop sells");
  await demoSelect(page, page.locator("#sell-shop-category"), "Super market");
  await demoPause(page, 250);
  const subTrigger = page.locator("#sell-shop-subcategory");
  if (await subTrigger.isVisible().catch(() => false)) {
    await demoClick(page, subTrigger, { pauseMs: 250 });
    await demoClick(page, page.locator(".sell-leaf-all input"), { pauseMs: 200 });
    await demoClick(page, subTrigger, { pauseMs: 150 });
  }
  await photosInput.setInputFiles({
    name: "storefront.png",
    mimeType: "image/png",
    buffer: pngBuffer(320, 240, [214, 234, 248]),
  });
  await photosInput.setInputFiles({
    name: "counter.png",
    mimeType: "image/png",
    buffer: pngBuffer(320, 240, [253, 230, 138]),
  });
  await demoHoldResult(page, page.locator(".sell-photo-remove").first(), { holdMs: 1_600 });
  await demoClick(page, page.getByRole("button", { name: "Continue to KYC and bank" }), { pauseMs: 300 });

  // 5. Payout details — a short IFSC is caught inline, then corrected.
  await demoStep(page, 5, 7, "Payout details — the IFSC check catches a typo");
  await demoType(page, page.locator("#sell-pan"), "ABCDE1234F");
  await demoType(page, page.locator("#sell-licence-number"), "TN-TIRU-2026-STORY");
  await licenceInput.setInputFiles({
    name: "licence.png",
    mimeType: "image/png",
    buffer: pngBuffer(320, 240, [220, 252, 231]),
  });
  await demoType(page, page.locator("#sell-bank-beneficiary"), "Story Shop Owner");
  await demoType(page, page.locator("#sell-bank-name"), "State Bank of India");
  await demoType(page, page.locator("#sell-bank-account"), "1234567890");
  await demoType(page, page.locator("#sell-bank-ifsc"), "SBIN00");
  await demoClick(page, page.getByRole("button", { name: "Submit application" }), { pauseMs: 300 });
  await demoHoldResult(page, page.getByText(/IFSC/i).first(), { holdMs: 2_100 });
  await demoType(page, page.locator("#sell-bank-ifsc"), "SBIN0001234");
  await passbookInput.setInputFiles({
    name: "passbook.png",
    mimeType: "image/png",
    buffer: pngBuffer(320, 240, [250, 232, 255]),
  });

  // 6. Submit — the success screen says exactly what happens next (no Firebase OTP anywhere).
  await demoStep(page, 6, 7, "Sending the application to Faazio");
  await demoClick(page, page.getByRole("button", { name: "Submit application" }), { pauseMs: 400 });
  await demoHoldResult(page, page.getByRole("heading", { name: "Application received" }), { holdMs: 2_400 });
  await demoStep(page, 7, 7, "What happens next — the team reviews and calls");
  await demoPause(page, 900);
  await demoCaption(page, "Clip complete — application is with the Faazio team");
  await demoPause(page, 450);
  await demoCaption(page, null);
  await demoPause(page, 200);

  await expect(page.getByText("is now in review.")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".sell-done-ref")).toContainText("Reference:");

  // 7. Assertions: one real submission on the wire, no Firebase OTP, clean trace.
  expect(captured.sellerSubmissions, "exactly one POST /public/sellers").toHaveLength(1);
  const [submission] = captured.sellerSubmissions;
  expect(submission.url, "seller application goes to the gateway").toContain(GATEWAY);
  const body = JSON.parse(submission.body) as { source?: string };
  expect(body.source, "application source is web").toBe("web");
  const fired = captured.mockUrls.join(" ");
  expect(fired, "no Firebase identity toolkit calls").not.toContain("identitytoolkit");
  expect(captured.pageErrors, "page errors").toEqual([]);
  expect(captured.consoleErrors, "console errors").toEqual([]);
  expect(captured.badResponses, "unexpected 4xx/5xx").toEqual([]);
  expect(captured.mockUrls, "mock:// URLs").toEqual([]);

  const videoPath = await finalizeStoryVideo(context, CLIP);
  expect(isWebmFile(videoPath), "clip is WebM (EBML)").toBe(true);
  const clipSize = readFileSync(videoPath).length;
  expect(clipSize, "clip is a real recording").toBeGreaterThan(MIN_STORY_VIDEO_BYTES);

  // 8. Geometry + media checks in overlay-free contexts (the cursor/caption overlays must never
  //    collide with page elements or trip the contrast audit).
  for (const viewport of GEOMETRY_VIEWPORTS) {
    const geoContext = await browser.newContext({ viewport });
    const geoPage = await geoContext.newPage();
    geoPage.setDefaultTimeout(20_000);
    await geoPage.goto(`${LANDING}/sell-with-us`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await expect(geoPage.getByRole("heading", { name: /business details/i })).toBeVisible({ timeout: 60_000 });
    const geo = await auditGeometry(geoPage, `sell-with-us ${viewport.width}`);
    expect(geo.issues, `geometry ${viewport.width}px`).toEqual([]);
    await assertImagesLoaded(geoPage, `sell-with-us ${viewport.width}px`);
    await geoContext.close();
  }
});
