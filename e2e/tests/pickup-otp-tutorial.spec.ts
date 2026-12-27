import { expect, test } from "@playwright/test";

// The seller help-centre tutorial must teach OTP handover only; the QR scanner step was removed.
test("seller help-centre walks pickup handover through OTP, not QR", async ({ page }) => {
  await page.goto("/help-centre");

  const ordersChapter = page.getByText("Orders", { exact: false }).first();
  await expect(ordersChapter).toBeVisible();

  const body = await page.locator("body").innerText();
  expect(body).toMatch(/Pickup OTP/i);
  expect(body).not.toMatch(/Pickup QR/i);
});
