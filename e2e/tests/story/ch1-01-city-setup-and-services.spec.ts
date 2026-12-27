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
  demoMoveTo,
  demoPause,
  demoSelect,
  demoStep,
  demoToggle,
  demoType,
  installDemoDirector,
} from "../../helpers/demoDirector";

const PORTAL = process.env.E2E_PORTAL_URL || "http://127.0.0.1:3100";
const CLIP = "1 - Setting Up the Business (Admin)/01 - City Setup and Turning Services On or Off.webm";
const DISTRICT_CODE = "TE1";
const DISTRICT_NAME = "E2E Story City";
const ZONE_NAME = "TE1 Central";
const ZONE_CODE = "TE1-Z1";
const ADMIN_NAME = "TE1 District Admin";
const ADMIN_EMAIL = "te1.admin@e2e.local";
const ADMIN_PHONE = "9000000999";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`E2E setup error: ${name} is required (source e2e/artifacts/test-env.sh)`);
  return value;
}

type Capture = {
  consoleErrors: string[];
  pageErrors: string[];
  ignoredNextDevErrors: string[];
  badResponses: string[];
  mockUrls: string[];
};

function attachCapture(page: Page, captured: Capture) {
  page.on("console", (msg) => {
    if (msg.type() === "error") captured.consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => {
    const stack = err.stack || String(err);
    // Next.js 16 dev-only RSC performance instrumentation throws this on dev/flight renders
    // (flushComponentPerformance). It is not app code; tracked in SCRATCHPAD.md + MASTER_AUDIT.md.
    if (err.message.includes("'measure' on 'Performance'") && /negative time stamp/i.test(err.message) && stack.includes("flushComponentPerformance")) {
      captured.ignoredNextDevErrors.push(err.message);
      return;
    }
    captured.pageErrors.push(String(err));
  });
  page.on("response", (res) => {
    if (res.status() >= 400) captured.badResponses.push(`${res.status()} ${res.request().method()} ${res.url()}`);
  });
  page.on("request", (req) => {
    if (req.url().startsWith("mock://")) captured.mockUrls.push(req.url());
  });
}

/** Sign in outside the recording first so the clip opens on the admin app, not the login form. */
async function signInForStorageState(browser: Browser, email: string, password: string) {
  const loginContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const loginPage = await loginContext.newPage();
  loginPage.setDefaultTimeout(20_000);
  await loginPage.goto(`${PORTAL}/login`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await loginPage.waitForSelector("#email", { timeout: 30_000 });
  await loginPage.fill("#email", email);
  await loginPage.fill("#password", password);
  await loginPage.getByRole("button", { name: /^Sign in/i }).click();
  await loginPage.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 60_000 });
  const storageState = await loginContext.storageState();
  // Warm the Next dev route compiles outside the recorded context so the clip has no cold load.
  await loginPage.goto(`${PORTAL}/admin/super/districts`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await loginPage.getByRole("heading", { name: "Districts", level: 1, exact: true }).waitFor({ timeout: 60_000 }).catch(() => undefined);
  await loginPage.goto(`${PORTAL}/admin/super/zones`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await loginPage.getByRole("heading", { name: "Zones", level: 1, exact: true }).waitFor({ timeout: 60_000 }).catch(() => undefined);
  await loginContext.close();
  return storageState;
}

async function openRecordedContext(browser: Browser, storageState: Awaited<ReturnType<typeof signInForStorageState>>) {
  const tmpVideoDir = mkdtempSync(join(tmpdir(), "faazio-story-ch1-01-"));
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: tmpVideoDir, size: { width: 1440, height: 900 } },
    storageState,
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

test("Ch1-01 city setup, services on/off, recorded clip and 5-viewport geometry", async ({ browser }) => {
  test.setTimeout(480_000);
  const email = requireEnv("E2E_SA_EMAIL");
  const password = requireEnv("E2E_SA_PW");
  const captured: Capture = {
    consoleErrors: [],
    pageErrors: [],
    ignoredNextDevErrors: [],
    badResponses: [],
    mockUrls: [],
  };

  const storageState = await signInForStorageState(browser, email, password);
  const { context, page } = await openRecordedContext(browser, storageState);
  // Recording-only overlay: visible cursor, spotlight, ripple, caption pill. Geometry below runs
  // in a separate context without this init script.
  await installDemoDirector(page);
  // The login page probes /api/auth/portal/me unauthenticated (expected 401 before sign-in),
  // so story-step capture starts once the signed-in admin app is on screen.
  await page.goto(`${PORTAL}/admin/super/districts`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  attachCapture(page, captured);
  const rowFor = (code: string) => page.locator("tbody tr").filter({ hasText: code }).first();
  const toastFor = (text: string | RegExp) => page.locator("[data-sonner-toast]").filter({ hasText: text }).first();

  await expect(page.getByRole("heading", { name: "Districts", level: 1, exact: true })).toBeVisible({ timeout: 60_000 });
  const search = page.getByLabel("Search districts");
  await search.waitFor({ state: "visible", timeout: 30_000 });
  await demoCaption(page, "Chapter 1 · Clip 01 — City Setup and Turning Services On or Off");
  await demoPause(page, 600);
  await assertImagesLoaded(page, "districts");

  // 1. Districts — guided intro and confirm the new city code is not there yet.
  await demoStep(page, 1, 5, "Districts loaded — checking the new city code");
  await demoPause(page, 200);
  await demoType(page, search, DISTRICT_CODE);
  await expect(rowFor(DISTRICT_CODE)).toHaveCount(0);
  await demoPause(page, 300);

  // 2. Create district TE1 · E2E Story City at a human pace.
  await demoStep(page, 2, 5, "Creating district TE1 · E2E Story City");
  await demoClick(page, page.getByRole("button", { name: /New district/i }));
  await expect(page.getByRole("heading", { name: "New district", level: 2, exact: true })).toBeVisible();
  await demoPause(page, 220);
  await demoType(page, page.locator("#district-code"), DISTRICT_CODE);
  await demoType(page, page.locator("#district-name"), DISTRICT_NAME);
  await demoSelect(page, page.getByRole("combobox").last(), "TN · Tamil Nadu");
  await demoClick(page, page.getByRole("button", { name: "Create district", exact: true }), { pauseMs: 150 });
  await expect(rowFor(DISTRICT_CODE)).toContainText(DISTRICT_NAME, { timeout: 20_000 });
  await demoHoldResult(page, toastFor("District created"), {
    holdMs: 2_000,
    caption: `Step 2/5 · ${DISTRICT_CODE} created — saved in the districts list`,
  });
  await demoHoldResult(page, rowFor(DISTRICT_CODE), { holdMs: 1_200 });

  // 3. Services on/off — deactivate, hold the toast/status, then reactivate.
  await demoStep(page, 3, 5, "Turning the new city off, then back on");
  const availability = page.getByRole("switch", { name: `Toggle ${DISTRICT_CODE} availability` });
  await demoToggle(page, availability, { pauseMs: 550 });
  await expect(rowFor(DISTRICT_CODE)).toContainText("Inactive", { timeout: 20_000 });
  await demoHoldResult(page, toastFor(`${DISTRICT_CODE} deactivated`), {
    holdMs: 1_700,
    caption: "Step 3/5 · City paused — its delivery zones show as inactive",
  });
  await demoToggle(page, page.getByRole("switch", { name: `Toggle ${DISTRICT_CODE} availability` }), {
    pauseMs: 550,
  });
  await expect(rowFor(DISTRICT_CODE)).toContainText("Active", { timeout: 20_000 });
  await demoHoldResult(page, toastFor(`${DISTRICT_CODE} activated`), {
    holdMs: 1_700,
    caption: "Step 3/5 · City is active again",
  });

  // 4. Zones — client-side tab navigation, create TE1 Central.
  await demoStep(page, 4, 5, `Adding zone ${ZONE_NAME} to the new city`);
  await demoClick(page, page.getByRole("tab", { name: "Zones", exact: true }), { pauseMs: 600 });
  await page.waitForURL((url) => url.pathname === "/admin/super/zones", { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Zones", level: 1, exact: true })).toBeVisible({ timeout: 60_000 });
  await demoPause(page, 250);
  const zoneSearch = page.getByPlaceholder("District · Zone · Pincode · Area code");
  // Narrow the 300+ row zones list to this city before working in it (also keeps the page light).
  await demoType(page, zoneSearch, DISTRICT_CODE);
  await demoClick(page, page.getByText("Advanced edit", { exact: true }).first(), { pauseMs: 400 });
  await demoClick(page, page.getByRole("button", { name: /New Zone/i }).first(), { pauseMs: 400 });
  await demoPause(page, 200);
  await demoType(page, page.locator("#new-zone-name"), ZONE_NAME);
  await demoType(page, page.locator("#new-zone-code"), ZONE_CODE);
  await demoSelect(page, page.locator("#new-zone-district"), DISTRICT_CODE);
  await demoClick(page, page.getByRole("button", { name: "Create Zone", exact: true }), { pauseMs: 150 });
  await demoHoldResult(page, toastFor("Zone created"), {
    holdMs: 2_000,
    caption: `Step 4/5 · Zone ${ZONE_NAME} created in ${DISTRICT_CODE}`,
  });
  await demoType(page, zoneSearch, " Central", { append: true });
  await expect(page.getByText(ZONE_NAME, { exact: true }).first()).toBeVisible({ timeout: 20_000 });
  await demoHoldResult(page, page.getByText(ZONE_NAME, { exact: true }).first(), { holdMs: 1_100 });
  await assertImagesLoaded(page, "zones");

  // 5. City drilldown — KPIs/chart, then assign the city admin via the drawer.
  await demoStep(page, 5, 5, `${DISTRICT_CODE} · ${DISTRICT_NAME} — KPIs, chart and admin assignment`);
  await demoClick(page, page.getByRole("tab", { name: "Districts", exact: true }), { pauseMs: 600 });
  await page.waitForURL((url) => url.pathname === "/admin/super/districts", { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Districts", level: 1, exact: true })).toBeVisible({ timeout: 60_000 });
  await demoType(page, page.getByLabel("Search districts"), DISTRICT_CODE);
  await expect(rowFor(DISTRICT_CODE)).toContainText("Active", { timeout: 20_000 });
  await demoPause(page, 500);
  await demoClick(page, rowFor(DISTRICT_CODE).getByRole("link", { name: DISTRICT_CODE, exact: true }), {
    pauseMs: 600,
  });
  await page.waitForURL((url) => url.pathname === `/admin/super/districts/${DISTRICT_CODE}`, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: new RegExp(`${DISTRICT_CODE} · ${DISTRICT_NAME}`) })).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByText("Admin roster", { exact: true })).toBeVisible();
  await demoMoveTo(page, page.getByText("GMV (30d)", { exact: true }).first());
  await demoPause(page, 550);
  await demoMoveTo(page, page.getByText(`${DISTRICT_NAME} GMV`, { exact: true }).first());
  await demoPause(page, 850);

  const existingAdmin = page.locator("tr", { hasText: ADMIN_EMAIL });
  expect(await existingAdmin.count(), `${ADMIN_EMAIL} should not exist before the guided assign`).toBe(0);
  await demoClick(page, page.getByRole("button", { name: /Assign admin/i }).first(), { pauseMs: 600 });
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("heading", { name: "Assign a district admin" })).toBeVisible();
  await demoPause(page, 250);
  await demoType(page, sheet.locator("#adm-name"), ADMIN_NAME);
  await demoType(page, sheet.locator("#adm-email"), ADMIN_EMAIL);
  await demoType(page, sheet.locator("#adm-phone"), ADMIN_PHONE);
  await demoSelect(page, sheet.getByRole("combobox"), "No login yet");
  await demoPause(page, 200);

  const mart = sheet.getByRole("checkbox", { name: "Mart" });
  const food = sheet.getByRole("checkbox", { name: "Food" });
  const pharma = sheet.getByRole("checkbox", { name: "Pharma" });
  await expect(mart).toBeChecked();
  await expect(food).toBeChecked();
  await expect(pharma).toBeChecked();
  await demoToggle(page, mart, { pauseMs: 100 });
  await expect(mart).not.toBeChecked();
  await demoToggle(page, mart, { pauseMs: 100 });
  await expect(mart).toBeChecked();
  await demoToggle(page, pharma, { pauseMs: 100 });
  await expect(pharma).not.toBeChecked();
  await demoToggle(page, pharma, { pauseMs: 100 });
  await expect(pharma).toBeChecked();
  await demoClick(page, sheet.getByRole("button", { name: "Create admin", exact: true }), { pauseMs: 150 });
  const doneButton = page.getByRole("button", { name: "Done", exact: true });
  await demoHoldResult(page, toastFor("District admin added to the roster"), {
    holdMs: 2_000,
    caption: "Step 5/5 · District admin added to TE1",
  });
  if (await doneButton.isVisible().catch(() => false)) await demoClick(page, doneButton, { pauseMs: 450 });
  const adminRow = page.locator("tbody tr", { hasText: ADMIN_EMAIL });
  await expect(adminRow).toContainText(ADMIN_NAME, { timeout: 20_000 });
  await expect(adminRow).toContainText("MART");
  await expect(adminRow).toContainText("FOOD");
  await expect(adminRow).toContainText("PHARMA");
  await expect(adminRow).toContainText("Active");
  await demoHoldResult(page, adminRow, { holdMs: 1_300 });
  await assertImagesLoaded(page, "district drilldown");
  await demoCaption(page, "Clip complete — TE1 city, zone and admin are set up");
  await demoPause(page, 450);
  await demoCaption(page, null);
  await demoPause(page, 200);

  const html = await page.content();
  expect(html.includes("mock://"), "mock:// leaked into page HTML").toBe(false);

  // 5b. Finalize the recording onto its exact story path.
  const finalState = await context.storageState();
  const video = await finalizeStoryVideo(page, context, CLIP);
  expect(video.size).toBeGreaterThan(MIN_STORY_VIDEO_BYTES);
  expect(isWebmFile(video.path), "recorded clip is not a valid WebM container").toBe(true);

  // 6. Assertions across the recorded flow.
  expect(captured.pageErrors, "page errors").toEqual([]);
  expect(captured.consoleErrors, "console errors").toEqual([]);
  expect(captured.badResponses, "unexpected 4xx/5xx").toEqual([]);
  expect(captured.mockUrls, "mock:// requests").toEqual([]);

  // 6b. Reload persistence in a separate, overlay-free context (not part of the clip, so the
  // walkthrough never flashes a blank reload; the saved city, zone and admin must survive).
  const persistContext = await browser.newContext({ storageState: finalState, viewport: { width: 1440, height: 900 } });
  const persistPage = await persistContext.newPage();
  persistPage.setDefaultTimeout(20_000);
  await persistPage.goto(`${PORTAL}/admin/super/districts`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await expect(persistPage.getByRole("heading", { name: "Districts", level: 1, exact: true })).toBeVisible({ timeout: 60_000 });
  await persistPage.getByLabel("Search districts").fill(DISTRICT_CODE);
  const persistedDistrict = persistPage.locator("tbody tr").filter({ hasText: DISTRICT_CODE }).first();
  await expect(persistedDistrict).toContainText(DISTRICT_NAME, { timeout: 20_000 });
  await expect(persistedDistrict).toContainText("Active");
  await persistPage.goto(`${PORTAL}/admin/super/zones`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await expect(persistPage.getByRole("heading", { name: "Zones", level: 1, exact: true })).toBeVisible({ timeout: 60_000 });
  await persistPage.getByPlaceholder("District · Zone · Pincode · Area code").fill(ZONE_NAME);
  await expect(persistPage.getByText(ZONE_NAME, { exact: true }).first()).toBeVisible({ timeout: 20_000 });
  await persistPage.goto(`${PORTAL}/admin/super/districts/${DISTRICT_CODE}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await expect(persistPage.getByRole("heading", { name: new RegExp(`${DISTRICT_CODE} · ${DISTRICT_NAME}`) })).toBeVisible({
    timeout: 60_000,
  });
  const persistedAdmin = persistPage.locator("tbody tr", { hasText: ADMIN_EMAIL });
  await expect(persistedAdmin).toContainText(ADMIN_NAME, { timeout: 20_000 });
  await expect(persistedAdmin).toContainText("Active");
  await persistContext.close();

  // 7. Geometry audit on the three admin routes across all five required viewports.
  // Separate context WITHOUT demoDirector overlays so cursor/caption never cause false findings.
  const geoContext = await browser.newContext({ storageState: finalState, viewport: { width: 1440, height: 900 } });
  const geoPage = await geoContext.newPage();
  geoPage.setDefaultTimeout(20_000);
  const violations: string[] = [];
  const routes = ["/admin/super/districts", "/admin/super/zones", `/admin/super/districts/${DISTRICT_CODE}`];
  for (const route of routes) {
    for (const vp of GEOMETRY_VIEWPORTS) {
      if ("optional" in vp && vp.optional) continue;
      await geoPage.setViewportSize({ width: vp.width, height: vp.height });
      await geoPage.goto(`${PORTAL}${route}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      // The district/zone lists render ~770 seeded rows (3k+ interactive nodes) and the
      // geometry helper is quadratic over interactives, so narrow the list first; page chrome
      // and the story city's rows are still audited.
      if (route === "/admin/super/districts") {
        await geoPage.getByLabel("Search districts").fill(DISTRICT_CODE);
      } else if (route === "/admin/super/zones") {
        await geoPage.getByPlaceholder("District · Zone · Pincode · Area code").fill(ZONE_NAME);
      }
      await geoPage.waitForTimeout(900);
      const result = await auditGeometry(geoPage, {
        url: `${PORTAL}${route}`,
        viewport: vp.name,
        theme: "light",
      });
      for (const issue of result.issues) {
        violations.push(`${route} [${vp.name}] ${issue.kind} ${issue.selector}: ${issue.detail}`);
      }
    }
  }
  await geoContext.close();
  expect(violations, violations.slice(0, 40).join("\n")).toEqual([]);

  // Keep the raw session readable for the next clip in this chapter.
  const transcript = {
    districtCode: DISTRICT_CODE,
    districtName: DISTRICT_NAME,
    zoneName: ZONE_NAME,
    adminEmail: ADMIN_EMAIL,
    adminName: ADMIN_NAME,
    videoPath: video.path,
    videoBytes: video.size,
    ignoredNextDevErrors: captured.ignoredNextDevErrors.length,
  };
  test.info().annotations.push({ type: "story-ids", description: JSON.stringify(transcript) });
  expect(readFileSync(video.path).length).toBe(video.size);
});
