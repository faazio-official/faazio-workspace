import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { GEOMETRY_VIEWPORTS, auditGeometry } from "../helpers/geometryAudit";

const ROOT = join(__dirname, "..", "..");
const PLATFORM_APP = join(ROOT, "client/web/platform/app");
const LANDING_ROUTES = join(ROOT, "client/web/landingpage/src/routes");
const PORTAL = process.env.E2E_PORTAL_URL || "http://127.0.0.1:3100";
const ROUTE_TIMEOUT_MS = 30_000;
const CHUNK_SIZE = 6;

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function chunkTimeoutMs(size: number): number {
  return Math.max(120_000, size * (ROUTE_TIMEOUT_MS + 20_000));
}

function walkPages(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (["node_modules", ".next", "dist", ".git", "artifacts", ".vite"].includes(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walkPages(full, out);
    else if (name === "page.tsx") out.push(full);
  }
  return out;
}

const DYNAMIC_SEGMENTS: Record<string, string> = {
  "/seller/orders/[id]": "e2e-ord-new",
  "/seller/products/[id]/edit": "e2e-food-instock",
  "/admin/super/districts/[code]": "TTC",
  "/admin/super/orders/[id]": "e2e-ord-new",
  "/admin/super/sellers/[id]": "sel-e2e-food",
  "/admin/district/sellers/[id]": "sel-e2e-food",
};

function portalRoutes(prefix: string): string[] {
  return walkPages(PLATFORM_APP)
    .map((file) => {
      let route = relative(PLATFORM_APP, file).replace(/\/page\.tsx$/, "").replace(/^page\.tsx$/, "");
      route = route
        .split("/")
        .filter((seg) => !(seg.startsWith("(") && seg.endsWith(")")))
        .join("/");
      return "/" + route;
    })
    .filter((route) => route === prefix || route.startsWith(prefix + "/"))
    .map((route) => {
      if (!route.includes("[")) return route;
      if (!(route in DYNAMIC_SEGMENTS)) throw new Error(`No seeded id mapped for dynamic route ${route}`);
      return route.replace(/\[[^\]]+\]/g, DYNAMIC_SEGMENTS[route]);
    })
    .sort();
}

function landingRoutes(): string[] {
  return readdirSync(LANDING_ROUTES)
    .filter((name) => name.endsWith(".tsx") && name !== "__root.tsx")
    .map((name) => (name === "index.tsx" ? "/" : "/" + name.replace(/\.tsx$/, "")))
    .sort();
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`E2E setup error: ${name} is required (source e2e/artifacts/test-env.sh and e2e/artifacts/e2e-roles.env)`);
  return value;
}

function sessionCachePath(email: string): string {
  const digest = createHash("sha1").update(PORTAL + "|" + email).digest("hex").slice(0, 12);
  return join(tmpdir(), `faazio-sweep-session-${digest}.json`);
}

/**
 * Logs in through the login form once per account per machine, then reuses the session cookies.
 * The portal rate-limits repeated password logins, so a sweep that logged in per chunk tripped the
 * limit by the seventh seller login and timed out waiting for the redirect.
 */
async function login(page: Page, email: string, password: string) {
  const cachePath = sessionCachePath(email);
  if (existsSync(cachePath)) {
    try {
      const cached = JSON.parse(readFileSync(cachePath, "utf8")) as {
        cookies?: Awaited<ReturnType<BrowserContext["storageState"]>>["cookies"];
      };
      if (cached.cookies?.length) {
        await page.context().addCookies(cached.cookies);
        const me = await page.request.get(PORTAL + "/api/auth/portal/me");
        const body = (await me.json().catch(() => null)) as { user?: unknown } | null;
        if (me.ok() && body?.user) return;
        await page.context().clearCookies();
      }
    } catch {
      // A corrupt or expired cache falls through to a fresh form login.
    }
  }
  await page.goto(PORTAL + "/login", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#email", { timeout: 60_000 });
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click('button[type="submit"]');
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 90_000 });
  const state = await page.context().storageState();
  writeFileSync(cachePath, JSON.stringify({ cookies: state.cookies }), { mode: 0o600 });
}

interface PageFinding {
  route: string;
  status: number;
  consoleErrors: string[];
  pageErrors: string[];
  failedResponses: string[];
  brokenImages: number;
  overflow: boolean;
  emptyBody: boolean;
}

async function auditPage(page: Page, url: string, route: string): Promise<PageFinding> {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedResponses: string[] = [];
  const onConsole = (msg: { type(): string; text(): string }) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  };
  const onPageError = (err: Error) => pageErrors.push(String(err));
  const onResponse = (res: { status(): number; url(): string }) => {
    if (res.status() >= 400 && !res.url().includes("/favicon")) failedResponses.push(`${res.status()} ${res.url()}`);
  };
  page.on("console", onConsole);
  page.on("pageerror", onPageError);
  page.on("response", onResponse);
  let status = 0;
  try {
    const response = await page.goto(url, { waitUntil: "load", timeout: ROUTE_TIMEOUT_MS });
    status = response?.status() ?? 0;
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    await page.setViewportSize({ width: 1280, height: 800 });
    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    const brokenImages = await page.evaluate(
      () => Array.from(document.images).filter((img) => img.complete && img.naturalWidth === 0).length,
    );
    const emptyBody = (await page.locator("body").innerText()).trim().length < 20;
    return { route, status, consoleErrors, pageErrors, failedResponses, brokenImages, overflow: mobileOverflow || desktopOverflow, emptyBody };
  } finally {
    page.off("console", onConsole);
    page.off("pageerror", onPageError);
    page.off("response", onResponse);
  }
}

function assertClean(findings: PageFinding[]) {
  const bad = findings.filter(
    (f) => f.status !== 200 || f.consoleErrors.length || f.pageErrors.length || f.failedResponses.length || f.brokenImages || f.overflow || f.emptyBody,
  );
  expect(bad, JSON.stringify(bad, null, 2)).toEqual([]);
}

const landingAll = landingRoutes();
const sellerAll = portalRoutes("/seller");
const adminAll = portalRoutes("/admin");

test.describe("landing public routes", () => {
  chunks(landingAll, CHUNK_SIZE).forEach((routes, index) => {
    test(`landing chunk ${index + 1}: ${routes.join(", ")}`, async ({ page }) => {
      test.setTimeout(chunkTimeoutMs(routes.length));
      if (index === 0) expect(landingAll.length).toBe(16);
      const findings: PageFinding[] = [];
      for (const route of routes) {
        await page.setViewportSize({ width: 1440, height: 900 });
        findings.push(await auditPage(page, new URL(route, test.info().project.use.baseURL).toString(), route));
      }
      assertClean(findings);
    });
  });
});

test.describe("seller portal pages", () => {
  chunks(sellerAll, CHUNK_SIZE).forEach((routes, index) => {
    test(`seller chunk ${index + 1}: ${routes.join(", ")}`, async ({ page }) => {
      test.setTimeout(chunkTimeoutMs(routes.length));
      if (index === 0) expect(sellerAll.length).toBe(32);
      const password = requireEnv("E2E_ROLE_PASSWORD");
      const email = process.env.E2E_SELLER_EMAIL || "e2e-seller-food@e2e.local";
      await page.setViewportSize({ width: 1280, height: 800 });
      await login(page, email, password);
      const findings: PageFinding[] = [];
      for (const route of routes) {
        findings.push(await auditPage(page, PORTAL + route, route));
      }
      assertClean(findings);
    });
  });

  test("empty seller bank-account 404 renders the add-account empty state", async ({ page }) => {
    const password = requireEnv("E2E_ROLE_PASSWORD");
    await page.setViewportSize({ width: 1280, height: 800 });
    await login(page, "e2e-seller-empty@e2e.local", password);
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(String(err)));
    page.on("response", (res) => {
      const url = res.url();
      // The empty seller has no bank-account row yet: GET bank-account is expected to 404 once.
      const expectedEmpty = res.status() === 404 && /bank-account/.test(url);
      if (!expectedEmpty && res.status() >= 400) serverErrors.push(`${res.status()} ${url}`);
    });
    await page.goto(PORTAL + "/seller/settings", { waitUntil: "load" });
    await page.getByRole("tab", { name: "Bank & shop" }).or(page.getByRole("button", { name: "Bank & shop" })).first().click();
    await expect(page.getByText("No settlement account yet — add one to receive payouts.")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Add settlement account" })).toBeVisible();
    expect(pageErrors).toEqual([]);
    expect(serverErrors).toEqual([]);
    const unexpectedConsole = consoleErrors.filter((line) => !/bank-account|404/i.test(line));
    expect(unexpectedConsole).toEqual([]);
  });

  test("seller cannot open any /admin route", async ({ page }) => {
    const password = requireEnv("E2E_ROLE_PASSWORD");
    await page.setViewportSize({ width: 1280, height: 800 });
    await login(page, process.env.E2E_SELLER_EMAIL || "e2e-seller-food@e2e.local", password);
    await page.goto(PORTAL + "/admin/super", { waitUntil: "load" });
    await expect(page.getByText(/Not your workspace|limited to/i).first()).toBeVisible({ timeout: 20_000 });
    const body = await page.locator("body").innerText();
    expect(body).not.toMatch(/Super Admin Console/i);
  });
});

test.describe("admin portal pages", () => {
  chunks(adminAll, CHUNK_SIZE).forEach((routes, index) => {
    test(`admin chunk ${index + 1}: ${routes.join(", ")}`, async ({ page }) => {
      test.setTimeout(chunkTimeoutMs(routes.length));
      if (index === 0) expect(adminAll.length).toBe(71);
      const email = requireEnv("E2E_SA_EMAIL");
      const password = requireEnv("E2E_SA_PW");
      await page.setViewportSize({ width: 1440, height: 900 });
      await login(page, email, password);
      const findings: PageFinding[] = [];
      for (const route of routes) {
        findings.push(await auditPage(page, PORTAL + route, route));
      }
      assertClean(findings);
    });
  });
});

test.describe("geometry audit", () => {
  test("key routes hold geometry across 360/390/768/1280/1440", async ({ page }) => {
    test.setTimeout(420_000);
    const landingBase = String(
      test.info().project.use.baseURL || process.env.E2E_LANDING_URL || "http://127.0.0.1:3210",
    );
    const password = requireEnv("E2E_ROLE_PASSWORD");
    const saEmail = requireEnv("E2E_SA_EMAIL");
    const saPw = requireEnv("E2E_SA_PW");
    const targets: { name: string; url: string; role?: "seller" | "admin" }[] = [
      { name: "landing /", url: new URL("/", landingBase).toString() },
      { name: "landing /sell-with-us", url: new URL("/sell-with-us", landingBase).toString() },
      { name: "seller /seller", url: PORTAL + "/seller", role: "seller" },
      { name: "seller /seller/settings", url: PORTAL + "/seller/settings", role: "seller" },
      { name: "admin /admin/super", url: PORTAL + "/admin/super", role: "admin" },
      { name: "admin /admin/super/sdui", url: PORTAL + "/admin/super/sdui", role: "admin" },
      { name: "admin /admin/super/incentives", url: PORTAL + "/admin/super/incentives", role: "admin" },
    ];
    const violations: string[] = [];
    let checked = 0;
    for (const target of targets) {
      await page.context().clearCookies();
      if (target.role === "seller") {
        await login(page, process.env.E2E_SELLER_EMAIL || "e2e-seller-food@e2e.local", password);
      }
      if (target.role === "admin") await login(page, saEmail, saPw);
      for (const vp of GEOMETRY_VIEWPORTS) {
        if ("optional" in vp && vp.optional) continue;
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.goto(target.url, { waitUntil: "load", timeout: 60_000 });
        await page.waitForTimeout(800);
        const res = await auditGeometry(page, { url: target.url, viewport: vp.name, theme: "light" });
        checked++;
        for (const issue of res.issues) {
          violations.push(`${target.name} [${vp.name}] ${issue.kind} ${issue.selector}: ${issue.detail}`);
        }
      }
    }
    expect(checked).toBe(targets.length * 5);
    expect(violations, violations.slice(0, 40).join("\n")).toEqual([]);
  });

  test("every landing route holds geometry across 360/390/768/1280/1440", async ({ page }) => {
    test.setTimeout(600_000);
    const landingBase = String(
      test.info().project.use.baseURL || process.env.E2E_LANDING_URL || "http://127.0.0.1:3210",
    );
    const routes = landingRoutes();
    const violations: string[] = [];
    let checked = 0;
    for (const route of routes) {
      const url = new URL(route, landingBase).toString();
      for (const vp of GEOMETRY_VIEWPORTS) {
        if ("optional" in vp && vp.optional) continue;
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
        await page.waitForTimeout(350);
        const res = await auditGeometry(page, { url, viewport: vp.name, theme: "light" });
        checked++;
        for (const issue of res.issues) {
          violations.push(`landing ${route} [${vp.name}] ${issue.kind} ${issue.selector}: ${issue.detail}`);
        }
      }
    }
    expect(checked).toBe(routes.length * 5);
    expect(violations, violations.slice(0, 40).join("\n")).toEqual([]);
  });

  const portalGeometryRoutes = [...portalRoutes("/seller"), ...portalRoutes("/admin")].sort();
  for (const [index, chunk] of chunks(portalGeometryRoutes, 6).entries()) {
    test(`portal routes chunk ${index + 1} hold geometry across 360/390/768/1280/1440`, async ({ page }) => {
      test.setTimeout(600_000);
      const password = requireEnv("E2E_ROLE_PASSWORD");
      const saEmail = requireEnv("E2E_SA_EMAIL");
      const saPw = requireEnv("E2E_SA_PW");
      const violations: string[] = [];
      let checked = 0;
      let role: "seller" | "admin" | null = null;
      for (const route of chunk) {
        const nextRole: "seller" | "admin" = route.startsWith("/seller") ? "seller" : "admin";
        if (role !== nextRole) {
          await page.context().clearCookies();
          if (nextRole === "seller") {
            await login(page, process.env.E2E_SELLER_EMAIL || "e2e-seller-food@e2e.local", password);
          } else {
            await login(page, saEmail, saPw);
          }
          role = nextRole;
        }
        const url = PORTAL + route;
        for (const vp of GEOMETRY_VIEWPORTS) {
          if ("optional" in vp && vp.optional) continue;
          await page.setViewportSize({ width: vp.width, height: vp.height });
          await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
          await page.waitForTimeout(350);
          const res = await auditGeometry(page, { url, viewport: vp.name, theme: "light" });
          checked++;
          for (const issue of res.issues) {
            violations.push(`${route} [${vp.name}] ${issue.kind} ${issue.selector}: ${issue.detail}`);
          }
        }
      }
      expect(checked).toBe(chunk.length * 5);
      expect(violations, violations.slice(0, 40).join("\n")).toEqual([]);
    });
  }

  test("modals and drawers hold geometry across 360/390/768/1280/1440", async ({ page }) => {
    test.setTimeout(420_000);
    const password = requireEnv("E2E_ROLE_PASSWORD");
    const saEmail = requireEnv("E2E_SA_EMAIL");
    const saPw = requireEnv("E2E_SA_PW");
    const sellerEmail = process.env.E2E_SELLER_MART_EMAIL || "e2e-seller-mart@e2e.local";
    const cases: {
      name: string;
      role: "seller" | "mart" | "admin";
      url: string;
      open: () => Promise<void>;
      closeable?: boolean;
    }[] = [
      {
        name: "seller /seller/ads create sheet",
        role: "mart",
        url: PORTAL + "/seller/ads",
        open: async () => {
          await page.getByRole("button", { name: /create campaign/i }).first().click({ timeout: 15_000 });
        },
      },
      {
        name: "seller incoming order mandatory overlay",
        role: "seller",
        url: PORTAL + "/seller/orders",
        open: async () => undefined,
        closeable: false,
      },
      {
        name: "admin /admin/super/products inspect dialog",
        role: "admin",
        url: PORTAL + "/admin/super/products",
        open: async () => {
          await page.getByRole("button", { name: /^live\b/i }).first().click({ timeout: 15_000 });
          await page.getByRole("button", { name: /^inspect$/i }).first().click({ timeout: 15_000 });
        },
      },
    ];
    const violations: string[] = [];
    let checked = 0;
    for (const c of cases) {
      await page.context().clearCookies();
      if (c.role === "seller") {
        await login(page, process.env.E2E_SELLER_EMAIL || "e2e-seller-food@e2e.local", password);
      } else if (c.role === "mart") {
        await login(page, sellerEmail, password);
      } else {
        await login(page, saEmail, saPw);
      }
      for (const vp of GEOMETRY_VIEWPORTS) {
        if ("optional" in vp && vp.optional) continue;
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.goto(c.url, { waitUntil: "domcontentloaded", timeout: 45_000 });
        await page.waitForTimeout(500);
        await c.open();
        const dialog = page.locator('[role="dialog"], [role="alertdialog"]').first();
        await expect(dialog).toBeVisible({ timeout: 15_000 });
        await page.waitForTimeout(300);
        const res = await auditGeometry(page, { url: c.url, viewport: vp.name, theme: "light" });
        checked++;
        for (const issue of res.issues) {
          violations.push(`${c.name} [${vp.name}] ${issue.kind} ${issue.selector}: ${issue.detail}`);
        }
        if (c.closeable !== false) {
          await page.keyboard.press("Escape");
          await page.waitForTimeout(200);
          if (await dialog.isVisible().catch(() => false)) {
            await page.getByRole("button", { name: /close|cancel/i }).first().click().catch(() => undefined);
          }
        }
      }
    }
    expect(checked).toBe(cases.length * 5);
    expect(violations, violations.slice(0, 40).join("\n")).toEqual([]);
  });
});
