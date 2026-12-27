import { test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { installMapsStub } from "../../helpers/mapsStub";

function envFile(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(resolve(__dirname, "../../artifacts/live.env"), "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]!] = m[2]!.replace(/^['"]|['"]$/g, "");
  }
  return out;
}
const PORTAL = process.env.E2E_PORTAL_URL ?? "http://127.0.0.1:3100";

async function login(page: import("@playwright/test").Page, email: string, password: string) {
  await page.goto(`${PORTAL}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#email", { timeout: 30000 });
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.getByRole("button", { name: /^Sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60000 });
}

test("probe3", async ({ browser }) => {
  test.setTimeout(180_000);

  const lctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await installMapsStub(lctx);
  const lp = await lctx.newPage();
  lp.on("console", (m) => { if (m.type() === "error") console.log("LANDING CONSOLE ERR:", m.text().slice(0, 160)); });
  await lp.goto("http://127.0.0.1:3210/sell-with-us", { waitUntil: "domcontentloaded", timeout: 60000 });
  await lp.waitForTimeout(2500);
  const search = lp.getByPlaceholder("Search your shop name or street");
  console.log("MAP searchVisible:", await search.isVisible().catch(() => false));
  await search.fill("Lalgudi bazaar");
  await lp.waitForTimeout(700);
  console.log("MAP suggestions:", JSON.stringify(await lp.locator(".map-picker-suggestion").allInnerTexts()));
  await lp.locator(".map-picker-suggestion").first().click().catch((e) => console.log("MAP click fail", String(e).slice(0, 120)));
  await lp.waitForTimeout(1000);
  console.log("MAP readout:", JSON.stringify(await lp.locator(".map-picker-readout").innerText().catch(() => "none")));
  console.log("MAP marker:", await lp.locator("[data-maps-stub=marker]").count(), "grid:", await lp.locator("[data-maps-stub=grid]").count());
  const map = lp.locator(".map-picker-map");
  const box = await map.boundingBox();
  if (box) await lp.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.4);
  await lp.waitForTimeout(900);
  console.log("MAP afterclick readout:", JSON.stringify(await lp.locator(".map-picker-readout").innerText().catch(() => "none")));
  await lctx.close();

  const saCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const sa = await saCtx.newPage();
  await login(sa, process.env.E2E_SA_EMAIL!, process.env.E2E_SA_PW!);
  await sa.goto(`${PORTAL}/admin/super/sellers`, { waitUntil: "domcontentloaded" });
  await sa.waitForTimeout(2500);
  await sa.getByRole("button", { name: /Pending review/i }).first().click().catch(() => {});
  await sa.waitForTimeout(2500);
  const rowButtons = await sa.locator("tbody tr").first().locator("button").evaluateAll((els) => els.map((e) => ({ t: (e.textContent ?? "").trim().slice(0, 40), a: (e.getAttribute("aria-label") ?? "").slice(0, 60) }))).catch(() => []);
  console.log("ADMIN first pending row buttons:", JSON.stringify(rowButtons));
  if (rowButtons.length) {
    await sa.locator("tbody tr").first().locator("button").first().click();
    await sa.waitForTimeout(1500);
    console.log("ADMIN dialog buttons:", JSON.stringify(await sa.locator("[role=dialog] button, dialog button").allInnerTexts()));
    console.log("ADMIN dialog text:", (await sa.locator("[role=dialog], dialog").first().innerText().catch(() => "none")).replace(/\s+/g, " ").slice(0, 260));
    await sa.keyboard.press("Escape").catch(() => {});
  }
  await sa.goto(`${PORTAL}/admin/super/sdui`, { waitUntil: "domcontentloaded" });
  await sa.waitForTimeout(3000);
  const sdui = await sa.evaluate(async () => {
    const keys = Object.keys(localStorage);
    let tok = "";
    for (const k of keys) {
      try {
        const v = JSON.parse(localStorage.getItem(k) ?? "");
        if (v && typeof v === "object") {
          if (v.accessToken) tok = v.accessToken;
          if (v.state && v.state.accessToken) tok = v.state.accessToken;
        }
      } catch { /* ignore */ }
    }
    const out: Record<string, unknown> = { keys, hasTok: !!tok };
    const tryUrl = async (u: string) => {
      const r = await fetch(u, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
      const t = await r.text();
      return { status: r.status, body: t.slice(0, 1200) };
    };
    out.adminLayout = await tryUrl("http://127.0.0.1:28080/admin/sdui/layout?vertical=MART&screen=home&district_id=TTC");
    out.publicLayout = await tryUrl("http://127.0.0.1:28080/sdui/layout?vertical=MART&screen=home&district_id=TTC");
    return out;
  });
  console.log("SDUI keys:", JSON.stringify((sdui as any).keys), "hasTok:", (sdui as any).hasTok);
  console.log("SDUI adminLayout:", JSON.stringify((sdui as any).adminLayout).slice(0, 1300));
  console.log("SDUI publicLayout:", JSON.stringify((sdui as any).publicLayout).slice(0, 500));
  await saCtx.close();

  const live = envFile();
  const sCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const s = await sCtx.newPage();
  await login(s, live.E2E_SELLER_EMAIL!, live.E2E_SELLER_PASSWORD!);
  await s.goto(`${PORTAL}/seller/products/new`, { waitUntil: "domcontentloaded" });
  await s.waitForTimeout(3500);
  console.log("NEWPROD url:", s.url());
  console.log("NEWPROD labels:", JSON.stringify((await s.locator("label").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").slice(0, 40)).slice(0, 30)));
  console.log("NEWPROD buttons:", JSON.stringify((await s.locator("button").allInnerTexts()).filter(Boolean).slice(0, 20)));
  await sCtx.close();
});
