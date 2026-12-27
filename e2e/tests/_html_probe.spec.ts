import { test, type BrowserContext, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const PORTAL = process.env.E2E_PORTAL_URL || "http://127.0.0.1:3100";

async function login(page: Page, email: string, password: string) {
  const cachePath = join(tmpdir(), `faazio-sweep-session-${createHash("sha1").update(PORTAL + "|" + email).digest("hex").slice(0, 12)}.json`);
  if (existsSync(cachePath)) {
    const cached = JSON.parse(readFileSync(cachePath, "utf8")) as { cookies?: Awaited<ReturnType<BrowserContext["storageState"]>>["cookies"] };
    if (cached.cookies?.length) {
      await page.context().addCookies(cached.cookies);
      const me = await page.request.get(PORTAL + "/api/auth/portal/me");
      const body = (await me.json().catch(() => null)) as { user?: unknown } | null;
      if (me.ok() && body?.user) return;
    }
  }
  await page.goto(PORTAL + "/login", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#email", { timeout: 60_000 });
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click('button[type="submit"]');
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 90_000 });
  writeFileSync(cachePath, JSON.stringify({ cookies: (await page.context().storageState()).cookies }), { mode: 0o600 });
}

test("probe4", async ({ page }) => {
  await login(page, process.env.E2E_SA_EMAIL || "", process.env.E2E_SA_PW || "");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(PORTAL + "/admin/super", { waitUntil: "load", timeout: 60_000 });
  await page.waitForTimeout(1200);
  const res = await page.evaluate(() => {
    const links = [...document.querySelectorAll("a.focus-ringed.group")];
    const buttons = [...document.querySelectorAll("button.inline-flex.items-center")];
    const hits: unknown[] = [];
    for (const a of links) {
      const ra = a.getBoundingClientRect();
      for (const b of buttons) {
        if (a.contains(b) || b.contains(a)) continue;
        const rb = b.getBoundingClientRect();
        if (ra.left < rb.right && ra.right > rb.left && ra.top < rb.bottom && ra.bottom > rb.top) {
          hits.push({
            a: a.outerHTML.slice(0, 160), ar: [ra.left, ra.top, ra.width, ra.height],
            b: b.outerHTML.slice(0, 200), br: [rb.left, rb.top, rb.width, rb.height],
          });
        }
      }
    }
    return hits;
  });
  await page.goto(PORTAL + "/admin/super/sdui", { waitUntil: "load", timeout: 60_000 });
  await page.waitForTimeout(1200);
  const chips = await page.evaluate(() =>
    [...document.querySelectorAll("span.shrink-0.rounded-full")].slice(0, 8).map((el) => ({
      text: el.textContent, style: el.getAttribute("style"), color: getComputedStyle(el).color, bg: getComputedStyle(el).backgroundColor,
    })),
  );
  const links = await page.evaluate(() =>
    [...document.querySelectorAll("a.font-medium.text-primary")].map((el) => ({ html: el.outerHTML.slice(0, 180), r: (() => { const x = el.getBoundingClientRect(); return [x.left, x.top, x.width, x.height]; })() })),
  );
  writeFileSync("/tmp/probe4.json", JSON.stringify({ res, chips, links }, null, 2));
});
