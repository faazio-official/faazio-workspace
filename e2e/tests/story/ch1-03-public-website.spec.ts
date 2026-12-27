import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GEOMETRY_VIEWPORTS, auditGeometry } from "../../helpers/geometryAudit";
import { MIN_STORY_VIDEO_BYTES, finalizeStoryVideo } from "../../helpers/storyRecorder";

const LANDING = (process.env.E2E_LANDING_URL ?? "http://127.0.0.1:3210").replace(/\/$/, "");
const CLIP = "1 - Setting Up the Business (Admin)/03 - Visiting the Public Website.webm";

const ROUTES: { path: string; finalPath: string; h1: RegExp }[] = [
  { path: "/", finalPath: "/", h1: /Your neighbourhood,\s*in one app/i },
  { path: "/about", finalPath: "/about", h1: /Your neighbourhood, in one app/i },
  { path: "/cookies", finalPath: "/cookies", h1: /A light touch on cookies/i },
  { path: "/disclaimer", finalPath: "/disclaimer", h1: /What to keep in mind/i },
  { path: "/download", finalPath: "/download", h1: /A little more life/i },
  { path: "/faq", finalPath: "/faq", h1: /A little clarity goes a long way/i },
  { path: "/help-centre", finalPath: "/help-centre", h1: /Every seller workflow, in one place/i },
  { path: "/karaikal", finalPath: "/karaikal", h1: /Made for Karaikal/i },
  { path: "/partners", finalPath: "/partners", h1: /Local favourites/i },
  { path: "/partner-terms", finalPath: "/seller-terms", h1: /The agreement behind the shop counter/i },
  { path: "/privacy", finalPath: "/privacy", h1: /Your privacy, in plain language/i },
  { path: "/refunds", finalPath: "/refunds", h1: /Returns, refunds, and cancellations/i },
  { path: "/sell-with-us", finalPath: "/sell-with-us", h1: /Sell on Faazio/i },
  { path: "/seller-terms", finalPath: "/seller-terms", h1: /The agreement behind the shop counter/i },
  { path: "/terms", finalPath: "/terms", h1: /The ground rules, in plain language/i },
  { path: "/tutorial", finalPath: "/help-centre", h1: /Every seller workflow, in one place/i },
];

type Trace = { consoleErrors: string[]; pageErrors: string[]; badResponses: string[]; mockUrls: string[] };

function attach(page: Page, trace: Trace) {
  page.on("console", (m) => {
    if (m.type() === "error") trace.consoleErrors.push(`${page.url()} :: ${m.text()}`);
  });
  page.on("pageerror", (e) => trace.pageErrors.push(`${page.url()} :: ${String(e)}`));
  page.on("response", (r) => {
    if (r.status() >= 400) trace.badResponses.push(`${r.status()} ${r.request().method()} ${r.url()}`);
  });
  page.on("request", (q) => {
    if (q.url().startsWith("mock://")) trace.mockUrls.push(q.url());
  });
}

async function brokenImages(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.images)
      .filter((i) => !i.complete || i.naturalWidth === 0)
      .map((i) => i.currentSrc || i.src || "(no src)"),
  );
}

test("Ch1-03 public website 16 routes clip, assertions and geometry", async ({ browser }) => {
  test.setTimeout(420_000);
  const trace: Trace = { consoleErrors: [], pageErrors: [], badResponses: [], mockUrls: [] };

  // 1. Recorded walkthrough at desktop.
  const tmpVideoDir = mkdtempSync(join(tmpdir(), "faazio-story-ch1-03-"));
  const context: BrowserContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: tmpVideoDir, size: { width: 1440, height: 900 } },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  attach(page, trace);
  const seen = new Set<string>();

  for (const entry of ROUTES) {
    const response = await page.goto(`${LANDING}${entry.path}`, { waitUntil: "load", timeout: 60_000 });
    expect(response?.status(), `${entry.path} HTTP status`).toBe(200);
    await page.waitForURL((url) => url.pathname === entry.finalPath, { timeout: 20_000 });
    const h1 = page.getByRole("heading", { level: 1 }).first();
    await expect(h1, `${entry.path} heading`).toBeVisible();
    await expect(h1).toHaveText(entry.h1);
    await page.waitForTimeout(600);
    // Scroll through the page so the clip shows real content, then settle at the top.
    await page.evaluate(async () => {
      const step = window.innerHeight * 0.8;
      for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
        window.scrollTo({ top: y });
        await new Promise((r) => setTimeout(r, 120));
      }
    });
    await page.waitForTimeout(400);
    await page.evaluate(() => window.scrollTo({ top: 0 }));
    await page.waitForTimeout(300);
    const broken = await brokenImages(page);
    expect(broken, `${entry.path}: broken images`).toEqual([]);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(overflow, `${entry.path}: horizontal overflow at 1440`).toBe(false);
    const html = await page.content();
    expect(html.includes("mock://"), `${entry.path}: mock:// leaked`).toBe(false);
    seen.add(entry.path);
  }
  expect(seen.size).toBe(16);

  const video = await finalizeStoryVideo(page, context, CLIP);
  expect(video.size).toBeGreaterThan(MIN_STORY_VIDEO_BYTES);

  expect(trace.pageErrors, "page errors").toEqual([]);
  expect(trace.consoleErrors, "console errors").toEqual([]);
  expect(trace.badResponses, "unexpected 4xx/5xx responses").toEqual([]);
  expect(trace.mockUrls, "mock:// requests").toEqual([]);

  // 2. Geometry audit across all 16 routes and five viewports.
  const violations: string[] = [];
  for (const vp of GEOMETRY_VIEWPORTS) {
    if ("optional" in vp && vp.optional) continue;
    const geoContext = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
    const geoPage = await geoContext.newPage();
    for (const entry of ROUTES) {
      await geoPage.goto(`${LANDING}${entry.path}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await geoPage.waitForTimeout(700);
      const result = await auditGeometry(geoPage, {
        url: `${LANDING}${entry.path}`,
        viewport: vp.name,
        theme: "light",
      });
      for (const issue of result.issues) {
        violations.push(`${entry.path} [${vp.name}] ${issue.kind} ${issue.selector}: ${issue.detail}`);
      }
    }
    await geoContext.close();
  }
  expect(violations, violations.slice(0, 30).join("\n")).toEqual([]);
});
