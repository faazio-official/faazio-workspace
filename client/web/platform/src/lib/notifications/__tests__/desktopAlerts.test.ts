import { afterEach, describe, expect, it, vi } from "vitest";
import {
  desktopAlertState,
  requestDesktopAlerts,
  showDesktopAlert,
} from "@/lib/notifications/desktopAlerts";

/** Install a fake browser Notification API answering with `current`. */
function stubBrowser(current: NotificationPermission) {
  const ask = vi.fn(async () => current);
  const shown: string[] = [];
  class FakeNotification {
    static permission: NotificationPermission = current;
    static requestPermission = ask;
    constructor(title: string) {
      shown.push(title);
    }
  }
  vi.stubGlobal("window", { Notification: FakeNotification });
  return { ask, shown };
}

describe("desktop alerts", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reports unsupported when the browser has no Notification API", () => {
    expect(desktopAlertState()).toBe("unsupported");
  });

  it("reads the permission without ever prompting", () => {
    const stub = stubBrowser("default");
    expect(desktopAlertState()).toBe("default");
    expect(stub.ask).not.toHaveBeenCalled();
  });

  it("asks once when the click handler runs on an undecided permission", async () => {
    const stub = stubBrowser("default");
    await expect(requestDesktopAlerts()).resolves.toBe("default");
    expect(stub.ask).toHaveBeenCalledTimes(1);
  });

  it("never asks again once the browser already answered", async () => {
    const granted = stubBrowser("granted");
    await expect(requestDesktopAlerts()).resolves.toBe("granted");
    expect(granted.ask).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
    const denied = stubBrowser("denied");
    await expect(requestDesktopAlerts()).resolves.toBe("denied");
    expect(denied.ask).not.toHaveBeenCalled();
  });

  it("shows a notification only while granted, without prompting", () => {
    const granted = stubBrowser("granted");
    expect(showDesktopAlert("Order needs attention", "ORD123")).toBe(true);
    expect(granted.shown).toEqual(["Order needs attention"]);
    expect(granted.ask).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
    const denied = stubBrowser("denied");
    expect(showDesktopAlert("Order needs attention")).toBe(false);
    expect(denied.shown).toEqual([]);
    expect(denied.ask).not.toHaveBeenCalled();
  });
});
