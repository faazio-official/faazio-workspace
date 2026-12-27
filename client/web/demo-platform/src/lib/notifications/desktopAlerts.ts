"use client";
// Desktop (browser) alerts for the consoles. Chrome only offers the full prompt on a real user
// click: an automatic `Notification.requestPermission()` on mount is what collapses the site into
// the quieter notification UI, which the page then cannot undo. So every read here is passive and
// the one ask lives in `requestDesktopAlerts()`, called from a button's onClick handler.

/** What the browser says now; "unsupported" when the API is missing (older iOS, in-app webviews). */
export type DesktopAlertState = NotificationPermission | "unsupported";

/** The browser's Notification API, or null when this page has none. */
function notificationApi(): typeof Notification | null {
  if (typeof window === "undefined") return null;
  return window.Notification ?? null;
}

/** Current permission without prompting — safe during a render, a mount or a poll. */
export function desktopAlertState(): DesktopAlertState {
  return notificationApi()?.permission ?? "unsupported";
}

/**
 * Ask the user for desktop alerts. Call it from a click handler only: the browser ignores (or
 * quietens) a request that has no gesture behind it.
 */
export async function requestDesktopAlerts(): Promise<DesktopAlertState> {
  const api = notificationApi();
  if (!api) return "unsupported";
  // "granted" needs no ask, and a "denied" prompt cannot be reopened from the page — only the
  // address-bar site controls can undo it, so the caller explains that instead.
  if (api.permission !== "default") return api.permission;
  try {
    return await api.requestPermission();
  } catch {
    // A blocked prompt (permissions policy, cross-origin frame) rejects instead of answering.
    return api.permission;
  }
}

/**
 * One desktop notification, only while the user already granted them. Never prompts: returns false
 * when nothing was shown, so a caller can retry after the user enables alerts.
 */
export function showDesktopAlert(title: string, body?: string): boolean {
  const api = notificationApi();
  if (!api || api.permission !== "granted") return false;
  try {
    new api(title, body ? { body } : {});
    return true;
  } catch {
    // A webview exposing `permission` without a working constructor: the chime still rings.
    return false;
  }
}
