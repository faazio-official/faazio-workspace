import { test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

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
  await page.setDefaultTimeout(8000);
  await page.goto(`${PORTAL}/login`, { waitUntil: "domcontentloaded" });
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.getByRole("button", { name: /^Sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 40000 });
}

test("probe4", async ({ browser }) => {
  test.setTimeout(120_000);
  const saCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const sa = await saCtx.newPage();
  await login(sa, process.env.E2E_SA_EMAIL!, process.env.E2E_SA_PW!);
  await sa.goto(`${PORTAL}/admin/super/sdui`, { waitUntil: "domcontentloaded" });
  await sa.waitForTimeout(4000);
  const sdui = await sa.evaluate(async () => {
    const keys = Object.keys(localStorage);
    let tok = "";
    let raw = "";
    for (const k of keys) {
      const val = localStorage.getItem(k) ?? "";
      if (val.length > 20) raw = `${k}=${val.slice(0, 40)}`;
      try {
        const v = JSON.parse(val);
        const stack = [v];
        while (stack.length) {
          const o: any = stack.pop();
          if (!o || typeof o !== "object") continue;
          for (const kk of Object.keys(o)) {
            if (/token/i.test(kk) && typeof o[kk] === "string" && o[kk].length > 20) tok = o[kk];
            if (typeof o[kk] === "object") stack.push(o[kk]);
          }
        }
      } catch { /* ignore */ }
    }
    const out: Record<string, unknown> = { keys, raw, tokLen: tok.length };
    const tryUrl = async (u: string, auth: boolean) => {
      const r = await fetch(u, { headers: auth && tok ? { Authorization: `Bearer ${tok}` } : {} });
      const t = await r.text();
      return { status: r.status, body: t.slice(0, 900) };
    };
    out.adminLayout = await tryUrl("http://127.0.0.1:28080/admin/sdui/layout?vertical=MART&screen=home&district_id=TTC", true);
    out.adminLayoutAlt = await tryUrl("http://127.0.0.1:28080/admin/sdui/layouts?vertical=MART&screen=home", true);
    out.publicEpoch = await tryUrl("http://127.0.0.1:28080/sdui/epoch?vertical=MART&screen=home&district_id=TTC", false);
    out.publicLayout = await tryUrl("http://127.0.0.1:28080/sdui/layout?vertical=MART&screen=home&district_id=TTC", false);
    return out;
  });
  console.log("SDUI:", JSON.stringify(sdui).slice(0, 2600));
  await saCtx.close();

  const live = envFile();
  const sCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const s = await sCtx.newPage();
  await login(s, live.E2E_SELLER_EMAIL!, live.E2E_SELLER_PASSWORD!);
  await s.goto(`${PORTAL}/seller/products/new`, { waitUntil: "domcontentloaded" });
  await s.waitForTimeout(3000);
  console.log("NEWPROD url:", s.url());
  console.log("NEWPROD labels:", JSON.stringify((await s.locator("label").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").slice(0, 30)).slice(0, 25)));
  console.log("NEWPROD buttons:", JSON.stringify((await s.locator("button").allInnerTexts()).filter(Boolean).slice(0, 15)));
  await sCtx.close();
});
