"use client";
// 3-state alert permission manager for the portal consoles (admin + seller).
//
// The browser owns the permission: JavaScript can ask once from a real click, and after a "denied"
// answer it can never reopen the native prompt. So every read here is passive, the ask lives only in
// `requestAlertPermission()` (called from a button's onClick), and a blocked browser gets explicit
// browser-specific unblock steps plus live re-checks (Permissions API + focus/visibility + the native
// shell resume). Inside the Android Seller WebView shell `window.Notification` is unreliable, so the
// shell is detected first and every check/ask/token call is delegated to `window.FaazioShell` (the
// React Native bridge), never to the browser Notification API.
//
// The FCM Web SDK is loaded on demand from Google's CDN: the portal keeps its small bundle (the
// same reason `firebaseClient.ts` calls Identity Toolkit over REST instead of bundling Auth), and the
// service worker is `/firebase-messaging-sw.js` with the project config passed in its registration
// query string. Without a VAPID key the browser Notification API still works, but no FCM token is
// registered.
import { config } from "@/lib/config";
import { remote } from "@/lib/api/http";
import { isNativeSellerApp, requestNativePermission } from "@/lib/appContext";
import { desktopAlertState, requestDesktopAlerts } from "./desktopAlerts";

export type AlertPermission = "granted" | "denied" | "default" | "unsupported";
export type AlertTransport = "web" | "seller-shell" | "unsupported";

export interface PushPayload {
  title: string;
  body: string;
  data: Record<string, string>;
}

interface FaazioShellBridge {
  isSellerShell?: () => boolean;
  getNotificationStatus?: () => Promise<unknown> | unknown;
  requestOrOpenNotificationSettings?: () => Promise<unknown> | unknown;
  getFcmToken?: () => Promise<unknown> | unknown;
}

declare global {
  interface Window {
    FaazioShell?: FaazioShellBridge;
    __faazioPushToken?: string;
    __faazioPushPlatform?: string;
  }
}

const FIREBASE_CDN = "https://www.gstatic.com/firebasejs/10.12.2";
const SERVICE_WORKER_URL = "/firebase-messaging-sw.js";
const DISMISS_KEY = "faazio.alerts.banner-dismissed";
const DISMISS_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const TOKEN_REFRESH_COOLDOWN_MS = 10 * 60 * 1000;

function shellBridge(): FaazioShellBridge | null {
  if (typeof window === "undefined") return null;
  const shell = window.FaazioShell;
  if (!shell) return null;
  try {
    return shell.isSellerShell?.() ? shell : null;
  } catch {
    return null;
  }
}

/** Which notification transport this page has: native seller shell, browser, or neither. */
export function alertTransport(): AlertTransport {
  if (typeof window === "undefined") return "unsupported";
  if (shellBridge()) return "seller-shell";
  // The injected seller WebView shell can exist before its bridge lands; never fall through to
  // window.Notification there, because that WebView's Notification API is not a real browser one.
  if (isNativeSellerApp()) return "seller-shell";
  return typeof window.Notification !== "undefined" ? "web" : "unsupported";
}

export function normalizeAlertPermission(value: unknown): AlertPermission {
  if (value === "granted" || value === true) return "granted";
  if (value === "denied" || value === "blocked" || value === false) return "denied";
  if (value === "default" || value === "undetermined") return "default";
  if (value === "unsupported" || value === "unavailable") return "unsupported";
  return "default";
}

/** Current permission without ever prompting. */
export async function readAlertPermission(): Promise<AlertPermission> {
  const transport = alertTransport();
  if (transport === "seller-shell") {
    const shell = shellBridge();
    if (!shell) return "default";
    try {
      const value = await shell.getNotificationStatus?.();
      return value === undefined || value === null ? "default" : normalizeAlertPermission(value);
    } catch {
      return "default";
    }
  }
  if (transport === "web") return desktopAlertState();
  return "unsupported";
}

/**
 * Ask for alerts. Call it only from a click handler: `requestDesktopAlerts()` never asks a browser
 * that already answered, and in the seller shell the native bridge decides whether to show the OS
 * prompt (Android 13+ `POST_NOTIFICATIONS`) or open the app's notification settings.
 */
export async function requestAlertPermission(): Promise<AlertPermission> {
  const transport = alertTransport();
  if (transport === "seller-shell") {
    const shell = shellBridge();
    if (shell) {
      try {
        const value = await shell.requestOrOpenNotificationSettings?.();
        if (value !== undefined && value !== null) return normalizeAlertPermission(value);
        return readAlertPermission();
      } catch {
        return readAlertPermission();
      }
    }
    // Fallback for an older injected shell without `FaazioShell`: the existing permission bridge.
    const result = await requestNativePermission("notifications");
    if (result.granted) return "granted";
    return result.status === "denied" || result.status === "blocked" ? "denied" : "default";
  }
  if (transport === "web") return requestDesktopAlerts();
  return "unsupported";
}

export type BrowserFamily = "chrome" | "edge" | "safari" | "firefox" | "other";

export function browserFamily(
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "",
): BrowserFamily {
  if (/Edg\//.test(userAgent)) return "edge";
  if (/Firefox\//.test(userAgent) || /FxiOS\//.test(userAgent)) return "firefox";
  if (/Chrome\//.test(userAgent) || /CriOS\//.test(userAgent)) return "chrome";
  if (/Safari\//.test(userAgent)) return "safari";
  return "other";
}

export interface AlertUnblockGuide {
  browser: string;
  steps: string[];
}

/** Exact 2-step re-enable instructions for the browser the admin is actually using. */
export function alertUnblockGuide(userAgent?: string): AlertUnblockGuide {
  const family = browserFamily(userAgent);
  if (family === "chrome") {
    return {
      browser: "Chrome / Brave",
      steps: [
        "Click the tune icon (or lock icon) to the left of the address bar.",
        "Set Notifications to Allow.",
        "Come back to this tab — alerts switch on automatically.",
      ],
    };
  }
  if (family === "edge") {
    return {
      browser: "Microsoft Edge",
      steps: [
        "Click the lock icon to the left of the address bar.",
        "Set Notifications to Allow.",
        "Come back to this tab — alerts switch on automatically.",
      ],
    };
  }
  if (family === "firefox") {
    return {
      browser: "Firefox",
      steps: [
        "Click the lock icon to the left of the address bar.",
        "Clear the Blocked permission for Notifications.",
        "Come back to this tab — alerts switch on automatically.",
      ],
    };
  }
  if (family === "safari") {
    return {
      browser: "Safari",
      steps: [
        "Open Safari → Settings (or Preferences) → Websites → Notifications.",
        "Choose this site and select Allow.",
        "Come back to this tab — alerts switch on automatically.",
      ],
    };
  }
  return {
    browser: "your browser",
    steps: [
      "Open the site settings for this address (usually the icon left of the address bar).",
      "Allow Notifications for this site.",
      "Come back to this tab — alerts switch on automatically.",
    ],
  };
}

/** Android seller shell equivalent: open the app's notification settings from the native bridge. */
export function shellUnblockGuide(): AlertUnblockGuide {
  return {
    browser: "Android app settings",
    steps: [
      "Tap Open Settings.",
      "Open Notifications (or App notifications) for Faazio Seller.",
      "Turn on alerts and come back — the app registers this device automatically.",
    ],
  };
}

export function alertBannerDismissed(now = Date.now()): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(DISMISS_KEY);
    if (!raw) return false;
    const at = Number(raw);
    return Number.isFinite(at) && now - at < DISMISS_COOLDOWN_MS;
  } catch {
    return false;
  }
}

export function dismissAlertBanner(now = Date.now()): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DISMISS_KEY, String(now));
  } catch {
    // Private mode / storage disabled: the banner simply shows again on the next visit.
  }
}

/* ------------------------------- FCM web push ------------------------------- */

export function webPushConfigured(): boolean {
  const fb = config.firebase;
  return Boolean(fb.apiKey && fb.projectId && fb.appId && fb.vapidKey);
}

export function senderIdFromAppId(appId: string): string {
  const parts = appId.split(":");
  return parts.length >= 2 ? parts[1] ?? "" : "";
}

let swRegistration: ServiceWorkerRegistration | null = null;
let swRegistering: Promise<ServiceWorkerRegistration | null> | null = null;

function serviceWorkerUrl(): string {
  const fb = config.firebase;
  const params = new URLSearchParams();
  if (fb.apiKey) params.set("apiKey", fb.apiKey);
  if (fb.authDomain) params.set("authDomain", fb.authDomain);
  if (fb.projectId) params.set("projectId", fb.projectId);
  if (fb.appId) params.set("appId", fb.appId);
  if (fb.projectId) params.set("storageBucket", `${fb.projectId}.appspot.com`);
  const senderId = senderIdFromAppId(fb.appId);
  if (senderId) params.set("messagingSenderId", senderId);
  return `${SERVICE_WORKER_URL}?${params.toString()}`;
}

/** Silently ensure the root FCM service worker is registered; never prompts. */
export function registerAlertServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return Promise.resolve(null);
  }
  if (swRegistration) return Promise.resolve(swRegistration);
  if (swRegistering) return swRegistering;
  swRegistering = navigator.serviceWorker
    .register(serviceWorkerUrl())
    .then((registration) => {
      swRegistration = registration;
      return registration;
    })
    .catch(() => null)
    .finally(() => {
      swRegistering = null;
    });
  return swRegistering;
}

type CdnModule = Record<string, unknown>;

interface FirebaseAppModule {
  initializeApp(options: Record<string, string>, name?: string): unknown;
  getApps(): unknown[];
  getApp(name?: string): unknown;
}

interface FirebaseMessagingModule {
  getMessaging(app?: unknown): unknown;
  getToken(
    messaging: unknown,
    options: { vapidKey: string; serviceWorkerRegistration?: ServiceWorkerRegistration | undefined },
  ): Promise<string>;
  onMessage(messaging: unknown, next: (payload: unknown) => void): () => void;
  isSupported(): Promise<boolean>;
}

interface LoadedMessaging {
  messaging: unknown;
  messagingModule: FirebaseMessagingModule;
}

let cdnImporter: ((url: string) => Promise<CdnModule>) | null = null;

function importFromCdn(url: string): Promise<CdnModule> {
  if (!cdnImporter) {
    // A runtime import keeps the Firebase Web SDK out of the portal bundle and lockfile. The same
    // CDN pattern is already used for Google's reCAPTCHA script in firebaseClient.ts.
    cdnImporter = new Function("url", "return import(url);") as unknown as (
      url: string,
    ) => Promise<CdnModule>;
  }
  return cdnImporter(url);
}

let messagingPromise: Promise<LoadedMessaging | null> | null = null;

function webMessaging(): Promise<LoadedMessaging | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  const fb = config.firebase;
  if (!fb.apiKey || !fb.projectId || !fb.appId) return Promise.resolve(null);
  if (messagingPromise) return messagingPromise;
  messagingPromise = (async () => {
    try {
      const [appModule, messagingModule] = (await Promise.all([
        importFromCdn(`${FIREBASE_CDN}/firebase-app.js`),
        importFromCdn(`${FIREBASE_CDN}/firebase-messaging.js`),
      ])) as [unknown, unknown];
      const app = appModule as FirebaseAppModule;
      const messaging = messagingModule as FirebaseMessagingModule;
      if (!(await messaging.isSupported())) return null;
      const options: Record<string, string> = {
        apiKey: fb.apiKey,
        projectId: fb.projectId,
        appId: fb.appId,
      };
      if (fb.authDomain) options["authDomain"] = fb.authDomain;
      const senderId = senderIdFromAppId(fb.appId);
      if (senderId) options["messagingSenderId"] = senderId;
      const existing = app.getApps();
      const instance = existing.length > 0 ? app.getApp() : app.initializeApp(options);
      return { messaging: messaging.getMessaging(instance), messagingModule: messaging };
    } catch {
      return null;
    }
  })();
  return messagingPromise;
}

let lastWebToken: string | null = null;
let lastWebAt = 0;
let webRegistering: Promise<boolean> | null = null;

/** Fetch the web FCM token and register it with the gateway (`platform: "web"`). */
export function registerWebPushDevice(force = false): Promise<boolean> {
  if (typeof window === "undefined" || alertTransport() !== "web") return Promise.resolve(false);
  if (desktopAlertState() !== "granted") return Promise.resolve(false);
  if (!webPushConfigured()) return Promise.resolve(false);
  if (webRegistering) return webRegistering;
  if (!force && lastWebToken && Date.now() - lastWebAt < TOKEN_REFRESH_COOLDOWN_MS) {
    return Promise.resolve(true);
  }
  webRegistering = (async () => {
    try {
      const registration = await registerAlertServiceWorker();
      if (!registration) return false;
      const loaded = await webMessaging();
      if (!loaded) return false;
      const token = await loaded.messagingModule.getToken(loaded.messaging, {
        vapidKey: config.firebase.vapidKey,
        serviceWorkerRegistration: registration,
      });
      if (!token) return false;
      if (!force && token === lastWebToken && Date.now() - lastWebAt < TOKEN_REFRESH_COOLDOWN_MS) {
        return true;
      }
      await remote.post("/notifications/register", { token, platform: "web" });
      lastWebToken = token;
      lastWebAt = Date.now();
      return true;
    } catch {
      return false;
    } finally {
      webRegistering = null;
    }
  })();
  return webRegistering;
}

let lastShellToken: string | null = null;
let lastShellPlatform = "android_shell";
let lastShellAt = 0;
let shellRegistering: Promise<boolean> | null = null;

/**
 * Register the native Android seller shell's FCM token through the authenticated portal proxy,
 * tagged `platform: "android_shell"`. The native bridge keeps `window.__faazioPushToken` fresh and
 * can also be asked for the token; only a granted permission registers it.
 */
export function registerShellPushDevice(force = false): Promise<boolean> {
  if (typeof window === "undefined" || alertTransport() !== "seller-shell") return Promise.resolve(false);
  if (shellRegistering) return shellRegistering;
  shellRegistering = (async () => {
    try {
      const status = await readAlertPermission();
      if (status !== "granted") return false;
      let token = window.__faazioPushToken ?? "";
      if (!token) {
        const shell = shellBridge();
        try {
          const fromShell = await shell?.getFcmToken?.();
          if (typeof fromShell === "string") token = fromShell;
        } catch {
          // The bridge may not answer during a reload; the next token event re-registers it.
        }
      }
      if (!token) return false;
      const platform = window.__faazioPushPlatform === "ios" ? "ios" : "android_shell";
      if (
        !force &&
        platform === lastShellPlatform &&
        token === lastShellToken &&
        Date.now() - lastShellAt < TOKEN_REFRESH_COOLDOWN_MS
      ) {
        return true;
      }
      await remote.post("/notifications/register", { token, platform });
      lastShellToken = token;
      lastShellPlatform = platform;
      lastShellAt = Date.now();
      return true;
    } catch {
      return false;
    } finally {
      shellRegistering = null;
    }
  })();
  return shellRegistering;
}

/** Register the active transport's device token (web FCM or Android seller shell). */
export function registerAlertDevice(force = false): Promise<boolean> {
  const transport = alertTransport();
  if (transport === "seller-shell") return registerShellPushDevice(force);
  if (transport === "web") return registerWebPushDevice(force);
  return Promise.resolve(false);
}

/** Forget in-memory token dedupe state (sign-out) so the next sign-in registers at once. */
export function resetAlertRegistration(): void {
  lastWebToken = null;
  lastWebAt = 0;
  lastShellToken = null;
  lastShellPlatform = "android_shell";
  lastShellAt = 0;
}

/**
 * Subscribe to the browser's live permission changes and to every return-to-page signal. When an
 * existing user flips the browser/site permission back to Allow, the caller re-reads state and
 * registers the FCM token automatically — no manual refresh.
 */
export function watchAlertPermission(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const cleanups: (() => void)[] = [];
  const onFocus = () => onChange();
  const onVisible = () => {
    if (document.visibilityState === "visible") onChange();
  };
  const onResume = () => onChange();
  window.addEventListener("focus", onFocus);
  window.addEventListener("online", onFocus);
  document.addEventListener("visibilitychange", onVisible);
  // `faazio:resume` is the portal freshness bus (revalidate.ts) and `faazio-shell-resume` is the
  // explicit native-shell resume event (SellerWebViewScreen on AppState → active).
  window.addEventListener("faazio:resume", onResume);
  window.addEventListener("faazio-shell-resume", onResume);
  cleanups.push(
    () => window.removeEventListener("focus", onFocus),
    () => window.removeEventListener("online", onFocus),
    () => document.removeEventListener("visibilitychange", onVisible),
    () => window.removeEventListener("faazio:resume", onResume),
    () => window.removeEventListener("faazio-shell-resume", onResume),
  );

  const permissions = typeof navigator !== "undefined" ? navigator.permissions : undefined;
  if (permissions?.query) {
    let status: PermissionStatus | null = null;
    let listener: (() => void) | null = null;
    void permissions
      .query({ name: "notifications" as PermissionName })
      .then((result) => {
        status = result;
        listener = () => onChange();
        try {
          result.addEventListener("change", listener);
        } catch {
          // Older browsers expose only the `onchange` property on PermissionStatus.
          const legacy = result as PermissionStatus & { onchange?: (() => void) | null };
          legacy.onchange = listener;
        }
      })
      .catch(() => undefined);
    cleanups.push(() => {
      if (!status || !listener) return;
      try {
        status.removeEventListener("change", listener);
      } catch {
        const legacy = status as PermissionStatus & { onchange?: (() => void) | null };
        if (legacy.onchange === listener) legacy.onchange = null;
      }
    });
  }

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}

/* --------------------------- foreground push handling --------------------------- */

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Normalize one FCM foreground payload into the title/body/data the portal renders. */
export function toPushPayload(raw: unknown): PushPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const notification =
    record["notification"] && typeof record["notification"] === "object"
      ? (record["notification"] as Record<string, unknown>)
      : {};
  const rawData =
    record["data"] && typeof record["data"] === "object"
      ? (record["data"] as Record<string, unknown>)
      : {};
  const data: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawData)) {
    if (typeof value === "string") data[key] = value;
    else if (typeof value === "number" || typeof value === "boolean") data[key] = String(value);
  }
  const title = stringValue(notification["title"]) || data["title"] || "";
  const body = stringValue(notification["body"]) || data["body"] || "";
  if (!title && !body) return null;
  return { title: title || "Faazio", body, data };
}

/** Subscribe to foreground FCM messages (web only); returns a cleanup no-op in the shell. */
export function listenForegroundAlerts(onAlert: (payload: PushPayload) => void): Promise<() => void> {
  if (typeof window === "undefined" || alertTransport() !== "web") {
    return Promise.resolve(() => undefined);
  }
  return webMessaging().then((loaded) => {
    if (!loaded) return () => undefined;
    try {
      return loaded.messagingModule.onMessage(loaded.messaging, (raw) => {
        const payload = toPushPayload(raw);
        if (payload) onAlert(payload);
      });
    } catch {
      return () => undefined;
    }
  });
}

/** Deep link carried by a push payload, constrained to the signed-in console's own routes. */
export function pushDeepLink(
  data: Record<string, string>,
  scope: "admin" | "seller",
): string | null {
  const prefix = scope === "admin" ? "/admin" : "/seller";
  const candidate = data["deepLink"] || data["url"] || data["link"] || data["click_action"] || "";
  if (candidate.startsWith("/") && candidate.startsWith(prefix)) return candidate;
  if (/^https?:\/\//.test(candidate) && typeof window !== "undefined") {
    try {
      const url = new URL(candidate);
      if (url.origin === window.location.origin && url.pathname.startsWith(prefix)) {
        return url.pathname + url.search + url.hash;
      }
    } catch {
      // Malformed link: fall through to the kind-based route.
    }
  }
  if (scope === "seller") {
    const orderId = data["orderId"] || data["order_id"] || "";
    if (orderId) return `/seller/orders/${encodeURIComponent(orderId)}`;
    return null;
  }
  const kind = data["kind"] || "";
  if (kind === "DISH_SUBMITTED") {
    const dishId = data["dishId"] || "";
    return dishId
      ? `/admin/super/menus?dishId=${encodeURIComponent(dishId)}`
      : "/admin/super/menus";
  }
  const productId = data["productId"] || "";
  if (productId) return `/admin/super/products?productId=${encodeURIComponent(productId)}`;
  if (kind.startsWith("PRODUCT_")) return "/admin/super/products";
  return null;
}

let chimeAudio: AudioContext | null = null;
let chimeArmed = false;

/** Arm the chime on the first user gesture (browsers block audio before one). */
export function armAlertChime(): void {
  if (chimeArmed || typeof window === "undefined") return;
  chimeArmed = true;
  const unlock = () => {
    try {
      if (!chimeAudio) {
        const Ctor = window.AudioContext;
        if (!Ctor) return;
        chimeAudio = new Ctor();
      }
      void chimeAudio.resume();
    } catch {
      // No Web Audio: the toast still announces the push.
    }
  };
  window.addEventListener("pointerdown", unlock, { once: true, passive: true });
}

export function playAlertChime(): void {
  const audio = chimeAudio;
  if (!audio || audio.state !== "running") return;
  try {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.18, audio.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.45);
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.5);
  } catch {
    // Audio context closed mid-chime: the toast still announces the push.
  }
}
