import pw from "../../../../e2e/node_modules/@playwright/test/index.js";
import type { Page, Route } from "@playwright/test";

const { expect, test } = pw as typeof import("@playwright/test");

// Wave 3 seller product form: drug schedule + HSN code render, prefill and save for PHARMA.
// The gateway is route-mocked so nothing reaches production data.

const SELLER_USER = {
  id: "wave3-seller-user",
  email: "seller@wave3.invalid",
  name: "Wave3 Seller",
  role: "SELLER",
  mustChange: false,
  sellerId: "seller-wave3",
  capabilities: [],
};

const STORE = {
  id: "store-ph1",
  sellerId: "seller-wave3",
  name: "HealthPlus Pharmacy",
  app: "PHARMA",
  isLive: true,
  isOpen: true,
  openTime: "09:00",
  closeTime: "21:00",
  platformFeePct: 10,
  approvalStatus: "APPROVED",
};

const TREE = [
  { id: "cat-root", name: "Medicines", parentId: null, app: "PHARMA", gstRatePct: 12 },
  { id: "cat-leaf", name: "Tablets", parentId: "cat-root", app: "PHARMA", gstRatePct: 12 },
];

const PRODUCT = {
  id: "p1",
  name: "Paracetamol 500mg",
  status: "ACTIVE",
  sellerId: "seller-wave3",
  storeId: "store-ph1",
  app: "PHARMA",
  category: "Tablets",
  taxonomyCategoryId: "cat-leaf",
  parentCategoryId: "cat-root",
  parentCategoryName: "Medicines",
  gstRatePct: 12,
  pricePaisa: 3000,
  price: 30,
  mrpPaisa: 3500,
  unit: "Strip of 10",
  packType: "STRIP",
  netQty: 10,
  netUnit: "tablet",
  inStock: true,
  isPrescription: true,
  drugSchedule: "H",
  hsnCode: "3004",
  imageKey: "r2:catalog/p1.jpg",
  imageUrl: "",
};

type MockState = { saved: Record<string, unknown> | null };

async function mockPortal(page: Page): Promise<MockState> {
  const state: MockState = { saved: null };
  await page.route("**/api/auth/portal/**", (route: Route) =>
    route.fulfill({
      json: { user: SELLER_USER, expiresIn: 3600, activeSlot: 0, validSlots: [0], preferredLanguage: "en" },
    }),
  );
  await page.route("**/api/version", (route: Route) => route.fulfill({ json: { buildId: "" } }));
  await page.route("**/fonts.googleapis.com/**", (route: Route) =>
    route.fulfill({ status: 200, contentType: "text/css", body: "" }),
  );
  await page.route("**/fonts.gstatic.com/**", (route: Route) => route.abort());
  await page.route("**/api/gateway/**", async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^.*\/api\/gateway/, "");
    if (path === "/seller/stores") return route.fulfill({ json: [STORE] });
    if (path === "/sellers/me") {
      return route.fulfill({ json: { id: "seller-wave3", readiness: { creationReady: true, setupComplete: true } } });
    }
    if (path === "/categories") return route.fulfill({ json: TREE });
    if (path === "/seller/products/p1" && req.method() === "GET") {
      return route.fulfill({ json: { product: PRODUCT, siblings: [] } });
    }
    if (path === "/seller/products/p1" && req.method() === "PUT") {
      state.saved = req.postDataJSON() as Record<string, unknown>;
      return route.fulfill({ json: { product: PRODUCT } });
    }
    return route.fulfill({ json: [] });
  });
  return state;
}

async function openAsSeller(page: Page, path: string) {
  await page.context().addCookies([{ name: "faazio_prt", value: "wave3-test", domain: "localhost", path: "/" }]);
  await page.goto(path);
}

function noHorizontalOverflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
}

test("new PHARMA product shows schedule & HSN and stays within phone and desktop widths", async ({ context }) => {
  const page = await context.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await mockPortal(page);
  await openAsSeller(page, "/seller/products/new");
  await page.waitForLoadState("networkidle");

  await expect(page.getByText("List a new product")).toBeVisible();
  const formSector = await page.locator("text=One page").textContent();
  expect(formSector ?? "").toContain("Pharma");

  const schedule = page.locator("label", { hasText: "Drug schedule" }).locator("select");
  await expect(schedule).toBeVisible();
  await expect(schedule).toHaveValue("OTC");
  await schedule.selectOption("H1");

  const hsn = page.locator("label", { hasText: "HSN code" }).locator("input");
  await expect(hsn).toBeVisible();
  await expect(hsn).toHaveAttribute("placeholder", "e.g. 3004");
  await hsn.fill("3004a9012");
  await expect(hsn).toHaveValue("30049012");

  const hsnBox = await hsn.boundingBox();
  expect(hsnBox).not.toBeNull();
  expect(hsnBox!.x).toBeGreaterThanOrEqual(0);
  expect(hsnBox!.x + hsnBox!.width).toBeLessThanOrEqual(391);
  expect(await noHorizontalOverflow(page)).toBe(true);
  await page.screenshot({ path: "/tmp/wave3-new-phone.png", fullPage: false });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(300);
  expect(await noHorizontalOverflow(page)).toBe(true);
  await page.screenshot({ path: "/tmp/wave3-new-desktop.png", fullPage: false });

  // No save happened on the create screen; just confirm the mock state stays clean.
  expect(state.saved).toBeNull();
});

test("edit PHARMA product prefills schedule & HSN and saves both", async ({ context }) => {
  const page = await context.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await mockPortal(page);
  await openAsSeller(page, "/seller/products/p1/edit");
  await page.waitForLoadState("networkidle");

  await expect(page.getByText("Edit product")).toBeVisible();
  const schedule = page.locator("label", { hasText: "Drug schedule" }).locator("select");
  await expect(schedule).toBeVisible();
  await expect(schedule).toHaveValue("H");
  const hsn = page.locator("label", { hasText: "HSN code" }).locator("input");
  await expect(hsn).toBeVisible();
  await expect(hsn).toHaveValue("3004");
  await page.screenshot({ path: "/tmp/wave3-edit-phone.png", fullPage: false });
  expect(await noHorizontalOverflow(page)).toBe(true);

  await schedule.selectOption("X");
  await hsn.fill("30049099");
  const save = page.getByRole("button", { name: "Save changes" });
  await expect(save).toBeEnabled();
  await save.click();
  await expect.poll(() => state.saved).not.toBeNull();
  expect(state.saved?.drugSchedule).toBe("X");
  expect(state.saved?.hsnCode).toBe("30049099");
  expect(state.saved?.isPrescription).toBe(true);
});
