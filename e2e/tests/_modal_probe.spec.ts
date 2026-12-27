import { test, expect } from "@playwright/test";
import { auditGeometry, GEOMETRY_VIEWPORTS } from "../helpers/geometryAudit";

const PORTAL = process.env.E2E_PORTAL_URL || "http://127.0.0.1:3100";

test("modal probe", async ({ page }) => {
  test.setTimeout(180_000);
  const t0 = Date.now();
  const log = (...a: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
  const password = process.env.E2E_ROLE_PASSWORD!;
  const cases = [
    {
      name: "mart-ads",
      email: "e2e-seller-mart@e2e.local",
      pw: password,
      url: PORTAL + "/seller/ads",
      open: async () => {
        await page.getByRole("button", { name: /create campaign/i }).first().click({ timeout: 15_000 });
      },
    },
    {
      name: "overlay",
      email: process.env.E2E_SELLER_EMAIL || "e2e-seller-food@e2e.local",
      pw: password,
      url: PORTAL + "/seller/orders",
      open: async () => undefined,
    },
    {
      name: "admin-inspect",
      email: process.env.E2E_SA_EMAIL!,
      pw: process.env.E2E_SA_PW!,
      url: PORTAL + "/admin/super/products",
      open: async () => {
        await page.getByRole("button", { name: /^live\b/i }).first().click({ timeout: 15_000 });
        await page.getByRole("button", { name: /^inspect$/i }).first().click({ timeout: 15_000 });
      },
    },
  ];
  for (const c of cases) {
    await page.context().clearCookies();
    log("login", c.name);
    await page.goto(PORTAL + "/login", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#email", { timeout: 30_000 });
    await page.fill("#email", c.email);
    await page.fill("#password", c.pw);
    await page.click('button[type="submit"]');
    await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60_000 });
    log("logged in", c.name);
    for (const vp of GEOMETRY_VIEWPORTS) {
      if ("optional" in vp && vp.optional) continue;
      log("vp goto", c.name, vp.name);
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(c.url, { waitUntil: "domcontentloaded", timeout: 45_000 });
      await page.waitForTimeout(500);
      log("vp open", c.name, vp.name);
      await c.open();
      const dialog = page.locator('[role="dialog"], [role="alertdialog"]').first();
      await expect(dialog).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(300);
      log("vp audit", c.name, vp.name);
      const res = await auditGeometry(page, { url: c.url, viewport: vp.name, theme: "light" });
      log("vp issues", c.name, vp.name, res.issues.length, res.issues.slice(0, 5).map((i) => `${i.kind} ${i.selector} ${i.detail}`).join(" ; "));
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      if (c.name !== "overlay" && await dialog.isVisible().catch(() => false)) {
        log("vp still visible, trying close");
        await page.getByRole("button", { name: /close|cancel/i }).first().click({ timeout: 5000 }).catch(() => undefined);
      }
      log("vp done", c.name, vp.name);
    }
  }
});
