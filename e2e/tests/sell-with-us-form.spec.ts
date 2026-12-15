import { expect, test } from "@playwright/test";

// The sell-with-us application form is the customer's entry into the seller review flow. Without a
// gateway the category picker cannot load, so this always-on spec proves what the page itself
// owns: the form renders every section, and an empty submit is refused instead of advancing.
// The full submit path is covered by seller-application-envelope.spec.ts (needs E2E_GATEWAY_URL).
test.describe("sell-with-us application form", () => {
  test("renders and refuses an empty submit", async ({ page }) => {
    await page.goto("/sell-with-us");

    await expect(page.getByRole("heading", { name: "Business details" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Shop location" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "What you sell" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue to KYC and bank" })).toBeVisible();

    await page.getByRole("button", { name: "Continue to KYC and bank" }).click();
    await expect(page.getByRole("heading", { name: "Business details" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "KYC and bank" })).toHaveCount(0);
  });
});
