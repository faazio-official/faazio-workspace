import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GEOMETRY_VIEWPORTS, auditGeometry } from "../../helpers/geometryAudit";
import {
  MIN_STORY_VIDEO_BYTES,
  finalizeStoryVideo,
  storyVideoPath,
} from "../../helpers/storyRecorder";

const PORTAL = (process.env.E2E_PORTAL_URL ?? "http://127.0.0.1:3100").replace(/\/$/, "");
const CLIP = storyVideoPath(
  "1 - Setting Up the Business (Admin)/02 - Fees, Taxes, Rain Charge and Festival Pricing.webm",
);

const DISTRICT_CODE = "TE1";
const GST_NAME = "E2E Story Slab 12";
const TAX_HSN = "998877";
const TAX_LEGAL = "Notif 17/2025-CT(R)";
const FESTIVAL_NAME = "Diwali Story Week";
const RAIN_REASON = "Story clip rain surge";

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

async function openPortalContext(browser: Browser, email: string, password: string, captured: Capture) {
  const tmpVideoDir = mkdtempSync(join(tmpdir(), "faazio-story-ch1-02-"));
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: tmpVideoDir, size: { width: 1440, height: 900 } },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(`${PORTAL}/login`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForSelector("#email", { timeout: 30_000 });
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.getByRole("button", { name: /^Sign in/i }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 60_000 });
  // Story-step capture starts once the signed-in admin app is on screen (login probes /me with 401).
  await page.goto(`${PORTAL}/admin/super/pricing`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  attachCapture(page, captured);
  return { context, page, tmpVideoDir };
}

async function assertImagesLoaded(page: Page, label: string) {
  await page.waitForTimeout(400);
  const broken: string[] = await page.evaluate(() =>
    Array.from(document.images)
      .filter((img) => !img.complete || img.naturalWidth === 0)
      .map((img) => img.currentSrc || img.src || "(no src)"),
  );
  expect(broken, `${label}: broken images`).toEqual([]);
}

test("Ch1-02 fees, taxes, rain charge, festival pricing clip and geometry", async ({ browser }) => {
  test.setTimeout(420_000);
  const email = requireEnv("E2E_SA_EMAIL");
  const password = requireEnv("E2E_SA_PW");
  const captured: Capture = {
    consoleErrors: [],
    pageErrors: [],
    ignoredNextDevErrors: [],
    badResponses: [],
    mockUrls: [],
  };

  const { context, page, tmpVideoDir } = await openPortalContext(browser, email, password, captured);
  const save = page.waitForTimeout.bind(page);

  // 1. Order Fees (/admin/super/pricing): rain surge + festival offer, live bill preview, save.
  await expect(page.getByRole("heading", { name: "Order Fees", level: 1, exact: true })).toBeVisible({ timeout: 60_000 });
  await page.locator("#rain-surge").waitFor({ state: "visible", timeout: 30_000 });
  await save(600);
  // Re-runnable: flip between two values so a prior run's saved value still produces a diff.
  const rainValue = (await page.locator("#rain-surge").inputValue()) === "15" ? "12" : "15";
  const festivalValue = (await page.locator("#festival-offer").inputValue()) === "10" ? "8" : "10";
  await page.locator("#rain-surge").fill(rainValue);
  await page.locator("#festival-offer").fill(festivalValue);
  await expect(page.getByRole("button", { name: "Save card" })).toBeEnabled();
  await page.locator("#preview-menu").fill("300");
  await page.locator("#preview-distance").fill("2.4");
  await page.locator("#preview-offer").fill("5");
  await save(500);
  await expect(page.getByText(/Example order: ₹300 menu · 2\.4 km delivery · 5% offer\. Total shown:/)).toBeVisible();
  await page.getByRole("button", { name: "Save card" }).click();
  const pricingDialog = page.getByRole("dialog");
  await expect(pricingDialog.getByText("Save order pricing — before and after")).toBeVisible({ timeout: 20_000 });
  await pricingDialog.getByRole("button", { name: "Save pricing" }).click();
  await expect(page.getByText("Order pricing saved — customers now see these numbers.")).toBeVisible({ timeout: 20_000 });
  await save(600);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("#rain-surge").waitFor({ state: "visible", timeout: 30_000 });
  await expect(page.locator("#rain-surge")).toHaveValue(rainValue);
  await expect(page.locator("#festival-offer")).toHaveValue(festivalValue);
  await assertImagesLoaded(page, "order fees");

  // 2. GST & Tax Control: new GST slab, platform tax defaults, draft rule -> publish.
  await page.goto(`${PORTAL}/admin/super/gst-rates`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "GST & Tax Control", level: 1, exact: true })).toBeVisible({ timeout: 60_000 });
  await save(500);
  await page.getByRole("button", { name: "New GST rate" }).click();
  const gstDialog = page.getByRole("dialog");
  await expect(gstDialog.getByText("New GST rate", { exact: true }).first()).toBeVisible({ timeout: 20_000 });
  await gstDialog.locator("#gst-name").fill(GST_NAME);
  await gstDialog.getByRole("combobox").nth(1).click();
  await page.getByRole("option", { name: "12%" }).click();
  await gstDialog.getByRole("button", { name: "Add GST rate" }).click();
  await expect(page.getByText("GST rate added")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("cell", { name: GST_NAME })).toBeVisible();
  await save(500);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByRole("cell", { name: GST_NAME })).toBeVisible({ timeout: 30_000 });
  await assertImagesLoaded(page, "gst rates");

  await page.getByRole("tab", { name: "Platform Tax Settings" }).click();
  await page.locator("#pt-gst").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator("#pt-gst").fill("5");
  await page.locator("#pt-tcs").fill("1");
  await page.locator("#pt-tds").fill("2");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Platform tax settings saved")).toBeVisible({ timeout: 20_000 });
  await save(500);

  await page.getByRole("tab", { name: "Tax Rule Ledger" }).click();
  // Published tax rules are immutable and (vertical, charge type, regime) tuples are unique,
  // so pick the first tuple that has no ledger row yet — keeps reruns re-runnable.
  const ledgerText = await page.locator("tbody").innerText();
  let chosenVertical = "";
  let chosenCharge = "";
  for (const v of ["GROCERY", "PHARMA", "FOOD", "MART"]) {
    for (const c of ["GOODS", "RESTAURANT_FOOD", "DELIVERY_FEE", "COMMISSION"]) {
      if (!chosenVertical && !ledgerText.includes(`${v} · ${c}`)) {
        chosenVertical = v;
        chosenCharge = c;
      }
    }
  }
  expect(chosenVertical, "no free tax-rule tuple left in the ledger").not.toBe("");
  await page.getByRole("button", { name: "New draft rule" }).click();
  const ruleDialog = page.getByRole("dialog");
  await expect(ruleDialog.getByText("New draft rule", { exact: true }).first()).toBeVisible({ timeout: 20_000 });
  await ruleDialog.locator("#tr-vertical").selectOption(chosenVertical);
  await ruleDialog.locator("#tr-charge").selectOption(chosenCharge);
  await ruleDialog.locator("#tr-rate").fill("5");
  await ruleDialog.locator("#tr-hsn").fill(TAX_HSN);
  await ruleDialog.locator("#tr-legal").fill(TAX_LEGAL);
  await ruleDialog.locator("#tr-from").fill("2030-01-01T00:00");
  await ruleDialog.locator("#tr-to").fill("2030-12-31T23:59");
  await ruleDialog.locator("#tr-reason").fill("E2E story verified tax rule");
  await ruleDialog.locator("#tr-ca").click();
  await ruleDialog.getByRole("button", { name: "Create draft" }).click();
  await expect(page.getByText("Draft rule created")).toBeVisible({ timeout: 20_000 });
  const ruleRow = page.locator("tbody tr").filter({ hasText: `${chosenVertical} · ${chosenCharge}` }).filter({ hasText: TAX_HSN }).first();
  await expect(ruleRow).toBeVisible();
  await expect(ruleRow).toContainText("DRAFT");
  await ruleRow.getByRole("button", { name: /Publish/ }).click();
  const publishDialog = page.getByRole("dialog");
  await expect(publishDialog.getByText("Publish tax rule — before and after")).toBeVisible({ timeout: 20_000 });
  await publishDialog.getByPlaceholder("e.g. CBIC notification 12/2026").fill(`${TAX_LEGAL} CA approved`);
  await publishDialog.getByRole("button", { name: "Publish rule" }).click();
  await expect(page.getByText(/^Rule taxrule-[0-9a-f]+ published$/).first()).toBeVisible({ timeout: 20_000 });
  await save(600);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: "Tax Rule Ledger" }).click();
  const publishedRow = page.locator("tbody tr").filter({ hasText: `${chosenVertical} · ${chosenCharge}` }).filter({ hasText: TAX_HSN }).filter({ hasText: "PUBLISHED" }).first();
  await expect(publishedRow).toBeVisible({ timeout: 30_000 });
  await expect(publishedRow).toContainText(chosenVertical);
  await assertImagesLoaded(page, "tax ledger");

  // 3. Weather Control via the header link from GST & Tax Control: manual rain override.
  await page.getByRole("link", { name: /Weather control/i }).click();
  await expect(page).toHaveURL(/\/admin\/super\/weather$/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Weather Control", level: 1, exact: true })).toBeVisible({ timeout: 60_000 });
  await page.locator("#wo-district").waitFor({ state: "visible", timeout: 20_000 });
  await save(500);
  await page.locator("#wo-district").fill(DISTRICT_CODE);
  await page.locator("#wo-mode").selectOption("MANUAL_OVERRIDE");
  await page.locator("#wo-fee").fill("12");
  await page.locator("#wo-share").fill("10000");
  await page.locator("#wo-eta").fill("10");
  await page.locator("#wo-exp").fill("2026-12-28T23:59");
  await page.locator("#wo-reason").fill(RAIN_REASON);
  await page.getByRole("button", { name: "Save override" }).click();
  await expect(page.getByText("Weather override saved")).toBeVisible({ timeout: 20_000 });
  await save(600);
  await page.reload({ waitUntil: "domcontentloaded" });
  const overrideRow = page.locator("li").filter({ hasText: DISTRICT_CODE }).filter({ hasText: RAIN_REASON }).first();
  await expect(overrideRow).toBeVisible({ timeout: 30_000 });
  await assertImagesLoaded(page, "weather control");

  // 4. Festival & Store Offers: festival surge window for the story city.
  await page.goto(`${PORTAL}/admin/super/festival`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Festival & Store Offers", level: 1, exact: true })).toBeVisible({ timeout: 60_000 });
  await save(500);
  await page.getByRole("tab", { name: "Calendar Envelopes" }).click();
  await page.locator("#fc-name").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator("#fc-name").fill(FESTIVAL_NAME);
  await page.locator("#fc-start").fill("2026-12-27T10:00");
  await page.locator("#fc-end").fill("2026-12-29T22:00");
  await page.locator("#fc-revert").fill("2026-12-29T23:00");
  await page.locator("#fc-surge").fill("10");
  await page.locator("#fc-phase").selectOption("PEAK");
  await page.locator("#fc-district").fill(DISTRICT_CODE);
  await page.locator("#fc-verticals").fill("FOOD, MART");
  await page.getByRole("button", { name: "Create window" }).click();
  await expect(page.getByText("Festival window created")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(FESTIVAL_NAME)).toBeVisible();
  await save(600);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: "Calendar Envelopes" }).click();
  await expect(page.getByText(FESTIVAL_NAME)).toBeVisible({ timeout: 30_000 });
  await assertImagesLoaded(page, "festival calendar");

  // 5. Contract Tiers: show that the fee-tier table renders real rows.
  await page.goto(`${PORTAL}/admin/super/contract-tiers`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Contract Tiers", level: 1, exact: true })).toBeVisible({ timeout: 60_000 });
  await save(900);
  await expect(page.locator("tbody tr").first()).toBeVisible({ timeout: 20_000 });
  await assertImagesLoaded(page, "contract tiers");

  const html = await page.content();
  expect(html.includes("mock://"), "mock:// leaked into page HTML").toBe(false);

  await page.goto(`${PORTAL}/admin/super/pricing`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Order Fees", level: 1, exact: true })).toBeVisible({ timeout: 60_000 });
  await save(800);

  // Recorded flaw-free before geometry reuses the browser.
  const video = await finalizeStoryVideo(page, context, CLIP);
  expect(video.size).toBeGreaterThan(MIN_STORY_VIDEO_BYTES);

  expect(captured.pageErrors, "page errors").toEqual([]);
  expect(captured.consoleErrors, "console errors").toEqual([]);
  expect(captured.badResponses, "unexpected 4xx/5xx responses").toEqual([]);
  expect(captured.mockUrls, "mock:// requests").toEqual([]);

  // 6. Geometry audit on the four money pages + contract tiers across five viewports.
  const geoContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const geoPage = await geoContext.newPage();
  geoPage.setDefaultTimeout(30_000);
  await geoPage.goto(`${PORTAL}/login`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await geoPage.locator("#email").fill(email);
  await geoPage.locator("#password").fill(password);
  await geoPage.getByRole("button", { name: /^Sign in/i }).click();
  await geoPage.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 60_000 });
  const violations: string[] = [];
  const routes = [
    "/admin/super/pricing",
    "/admin/super/gst-rates",
    "/admin/super/weather",
    "/admin/super/festival",
    "/admin/super/contract-tiers",
  ];
  for (const route of routes) {
    for (const vp of GEOMETRY_VIEWPORTS) {
      if ("optional" in vp && vp.optional) continue;
      await geoPage.setViewportSize({ width: vp.width, height: vp.height });
      await geoPage.goto(`${PORTAL}${route}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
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
  expect(violations, violations.slice(0, 30).join("\n")).toEqual([]);
});

test.afterAll(() => {
  for (const name of [join(tmpdir(), "faazio-story-ch1-02-")]) {
    rmSync(name, { recursive: true, force: true });
  }
});
