"use client";
// Gateway-native SUPER_ADMIN session (no SDK, fetch only). Tokens are held in HttpOnly cookies by
// the /api/auth/portal route handlers; this module only sees the user projection.
import type { AuthUser, Role } from "@/data/types";
import { noteServerSlotCleared } from "@/lib/portal/slotEvents";
import { DEVICE_HEADER, deviceHeaderValue } from "./deviceClient";

interface PortalUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  mustChange: boolean;
  sellerId?: string;
  districtCode?: string;
  stateCode?: string;
  subRole?: "STAFF" | "VIEWER";
  capabilities?: string[];
  scopeDistricts?: string[];
  parentUserId?: string;
  delegationFlags?: Record<string, boolean>;
  grantExpiresAt?: string;
}

/** The server's own account state: its pointer and the slots that still hold a session. */
export interface SlotState {
  /** The slot the server runs as, or null when it has no pointer (it just cleared one). */
  activeSlot: number | null;
  /** Every slot still holding a refresh token — the accounts the console may switch to. */
  validSlots: number[];
}

interface PortalResponse {
  user?: PortalUser | null;
  error?: string;
  message?: string;
  code?: string;
  requestId?: string;
  expiresIn?: number;
  /** Which account slot (0..4) answered — the console labels the active saved account from it. */
  slot?: number | null;
  /** The server's pointer, and the slots it considers signed in (`/api/auth/portal/me`). */
  activeSlot?: number | null;
  validSlots?: number[];
  /** This sign-in joined an account that was already signed in (no second slot was taken). */
  alreadyLoggedIn?: boolean;
  /** logout only: the signed-in account to become after this one signs out, if any. */
  nextSlot?: number | null;
  /** The console language saved on the account (`/auth/portal/preferences`, 0214). */
  preferredLanguage?: string;
}

export class PortalError extends Error {
  readonly code: string;
  readonly status: number;
  readonly requestId: string;
  /** What the server said its account state was, on a response that also carries a verdict. */
  readonly slots?: SlotState | undefined;

  constructor(message: string, code: string, status: number, requestId = "", slots?: SlotState) {
    super(message);
    this.name = "PortalError";
    this.code = code;
    this.status = status;
    this.requestId = requestId;
    this.slots = slots;
  }
}

/**
 * What the form says for a rejected credential. The gateway answers every one of them (wrong
 * password, disabled row, pending invite, lockout) with the same generic copy, so the form must not
 * distinguish them either — and it never reveals whether the email exists.
 */
const INVALID_CREDENTIALS = "Invalid email or password.";

/** What the form says when the failure is not about the credentials (gateway down, 5xx, unknown). */
const SIGN_IN_UNAVAILABLE = "Unable to sign in right now. Please try again.";

/**
 * The gateway's own copy for a rejected credential, normalised to the form's sentence. Anything else
 * it says is a real, specific reason and is passed through untouched.
 */
function normalizeSignInMessage(message: string): string {
  const lowered = message.trim().toLowerCase().replace(/\.$/, "");
  if (lowered === "invalid email or password" || lowered === "invalid credentials") {
    return INVALID_CREDENTIALS;
  }
  return message.trim();
}

/**
 * User-facing copy for a failed sign-in — never the request reference. The `(ref: <uuid>)` suffix is
 * a developer detail that belongs in the console log (`logPortalError`), not on the sign-in form.
 */
export function portalErrorMessage(err: unknown): string {
  if (!(err instanceof PortalError)) {
    // A thrown fetch (offline / DNS) or an unexpected throw: retryable, never "wrong password".
    return SIGN_IN_UNAVAILABLE;
  }
  switch (err.code) {
    case "not_configured":
      return "This portal build has no gateway URL — rebuild/redeploy with NEXT_PUBLIC_GATEWAY_URL.";
    case "gateway_unavailable":
      return "The gateway is unreachable — check the gateway status and retry.";
    case "portal_auth_unavailable":
      return "Gateway auth is not configured (PORTAL_JWT_SECRET missing on Render).";
    case "portal_unavailable":
      return "The gateway could not read the portal credential tables — apply migrations 0032 + 0033.";
    case "invalid_credentials":
      return INVALID_CREDENTIALS;
    case "rate_limited":
      return "Too many sign-in attempts. Please wait a minute and try again.";
    default:
      // A 5xx or a dead connection is a transient outage, never a verdict on the password.
      if (err.status === 0 || err.status >= 500) return SIGN_IN_UNAVAILABLE;
      return err.message ? normalizeSignInMessage(err.message) : SIGN_IN_UNAVAILABLE;
  }
}

/**
 * The developer's record of a failed sign-in: the full verdict, including the gateway `requestId`
 * the form no longer shows. `[portal-login]` plus that id is what matches a reported ref to the
 * gateway's own `X-Request-Id` log line, so both fields are logged together.
 */
export function logPortalError(scope: string, err: unknown): void {
  if (err instanceof PortalError) {
    console.error(`[${scope}]`, {
      code: err.code,
      status: err.status,
      message: err.message,
      requestId: err.requestId,
    });
    return;
  }
  console.error(`[${scope}]`, err);
}

export interface PortalStatus {
  portalEnabled: boolean;
  gatewayBaseHost: string;
  gatewayReachable: boolean;
  gatewayAuth: "ok" | "portal_auth_unavailable" | "unreachable";
}

/** Best-effort pre-submit diagnostic (no credentials, no rate-limit consumption). */
export async function fetchPortalStatus(): Promise<PortalStatus | null> {
  try {
    const res = await fetch("/api/auth/portal/status", { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as PortalStatus;
  } catch {
    return null;
  }
}

function toAuthUser(user: PortalUser): AuthUser {
  return {
    accountId: user.id,
    role: user.role,
    name: user.name || user.email,
    email: user.email,
    mustChange: user.mustChange,
    sellerId: user.sellerId,
    districtCode: user.districtCode,
    stateCode: user.stateCode,
    subRole: user.subRole,
    capabilities: user.capabilities,
    scopeDistricts: user.scopeDistricts,
    parentUserId: user.parentUserId,
    delegationFlags: user.delegationFlags,
    grantExpiresAt: user.grantExpiresAt,
  };
}

async function call(path: string, method: "GET" | "POST" | "PUT", body?: unknown): Promise<PortalResponse> {
  // Every portal call carries the collected device telemetry (0237): the route handler forwards it
  // upstream, so the session row names the real browser or the Seller WebView shell. A collector
  // that refuses (SSR, storage off) simply sends no header.
  const device = await deviceHeaderValue();
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(device ? { [DEVICE_HEADER]: device } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  // A route that dropped the active-slot pointer says so on the response, and the card it named must
  // stop being shown (and stopped at) before any later read runs as another account.
  noteServerSlotCleared(res);
  let data: PortalResponse = {};
  try {
    data = (await res.json()) as PortalResponse;
  } catch {
    // non-JSON edge (gateway down) — fall through to the generic message
  }
  if (!res.ok) {
    throw new PortalError(
      data.error || data.message || `Request failed (${res.status})`,
      data.code || "request_failed",
      res.status,
      data.requestId || res.headers.get("x-request-id") || "",
      {
        activeSlot: data.activeSlot ?? data.slot ?? null,
        validSlots: Array.isArray(data.validSlots) ? data.validSlots : [],
      },
    );
  }
  return data;
}

/** Gateway access floor when a route forgets to echo expiresIn (access token is 15 min). */
const ACCESS_FLOOR_SECONDS = 15 * 60;

/** Signed-in verdict + how long the current access token lives (for the keep-alive timer). */
export interface AuthSessionData {
  user: AuthUser;
  expiresIn: number;
  /** The account slot this session lives in (0..4). */
  slot: number;
  /**
   * The account was already signed in, so the login route replaced that slot's tokens instead of
   * opening a second session: the console says so and lands on /seller.
   */
  alreadyLoggedIn: boolean;
}

/** How a sign-in should be placed among the saved accounts. */
export interface LoginOptions {
  /** Take the next free slot, leaving the accounts already signed in untouched. */
  addAccount?: boolean | undefined;
  /** Re-authenticate one known slot (an account card whose refresh token expired). */
  slot?: number | undefined;
}

/**
 * Signs in against the gateway; throws a user-facing Error on failure. `remember` mirrors the
 * GCP-style "Stay signed in" checkbox — unchecked means a browser-session-only refresh cookie.
 * `opts` places the session in a slot: `addAccount` takes the account's own slot when it is already
 * signed in (else the next free one), `slot` re-authenticates that saved account, and neither means
 * a clean slot-0 sign-in.
 */
export async function loginPortal(
  email: string,
  password: string,
  remember = true,
  opts: LoginOptions = {},
): Promise<AuthSessionData> {
  const data = await call("/api/auth/portal/login", "POST", {
    email,
    password,
    remember,
    ...(opts.addAccount ? { addAccount: true } : {}),
    ...(opts.slot !== undefined ? { slot: opts.slot } : {}),
  });
  if (!data.user) throw new Error("Sign-in failed.");
  return {
    user: toAuthUser(data.user),
    expiresIn: data.expiresIn ?? ACCESS_FLOOR_SECONDS,
    // A sign-in always lands in a slot — a brand-new session with no saved card takes slot 0 — and
    // the route answers with the one it allocated (its own, the first free, or the requested one).
    slot: data.slot ?? opts.slot ?? 0,
    alreadyLoggedIn: data.alreadyLoggedIn === true,
  };
}

/**
 * One restore verdict. `transient` means the refresh cookie is still valid but the gateway was
 * briefly unreachable (network / 5xx / timeout) — retry, do NOT treat the user as signed out.
 */
export type RestoreOutcome =
  | {
      status: "ok";
      user: AuthUser;
      expiresIn: number;
      /** The slot the server ran the read as, or null when it has no pointer (adopted from a card). */
      slot: number | null;
      validSlots: number[];
    }
  | { status: "transient"; validSlots: number[] }
  | { status: "signed_out"; validSlots: number[] };

/**
 * Restores a session from the HttpOnly refresh cookie, and reports the server's account state so the
 * console can align its saved cards with it.
 *
 * A 401 `session_expired` that still names live slots is recovered in place: the console switches
 * onto the first signed-in account (the server is the authority on which one) and reads `/me` again,
 * so an expired pointer never leaves the seller on a sign-in form while other accounts are signed in
 * — and never leaves every later call running as slot 0's seller.
 */
export async function restorePortalSession(): Promise<RestoreOutcome> {
  let validSlots: number[] = [];
  // Two attempts at most: the first answer may report that the active slot is gone while another
  // saved account is still signed in, and one switch onto that account recovers the console.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const data = await call("/api/auth/portal/me", "GET");
      if (Array.isArray(data.validSlots)) validSlots = data.validSlots;
      if (data.user) {
        return {
          status: "ok",
          user: toAuthUser(data.user),
          expiresIn: data.expiresIn ?? ACCESS_FLOOR_SECONDS,
          slot: data.activeSlot ?? data.slot ?? null,
          validSlots,
        };
      }
      return { status: "signed_out", validSlots };
    } catch (err) {
      if (err instanceof PortalError && err.slots) validSlots = err.slots.validSlots;
      if (
        attempt === 0 &&
        err instanceof PortalError &&
        err.status === 401 &&
        err.slots !== undefined &&
        err.slots.validSlots.length > 0
      ) {
        const switched = await switchPortalSession(err.slots.validSlots[0]!).catch(() => null);
        if (switched) continue;
      }
      if (err instanceof PortalError && (err.status === 0 || err.status >= 500)) {
        return { status: "transient", validSlots };
      }
      return { status: "signed_out", validSlots };
    }
  }
  return { status: "signed_out", validSlots };
}

/* --------------------------- proactive keep-alive (P3.2) --------------------------- */
// GCP never waits for a 401: refresh at ~80% of access life, on tab focus/visibility, and
// single-flight — so a returning operator gets a silent restore instead of a login wall.

const PROACTIVE_REFRESH_RATIO = 0.8;
const TRANSIENT_RETRY_MS = 30_000;
const VISIBILITY_MIN_INTERVAL_MS = 60_000;

let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let pendingProactive: Promise<ProactiveRefreshResult> | null = null;

export type ProactiveRefreshResult =
  | { status: "ok"; user: AuthUser; expiresIn: number; slot: number | null; validSlots: number[] }
  | { status: "transient" }
  | { status: "signed_out" };

/** Single-flight silent rotation through /api/auth/portal/refresh (cookies stay HttpOnly). */
async function proactiveRefresh(): Promise<ProactiveRefreshResult> {
  if (pendingProactive) return pendingProactive;
  pendingProactive = (async () => {
    try {
      const data = await call("/api/auth/portal/refresh", "POST", {});
      if (data.user) {
        const expiresIn = data.expiresIn ?? ACCESS_FLOOR_SECONDS;
        armProactiveRefresh(Math.round(expiresIn * 1000 * PROACTIVE_REFRESH_RATIO));
        return {
          status: "ok",
          user: toAuthUser(data.user),
          expiresIn,
          slot: data.activeSlot ?? data.slot ?? null,
          validSlots: Array.isArray(data.validSlots) ? data.validSlots : [],
        };
      }
      return { status: "signed_out" };
    } catch (err) {
      if (err instanceof PortalError && (err.status === 0 || err.status >= 500)) {
        // Transient: the refresh cookie is still valid — retry sooner than the 80% mark.
        armProactiveRefresh(TRANSIENT_RETRY_MS);
        return { status: "transient" };
      }
      return { status: "signed_out" };
    } finally {
      pendingProactive = null;
    }
  })();
  return pendingProactive;
}

/** Schedules (or re-schedules) the next silent refresh. In-memory only — never persisted. */
export function armProactiveRefresh(delayMs: number): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void proactiveRefresh();
  }, delayMs);
}

export function cancelProactiveRefresh(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
  pendingProactive = null;
}

/** Restores a session when the tab regains focus/visibility (throttled to once a minute). Returns
 *  a cleanup function for unmount. Attentive: an active idle >60 s then refocus re-arms refesh. */
export function armVisibilityRefresh(restore: () => void): () => void {
  let lastRestore = 0;
  const onActive = () => {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    const now = Date.now();
    if (now - lastRestore < VISIBILITY_MIN_INTERVAL_MS) return;
    lastRestore = now;
    restore();
  };
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onActive);
  if (typeof window !== "undefined") window.addEventListener("focus", onActive);
  return () => {
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onActive);
    if (typeof window !== "undefined") window.removeEventListener("focus", onActive);
  };
}

export interface LogoutOptions {
  /** Sign out this saved account (the active one by default). */
  slot?: number | undefined;
  /** Sign out every saved account. */
  all?: boolean | undefined;
}

/**
 * Signs out one saved account — the active one unless `slot` says otherwise — or all of them with
 * `all: true`. Returns the slot that became active, or null when no signed-in account remains.
 */
export async function logoutPortal(opts: LogoutOptions = {}): Promise<number | null> {
  try {
    const data = await call("/api/auth/portal/logout", "POST", {
      ...(opts.all ? { all: true } : {}),
      ...(opts.slot !== undefined ? { slot: opts.slot } : {}),
    });
    return data.nextSlot ?? null;
  } catch {
    // best-effort: the local session is cleared regardless
    return null;
  }
}

export interface SwitchedSession {
  user: AuthUser;
  expiresIn: number;
  slot: number;
}

/**
 * Makes a saved account the active one: the switch route verifies (and rotates) that slot's own
 * HttpOnly cookies, then points every later request at it. `null` means that slot's refresh token is
 * dead (`slot_expired`) and the seller has to enter its password again.
 */
export async function switchPortalSession(slot: number): Promise<SwitchedSession | null> {
  try {
    const data = await call("/api/auth/portal/switch", "POST", { slot });
    if (!data.user) return null;
    return {
      user: toAuthUser(data.user),
      expiresIn: data.expiresIn ?? ACCESS_FLOOR_SECONDS,
      slot: data.slot ?? slot,
    };
  } catch (err) {
    if (err instanceof PortalError && err.code === "slot_expired") return null;
    throw err;
  }
}

export async function changePortalPassword(
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  await call("/api/auth/portal/password", "PUT", { currentPassword, newPassword });
}

/**
 * Rotates the sign-in email for the signed-in portal account. The current password is required as a
 * re-auth gate; on success the gateway revokes every session and the caller restores in place.
 */
export async function changePortalEmail(
  currentPassword: string,
  newEmail: string,
): Promise<void> {
  await call("/api/auth/portal/email", "PUT", { currentPassword, newEmail });
}

/**
 * The signed-in account's saved console language (`GET /api/auth/portal/preferences`), or null when
 * it cannot be read — the language card then keeps the device's own choice and the console stays
 * usable, so a gateway hiccup never blocks a page.
 */
export async function fetchPortalLanguage(): Promise<string | null> {
  try {
    const data = await call("/api/auth/portal/preferences", "GET");
    const lang = typeof data.preferredLanguage === "string" ? data.preferredLanguage : "";
    return lang || null;
  } catch {
    return null;
  }
}

/**
 * Save the console's language on the portal account, so the choice follows the seller to another
 * device instead of living only in this browser's localStorage. Best-effort by design: the device
 * copy already changed and the console must not wait on a write to re-render.
 */
export async function savePortalLanguage(language: string): Promise<void> {
  await call("/api/auth/portal/preferences", "PUT", { preferredLanguage: language });
}

/**
 * Accepts a seller sub-user invite: consumes the one-time token and sets the invitee's password. This
 * is public (the invitee has no session yet) and goes through a dedicated same-origin proxy so no
 * portal cookie is required.
 */
export async function acceptSubUserInvite(token: string, password: string): Promise<void> {
  await call("/api/auth/portal/accept-invite", "POST", { token, password });
}

/**
 * Accepts a district-admin invite: consumes the one-time token and sets the invitee's password so
 * the DISTRICT_ADMIN login becomes active. Public (the invitee has no session yet) — same-origin
 * proxy, no portal cookie required. The admin then signs in normally at /login.
 */
export async function acceptDistrictAdminInvite(token: string, password: string): Promise<void> {
  await call("/api/auth/portal/accept-admin-invite", "POST", { token, password });
}
