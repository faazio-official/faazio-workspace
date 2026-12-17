import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/http", () => ({ remote: { post: vi.fn(async () => ({ ok: true })) } }));

import { remote } from "@/lib/api/http";
import {
  alertTransport,
  alertUnblockGuide,
  pushDeepLink,
  readAlertPermission,
  registerShellPushDevice,
  requestAlertPermission,
  resetAlertRegistration,
  toPushPayload,
  watchAlertPermission,
} from "@/lib/notifications/alertManager";

const storage = () => ({
  getItem: vi.fn(() => null),
  setItem: vi.fn(),
  removeItem: vi.fn(),
});

describe("alert permission manager", () => {
  afterEach(() => {
    resetAlertRegistration();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it("detects the seller shell before window.Notification", async () => {
    const browserAsk = vi.fn(async () => "granted");
    const getNotificationStatus = vi.fn(async () => "denied");
    const requestOrOpen = vi.fn(async () => "denied");
    vi.stubGlobal("window", {
      Notification: { permission: "default", requestPermission: browserAsk },
      FaazioShell: {
        isSellerShell: () => true,
        getNotificationStatus,
        requestOrOpenNotificationSettings: requestOrOpen,
      },
      localStorage: storage(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    expect(alertTransport()).toBe("seller-shell");
    await expect(readAlertPermission()).resolves.toBe("denied");
    await expect(requestAlertPermission()).resolves.toBe("denied");
    expect(getNotificationStatus).toHaveBeenCalledTimes(1);
    expect(requestOrOpen).toHaveBeenCalledTimes(1);
    expect(browserAsk).not.toHaveBeenCalled();
  });

  it("never asks the browser when the permission is already denied", async () => {
    const browserAsk = vi.fn(async () => "denied");
    vi.stubGlobal("window", {
      Notification: { permission: "denied", requestPermission: browserAsk },
      localStorage: storage(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    await expect(readAlertPermission()).resolves.toBe("denied");
    await expect(requestAlertPermission()).resolves.toBe("denied");
    expect(browserAsk).toHaveBeenCalledTimes(0);
  });

  it("registers a seller shell token as android_shell only once granted", async () => {
    vi.stubGlobal("window", {
      __faazioPushToken: "shell-fcm-token",
      __faazioPushPlatform: "android_shell",
      FaazioShell: {
        isSellerShell: () => true,
        getNotificationStatus: async () => "granted",
        getFcmToken: async () => "shell-fcm-token",
      },
      localStorage: storage(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    await expect(registerShellPushDevice(true)).resolves.toBe(true);
    expect(remote.post).toHaveBeenCalledWith("/notifications/register", {
      token: "shell-fcm-token",
      platform: "android_shell",
    });
  });

  it("re-checks on window focus and visibility events", () => {
    const listeners: Record<string, () => void> = {};
    const docListeners: Record<string, () => void> = {};
    vi.stubGlobal("window", {
      addEventListener: (name: string, callback: () => void) => {
        listeners[name] = callback;
      },
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: (name: string, callback: () => void) => {
        docListeners[name] = callback;
      },
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("navigator", { permissions: undefined });

    const onChange = vi.fn();
    const stop = watchAlertPermission(onChange);
    listeners["focus"]?.();
    docListeners["visibilitychange"]?.();
    expect(onChange).toHaveBeenCalledTimes(2);
    stop();
  });

  it("returns exact Chrome / Safari unblock steps", () => {
    const chrome = alertUnblockGuide(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
    );
    expect(chrome.browser).toContain("Chrome");
    expect(chrome.steps.join(" ")).toContain("tune icon");
    expect(alertUnblockGuide("Mozilla/5.0 (Macintosh) Safari/605.1.15").browser).toBe("Safari");
    expect(alertUnblockGuide("Mozilla/5.0 Firefox/128.0").browser).toBe("Firefox");
  });

  it("normalises FCM foreground payloads and routes deep links safely", () => {
    expect(
      toPushPayload({
        notification: { title: "New order", body: "Order ORD-1 needs your action" },
        data: { orderId: "ORD-1", kind: "SELLER_ORDER_NEW" },
      }),
    ).toEqual({
      title: "New order",
      body: "Order ORD-1 needs your action",
      data: { orderId: "ORD-1", kind: "SELLER_ORDER_NEW" },
    });
    expect(pushDeepLink({ orderId: "ORD-1" }, "seller")).toBe("/seller/orders/ORD-1");
    expect(
      pushDeepLink({ deepLink: "/admin/super/products?productId=P-1" }, "admin"),
    ).toBe("/admin/super/products?productId=P-1");
    expect(
      pushDeepLink({ deepLink: "/seller/orders/ORD-1" }, "admin"),
    ).toBeNull();
  });
});
