import { test, type BrowserContext, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { GEOMETRY_VIEWPORTS, auditGeometry } from "../helpers/geometryAudit";

const PORTAL = process.env.E2E_PORTAL_URL || "http://127.0.0.1:3100";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing ${name}`);
  return value;
}

async function login(page: Page, email: string, password: string) {
  const cachePath = join(tmpdir(), `faazio-sweep-session-${createHash("sha1").update(PORTAL + "|" + email).digest("hex").slice(0, 12)}.json`);
  if (existsSync(cachePath)) {
    try {
      const cached = JSON.parse(readFileSync(cachePath, "utf8")) as { cookies?: Awaited<ReturnType<BrowserContext["storageState"]>>["cookies"] };
      if (cached.cookies?.length) {
        await page.context().addCookies(cached.cookies);
        const me = await page.request.get(PORTAL + "/api/auth/portal/me");
        const body = (await me.json().catch(() => null)) as { user?: unknown } | null;
        if (me.ok() && body?.user) return;
        await page.context().clearCookies();
      }
    } catch { /* ignore */ }
  }
  await page.goto(PORTAL + "/login", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#email", { timeout: 60_000 });
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click('button[type="submit"]');
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 90_000 });
  writeFileSync(cachePath, JSON.stringify({ cookies: (await page.context().storageState()).cookies }), { mode: 0o600 });
}

test("dump geometry", async ({ page }) => {
  test.setTimeout(420_000);
  const landingBase = String(test.info().project.use.baseURL || process.env.E2E_LANDING_URL || "http://127.0.0.1:3210");
  const password = requireEnv("E2E_ROLE_PASSWORD");
  const saEmail = requireEnv("E2E_SA_EMAIL");
  const saPw = requireEnv("E2E_SA_PW");
  const landingRoutes = ["/", "/sell-with-us", "/about", "/cookies", "/disclaimer", "/download", "/faq", "/help-centre", "/karaikal", "/partners", "/partner-terms", "/privacy", "/refunds", "/seller-terms", "/terms", "/tutorial"];
  const targets: { name: string; url: string; role?: "seller" | "admin" }[] = process.env.GEOM_LANDING_ROUTES
    ? landingRoutes.map((route) => ({ name: `landing ${route}`, url: new URL(route, landingBase).toString() }))
    : [
        { name: "landing /", url: new URL("/", landingBase).toString() },
        { name: "landing /sell-with-us", url: new URL("/sell-with-us", landingBase).toString() },
        { name: "seller /seller", url: PORTAL + "/seller", role: "seller" },
        { name: "seller /seller/settings", url: PORTAL + "/seller/settings", role: "seller" },
        { name: "admin /admin/super", url: PORTAL + "/admin/super", role: "admin" },
        { name: "admin /admin/super/sdui", url: PORTAL + "/admin/super/sdui", role: "admin" },
        { name: "admin /admin/super/incentives", url: PORTAL + "/admin/super/incentives", role: "admin" },
      ];
  const all: any[] = [];
  for (const target of targets) {
    await page.context().clearCookies();
    if (target.role === "seller") await login(page, process.env.E2E_SELLER_EMAIL || "e2e-seller-food@e2e.local", password);
    if (target.role === "admin") await login(page, saEmail, saPw);
    for (const vp of GEOMETRY_VIEWPORTS) {
      if ("optional" in vp && vp.optional) continue;
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(target.url, { waitUntil: process.env.GEOM_LANDING_ROUTES ? "domcontentloaded" : "load", timeout: 45_000 });
      await page.waitForTimeout(process.env.GEOM_LANDING_ROUTES ? 350 : 800);
      const res = await auditGeometry(page, { url: target.url, viewport: vp.name, theme: "light" });
      for (const i of res.issues) all.push({ target: target.name, vp: vp.name, ...i });
    }
  }
  writeFileSync(process.env.GEOM_OUT || "/tmp/geom-violations.json", JSON.stringify(all, null, 2));
  console.log("TOTAL", all.length);
});
