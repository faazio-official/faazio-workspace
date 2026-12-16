"use client";
// Client-side device collector (0237). Every portal sign-in and silent refresh carries an
// X-Faazio-Device header so the gateway can stamp the session row with the real client surface.
//
// Two producers feed it:
//  - the Android/iOS Seller WebView shell, which injects `window.__faazioDevice` and mirrors the
//    same JSON into localStorage (`faazio_device_meta`) before the page loads (see the mobile
//    shell's deviceMeta.ts). The shell wins whenever it is present.
//  - this browser collector: a persistent localStorage UUID (survives reloads, not incognito) plus
//    the UA client hints / User-Agent, from which the gateway derives model/OS/browser on its own.
//
// The header value is base64(JSON): it is header-safe (no quotes, no raw bytes) and the gateway's
// parser accepts base64 or raw JSON. Nothing identifiable beyond the random UUID and the UA the
// browser already sends leaves the client.

import { remote } from "@/lib/api/http";

/** Header name shared with the gateway (`device.go`). */
export const DEVICE_HEADER = "X-Faazio-Device";

/** The gateway-side DTO of the admin devices sheet (`adminUserDevicesDTO`). */
export interface AdminUserDevices {
  userId: string;
  email: string;
  name?: string;
  role: string;
  total: number;
  devices: PortalDevice[];
}

/** One live admin sign-in (same shape the seller devices board renders, 0237). */
export interface PortalDevice {
  sessionId: string;
  device: string;
  clientKind: string;
  deviceModel: string;
  osInfo: string;
  browserOrApp: string;
  deviceFingerprint?: string;
  ipMasked: string;
  email: string;
  name?: string;
  role: string;
  subRole?: string;
  signedInAt: string;
  lastSeenAt: string;
  expiresAt: string;
  isCurrentSession: boolean;
}

interface ShellDevice {
  clientKind?: string;
  deviceModel?: string;
  osInfo?: string;
  browserOrApp?: string;
  deviceId?: string;
}

declare global {
  interface Window {
    /** The Android/iOS seller shell injects this before the page's first byte loads. */
    __faazioDevice?: ShellDevice;
  }
}

const BROWSER_ID_KEY = "faazio_browser_device_id";
const SHELL_MIRROR_KEY = "faazio_device_meta";

/** The shell's payload, straight from the injected global or its localStorage mirror. */
function shellDevice(): ShellDevice | null {
  if (typeof window === "undefined") return null;
  if (window.__faazioDevice && Object.keys(window.__faazioDevice).length > 0) {
    return window.__faazioDevice;
  }
  try {
    const mirrored = window.localStorage.getItem(SHELL_MIRROR_KEY);
    if (mirrored) return JSON.parse(mirrored) as ShellDevice;
  } catch {
    // Storage disabled or garbled: fall through to the browser collector.
  }
  return null;
}

/** Read-or-mint the persistent per-install browser UUID (localStorage; not a secret). */
function browserDeviceId(): string {
  try {
    const stored = window.localStorage.getItem(BROWSER_ID_KEY);
    if (stored) return stored;
    const id =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `bd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(BROWSER_ID_KEY, id);
    return id;
  } catch {
    return ""; // storage refused (private mode): the gateway then falls back to UA parsing alone
  }
}

/** UTF-8-safe base64 of a JSON body — header-safe without quotes or raw bytes. */
function base64Json(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

const ANDROID_RE = /Android (\d+)/;
const IOS_RE = /(?:iPhone|iPad).*OS (\d+)_(\d+)/;
const MAC_RE = /Mac OS X ([\d_]+)/;

function browserOS(ua: string): string {
  const android = ANDROID_RE.exec(ua)?.[1];
  if (android) return `Android ${android}`;
  const ios = IOS_RE.exec(ua);
  if (ios) return `iOS ${ios[1]}.${ios[2]}`;
  const mac = MAC_RE.exec(ua)?.[1];
  if (mac) return "macOS";
  if (/Macintosh/.test(ua)) return "macOS";
  if (/Windows/.test(ua)) return "Windows";
  if (/CrOS/.test(ua)) return "ChromeOS";
  if (/Linux/.test(ua)) return "Linux";
  return "";
}

function browserApp(ua: string): string {
  const pairs: [RegExp, string][] = [
    [/EdgiOS\/(\d+)|Edg\/(\d+)/, "Edge"],
    [/OPR\/(\d+)/, "Opera"],
    [/SamsungBrowser\/(\d+)/, "Samsung Internet"],
    [/FxiOS\/(\d+)|Firefox\/(\d+)/, "Firefox"],
    [/CriOS\/(\d+)/, "Chrome"],
    [/Chrome\/(\d+)/, "Chrome"],
    [/Version\/(\d+)/, "Safari"],
  ];
  for (const [re, name] of pairs) {
    const match = re.exec(ua);
    if (match) {
      const version = match[1] ?? match[2] ?? "";
      return `${name} ${version}`;
    }
  }
  return "";
}

interface UaClientHints {
  model?: string;
  platform?: string;
  platformVersion?: string;
}

interface NavigatorUaData {
  getHighEntropyValues?: (hints: string[]) => Promise<UaClientHints>;
}

/** High-entropy UA-CH hints when the browser offers them (Chrome: needs a Permissions-Policy opt-in). */
async function clientHints(): Promise<UaClientHints | null> {
  if (typeof navigator === "undefined") return null;
  const uaData = (navigator as Navigator & { userAgentData?: NavigatorUaData }).userAgentData;
  if (!uaData?.getHighEntropyValues) return null;
  try {
    return await uaData.getHighEntropyValues(["model", "platform", "platformVersion"]);
  } catch {
    return null;
  }
}

let cachedHeader: string | null = null;

/**
 * The X-Faazio-Device value for this browser right now, or "" when nothing collectible (SSR,
 * storage off, empty UA). Computed once per page load: the UA does not change mid-session and the
 * device id is stable.
 */
export async function deviceHeaderValue(): Promise<string> {
  if (cachedHeader !== null) return cachedHeader;
  if (typeof window === "undefined" || typeof navigator === "undefined") return "";
  const ua = navigator.userAgent;
  if (!ua) return "";

  const shell = shellDevice();
  const hints = await clientHints();
  const deviceId = shell?.deviceId || browserDeviceId();

  const payload = {
    clientKind:
      shell?.clientKind ??
      (/; wv\b/.test(ua) || /FaazioSellerShell/.test(ua) || /okhttp/i.test(ua)
        ? "ANDROID_SHELL"
        : "WEB_BROWSER"),
    deviceModel: shell?.deviceModel || hints?.model || (hints?.platform ? "Desktop" : ""),
    osInfo: shell?.osInfo || (hints?.platform ? `${hints.platform} ${hints.platformVersion ?? ""}`.trim() : browserOS(ua)),
    browserOrApp: shell?.browserOrApp || browserApp(ua),
    deviceId,
  };
  if (!payload.deviceId && !payload.deviceModel && !payload.osInfo) {
    cachedHeader = "";
    return cachedHeader;
  }
  cachedHeader = base64Json(JSON.stringify(payload));
  return cachedHeader;
}

/* ------------------------------ admin devices sheet ------------------------------ */

/** The Super Admin / Team & Access devices sheet data for one admin login (any tier). */
export async function fetchAdminUserDevices(userId: string): Promise<AdminUserDevices> {
  return remote.get<AdminUserDevices>(
    `/admin/portal-users/${encodeURIComponent(userId)}/devices`,
  );
}

/** Remote sign-out of ONE device (`DELETE /admin/portal-users/{id}/devices/{sessionId}`). */
export async function revokeAdminUserDevice(userId: string, sessionId: string): Promise<void> {
  await remote.delete(
    `/admin/portal-users/${encodeURIComponent(userId)}/devices/${encodeURIComponent(sessionId)}`,
  );
}

/** Remote sign-out of EVERY device of one admin login (`DELETE /admin/portal-users/{id}/devices`). */
export async function revokeAllAdminUserDevices(userId: string): Promise<void> {
  await remote.delete(`/admin/portal-users/${encodeURIComponent(userId)}/devices`);
}
