import { test } from "@playwright/test";
import { installMapsStub } from "../../helpers/mapsStub";

test("probe continue", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  await installMapsStub(ctx);
  page.on("console", (m) => console.log("CONSOLE", m.type(), m.text().slice(0, 200)));
  page.on("pageerror", (e) => console.log("PAGEERR", String(e).slice(0, 300)));
  await page.goto("http://127.0.0.1:3210/sell-with-us", { waitUntil: "domcontentloaded" });
  await page.getByRole("radio", { name: "FA MART" }).click();
  await page.fill("#sell-owner-name", "Probe Owner");
  await page.fill("#sell-owner-phone", "9876500001");
  await page.fill("#sell-shop-name", "Probe Mart");
  await page.fill("#sell-shop-phone", "9876500001");
  await page.fill("#sell-owner-email", "probe.mart@example.com");
  await page.waitForTimeout(1500);
  console.log("ADDR", await page.locator("#sell-shop-address").inputValue(), await page.locator("#sell-shop-address").getAttribute("readonly"));
  await page.selectOption("#sell-shop-category", { index: 1 });
  await page.waitForTimeout(800);
  await page.locator("#sell-shop-subcategory").click();
  await page.waitForTimeout(500);
  const all = page.locator(".sell-leaf-all input");
  console.log("ALLCOUNT", await all.count());
  if (await all.count()) await all.first().click({ force: true });
  await page.locator("#sell-shop-subcategory").click().catch(() => {});
  await page.waitForTimeout(400);
  const photos = page.locator("input[type=file][multiple]");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  await photos.setInputFiles({ name: "a.png", mimeType: "image/png", buffer: png });
  await page.waitForTimeout(300);
  console.log("PHOTOS", await page.locator(".sell-photo, img").count());
  const btn = page.getByRole("button", { name: "Continue to KYC and bank" });
  console.log("VALS", await page.locator("#sell-owner-phone").inputValue(), await page.locator("#sell-shop-phone").inputValue(), await page.locator("#sell-owner-email").inputValue(), await page.locator("#sell-shop-name").inputValue(), await page.locator("#sell-owner-name").inputValue());
  await btn.scrollIntoViewIfNeeded();
  await btn.click();
  await page.waitForTimeout(2000);
  const alerts = await page.locator('[role="alert"], .field-error, .sell-alert').allTextContents();
  console.log("ALERTS", JSON.stringify(alerts));
  console.log("PANVISIBLE", await page.locator("#sell-pan").isVisible().catch(() => false));
  console.log("SNAPTEXT", (await page.locator("body").innerText()).slice(0, 400).replace(/\n+/g, " | "));
  await ctx.close();
});
