import pw from "../../../../e2e/node_modules/@playwright/test/index.js";
import type { Page, Route } from "@playwright/test";

const { expect, test } = pw as typeof import("@playwright/test");

// Wave 1 zero-collision verification for the seller console WebView + desktop browser alarms.
// The gateway is route-mocked so nothing reaches production data.

const SELLER_USER = {
  id: "wave1-seller-user",
  email: "seller@wave1.invalid",
  name: "Wave1 Seller",
  role: "SELLER",
  mustChange: false,
  sellerId: "seller-wave1",
  capabilities: [],
};

function portalSession() {
  return { user: SELLER_USER, expiresIn: 3600, activeSlot: 0, validSlots: [0], preferredLanguage: "en" };
}

function newOrderRow(id: string) {
  return {
    id,
    orderId: id,
    orderNumber: "W1-" + id,
    status: "NEW",
    customerName: "Wave1 Customer",
    customerPhone: "9999999999",
    total: 199,
    totalPaisa: 19900,
    itemCount: 1,
    placedAt: new Date().toISOString(),
    vendorStoreIds: ["store-wave1"],
    storeId: "store-wave1",
    fulfillment: "DELIVERY",
    paymentMethod: "COD",
  };
}

type MockState = { orders: unknown[]; ordersStatus: number };

async function mockPortal(page: Page): Promise<MockState> {
  const state: MockState = { orders: [], ordersStatus: 200 };
  await page.route("**/api/auth/portal/**", (route: Route) => route.fulfill({ json: portalSession() }));
  await page.route("**/api/version", (route: Route) => route.fulfill({ json: { buildId: "" } }));
  await page.route("**/fonts.googleapis.com/**", (route: Route) => route.fulfill({ status: 200, contentType: "text/css", body: "" }));
  await page.route("**/fonts.gstatic.com/**", (route: Route) => route.abort());
  await page.route("**/api/gateway/**", (route: Route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/seller/orders")) {
      if (state.ordersStatus !== 200) {
        return route.fulfill({ status: state.ordersStatus, json: { error: "session_expired", message: "session expired" } });
      }
      return route.fulfill({ json: state.orders });
    }
    return route.fulfill({ json: [] });
  });
  return state;
}

async function openSellerConsole(page: Page) {
  // Edge middleware only checks for the presence of the refresh cookie; /api/auth/portal/me is mocked.
  await page.context().addCookies([{ name: "faazio_prt", value: "wave1-test", domain: "localhost", path: "/" }]);
  await page.goto("/seller/orders");
}

async function triggerRevalidate(page: Page) {
  // SWR's focusThrottleInterval is 5s (live.ts), so wait past it before nudging a refetch.
  await page.waitForTimeout(6000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(2500);
}

test.describe("Wave 1 seller new-order alarms", () => {
  test("native WebView posts faazio:new-order start/stop and never plays browser audio or Notification", async ({ context }) => {
    const page = await context.newPage();
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>;
      w.__posts = [] as string[];
      w.__audioCalls = 0;
      w.__notifCalls = 0;
      w.__faazio = { webview: true, app: "seller", platform: "android", notifications: "granted" };
      w.ReactNativeWebView = { postMessage: (m: string) => (w.__posts as string[]).push(m) };
      const OrigAC = window.AudioContext;
      class CountingAC extends (OrigAC as never) {
        constructor(...args: never[]) {
          super(...args);
          (w.__audioCalls as number) += 1;
        }
      }
      w.AudioContext = CountingAC;
      const OrigNotif = window.Notification;
      class CountingNotif extends (OrigNotif as never) {
        constructor(...args: never[]) {
          super(...args);
          (w.__notifCalls as number) += 1;
        }
      }
      w.Notification = CountingNotif;
    });
    const state = await mockPortal(page);
    await openSellerConsole(page);
    await page.waitForLoadState("networkidle");

    state.orders = [newOrderRow("ord-1")];
    await triggerRevalidate(page);
    await page.waitForTimeout(3000);

    const posts = await page.evaluate(() => (window as unknown as Record<string, unknown>).__posts as string[]);
    const parsed = posts.map((p) => {
      try {
        return JSON.parse(p) as Record<string, unknown>;
      } catch {
        return { raw: p };
      }
    });
    const startPost = parsed.find(
      (p) => p.type === "faazio:new-order" && (p.state === "start" || p.phase === "start"),
    );
    expect(startPost, `posts: ${JSON.stringify(posts)}`).toBeTruthy();

    expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__audioCalls)).toBe(0);
    expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__notifCalls)).toBe(0);

    state.orders = [];
    await triggerRevalidate(page);
    await page.waitForTimeout(3000);
    const after = await page.evaluate(() => (window as unknown as Record<string, unknown>).__posts as string[]);
    const stopPost = after
      .map((p) => {
        try {
          return JSON.parse(p) as Record<string, unknown>;
        } catch {
          return {};
        }
      })
      .find((p) => p.type === "faazio:new-order" && (p.state === "stop" || p.phase === "stop"));
    expect(stopPost, `posts after accept: ${JSON.stringify(after)}`).toBeTruthy();
    await page.close();
  });

  test("standalone desktop browser: unlock banner, hidden tab still rings chime and shows Notification", async ({ context }) => {
    await context.grantPermissions(["notifications"]);
    const page = await context.newPage();
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>;
      w.__chimeCalls = 0;
      w.__notifCalls = 0;
      const OrigAC = window.AudioContext;
      class CountingAC extends (OrigAC as never) {
        constructor(...args: never[]) {
          super(...args);
        }
        createOscillator() {
          (w.__chimeCalls as number) += 1;
          return (OrigAC as unknown as { prototype: { createOscillator(): OscillatorNode } }).prototype.createOscillator.call(this);
        }
      }
      w.AudioContext = CountingAC;
      const OrigNotif = window.Notification;
      class CountingNotif extends (OrigNotif as never) {
        constructor(...args: never[]) {
          (w.__notifCalls as number) += 1;
          super(...args);
        }
      }
      w.Notification = CountingNotif;
    });
    const state = await mockPortal(page);
    await openSellerConsole(page);
    await page.waitForLoadState("networkidle");

    const enable = page.getByRole("button", { name: /^enable$/i });
    await expect(enable, "sound unlock banner should render for a standalone browser").toBeVisible({ timeout: 5000 });
    await enable.click();

    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });

    state.orders = [newOrderRow("ord-2")];
    await triggerRevalidate(page);
    await page.waitForTimeout(3000);

    expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__chimeCalls)).toBeGreaterThan(0);
    expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__notifCalls)).toBeGreaterThan(0);
    await page.close();
  });

  test("401 on the /seller/orders poll renders the session-expired re-login banner", async ({ context }) => {
    const page = await context.newPage();
    const state = await mockPortal(page);
    await openSellerConsole(page);
    await page.waitForLoadState("networkidle");

    state.ordersStatus = 401;
    await triggerRevalidate(page);
    await page.waitForTimeout(3000);

    const banner = page.getByRole("alert").filter({ hasText: /session has expired/i });
    await expect(banner).toBeVisible({ timeout: 5000 });
    await expect(banner.getByRole("link", { name: /sign in again/i })).toHaveAttribute("href", "/login");
    await page.close();
  });
});
