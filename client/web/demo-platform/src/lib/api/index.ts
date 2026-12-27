"use client";
// GatewayClient pattern: the only door between pages and data.
// When a real backend arrives, only the internals of this module change.
import { usePortalStore, type PortalState } from "@/lib/api/store";
import { groupKeyOf } from "@/lib/variants/group";
import { remoteConfigured } from "@/lib/config";
import {
  ApiError,
  clearConditionalBodies,
  getConditional,
  getWithHeaders,
  remote,
  toCamel,
  writeAwaited,
} from "@/lib/api/http";
import { clearLiveCache } from "@/lib/api/live";
import { resetAlertRegistration } from "@/lib/notifications/alertManager";
import { mutate as mutateSWRCache } from "swr";
import { toast } from "sonner";
import {
  armProactiveRefresh,
  cancelProactiveRefresh,
  loginPortal,
  logoutPortal,
  restorePortalSession,
  switchPortalSession,
  type LoginOptions,
} from "@/lib/portal/auth";
import {
  activeAccountSlot,
  clearAccounts,
  reconcileAccountSlots,
  recordSignedInAccount,
  removeAccount,
  setActiveSlot,
} from "@/lib/portal/accountSlots";
import type {
  AddonRecord,
  AdStatus,
  DirectContactView,
  AdTargetType,
  AppConfigCategory,
  AppConfigRow,
  AppConfigVariant,
  AuthUser,
  BankAccount,
  BankAccountInput,
  CampaignScope,
  CouponRecord,
  CustomerRecord,
  FestivalCampaign,
  MenuItemRecord,
  MenuAddonRecord,
  NotificationPreferences,
  OrderRecord,
  OrderSplitSummary,
  OrderStatus,
  PortalCredential,
  PrescriptionStatus,
  ProductRecord,
  QuoteItemRecord,
  ProductStatus,
  RewardLedgerEntry,
  RewardsRates,
  Role,
  Sector,
  SellerDetail,
  SellerDraftRecord,
  StreakAchiever,
  InquiryStage,
  KycDocument,
  LegalDocument,
  ShopPhoto,

  SellerLoginCredential,
  SellerMergeResult,
  SellerCredentialGap,
  SellerProfilePatch,
  SellerRecord,
  SellerStatus,
  SellerOptin,
  SellerDocumentRequest,
  SduiSection,
  StoreRecord,
  DistrictAdmin,
  DistrictAdminVerticalScope,
  SubUser,
  SubUserInvite,
  SubUserRole,
  FeeChangeRequest,
  SellerDetailChangeInput,
  SellerDetailChangeRequest,
  NetUnit,
  PackType,
  TicketRecord,
  TicketStatus,
} from "@/data/types";

function state(): PortalState {
  return usePortalStore.getState();
}

function nowIso(): string {
  return new Date().toISOString();
}

/** paisa -> whole rupees for gateway write bodies (the gateway speaks rupee integers). */
function toRupees(paisa: number): number {
  return Math.round(paisa / 100);
}

/**
 * Push an optimistic mutation to the gateway and, on failure, restore the caller's pre-mutation
 * snapshot and surface a toast, so a seller/admin always knows the change did not persist (Phase 5).
 */
function pushWrite(
  label: string,
  method: "post" | "put" | "patch" | "delete",
  path: string,
  body: unknown,
  rollback: () => void,
): Promise<boolean> {
  return writeAwaited(method, path, body).then(
    () => true,
    (err: unknown) => {
      rollback();
      const description =
        err instanceof Error && err.message ? err.message : "The server rejected the change.";
      toast.error(`${label} failed`, { description });
      return false;
    },
  );
}

/** Restore a product row to its pre-mutation snapshot after a rejected gateway write. */
function restoreProductSnapshot(prev: ProductRecord | undefined): void {
  if (!prev) return;
  state().set((s) => ({
    products: s.products.map((p) => (p.productId === prev.productId ? prev : p)),
  }));
}

/** Re-insert a product removed optimistically when its gateway delete is rejected. */
function reinsertProductSnapshot(prev: ProductRecord | undefined): void {
  if (!prev) return;
  state().set((s) =>
    s.products.some((p) => p.productId === prev.productId)
      ? s
      : { products: [prev, ...s.products] },
  );
}

/** Re-insert every option removed optimistically when a gateway group delete is rejected. */
function reinsertProductSnapshots(prev: ProductRecord[]): void {
  if (prev.length === 0) return;
  state().set((s) => {
    const live = new Set(s.products.map((p) => p.productId));
    const missing = prev.filter((p) => !live.has(p.productId));
    return missing.length === 0 ? s : { products: [...missing, ...s.products] };
  });
}

function audit(input: {
  action: string;
  entity: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
}): void {
  const session = state().session;
  state().set((s) => ({
    auditLogs: [
      {
        logId: `log-${s.auditLogs.length + 1}-${Date.now()}`,
        actorId: session?.accountId ?? "acc-system",
        actorRole: (session?.role ?? "SUPER_ADMIN") as Role,
        action: input.action,
        entity: input.entity,
        entityId: input.entityId,
        before: input.before ? JSON.stringify(input.before) : null,
        after: input.after ? JSON.stringify(input.after) : null,
        createdAt: nowIso(),
      },
      ...s.auditLogs,
    ],
  }));
}

/* ---------------------------------- auth --------------------------------- */

/** What a sign-in returns: the user, the account slot it lives in, and whether it joined one. */
export interface SignInResult {
  user: AuthUser;
  /** The saved-account slot (0..4) this session lives in. */
  slot: number;
  /**
   * That seller was already signed in, so the login route replaced their own slot's tokens instead of
   * opening a second session. The caller says so and lands on /seller — never a second card.
   */
  alreadyLoggedIn: boolean;
}

/**
 * Signs in against the gateway-native portal credentials (any role). `remember` mirrors the
 * GCP-style "Stay signed in" checkbox (default on). `opts` places the session among the saved
 * accounts: `addAccount` takes the account's own slot when it is already signed in (else the next
 * free one), `slot` re-authenticates that saved account, and neither means a clean slot-0 sign-in.
 * On success the proactive keep-alive timer arms at ~80% of the access token's life so the
 * { 401 → silent refresh } path is rare.
 */
export async function signIn(
  email: string,
  password: string,
  remember = true,
  opts: LoginOptions = {},
): Promise<SignInResult> {
  const { user, expiresIn, slot, alreadyLoggedIn } = await loginPortal(
    email,
    password,
    remember,
    opts,
  );
  // A plain sign-in is a clean session: the gateway cleared every other slot, so drop their cards
  // first — `clearAccounts` also drops the active-slot pointer, which the new card writes back below.
  if (!alreadyLoggedIn && !opts.addAccount && opts.slot === undefined) clearAccounts();
  // Both HTTP read caches were read as the account that was showing (and are keyed by its slot), so
  // they are dropped here too: an added account must never paint the previous seller's rows while its
  // own hydration is still in the air.
  clearLiveCache();
  clearConditionalBodies();
  // The account that just signed in is the active one *before* anything reads or writes a card:
  // `recordSellerProfile`/`recordActiveStore` only fill the slot the read was issued for, so the
  // newest account's shop can never be stamped onto the card a previous sign-in left behind.
  // One card per seller: a sign-in for an account already on file replaces that card (and removes any
  // duplicate an older build left behind), so the switcher can never show it twice.
  recordSignedInAccount({
    slot,
    accountId: user.accountId,
    sellerId: user.sellerId ?? "",
    email: user.email,
  });
  // No store-scoped slice may survive the switch: the previous account's shops, the reads still in
  // the air for them and its chosen `activeStoreId` all belong to the seller who just left. Resetting
  // here is what lets /seller scope to the *new* seller's first shop instead of painting the old one.
  state().set((s) => ({
    session: user,
    sessionStatus: "signed-in",
    activeStoreId: null,
    // Every hydrated row belongs to the account that just left, so the roster and catalog slices are
    // cleared here: no console page may paint another seller's (or admin's) rows from a persisted
    // copy before the new account's own hydration lands.
    sellers: [],
    stores: [],
    products: [],
    orders: [],
    sellerStores: [],
    sellerStoresLoaded: false,
    sellerStoresError: null,
    // A bump, never a reset: `setSellerStores` drops a response whose captured seq no longer
    // matches, so a read issued before this sign-in can never repaint the previous account's shops.
    sellerStoresSeq: s.sellerStoresSeq + 1,
    sellerStoreWrites: {},
  }));
  armProactiveRefresh(Math.round(expiresIn * 1000 * 0.8));
  return { user, slot, alreadyLoggedIn };
}

/**
 * Re-read the live session after the gateway rotated the access token (a 401 token_stale from a
 * grant edit, or a plain expiry). Only the session slice is replaced — the boards keep their rows
 * — so the sidebar and every `can()` guard pick up the new permission set on the spot.
 */
export async function refreshSessionAfterRotation(): Promise<AuthUser | null> {
  const outcome = await restorePortalSession();
  if (outcome.status === "ok") {
    state().set(() => ({ session: outcome.user, sessionStatus: "signed-in" }));
    return outcome.user;
  }
  return null;
}

export interface SessionRestore {
  status: "signed-in" | "signed-out" | "reconnecting";
  user: AuthUser | null;
}

/**
 * Restores the HttpOnly-cookie session. A gateway blip reports `reconnecting`, never `signed-out`:
 * the cookie is still valid, so the caller should retry instead of treating the user as logged out.
 * `signed-out` only follows a truly dead refresh (the server cleared the cookie).
 */
export async function restoreSession(): Promise<SessionRestore> {
  const outcome = await restorePortalSession();
  if (outcome.status === "ok") {
    // The server's own account state wins on every boot, reload and expiry recovery: a card whose
    // slot holds no cookie any more is dropped, and the pointer is written from the slot the gateway
    // actually answered for — never from whatever this browser still had in localStorage.
    reconcileAccountSlots({
      activeSlot: outcome.slot,
      validSlots: outcome.validSlots,
      sellerId: outcome.user.sellerId ?? "",
      accountId: outcome.user.accountId,
      email: outcome.user.email,
    });
    state().set(() => ({ session: outcome.user, sessionStatus: "signed-in" }));
    const slot = outcome.slot ?? activeAccountSlot();
    if (slot !== null) {
      recordSignedInAccount({
        slot,
        accountId: outcome.user.accountId,
        sellerId: outcome.user.sellerId ?? "",
        email: outcome.user.email,
      });
    }
    armProactiveRefresh(Math.round(outcome.expiresIn * 1000 * 0.8));
    return { status: "signed-in", user: outcome.user };
  }
  if (outcome.status === "transient") {
    // Never clobber a live session during a gateway blip — and never prune a card on an answer the
    // gateway did not give.
    state().set((s) => ({ session: s.session, sessionStatus: "reconnecting" }));
    return { status: "reconnecting", user: state().session };
  }
  // No server session for this browser: the pointer goes, and only the cards the server still
  // reports as signed in are kept (so the switcher offers exactly the accounts it can switch to).
  reconcileAccountSlots({ activeSlot: null, validSlots: outcome.validSlots });
  // A dead session means another account may sign in on this tab: no poll may hand the next user
  // the previous one's cached ledger.
  await dropLiveData();
  state().set(() => ({ session: null, sessionStatus: "signed-out" }));
  cancelProactiveRefresh();
  return { status: "signed-out", user: null };
}

/** Drop every polled body: the ETag caches and SWR's own store. Called on sign-out and a dead session. */
async function dropLiveData(): Promise<void> {
  clearLiveCache();
  clearConditionalBodies();
  await mutateSWRCache(() => true, undefined, { revalidate: false });
}

export interface SignOutResult {
  /** The saved account that became active, or null when none is left (→ /login). */
  nextSlot: number | null;
}

/**
 * Smart sign-out: leaves only the account that is showing. When another saved account remains, this
 * becomes that account in place (its own HttpOnly cookies are already in their slot), so the console
 * never flashes the sign-in form; otherwise the session is cleared and the caller goes to /login.
 */
export async function signOut(): Promise<SignOutResult> {
  const slot = activeAccountSlot();
  // Drop this device's push token first: otherwise the next seller login on the same phone
  // would inherit the previous session's order notifications.
  await remote.delete("/notifications/register").catch(() => undefined);
  resetAlertRegistration();
  const nextSlot = await logoutPortal();
  cancelProactiveRefresh();
  // Both caches are scoped to the account that just left.
  clearLiveCache();
  await mutateSWRCache(() => true, undefined, { revalidate: false });
  if (slot !== null) removeAccount(slot);
  if (nextSlot === null) {
    setActiveSlot(null);
    state().set(() => ({ session: null, sessionStatus: "signed-out", activeStoreId: null }));
    return { nextSlot: null };
  }
  const switched = await switchPortalSession(nextSlot).catch(() => null);
  if (!switched) {
    setActiveSlot(null);
    state().set(() => ({ session: null, sessionStatus: "signed-out", activeStoreId: null }));
    return { nextSlot: null };
  }
  recordSignedInAccount({
    slot: switched.slot,
    accountId: switched.user.accountId,
    sellerId: switched.user.sellerId ?? "",
    email: switched.user.email,
  });
  // The new account must resolve its own shop, never inherit the previous one's scope.
  state().set(() => ({
    session: switched.user,
    sessionStatus: "signed-in",
    activeStoreId: null,
  }));
  armProactiveRefresh(Math.round(switched.expiresIn * 1000 * 0.8));
  return { nextSlot };
}

/** Sign out every saved account and forget the saved cards. */
export async function signOutAll(): Promise<void> {
  await remote.delete("/notifications/register").catch(() => undefined);
  resetAlertRegistration();
  await logoutPortal({ all: true });
  cancelProactiveRefresh();
  await dropLiveData();
  clearAccounts();
  setActiveSlot(null);
  state().set(() => ({ session: null, sessionStatus: "signed-out", activeStoreId: null }));
}

/* ----------------------------- portal credentials ----------------------------- */

export interface CreatePortalCredentialInput {
  email: string;
  name: string;
  role: "SELLER" | "DISTRICT_ADMIN";
  sellerId?: string | undefined;
  districtCode?: string | undefined;
  stateCode?: string | undefined;
  password: string;
  forceChange?: boolean | undefined;
}

/**
 * Superadmin-only: every issued portal login, optionally narrowed by `q` — the board's single search
 * box (shop name, owner name, phone or email). The gateway joins sellers.sellers and directory.stores,
 * so a phone matches with or without +91 / spaces and a shop matches by any of its store names.
 */
export async function listPortalCredentials(q = ""): Promise<PortalCredential[]> {
  const res = await remote.get<{ users?: PortalCredential[] }>("/admin/portal-users", {
    query: { q: q.trim() || undefined },
  });
  return res.users ?? [];
}

/** Superadmin-only: trashed logins still inside the 7-day restore window (same `q` search). */
export async function listDeletedPortalCredentials(q = ""): Promise<PortalCredential[]> {
  const res = await remote.get<{ users?: PortalCredential[] }>("/admin/portal-users/trash", {
    query: { q: q.trim() || undefined },
  });
  return res.users ?? [];
}

/** Superadmin-only: issue a scoped seller or state-admin login (temporary password). */
export async function createPortalCredential(
  input: CreatePortalCredentialInput,
): Promise<PortalCredential> {
  return remote.post<PortalCredential>("/admin/portal-users", input);
}

/** Superadmin-only: enable/disable a credential (disabling revokes its refresh sessions). */
export async function setPortalCredentialActive(id: string, active: boolean): Promise<void> {
  await remote.put(`/admin/portal-users/${encodeURIComponent(id)}`, { active });
}

/** Superadmin-only: set a new password. `forceChange` defaults to true for scoped roles, false for
 * SUPER_ADMIN. Returns the effective flag so the caller can update the row's `mustChange` badge. */
export async function resetPortalCredentialPassword(
  id: string,
  newPassword: string,
  opts: { forceChange?: boolean } = {},
): Promise<{ mustChange: boolean }> {
  const res = await remote.put<{ ok?: boolean; mustChange?: boolean }>(
    `/admin/portal-users/${encodeURIComponent(id)}/password`,
    { newPassword, ...(opts.forceChange !== undefined ? { forceChange: opts.forceChange } : {}) },
  );
  return { mustChange: res.mustChange ?? true };
}

/** Superadmin-only: reveals the credential's current password, encrypted at rest whenever it is set,
 * changed or reset. Credentials predating the encrypted archive can still reject with
 * `password_unavailable`, in which case the page offers a reset. */
export async function revealPortalCredentialPassword(id: string): Promise<string> {
  const res = await remote.get<{ password?: string }>(
    `/admin/portal-users/${encodeURIComponent(id)}/password`,
  );
  if (!res.password) throw new Error("No stored password for this credential.");
  return res.password;
}

/**
 * Superadmin-only: move a credential to the trash. It stops authenticating immediately and can be
 * restored for 7 days, after which the gateway purges the row for good. Returns the purge instant.
 */
export async function deletePortalCredential(
  id: string,
  reason = "",
): Promise<{ purgeAt?: string | undefined }> {
  const res = await remote.delete<{ ok?: boolean; purgeAt?: string }>(
    `/admin/portal-users/${encodeURIComponent(id)}`,
    { body: { reason } },
  );
  return { purgeAt: res.purgeAt };
}

/** Superadmin-only: restore a trashed credential (it comes back deactivated). */
export async function restorePortalCredential(id: string): Promise<void> {
  await remote.post(`/admin/portal-users/${encodeURIComponent(id)}/restore`);
}

/**
 * The whole credentials board in one read (`GET /admin/seller-credentials`, 0209): every issued portal
 * login AND every seller account that still has none — an applicant awaiting approval, or an approved
 * seller whose automatic provisioning was skipped. Both halves answer the same 4-field `q` search
 * (shop name, owner name, phone, email), so a seller without a credential is found the same way.
 */
export async function listSellerCredentials(
  q = "",
): Promise<{ users: PortalCredential[]; sellers: SellerCredentialGap[] }> {
  const res = await remote.get<{ users?: PortalCredential[]; sellers?: SellerCredentialGap[] }>(
    "/admin/seller-credentials",
    { query: { q: q.trim() || undefined } },
  );
  return { users: res.users ?? [], sellers: res.sellers ?? [] };
}

/**
 * Re-run a seller's portal-login provisioning (`POST /sellers/{id}/provision-login`, 0209). `email`
 * overrides the application's contact email when that address already belongs to another portal login —
 * the one refusal an admin can actually fix. `forceOverride` is the superadmin's override of that
 * collision: the other seller's login is reassigned to this seller and reset with a fresh password.
 * Resolves with the one-time credential (share it now: it is never stored in the clear) and the
 * updated seller row; a refused provisioning rejects with the gateway's `login_skipped` conflict and
 * the exact reason.
 */
export async function provisionSellerLogin(
  sellerId: string,
  email = "",
  forceOverride = false,
): Promise<{ credential?: SellerLoginCredential | undefined; seller: SellerRecord }> {
  const res = await remote.post<SellerRecord & { credential?: SellerLoginCredential }>(
    `/sellers/${encodeURIComponent(sellerId)}/provision-login`,
    {
      ...(email.trim() ? { email: email.trim() } : {}),
      ...(forceOverride ? { forceOverride: true } : {}),
    },
  );
  const { credential, ...seller } = res;
  return {
    credential: credential ? toCamel(credential) : undefined,
    seller: toCamel(seller) as SellerRecord,
  };
}

/* --------------------------- remote config (app-config) --------------------------- */

export interface UpdateAppConfigInput {
  category: AppConfigCategory;
  /**
   * The raw JSON value (string / number / boolean / object / array). For a masked secret row the
   * gateway returns `value: null`; sending `null` on PUT keeps the stored secret value unchanged.
   */
  value: unknown;
  isPublic: boolean;
  appVariant: AppConfigVariant;
  valueSecret: boolean;
  description: string;
}

/** Superadmin-only: every app_config row. Secret values are masked by the gateway as `null`. */
export async function listAppConfig(): Promise<AppConfigRow[]> {
  const res = (await remote.get<{ items?: AppConfigRow[] }>("/admin/app-config")) ?? {};
  return res.items ?? [];
}

/** Superadmin-only: create or update one config key (audit-logged). */
export async function updateAppConfig(
  key: string,
  input: UpdateAppConfigInput,
): Promise<AppConfigRow> {
  return remote.put<AppConfigRow>(`/admin/app-config/${encodeURIComponent(key)}`, input);
}

/** Superadmin-only: remove one config key (audit-logged); apps fall back to their baked defaults. */
export async function deleteAppConfig(key: string): Promise<void> {
  await remote.delete(`/admin/app-config/${encodeURIComponent(key)}`);
}

/**
 * Superadmin-only: dismiss a dead "Sell with us" draft (DELETE /seller-drafts/{userId}). The row is
 * the applicant's own autosave, cleared on submit by the app — this is for leads that never return.
 */
export async function dismissSellerDraft(userId: string): Promise<void> {
  await remote.delete(`/seller-drafts/${encodeURIComponent(userId)}`);
}

/** The single delivery UPI QR (public — shown to riders so a COD customer can pay). */
export async function getDeliveryUpipQr(): Promise<{ qrUrl: string; assetId?: string }> {
  return remote.get<{ qrUrl: string; assetId?: string }>("/app-config/delivery-upi-qr");
}

/** Superadmin-only: set/clear the single delivery UPI QR (R2 asset or direct URL). */
export async function updateDeliveryUpipQr(input: {
  qrUrl: string;
  assetId?: string;
}): Promise<{ qrUrl: string; assetId?: string }> {
  return remote.put<{ qrUrl: string; assetId?: string }>("/app-config/delivery-upi-qr", input);
}

/** One owed/paid summary per seller + cycle on the manual payout board (0077). */
export interface SellerPayoutSummary {
  sellerId: string;
  shopName: string;
  stateCode?: string;
  districtCode?: string;
  cycle: string;
  orderCount: number;
  grossPaisa: number;
  commissionPaisa: number;
  tcsPaisa: number;
  tdsPaisa: number;
  netPaisa: number;
  paidPaisa: number;
  balancePaisa: number;
  status: "PENDING" | "PARTIAL" | "PAID";
  /** Accumulated payout row id (0078); links the separate payout invoice download. */
  payoutId?: string;
}

/** Superadmin-only: record a manual seller payout. The typed amount may be less than owed — the
 * balance carries forward to the same cycle (paid_amount_paisa accumulates). */
export async function markSellerPayoutPaid(
  sellerId: string,
  input: { cycle: string; amountPaisa: number },
): Promise<unknown> {
  return remote.post(
    `/admin/seller/payouts/${encodeURIComponent(sellerId)}/mark-paid`,
    input,
  );
}

/* --------------------------- seller insights (0150) ---------------------- */

/** One of a seller's stores with the platform fee applied to its order lines. */
export interface SellerLedgerStore {
  storeId: string;
  shopName: string;
  platformFeePct: number;
  /** Super Admin customer-visibility toggle (0169): false renders "Faazio store". */
  showSellerName: boolean;
  /** Super Admin customer-visibility toggle (0169): false hides the registered address. */
  showAddress: boolean;
  /** App brand of the shop (MART / FOOD / PHARMA). */
  app?: string;
  /** Per-shop verdict (0192): a second Mart shop waits at PENDING_REVIEW until approved. */
  approvalStatus?: string;
  sellerCategoryId?: string;
  sellerCategoryName?: string;
  sellerSubCategoryId?: string;
  sellerSubCategoryName?: string;
  /** 0207: a Food shop cannot be live without a valid 14-digit FSSAI number. */
  fssaiNumber?: string;
}

/** A live product with the window's visits, orders and the fee those orders earn the platform. */
export interface SellerLedgerProduct {
  productId: string;
  name: string;
  category: string;
  storeId: string;
  shopName: string;
  pricePaisa: number;
  platformFeePct: number;
  views: number;
  orders: number;
  gmvPaisa: number;
  feePaisa: number;
}

export interface SellerLedgerTotals {
  orders: number;
  views: number;
  gmvPaisa: number;
  feePaisa: number;
  netPaisa: number;
  uniqueDays: number;
}

/** `GET /admin/sellers/{id}/ledger` — the superadmin seller page payload (no seeded figures). */
export interface SellerLedger {
  sellerId: string;
  sellerName: string;
  shopName: string;
  payoutCycle: "WEEKLY" | "MONTHLY";
  days: number;
  stores: SellerLedgerStore[];
  totals: SellerLedgerTotals;
  series: { date: string; gmvPaisa: number; orders: number; views: number }[];
  products: SellerLedgerProduct[];
}

/** One live sign-in of a seller's portal login — a refresh-token family, not a token row. */
export interface SellerDevice {
  sessionId: string;
  /** Coarse label from the sign-in telemetry, e.g. "Samsung SM-S918B · Android 15 · Faazio Seller App (App)". */
  device: string;
  /** Which client signed in: ANDROID_SHELL / IOS_SHELL / WEB_BROWSER (0237). */
  clientKind: string;
  deviceModel: string;
  osInfo: string;
  browserOrApp: string;
  /** Client-generated persistent per-install UUID (Keychain / localStorage). Empty on legacy rows. */
  deviceFingerprint?: string;
  /** Privacy-masked client IP (network prefix only), e.g. "103.48.xx.xx". */
  ipMasked: string;
  email: string;
  name?: string;
  role: string;
  subRole?: string;
  signedInAt: string;
  lastSeenAt: string;
  expiresAt: string;
  /** True when this is the session the viewer is using right now (the access token's family). */
  isCurrentSession: boolean;
}

/** `GET /admin/sellers/{id}/devices` — the devices this seller is signed in on, newest first. */
export interface SellerDevices {
  sellerId: string;
  total: number;
  devices: SellerDevice[];
}

/** The signed-in seller's own active devices (`GET /sellers/{id}/devices`), newest first. */
export async function fetchSellerDevices(sellerId: string): Promise<SellerDevices> {
  return remote.get<SellerDevices>(`/sellers/${encodeURIComponent(sellerId)}/devices`);
}

/** Sign one device out remotely (`DELETE /sellers/{id}/devices/{sessionId}`). */
export async function revokeSellerDevice(sellerId: string, sessionId: string): Promise<void> {
  await remote.delete(
    `/sellers/${encodeURIComponent(sellerId)}/devices/${encodeURIComponent(sessionId)}`,
  );
}

/** Superadmin-only: one seller's sales, fee, settlement and view-to-order ledger. */
export async function fetchSellerLedger(sellerId: string, days = 30): Promise<SellerLedger> {
  const res = (await remote.get<SellerLedger>(
    `/admin/sellers/${encodeURIComponent(sellerId)}/ledger?days=${days}`,
  )) ?? ({} as SellerLedger);
  return {
    ...res,
    stores: res.stores ?? [],
    series: res.series ?? [],
    products: res.products ?? [],
  };
}

/** One IST day of product visits across the marketplace. */
export interface ProductViewDay {
  date: string;
  views: number;
}

/** One store's visits and the orders they produced in the window. */
export interface StoreTraffic {
  storeId: string;
  shopName: string;
  sellerId: string;
  views: number;
  orders: number;
  gmvPaisa: number;
  productsViewed: number;
}

/** `GET /admin/product-views` — daily customer visits plus per-store views vs orders. */
export interface TrafficOverview {
  days: number;
  totals: ProductViewDay;
  daily: ProductViewDay[];
  stores: StoreTraffic[];
}

/** Superadmin-only: daily product visits and per-store view-to-order conversion. */
export async function fetchProductViews(days = 30): Promise<TrafficOverview> {
  const res = (await remote.get<TrafficOverview>(`/admin/product-views?days=${days}`)) ?? ({} as TrafficOverview);
  return {
    days: res.days ?? days,
    totals: res.totals ?? { date: "", views: 0 },
    daily: res.daily ?? [],
    stores: res.stores ?? [],
  };
}

export type PayoutCycle = "WEEKLY" | "MONTHLY";

/** The signed-in seller's payout cadence (`GET /seller/payout-cycle`, migration 0150). */
export async function fetchPayoutCycle(): Promise<PayoutCycle> {
  const res = await remote.get<{ payoutCycle: PayoutCycle }>("/seller/payout-cycle");
  return res.payoutCycle;
}

/** The signed-in seller sets their payout cadence (`PUT /seller/payout-cycle`). */
export async function updatePayoutCycle(cycle: PayoutCycle): Promise<PayoutCycle> {
  const res = await remote.put<{ payoutCycle: PayoutCycle }>("/seller/payout-cycle", {
    payoutCycle: cycle,
  });
  return res.payoutCycle;
}

/** One payments.payout_invoices row — the separate B2B payout settlement document (0078),
 * distinct from the per-order tax invoice. Amounts are in paisa. */
export interface PayoutInvoice {
  payoutInvoiceId: string;
  payoutId: string;
  sellerId: string;
  cycle: string;
  invoiceNumber: string;
  grossPaisa: number;
  commissionPaisa: number;
  tcsPaisa: number;
  tdsPaisa: number;
  netPaisa: number;
  paidAmountPaisa: number;
  balancePaisa: number;
  generatedAt: string;
}

/** Superadmin: the separate payout invoice(s) for one payout row. */
export async function getPayoutInvoice(payoutId: string): Promise<PayoutInvoice[]> {
  return remote.get<PayoutInvoice[]>(
    `/admin/seller/payout-invoices/${encodeURIComponent(payoutId)}`,
  );
}

/** Seller: the payout invoice(s) for one of the caller's own payout rows. */
export async function getSellerPayoutInvoice(payoutId: string): Promise<PayoutInvoice[]> {
  return remote.get<PayoutInvoice[]>(
    `/seller/payout-invoices/${encodeURIComponent(payoutId)}`,
  );
}

/* ---------------------------- category taxonomy --------------------------- */

/**
 * Curated header lists a category can belong to (`taxonomy.category_headers`, `0115`). A category's
 * primary `app` is one of MART/FOOD/PHARMA, or MAIN_APP_HEADER for a header-only category that
 * belongs to no vendor sub-app.
 */
export type CategoryHeader = "MAIN_APP_HEADER" | "MART" | "FOOD" | "PHARMA";

export const CATEGORY_HEADERS: CategoryHeader[] = ["MAIN_APP_HEADER", "MART", "FOOD", "PHARMA"];

/**
 * Pools a category can be created in. MAIN_APP_HEADER is the standalone header pool: a header-only
 * category (e.g. "Electronics") appears in the main app header and drills into its own sub-categories
 * (e.g. "Android", "iPhone") instead of belonging to Mart/Food/Pharma.
 */
export type CategoryApp = "MART" | "FOOD" | "PHARMA" | "MAIN_APP_HEADER";

export const CATEGORY_APPS: CategoryApp[] = ["MART", "FOOD", "PHARMA", "MAIN_APP_HEADER"];

/** One selectable value in a facet group (Chicken, Cheddar, Brioche). */
export interface MenuAttributeOption {
  id: string;
  label: string;
  /** Tamil display label (0141). Empty → fall back to `label`. */
  nameTa?: string;
  /** Kannada / Hindi / Malayalam label (0214). Empty → the gateway spells it from `label`. */
  nameKn?: string;
  nameHi?: string;
  nameMl?: string;
  /** Optional visual tab inside a group (Patty → Chicken | Paneer | Vegetables). */
  parentFilterTab?: string;
  iconUrl?: string;
  /** Lower-case keywords the seller form auto-tagger matches against a dish name. */
  keywords?: string[];
  displayOrder?: number;
  /**
   * How many live dishes currently apply this option. The sheet shows it on the row and warns before
   * a delete, because removing the option cascades those dish tags away.
   */
  usedDishCount?: number;
}

/**
 * One superadmin-authored facet group attached to a leaf sub-category (Burger → Patty, Cheese Type,
 * Bun). Separate from the navigation/GST taxonomy tree so attribute permutations never become
 * categories.
 */
export interface MenuAttributeGroup {
  id: string;
  subcategoryId: string;
  slug: string;
  displayName: string;
  /** Tamil display name (0141). Empty → fall back to `displayName`. */
  nameTa?: string;
  /** Kannada / Hindi / Malayalam name (0214). Empty → the gateway spells it from `displayName`. */
  nameKn?: string;
  nameHi?: string;
  nameMl?: string;
  inputType: "single_select" | "multi_select";
  displayOrder: number;
  options: MenuAttributeOption[];
  /** How many live dishes apply any option of this group (a dish counts once). */
  usedDishCount?: number;
}

/** Writable shape for the superadmin replace-all attribute write. */
export interface MenuAttributeGroupInput {
  /** Supplied on edit so existing dish tags survive; omit to create. */
  id?: string;
  slug?: string;
  displayName: string;
  nameTa?: string;
  nameKn?: string;
  nameHi?: string;
  nameMl?: string;
  inputType: "single_select" | "multi_select";
  displayOrder?: number;
  options: {
    id?: string;
    label: string;
    nameTa?: string;
    nameKn?: string;
    nameHi?: string;
    nameMl?: string;
    parentFilterTab?: string;
    iconUrl?: string;
    keywords?: string[];
    displayOrder?: number;
  }[];
}

/** One `taxonomy.categories` row (superadmin-owned parent/child tree shared by every sub-app). */
export interface CategoryRow {
  id: string;
  app: string;
  name: string;
  slug: string;
  /** Tamil display name (0107). Empty → the app falls back to `name`. */
  nameTa?: string;
  /** Kannada / Hindi / Malayalam display name (0214). Empty → the app falls back to `name`. */
  nameKn?: string;
  nameHi?: string;
  nameMl?: string;
  /** Customer price-filter bucket set (0143): standard / premium / snack. */
  priceTierSet?: "standard" | "premium" | "snack";
  /** Atomic Food Taxonomy v2 mapping of a FOOD carousel category (0145). */
  atomicCategory?: string;
  atomicSubcategory?: string;
  iconUrl?: string;
  /** Cropped square rail tile art (`0167`); empty → the app draws `iconUrl`/a neutral glyph. */
  railImageUrl?: string;
  parentId: string | null;
  searchQuery?: string;
  isActive: boolean;
  /**
   * Curated onto the shared main app header. MART/PHARMA (and header-only) rows, any tree level,
   * unbounded count — the app scrolls the rail horizontally. FOOD is not eligible. Mirrors the
   * MAIN_APP_HEADER label.
   */
  showOnHomeRail: boolean;
  /** Curated header lists this row belongs to (`0115`); always includes the primary `app`. */
  headerLabels: CategoryHeader[];
  /** Mandatory GST of this category (`tax.category_gst_rates`, `0119`). */
  gstRatePct?: number;
  /** The `tax.gst_rate_categories` row the superadmin picked (`0118`). */
  gstRateCategoryId?: string;
  /** Display name of the picked GST slab (e.g. "Fresh & Unbranded Staples"). */
  gstRateCategoryName?: string;
  /**
   * Pack vocabulary of the leaf (`taxonomy.category_pack_specs`, `0186`, seeded from
   * mart_image_taxonomy_v3.xlsx): the net units the leaf may be sold in, in seller-form order.
   */
  allowedUnits?: string[];
  /**
   * Quick-pick size chips for the leaf, as authored in the sheet ("500g", "1 Pack", "6 Pcs").
   * Empty means the seller types the quantity.
   */
  packSizeSpecs?: string[];
  /**
   * Live listings linked directly to this node. A delete needs a move target as soon as this node
   * or any descendant reports a non-zero count.
   */
  productCount?: number;
  /**
   * Live Food dishes filed under this node (`directory.menus.sub_category_id`). Reported beside
   * `productCount` so a FOOD sub-category delete says how many dishes have to move first.
   */
  dishCount?: number;
  /** Set when the row is in the trash (soft deleted, `0136`). Restorable for 7 days. */
  deletedAt?: string;
  /** Why the row was deleted, from the superadmin confirmation. */
  deleteReason?: string;
  /** `deletedAt + 7 days` — the instant the purger removes the row for good. */
  purgeAt?: string;
  sortOrder: number;
  createdAt?: string;
  updatedAt?: string;
  createdBy?: string;
}

/** One inline sub-category row in the create/edit sheet (Option B: its own mandatory GST pick). */
export interface SubCategoryInput {
  /** Existing child id on edit; omit to create a new child. */
  id?: string;
  /** Defaults to the parent's app server-side when omitted. */
  app?: CategoryApp;
  name: string;
  /** Mandatory Tamil name (0107) — every child is a customer-facing drill-in label. */
  nameTa: string;
  /** Kannada / Hindi / Malayalam name (0214). Blank → the gateway spells it from `name`. */
  nameKn?: string;
  nameHi?: string;
  nameMl?: string;
  searchQuery?: string;
  iconUrl?: string;
  sortOrder?: number;
  isActive?: boolean;
  /** Mandatory GST slab pick (except FOOD, which is pinned to 5%). */
  gstRateCategoryId: string;
  /** Net units this leaf may be sold in (0186). Omit to leave the stored list unchanged. */
  allowedUnits?: string[];
  /** Quick-pick size chips for this leaf (0186). Omit to leave the stored list unchanged. */
  packSizeSpecs?: string[];
}

export interface CategoryInput {
  app: CategoryApp;
  name: string;
  slug?: string;
  nameTa?: string;
  /** Kannada / Hindi / Malayalam name (0214). Blank → the gateway spells it from `name`. */
  nameKn?: string;
  nameHi?: string;
  nameMl?: string;
  iconUrl?: string;
  /** Cropped square rail tile art (`0167`). Send "" to clear it back to the icon fallback. */
  railImageUrl?: string;
  parentId?: string | null;
  searchQuery?: string;
  sortOrder?: number;
  isActive?: boolean;
  /** Legacy alias for the MAIN_APP_HEADER label (kept in sync by the gateway). */
  showOnHomeRail?: boolean;
  /** Replaces the curated header lists; the primary `app` label is always added server-side. */
  headerLabels?: CategoryHeader[];
  /** Net units this node may be sold in (0186). An empty list clears the stored vocabulary. */
  allowedUnits?: string[];
  /** Quick-pick size chips for this node (0186). An empty list clears them. */
  packSizeSpecs?: string[];
  /** Mandatory GST slab pick (except FOOD, which the gateway pins to 5%). */
  gstRateCategoryId?: string;
  /** Display-only; the gateway always copies the slab's own percentage. */
  gstRatePct?: number;
  /** Inline child rows. Omit on update to leave the child set unchanged. */
  subCategories?: SubCategoryInput[];
}

/** One `tax.gst_rate_categories` row — a named GST slab the superadmin picks from (`0118`). */
export interface GSTRateCategory {
  id: string;
  name: string;
  sector: CategoryApp;
  gstRatePct: number;
  isActive: boolean;
}

export type GSTRateCategoryInput = {
  id?: string;
  name: string;
  sector: CategoryApp;
  gstRatePct: number;
  isActive?: boolean;
};

/** One `tax.category_gst_rates` row — the mandatory GST link of a taxonomy category (`0119`). */
export interface CategoryGSTRate {
  categoryId: string;
  gstRatePct: number;
  gstRateCategoryId: string;
  gstRateCategoryName?: string;
  isActive: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

/** One Atomic Food Taxonomy v2 row (`taxonomy.food_atomic_taxonomy`, migration 0145). */
export interface FoodAtomicTaxonomyRow {
  id: string;
  app: string;
  recordType: string;
  category: string;
  subCategory: string;
  gstCategoryName: string;
  gstSlug: string;
  gstRatePct: number;
  gstRuleStatus: string;
  displayOrder: number;
}

/** One store-onboarding rule from the FOOD catalogue workbook (`taxonomy.store_config_options`). */
export interface StoreConfigOption {
  id: string;
  storeAttributeGroup: string;
  optionValue: string;
  atomicCategory?: string;
  atomicSubcategory?: string;
  collectionStage: string;
  behaviorNote: string;
  displayOrder: number;
}

/** One generated sample dish template (`taxonomy.food_sample_menu_items`), not a live menu row. */
export interface FoodSampleMenuItem {
  id: string;
  dishName: string;
  appSubcategory: string;
  atomicCategory: string;
  atomicSubcategory: string;
  dietaryPreference: string;
  basePriceInr: number;
  autoPriceBucket: string;
  primaryFlavourOrIngredient: string;
  masterTabGroup: string;
  typeOrBase: string;
  additiveOrSauce: string;
  cuisineOrigin: string;
  deliveryMode: string;
  applicableGstRate: string;
  displayOrder: number;
}

/** The read-only FOOD reference master data bundle (`GET /admin/food-master`). */
export interface FoodMasterData {
  atomicTaxonomy: FoodAtomicTaxonomyRow[];
  storeConfig: StoreConfigOption[];
  sampleMenu: FoodSampleMenuItem[];
}

/** Superadmin-only: the FOOD reference master data seeded from the catalogue workbook. */
export async function fetchFoodMaster(): Promise<FoodMasterData> {
  return remote.get<FoodMasterData>("/admin/food-master");
}

/** Superadmin-only: every category (including deactivated) for the portal, optionally app-scoped. */
export async function listCategories(app?: CategoryApp | "ALL"): Promise<CategoryRow[]> {
  const q = app && app !== "ALL" ? `?app=${app}` : "";
  return (await remote.get<CategoryRow[]>(`/admin/categories${q}`)) ?? [];
}

/** Superadmin-only: the soft-deleted categories still inside the 7-day undo window. */
export async function listDeletedCategories(app?: CategoryApp | "ALL"): Promise<CategoryRow[]> {
  const q = app && app !== "ALL" ? `?app=${app}` : "";
  return (await remote.get<CategoryRow[]>(`/admin/categories/trash${q}`)) ?? [];
}

/** Superadmin-only: one curated header list (`?header=`), e.g. the shared Main App Header table. */
export async function listCategoriesByHeader(header: CategoryHeader): Promise<CategoryRow[]> {
  return (await remote.get<CategoryRow[]>(`/admin/categories?header=${header}`)) ?? [];
}

/**
 * The facet groups + options defined for a sub-category (`GET /categories/{id}/attribute-groups`).
 * Any signed-in portal account can read it: the seller dish form and the customer filter drawer use
 * the same definition.
 */
export async function fetchSubcategoryAttributes(
  subcategoryId: string,
): Promise<MenuAttributeGroup[]> {
  if (!subcategoryId) return [];
  return remote.get<MenuAttributeGroup[]>(
    `/categories/${encodeURIComponent(subcategoryId)}/attribute-groups`,
  );
}

/**
 * Superadmin-only: replace all facet groups for a sub-category. Group/option ids supplied by the
 * portal are preserved (so existing dish tags survive); omitted ids are deleted.
 */
export async function replaceSubcategoryAttributes(
  subcategoryId: string,
  groups: MenuAttributeGroupInput[],
): Promise<MenuAttributeGroup[]> {
  return remote.put<MenuAttributeGroup[]>(
    `/admin/categories/${encodeURIComponent(subcategoryId)}/attribute-groups`,
    { groups },
  );
}

/** Superadmin-only: create a category (audit-logged). */
export async function createCategory(input: CategoryInput): Promise<CategoryRow> {
  return remote.post<CategoryRow>("/categories", input);
}

/** Superadmin-only: update a category (audit-logged). */
export async function updateCategory(id: string, input: CategoryInput): Promise<CategoryRow> {
  return remote.put<CategoryRow>(`/categories/${encodeURIComponent(id)}`, input);
}

/**
 * The sub-app category rail's shape (`0167`): rows stacked, tile size, curated tiles shown and
 * whether labels are drawn. Superadmin-editable; an app with no saved row returns the 3-row default.
 */
export interface RailLayout {
  app: CategoryApp;
  rows: number;
  tileSize: "sm" | "md" | "lg";
  maxItems: number;
  showLabels: boolean;
}

/** Superadmin-only: read the rail shape for one app. */
export async function fetchRailLayout(app: CategoryApp): Promise<RailLayout> {
  return remote.get<RailLayout>(`/admin/categories/rail-layout?app=${app}`);
}

/** Superadmin-only: replace the rail shape (audit-logged; values are clamped server-side). */
export async function saveRailLayout(layout: RailLayout): Promise<RailLayout> {
  return remote.put<RailLayout>("/admin/categories/rail-layout", layout);
}

/** What one category delete trashed and how many rows it re-linked to the destination leaf. */
export interface CategoryDeleteResult {
  ok: boolean;
  id: string;
  /** Number of taxonomy rows moved to the trash (the category plus its descendants). */
  trashed: number;
  /** Live catalogue listings inside the subtree (Mart/Pharma), reported even when refused. */
  productCount?: number;
  /** Live Food dishes inside the subtree, reported even when refused. */
  dishCount?: number;
  /** Number of listings re-linked onto the destination's drill-in leaf. */
  movedProducts: number;
  /** Number of Food dishes re-filed onto the destination's leaf. */
  movedDishes?: number;
  targetId?: string;
  targetName?: string;
}

/**
 * Superadmin-only: delete a category and its subtree (soft delete — moves it to the trash).
 *
 * Listings inside the subtree are never orphaned: pass `moveTo` — a live category at the same tree
 * level (top-level→top-level, child→child) in the same app — and they are re-linked to that
 * destination's drill-in leaf. A delete that would orphan listings and names no target fails with
 * code `move_required`, which the caller should surface as "pick a category to move them to".
 *
 * The row is restorable for 7 days, then the gateway purger removes it for good.
 */
export async function deleteCategory(
  id: string,
  moveTo?: string,
  reason?: string,
): Promise<CategoryDeleteResult> {
  const params = new URLSearchParams();
  if (moveTo) params.set("moveTo", moveTo);
  if (reason) params.set("reason", reason);
  const qs = params.toString();
  return remote.delete<CategoryDeleteResult>(
    `/categories/${encodeURIComponent(id)}${qs ? `?${qs}` : ""}`,
  );
}

/** Superadmin-only: flip the plain Active/Inactive hide flag (never touches the trash). */
export async function setCategoryActive(id: string, isActive: boolean): Promise<CategoryRow> {
  return remote.patch<CategoryRow>(`/categories/${encodeURIComponent(id)}/toggle`, { isActive });
}

/** Superadmin-only: restore a trashed category and its subtree (it comes back deactivated). */
export async function restoreCategory(id: string): Promise<CategoryRow> {
  return remote.post<CategoryRow>(`/categories/${encodeURIComponent(id)}/restore`);
}

/** Superadmin-only: permanently delete one trashed, unreferenced category subtree now. */
export async function purgeCategory(id: string): Promise<void> {
  await remote.delete(`/categories/${encodeURIComponent(id)}/permanent`);
}

/* --------------------------------- GST rates ------------------------------- */

/** Superadmin-only: every GST rate slab, active and deactivated (`GET /admin/tax/gst-rate-categories`). */
export async function listGSTRateCategories(): Promise<GSTRateCategory[]> {
  return (await remote.get<GSTRateCategory[]>("/admin/tax/gst-rate-categories")) ?? [];
}

/** Superadmin-only: create or update one GST rate slab. */
export async function upsertGSTRateCategory(
  input: GSTRateCategoryInput,
): Promise<GSTRateCategory> {
  return remote.post<GSTRateCategory>("/admin/tax/gst-rate-categories", input);
}

/** Superadmin-only: deactivate a GST rate slab (refused while a category still links to it). */
export async function deleteGSTRateCategory(id: string): Promise<void> {
  await remote.delete(`/admin/tax/gst-rate-categories/${encodeURIComponent(id)}`);
}

/** Superadmin-only: the GST links of every category, or one (`?category_id=`). */
export async function listCategoryGSTRates(categoryId?: string): Promise<CategoryGSTRate[]> {
  const q = categoryId ? `?category_id=${encodeURIComponent(categoryId)}` : "";
  return (await remote.get<CategoryGSTRate[]>(`/admin/tax/category-gst-rates${q}`)) ?? [];
}

/** Superadmin-only: link one category to a GST rate slab (the slab's own percentage is copied). */
export async function upsertCategoryGSTRate(
  categoryId: string,
  gstRateCategoryId: string,
): Promise<CategoryGSTRate> {
  return remote.put<CategoryGSTRate>(
    `/admin/tax/category-gst-rates/${encodeURIComponent(categoryId)}`,
    { gstRateCategoryId },
  );
}

/* ------------------------------ order pricing ----------------------------- */

/** The superadmin-editable customer bill card. Percentages are whole percent, amounts are paisa. */
export interface OrderPricingCard {
  menuMarkupPct: number;
  deliveryChargePct: number;
  pickupChargePct: number;
  rainSurgePaisa: number;
  festivalDiscountPct: number;
  baseDistanceKm: number;
  baseFeePaisa: number;
  perExtraKmPaisa: number;
  updatedAt?: string | undefined;
  updatedBy?: string | undefined;
}

/** One example customer bill priced from the stored card, line by line. */
export interface OrderBill {
  mode: "DELIVERY" | "PICKUP";
  restaurantMenuPaisa: number;
  markupPct: number;
  markupPaisa: number;
  faazioMenuPaisa: number;
  chargesPct: number;
  chargesPaisa: number;
  distanceKm: number;
  baseDistanceKm: number;
  baseFeePaisa: number;
  perExtraKmPaisa: number;
  extraKmPaisa: number;
  deliveryFeePaisa: number;
  rainSurgePaisa: number;
  festivalDiscountPaisa: number;
  couponDiscountPaisa: number;
  discountPaisa: number;
  totalPaisa: number;
}

/** Superadmin-only: the stored customer bill card. */
export async function getOrderPricing(): Promise<OrderPricingCard> {
  return remote.get<OrderPricingCard>("/admin/tax/order-pricing");
}

/** Superadmin-only: save the whole card (percentages + the shared delivery distance card) at once. */
export async function saveOrderPricing(input: OrderPricingCard): Promise<OrderPricingCard> {
  return remote.put<OrderPricingCard>("/admin/tax/order-pricing", input);
}

/** Superadmin-only: price one example order with the stored card. */
export async function previewOrderBill(input: {
  menuPaisa: number;
  mode: "DELIVERY" | "PICKUP";
  distanceKm: number;
  couponPaisa?: number;
}): Promise<OrderBill> {
  const q = new URLSearchParams({
    menuPaisa: String(input.menuPaisa),
    mode: input.mode,
    distanceKm: String(input.distanceKm),
  });
  if (input.couponPaisa) q.set("couponPaisa", String(input.couponPaisa));
  return remote.get<OrderBill>(`/tax/bill-preview?${q.toString()}`);
}

/* -------------------------------- products ------------------------------- */

export interface ProductFilter {
  sellerId?: string | undefined;
  storeId?: string | undefined;
  stateCode?: string | undefined;
  sector?: Sector | "ALL" | undefined;
  status?: ProductStatus | "ALL" | undefined;
  query?: string | undefined;
}

/**
 * Free-text match for the seller product list: product name, id, option label, pack type and the
 * pack size written either way ("250g" / "250 g"), so searching by an option's size keeps its
 * whole product group.
 */
function matchesProductQuery(p: ProductRecord, q: string): boolean {
  if (p.name.toLowerCase().includes(q) || p.productId.toLowerCase().includes(q)) return true;
  if (p.variantLabel?.toLowerCase().includes(q)) return true;
  if (p.packType?.toLowerCase().includes(q)) return true;
  if (p.netQty === undefined || !p.netUnit) return false;
  return (
    `${p.netQty}${p.netUnit}`.toLowerCase().includes(q) ||
    `${p.netQty} ${p.netUnit}`.toLowerCase().includes(q)
  );
}

/**
 * Applies a ProductFilter to a product list. Pure, so a live read can filter server rows without
 * touching the persisted store slice (`listProducts` is the store-backed convenience wrapper).
 * `stateCode` needs the store lookup; pass `stores` when filtering by state.
 */
export function filterProducts(
  products: ProductRecord[],
  filter: ProductFilter = {},
  stores: StoreRecord[] = [],
): ProductRecord[] {
  const storeByProduct = new Map(stores.map((st) => [st.storeId, st]));
  const scoped = products.filter((p) => {
    if (filter.sellerId && p.sellerId !== filter.sellerId) return false;
    if (filter.storeId && p.storeId !== filter.storeId) return false;
    if (filter.stateCode && storeByProduct.get(p.storeId)?.stateCode !== filter.stateCode)
      return false;
    if (filter.sector && filter.sector !== "ALL" && p.sector !== filter.sector) return false;
    return true;
  });
  const q = filter.query?.trim().toLowerCase() ?? "";
  const wantsStatus = Boolean(filter.status && filter.status !== "ALL");
  // A card is a whole group: when any option matches the search or status, keep every sibling so
  // the folded row can never show a truncated product ("Ghee" without its 500 g pack).
  if (!q && !wantsStatus) return scoped;
  const matchedGroups = new Set<string>();
  for (const p of scoped) {
    if (wantsStatus && p.status !== filter.status) continue;
    if (q && !matchesProductQuery(p, q)) continue;
    matchedGroups.add(groupKeyOf(p));
  }
  return scoped.filter((p) => matchedGroups.has(groupKeyOf(p)));
}

export function listProducts(filter: ProductFilter = {}): ProductRecord[] {
  const s = state();
  return filterProducts(s.products, filter, s.stores);
}

export function getProduct(productId: string): ProductRecord | undefined {
  return state().products.find((p) => p.productId === productId);
}

/** One pack/option row of the inline multi-pack builder. Two or more rows become one variant group. */
export interface ProductOptionInput {
  packType?: PackType | undefined;
  netQty?: number | undefined;
  netUnit?: NetUnit | undefined;
  /** Label the option sheet shows ("500 ml"); defaults to the derived unit on the gateway. */
  variantLabel?: string | undefined;
  /** Selling price in paisa. */
  pricePaisa: number;
  /** MRP in paisa; must be >= the selling price. */
  mrpPaisa?: number | undefined;
  /** This pack's In stock / Out of stock toggle; defaults to true on the gateway. */
  inStock?: boolean | undefined;
}

export type CreateProductInput = Omit<ProductRecord, "createdAt" | "productId"> & {
  /**
   * The listing's name in Tamil, Kannada, Hindi and Malayalam, keyed by language — filled from the
   * English name by default and stored by the gateway (`0214`).
   */
  translations?: MenusTranslations | undefined;
  /** Active taxonomy leaf for the store's app; the gateway validates and derives search tokens. */
  taxonomyCategoryId?: string;
  /** Inline multi-pack rows. Empty keeps the single-item shape (the product-level pack fields). */
  options?: ProductOptionInput[];
  /** The single-item path's In stock toggle (multi-pack rows carry their own per option). */
  inStock?: boolean | undefined;
};

const DUPLICATE_VARIANT_LABEL_MESSAGE = "Each option must have a unique pack size or label.";

/** Keeps the gateway's 409 `duplicate_variant_label` readable in the seller form's error banner. */
function rethrowProductWriteError(err: unknown): never {
  if (err instanceof ApiError && err.code === "duplicate_variant_label") {
    throw new ApiError(err.status, err.code, err.message || DUPLICATE_VARIANT_LABEL_MESSAGE);
  }
  throw err;
}

export async function createProduct(dto: CreateProductInput): Promise<ProductRecord> {
  // The gateway owns the product id. Seed/dev mode (no gateway) still needs a local row id.
  const record: ProductRecord = {
    ...dto,
    productId: remoteConfigured() ? "" : `local-${Date.now().toString(36)}`,
    createdAt: nowIso(),
  };
  // Live mode: persist the listing through the gateway (PENDING_REVIEW + catalog/stock in one
  // transaction) and adopt the server-owned id/status. Offline seed mode keeps the local row.
  if (remoteConfigured()) {
    const image = (dto.imageUrl ?? "").trim();
    const imageKey = image.startsWith("r2:") ? image.slice(3) : undefined;
    if (image.startsWith("data:")) {
      throw new Error("Photo upload did not reach the media service. Please retry the upload.");
    }
    const created = await remote
      .post<{
      id: string;
      status?: ProductStatus;
      // Every option row the gateway created (its own product id, label and stock switch), so the
      // per-pack ETA/stock is written for all packs — not just the first one.
      options?: { id: string; variantLabel?: string; inStock?: boolean }[];
    }>("/seller/products", {
      storeId: dto.storeId,
      name: dto.name,
      category: dto.category,
      taxonomyCategoryId: dto.taxonomyCategoryId,
      description: dto.description,
      // Tamil copy is optional; an untranslated listing sends nothing so the column stays empty.
      ...(dto.nameTa?.trim() ? { nameTa: dto.nameTa.trim() } : {}),
      ...(dto.descriptionTa?.trim() ? { descriptionTa: dto.descriptionTa.trim() } : {}),
      // The same copy in the four translated languages (0214), validated server-side in one save.
      ...(dto.translations ? { translations: dto.translations } : {}),
      // Gateway speaks whole rupees; the DB stores paisa.
      price: toRupees(dto.pricePaisa),
      mrp: dto.mrpPaisa !== undefined ? toRupees(dto.mrpPaisa) : undefined,
      packType: dto.packType,
      netQty: dto.netQty,
      netUnit: dto.netUnit,
      galleryKeys: (dto.galleryUrls ?? [])
        .map((url) => (url.startsWith("r2:") ? url.slice(3) : ""))
        .filter((key): key is string => key.length > 0),
      variantGroupId: dto.variantGroupId,
      variantLabel: dto.variantLabel,
      variantOrder: dto.variantOrder,
      unit: dto.unit,
      emoji: dto.emoji,
      imageUrl: imageKey ? undefined : /^https?:\/\//.test(image) ? image : undefined,
      imageKey,
      attributes: dto.attributes,
      isVeg: dto.isVeg,
      isPrescription: dto.isPrescription,
      ...(dto.drugSchedule ? { drugSchedule: dto.drugSchedule } : {}),
      ...(dto.hsnCode?.trim() ? { hsnCode: dto.hsnCode.trim() } : {}),
      // Two or more rows become one variant group on the gateway (single shared group id, one row
      // per pack), so the mobile "Choose an option" sheet has its option list after one submit.
      ...(dto.options && dto.options.length > 1
        ? {
            options: dto.options.map((o) => ({
              packType: o.packType,
              netQty: o.netQty,
              netUnit: o.netUnit,
              variantLabel: o.variantLabel,
              // The gateway's option row reads `sellingPrice` (rupees); `price` is its alias.
              sellingPrice: toRupees(o.pricePaisa),
              price: toRupees(o.pricePaisa),
              mrp: o.mrpPaisa !== undefined ? toRupees(o.mrpPaisa) : undefined,
              ...(o.inStock !== undefined ? { inStock: o.inStock } : {}),
            })),
          }
        : {}),
      })
      .catch(rethrowProductWriteError);
    record.productId = created.id;
    record.status = created.status ?? "PENDING_REVIEW";
    // Apply the submitted stock + ETA to every option row the gateway created (250 g, 500 g, 1 L …),
    // so a pack the seller marked out of stock is not left orderable after the first write.
    const createdOptions = created.options ?? [];
    for (const [i, opt] of createdOptions.entries()) {
      if (!opt.id) continue;
      const dtoOption = dto.options?.[i];
      updateStock(opt.id, opt.inStock ?? dtoOption?.inStock ?? true, 30);
    }
  }
  state().set((s) => ({
    products: [record, ...s.products],
    stock: [
      // Offline seed mode has no server ids to fan out; the local row keeps its single stock line.
      { productId: record.productId, inStock: dto.inStock ?? true, etaMinutes: 30, updatedAt: nowIso() },
      ...s.stock,
    ],
  }));
  audit({ action: "PRODUCT_CREATE", entity: "catalog.products", entityId: record.productId, after: record });
  return record;
}

/** One live row of `GET /seller/products/{id}` (catalog.SellerProduct, money in rupees + paisa). */
export interface SellerProductRow {
  id: string;
  name: string;
  status: ProductStatus;
  sellerId?: string;
  storeId?: string;
  storeName?: string;
  sellerName?: string;
  shopName?: string;
  ownerName?: string;
  ownerPhone?: string;
  address?: string;
  app?: string;
  sector?: string;
  category?: string;
  taxonomyCategoryId?: string;
  parentCategoryId?: string;
  parentCategoryName?: string;
  gstRatePct?: number;
  allowedUnits?: NetUnit[];
  packSizeSpecs?: unknown;
  price: number;
  /** Declared list price in whole rupees (`json:"mrp"`); 0/absent = no MRP. */
  mrp?: number;
  description?: string;
  nameTa?: string;
  descriptionTa?: string;
  /**
   * The listing's name and description in Tamil, Kannada, Hindi and Malayalam, keyed by language
   * (`0214`). Sent by the seller detail read so the edit form loads the copy it authored in every
   * language instead of refilling it from the English name.
   */
  translations?: MenusTranslations | undefined;
  unit?: string;
  emoji?: string;
  imageUrl?: string;
  imageKey?: string;
  galleryKeys?: string[];
  isVeg?: boolean;
  isPrescription?: boolean;
  drugSchedule?: string;
  hsnCode?: string;
  inStock?: boolean;
  available?: boolean;
  /** Super-admin override: the item is disabled and the seller cannot re-enable it (`0224`). */
  adminLockedDisabled?: boolean;
  adminLockReason?: string;
  /** True → availability is governed only by `availabilitySlots`, not the store's hours (`0224`). */
  timingOnlyMode?: boolean;
  /** Item's own IST selling windows (0195). Empty/absent → inherits the store's open/close hours. */
  availabilitySlots?: { start: string; end: string }[];
  isAvailableNow?: boolean;
  /** Human label for the next window opening, e.g. "Today, 4:00 PM" (0195). */
  nextAvailableAt?: string;
  reviewReason?: string;
  packType?: string;
  netQty?: number;
  netUnit?: string;
  variantGroupId?: string;
  variantLabel?: string;
  variantOrder?: number;
  attributes?: Record<string, unknown>;
  submittedAt?: string;
  updatedAt?: string;
  resubmitted?: boolean;
}

export interface ProductDetailResponse {
  product: SellerProductRow;
  siblings: SellerProductRow[];
}

/** One listing with every sibling pack of its variant group (GET /seller/products/{id}). */
export async function fetchProductDetail(productId: string): Promise<ProductDetailResponse> {
  return remote.get<ProductDetailResponse>(`/seller/products/${encodeURIComponent(productId)}`);
}

export interface SaveProductDetailInput {
  name?: string;
  description?: string;
  nameTa?: string;
  descriptionTa?: string;
  /**
   * The listing's name/description in Tamil, Kannada, Hindi and Malayalam, keyed by language. The
   * seller form fills all four from the English name by default and every box stays editable; the
   * gateway checks each script and stores the map on the product (`0214`).
   */
  translations?: MenusTranslations | undefined;
  category?: ProductRecord["category"];
  taxonomyCategoryId?: string;
  isVeg?: boolean;
  isPrescription?: boolean;
  drugSchedule?: string;
  hsnCode?: string;
  /** `r2:<key>` reference for the 1:1 cover photo; "" clears it. */
  imageKey?: string;
  packType?: PackType;
  netQty?: number;
  netUnit?: NetUnit;
  mrpPaisa?: number;
  galleryKeys?: string[];
  /** Full pack group: id present = update that sibling, absent = insert a new pack. */
  options?: Array<ProductOptionInput & { id?: string }>;
  /** Item's own IST selling windows (0195); `[]` inherits the store window. Omitted = unchanged. */
  availabilitySlots?: { start: string; end: string }[];
  /** Timing-only schedule: orderable strictly inside availabilitySlots regardless of store hours. */
  timingOnlyMode?: boolean;
  /** Ask the gateway to move a returned listing back into PENDING_REVIEW in the same transaction. */
  resubmit?: boolean;
}

/**
 * Saves a listing (and, when `options` is present, its whole pack group) through the gateway in one
 * transaction (PUT /seller/products/{id}), then refreshes the store from the server.
 */
export async function saveProductDetail(
  productId: string,
  input: SaveProductDetailInput,
): Promise<SellerProductRow> {
  const body = {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.nameTa !== undefined ? { nameTa: input.nameTa } : {}),
    ...(input.descriptionTa !== undefined ? { descriptionTa: input.descriptionTa } : {}),
    // The same copy in the four translated languages (0214): one map per save, validated server-side.
    ...(input.translations ? { translations: input.translations } : {}),
    ...(input.category !== undefined ? { category: input.category } : {}),
    ...(input.taxonomyCategoryId !== undefined
      ? { taxonomyCategoryId: input.taxonomyCategoryId }
      : {}),
    ...(input.isVeg !== undefined ? { isVeg: input.isVeg } : {}),
    ...(input.isPrescription !== undefined ? { isPrescription: input.isPrescription } : {}),
    ...(input.drugSchedule !== undefined ? { drugSchedule: input.drugSchedule } : {}),
    ...(input.hsnCode !== undefined ? { hsnCode: input.hsnCode } : {}),
    ...(input.imageKey !== undefined ? { imageKey: input.imageKey } : {}),
    ...(input.packType !== undefined ? { packType: input.packType } : {}),
    ...(input.netQty !== undefined ? { netQty: input.netQty } : {}),
    ...(input.netUnit !== undefined ? { netUnit: input.netUnit } : {}),
    ...(input.mrpPaisa !== undefined ? { mrp: toRupees(input.mrpPaisa) } : {}),
    ...(input.galleryKeys !== undefined ? { galleryKeys: input.galleryKeys } : {}),
    // Selling windows save instantly and never reset the listing's review status (0195).
    ...(input.availabilitySlots !== undefined
      ? { availabilitySlots: input.availabilitySlots }
      : {}),
    // Timing-only mode: item orderable strictly inside availabilitySlots, ignoring store hours (0224).
    ...(input.timingOnlyMode !== undefined ? { timingOnlyMode: input.timingOnlyMode } : {}),
    ...(input.options !== undefined
      ? {
          options: input.options.map((o) => ({
            ...(o.id ? { id: o.id } : {}),
            price: toRupees(o.pricePaisa),
            ...(o.mrpPaisa !== undefined ? { mrp: toRupees(o.mrpPaisa) } : {}),
            packType: o.packType,
            netQty: o.netQty,
            netUnit: o.netUnit,
            variantLabel: o.variantLabel,
            inStock: o.inStock,
          })),
        }
      : {}),
    ...(input.resubmit ? { resubmit: true } : {}),
  };
  const saved = await remote.put<SellerProductRow>(
    `/seller/products/${encodeURIComponent(productId)}`,
    body,
  );
  // Drop the held ETags so the review board and seller console re-fetch the committed rows instead
  // of revalidating against a stale validator.
  clearLiveCache();
  await mutateSWRCache(() => true, undefined, { revalidate: true });
  return saved;
}

/** Applies a product patch to the local store only. Callers push their own gateway write. */
function patchProductLocal(
  productId: string,
  patch: Partial<ProductRecord>,
): ProductRecord | undefined {
  const before = getProduct(productId);
  state().set((s) => ({
    products: s.products.map((p) => (p.productId === productId ? { ...p, ...patch } : p)),
  }));
  return before;
}

/**
 * Edits a listing's descriptive fields through the gateway (PUT /seller/products/{id}). Only the
 * fields the gateway owns are sent; price/image/status have their own endpoints. The local store is
 * updated optimistically and rolled back if the server rejects the write.
 */
export function updateProduct(productId: string, patch: Partial<ProductRecord>): void {
  const before = patchProductLocal(productId, patch);
  const body: {
    name?: string;
    description?: string;
    nameTa?: string;
    descriptionTa?: string;
    category?: string;
    isVeg?: boolean;
    isPrescription?: boolean;
    mrp?: number;
    packType?: ProductRecord["packType"];
    netQty?: number;
    netUnit?: ProductRecord["netUnit"];
    galleryKeys?: string[];
    variantGroupId?: string;
    variantLabel?: string;
    variantOrder?: number;
    attributes?: ProductRecord["attributes"];
  } = {};
  if (patch.name !== undefined) body.name = patch.name;
  if (patch.description !== undefined) body.description = patch.description;
  if (patch.nameTa !== undefined) body.nameTa = patch.nameTa;
  if (patch.descriptionTa !== undefined) body.descriptionTa = patch.descriptionTa;
  if (patch.category !== undefined) body.category = patch.category;
  if (patch.isVeg !== undefined) body.isVeg = patch.isVeg;
  if (patch.isPrescription !== undefined) body.isPrescription = patch.isPrescription;
  if (patch.mrpPaisa !== undefined) body.mrp = toRupees(patch.mrpPaisa);
  if (patch.packType !== undefined) body.packType = patch.packType;
  if (patch.netQty !== undefined) body.netQty = patch.netQty;
  if (patch.netUnit !== undefined) body.netUnit = patch.netUnit;
  if (patch.galleryUrls !== undefined)
    body.galleryKeys = patch.galleryUrls
      .map((url) => (url.startsWith("r2:") ? url.slice(3) : ""))
      .filter((key): key is string => key.length > 0);
  if (patch.variantGroupId !== undefined) body.variantGroupId = patch.variantGroupId;
  if (patch.variantLabel !== undefined) body.variantLabel = patch.variantLabel;
  if (patch.variantOrder !== undefined) body.variantOrder = patch.variantOrder;
  if (patch.attributes !== undefined) body.attributes = patch.attributes;
  if (Object.keys(body).length > 0) {
    pushWrite(
      "Product update",
      "put",
      `/seller/products/${encodeURIComponent(productId)}`,
      body,
      () => restoreProductSnapshot(before),
    );
  }
  audit({ action: "PRODUCT_UPDATE", entity: "catalog.products", entityId: productId, before, after: patch });
}

/**
 * Persists a product's primary image link to the gateway media registry. `image` is the stored value:
 * an `r2:<key>` reference links the uploaded asset, and an empty value clears it. Legacy https/data
 * URLs are ignored (the gateway never trusts a raw URL). No-op in seed mode.
 */
export function saveProductImage(productId: string, image: string | undefined): void {
  const value = (image ?? "").trim();
  const body = value.startsWith("r2:")
    ? { imageKey: value.slice(3) }
    : value === ""
      ? { imageAssetId: "" }
      : null;
  if (!body) return;
  pushWrite("Product image", "put", `/seller/products/${encodeURIComponent(productId)}`, body, () => {});
}

export function upsertPrice(productId: string, pricePaisa: number, mrpPaisa?: number): void {
  const before = getProduct(productId);
  patchProductLocal(productId, { pricePaisa, ...(mrpPaisa !== undefined ? { mrpPaisa } : {}) });
  // The gateway speaks whole rupees and writes price to catalog.products + inventory.stock in lockstep.
  // Awaited with rollback: a rejected price write must not leave a stale optimistic price on screen.
  pushWrite(
    "Price update",
    "put",
    `/seller/pricing/${encodeURIComponent(productId)}`,
    { price: toRupees(pricePaisa), ...(mrpPaisa !== undefined ? { mrp: toRupees(mrpPaisa) } : {}) },
    () => restoreProductSnapshot(before),
  );
  audit({
    action: "PRICE_UPDATE",
    entity: "catalog.products",
    entityId: productId,
    before: before && { pricePaisa: before.pricePaisa },
    after: { pricePaisa },
  });
}

/**
 * Soft-deletes a listing through the gateway (DELETE /seller/products/{id}). The row leaves the
 * active list immediately but stays restorable from the trash for 7 days. The optimistic removal is
 * rolled back if the server rejects the delete.
 */
export async function deleteProduct(productId: string, reason: string): Promise<void> {
  const before = getProduct(productId);
  state().set((s) => ({ products: s.products.filter((p) => p.productId !== productId) }));
  const note = (reason ?? "").trim();
  try {
    await writeAwaited(
      "delete",
      `/seller/products/${encodeURIComponent(productId)}${note ? `?reason=${encodeURIComponent(note)}` : ""}`,
    );
  } catch (err) {
    reinsertProductSnapshot(before);
    throw err;
  }
  audit({
    action: "PRODUCT_DELETE",
    entity: "catalog.products",
    entityId: productId,
    before,
    after: { reason },
  });
}

/**
 * Soft-deletes every live option of a variant group through the gateway
 * (DELETE /seller/products/group/{variantGroupId}). The whole group leaves the active list
 * immediately and comes back together if the server rejects the delete.
 */
export async function deleteProductGroup(variantGroupId: string, reason: string): Promise<void> {
  // The super-admin board reads live rows without hydrating the persisted slice, so an empty local
  // snapshot must not turn the delete into a no-op; only the optimistic removal is skipped.
  const before = state().products.filter((p) => p.variantGroupId === variantGroupId);
  if (before.length > 0) {
    state().set((s) => ({
      products: s.products.filter((p) => p.variantGroupId !== variantGroupId),
    }));
  }
  const note = (reason ?? "").trim();
  try {
    await writeAwaited(
      "delete",
      `/seller/products/group/${encodeURIComponent(variantGroupId)}${note ? `?reason=${encodeURIComponent(note)}` : ""}`,
    );
  } catch (err) {
    reinsertProductSnapshots(before);
    throw err;
  }
  audit({
    action: "PRODUCT_DELETE",
    entity: "catalog.products",
    entityId: variantGroupId,
    before,
    after: { reason, variantGroupId, options: before.length },
  });
}

/** A soft-deleted listing from GET /seller/products/trash (purgeAt = deletedAt + 7 days). */
export interface TrashProduct {
  id: string;
  name: string;
  category: string;
  app: Sector;
  status: ProductStatus;
  price: number;
  pricePaisa?: number;
  mrp?: number;
  mrpPaisa?: number;
  storeId?: string;
  sellerId?: string;
  storeName?: string;
  sellerName?: string;
  imageUrl?: string;
  imageKey?: string;
  variantGroupId?: string;
  variantLabel?: string;
  variantOrder?: number;
  deletedAt: string;
  deleteReason?: string;
  purgeAt: string;
}

/** Live trash list: the caller-scoped soft-deleted products still inside the 7-day window. */
export async function fetchProductTrash(): Promise<TrashProduct[]> {
  if (!remoteConfigured()) return [];
  return toCamel(await remote.get<TrashProduct[]>("/seller/products/trash"));
}

/** Restores a trashed listing (POST /seller/products/{id}/restore). */
export async function restoreDeletedProduct(productId: string): Promise<void> {
  if (!remoteConfigured()) return;
  await remote.post(`/seller/products/${encodeURIComponent(productId)}/restore`);
}

/** Permanently deletes one trashed listing now (DELETE /seller/products/{id}/permanent). */
export async function purgeDeletedProduct(productId: string): Promise<void> {
  if (!remoteConfigured()) return;
  await remote.delete(`/seller/products/${encodeURIComponent(productId)}/permanent`);
}

/**
 * Applies a moderation decision and resolves only once the gateway has persisted it. A review
 * decision is the moment the seller is notified (`PRODUCT_CHANGES_REQUESTED` etc.), so callers must
 * not report success before this settles — a rejected write has to surface as a failure.
 */
export async function setProductStatusNow(
  productId: string,
  status: ProductStatus,
  reason?: string,
): Promise<void> {
  const before = getProduct(productId);
  const note = (reason ?? "").trim();
  // A rejection, a change request or a delist carries the reviewer's note; approval clears it.
  const reviewReason =
    status === "REJECTED" || status === "CHANGES_REQUESTED" || status === "DELISTED" ? note : "";
  patchProductLocal(productId, { status, reviewReason });
  try {
    await writeAwaited(
      "put",
      `/seller/products/${encodeURIComponent(productId)}/status`,
      reviewReason ? { status, reason: reviewReason } : { status },
    );
  } catch (err) {
    restoreProductSnapshot(before);
    throw err;
  }
  audit({
    action: `PRODUCT_${status}`,
    entity: "catalog.products",
    entityId: productId,
    before: before && { status: before.status },
    after: { status, reason: note },
  });
}

/**
 * Applies a moderation decision and resolves only after the gateway persists it. Bulk callers await
 * every promise before reporting a summary, so a failed write is never shown as success.
 */
export async function setProductStatus(
  productId: string,
  status: ProductStatus,
  reason?: string,
): Promise<void> {
  await setProductStatusNow(productId, status, reason);
}

/* -------------------------------- inventory ------------------------------ */

export function listStock(sellerId?: string, storeId?: string) {
  const s = state();
  const owned = new Set(
    s.products
      .filter((p) => (!sellerId || p.sellerId === sellerId) && (!storeId || p.storeId === storeId))
      .map((p) => p.productId),
  );
  return s.stock
    .filter((row) => owned.has(row.productId))
    .map((row) => ({
      ...row,
      product: s.products.find((p) => p.productId === row.productId)!,
    }));
}

/**
 * Writes one stock row. `inStock` is the single inventory fact — a listing is either orderable or
 * not. `lot` carries the regulated/perishable metadata (0123): omit a key to leave that column
 * alone, pass an empty string to clear it.
 */
export function updateStock(
  productId: string,
  inStock: boolean,
  etaMinutes: number,
  lot: { batchNo?: string | undefined; expiryDate?: string | undefined } = {},
): Promise<boolean> {
  const before = state().stock.find((r) => r.productId === productId);
  // The gateway clamps ETA to 0..600 minutes; clamp here so the optimistic row matches what persists.
  const eta = Math.max(0, Math.min(600, Math.round(etaMinutes)));
  const hasBatch = lot.batchNo !== undefined;
  const hasExpiry = lot.expiryDate !== undefined;
  state().set((s) => ({
    stock: s.stock.map((row) =>
      row.productId === productId
        ? {
            ...row,
            inStock,
            etaMinutes: eta,
            ...(hasBatch ? { batchNo: lot.batchNo || undefined } : {}),
            ...(hasExpiry ? { expiryDate: lot.expiryDate || undefined } : {}),
            updatedAt: nowIso(),
          }
        : row,
    ),
  }));
  // The seller inventory endpoint writes inventory.stock (qty + ETA + lot) in one scoped call.
  const pending = pushWrite(
    "Stock update",
    "put",
    `/seller/inventory/${encodeURIComponent(productId)}`,
    {
      inStock,
      etaMinutes: eta,
      ...(hasBatch ? { batchNo: lot.batchNo ?? "" } : {}),
      ...(hasExpiry ? { expiryDate: lot.expiryDate ?? "" } : {}),
    },
    () => {
      if (!before) return;
      state().set((s) => ({
        stock: s.stock.map((row) => (row.productId === productId ? before : row)),
      }));
    },
  );
  audit({ action: "STOCK_UPDATE", entity: "inventory.stock", entityId: productId, after: { inStock, etaMinutes: eta, ...lot } });
  return pending;
}

export interface StockCounts {
  stockQty?: number | null | undefined;
  lowStockThreshold?: number | null | undefined;
  minQty?: number | null | undefined;
  maxQty?: number | null | undefined;
}

/** Wave 3 unit-count editor: writes stock_qty / low_stock_threshold / min_qty / max_qty on one SKU. */
export function updateStockCounts(productId: string, counts: StockCounts): Promise<boolean> {
  const before = state().stock.find((r) => r.productId === productId);
  state().set((s) => ({
    stock: s.stock.map((row) =>
      row.productId === productId ? { ...row, ...counts, updatedAt: nowIso() } : row,
    ),
  }));
  const pending = pushWrite(
    "Stock counts",
    "patch",
    `/seller/products/${encodeURIComponent(productId)}/stock`,
    counts,
    () => {
      if (!before) return;
      state().set((s) => ({
        stock: s.stock.map((row) => (row.productId === productId ? before : row)),
      }));
    },
  );
  audit({ action: "STOCK_COUNT_UPDATE", entity: "inventory.stock", entityId: productId, after: counts });
  return pending;
}

/**
 * Flips every option of one product (one `variantGroupId`) in one call — the master switch on the
 * grouped stock row. Each option keeps its own toggle via `updateStock`; this only exists so "Ghee"
 * can be turned off without leaving its 500 g pack orderable.
 */
export function updateGroupStock(variantGroupId: string, inStock: boolean, etaMinutes?: number): void {
  const s = state();
  const optionIds = new Set(
    s.products.filter((p) => p.variantGroupId === variantGroupId).map((p) => p.productId),
  );
  const before = s.stock.filter((row) => optionIds.has(row.productId));
  const beforeProducts = s.products.filter((p) => optionIds.has(p.productId));
  const eta = etaMinutes === undefined ? undefined : Math.max(0, Math.min(600, Math.round(etaMinutes)));
  state().set((st) => ({
    stock: st.stock.map((row) =>
      optionIds.has(row.productId)
        ? { ...row, inStock, ...(eta === undefined ? {} : { etaMinutes: eta }), updatedAt: nowIso() }
        : row,
    ),
    products: st.products.map((p) =>
      optionIds.has(p.productId) ? { ...p, inStock } : p,
    ),
  }));
  pushWrite(
    "Group stock update",
    "put",
    `/seller/inventory/group/${encodeURIComponent(variantGroupId)}`,
    { inStock, ...(eta === undefined ? {} : { etaMinutes: eta }) },
    () => {
      state().set((st) => ({
        stock: st.stock.map((row) => before.find((b) => b.productId === row.productId) ?? row),
        products: st.products.map((p) => beforeProducts.find((b) => b.productId === p.productId) ?? p),
      }));
    },
  );
  audit({
    action: "STOCK_GROUP_UPDATE",
    entity: "catalog.products",
    entityId: variantGroupId,
    after: { inStock, options: optionIds.size },
  });
}

/* ------------------- seller console (live gateway reads) ------------------ */

/**
 * One gateway seller-product row (`GET /seller/inventory` or `/seller/pricing`). The two endpoints
 * share this projection; money is whole rupees on the wire.
 */
export interface SellerConsoleRow {
  id: string;
  name: string;
  app: string;
  category: string;
  taxonomyCategoryId?: string;
  status: ProductStatus;
  sellerId?: string;
  storeId?: string;
  storeName?: string;
  sellerName?: string;
  price: number;
  /** Exact stored paisa. Preferred over the rounded `price` rupee field when present. */
  pricePaisa?: number;
  /** Exact stored MRP paisa; absent/0 when no list price is declared. */
  mrpPaisa?: number;
  availabilitySlots?: { start: string; end: string }[];
  description?: string;
  /** Tamil display name (0107). Empty → the app falls back to `name`. */
  nameTa?: string;
  /** Tamil display description (0107). Empty → the app falls back to `description`. */
  descriptionTa?: string;
  unit?: string;
  mrp?: number;
  packType?: ProductRecord["packType"];
  netQty?: number;
  netUnit?: ProductRecord["netUnit"];
  galleryKeys?: string[];
  variantGroupId?: string;
  variantLabel?: string;
  variantOrder?: number;
  attributes?: ProductRecord["attributes"];
  emoji?: string;
  imageUrl?: string;
  imageKey?: string;
  isVeg?: boolean;
  isPrescription: boolean;
  /** The seller's In stock / Out of stock toggle. */
  inStock: boolean;
  /** Wave 3 unit counts and order limits (0265); null/absent means unlimited or unbounded. */
  stockQty?: number | null;
  lowStockThreshold?: number | null;
  minQty?: number | null;
  maxQty?: number | null;
  available: boolean;
  eta?: string;
  /** Regulated/perishable lot (0123). Absent when the SKU carries none. */
  batchNo?: string;
  expiryDate?: string;
  reviewReason?: string;
  /** When the listing last entered PENDING_REVIEW (create or resubmission, 0190). */
  submittedAt?: string;
  updatedAt: string;
}

async function fetchSellerRows(path: string): Promise<SellerConsoleRow[]> {
  if (!remoteConfigured()) return [];
  return toCamel(await remote.get<SellerConsoleRow[]>(path));
}

/** Live seller inventory rows: stock qty/ETA plus product identity. */
export function fetchSellerInventory(): Promise<SellerConsoleRow[]> {
  return fetchSellerRows("/seller/inventory");
}

/** Live seller pricing rows: shelf price plus product identity. */
export function fetchSellerPricing(): Promise<SellerConsoleRow[]> {
  return fetchSellerRows("/seller/pricing");
}

/** Live seller promotions: festival campaigns plus the caller's own opt-ins, in one read. */
export interface SellerPromotionsView {
  campaigns: FestivalCampaign[];
  optins: SellerOptin[];
}

export async function fetchSellerPromotions(): Promise<SellerPromotionsView> {
  if (!remoteConfigured()) return { campaigns: [], optins: [] };
  return toCamel(await remote.get<SellerPromotionsView>("/seller/promotions"));
}

/* --------------------------------- orders -------------------------------- */

export function listOrders(filter: { sellerId?: string | undefined; storeId?: string | undefined; stateCode?: string | undefined; status?: OrderStatus | "ALL" | undefined } = {}) {
  return state().orders.filter((o) => {
    if (filter.sellerId && o.sellerId !== filter.sellerId) return false;
    // An order whose store could not be resolved (storeId blank on the wire) is never hidden from a
    // store-scoped seller list — a gateway omitting the field must not empty the board.
    if (filter.storeId && o.storeId && o.storeId !== filter.storeId) return false;
    if (filter.stateCode && o.stateCode !== filter.stateCode) return false;
    if (filter.status && filter.status !== "ALL" && o.status !== filter.status) return false;
    return true;
  });
}

export function getOrder(orderId: string) {
  return state().orders.find((o) => o.orderId === orderId);
}

/**
 * Seller-side pickup handover OTP (0194): the 4-digit code the seller reads out and the rider types at
 * the store. Reopening inside the 2-hour window returns the same code.
 */
export interface SellerPickupOtp {
  customerOrderId: string;
  stopId: string;
  otp: string;
  expiresAt: string;
}

export async function fetchSellerPickupOtp(orderId: string): Promise<SellerPickupOtp> {
  return remote.get<SellerPickupOtp>(`/seller/orders/${encodeURIComponent(orderId)}/pickup-otp`);
}

export async function advanceOrder(orderId: string, status: OrderStatus): Promise<void> {
  const before = getOrder(orderId);
  state().set((s) => ({
    orders: s.orders.map((o) => (o.orderId === orderId ? { ...o, status } : o)),
  }));
  try {
    await writeAwaited("put", `/orders/${encodeURIComponent(orderId)}/status`, { status });
  } catch (err) {
    if (before) {
      state().set((s) => ({
        orders: s.orders.map((o) => (o.orderId === orderId ? before : o)),
      }));
    }
    throw err;
  }
  audit({
    action: "ORDER_STATUS",
    entity: "checkout.orders",
    entityId: orderId,
    before: before && { status: before.status },
    after: { status },
  });
}

/** Seller NEW → ACCEPTED. Packing is a separate step (`packOrder`), so auto-dispatch only runs
 *  once the store says the order is actually ready. Optimistic with rollback; awaited so the
 *  caller only reports success once Postgres has the new status. */
export async function acceptOrder(orderId: string, prepTimeMinutes?: number): Promise<void> {
  const before = getOrder(orderId);
  state().set((s) => ({
    orders: s.orders.map((o) => (o.orderId === orderId ? { ...o, status: "ACCEPTED" } : o)),
  }));
  try {
    await writeAwaited(
      "put",
      `/seller/orders/${encodeURIComponent(orderId)}/accept`,
      prepTimeMinutes && prepTimeMinutes > 0 ? { prepTimeMinutes } : undefined,
    );
  } catch (err) {
    if (before) {
      state().set((s) => ({
        orders: s.orders.map((o) => (o.orderId === orderId ? before : o)),
      }));
    }
    throw err;
  }
  audit({
    action: "ORDER_ACCEPTED",
    entity: "checkout.orders",
    entityId: orderId,
    before: before && { status: before.status },
    after: { status: "ACCEPTED" },
  });
}

/** Wave 3: mark one order line out of stock before packing. Server recomputes split/order totals
 *  (captured PAID rows stay untouched) and fails with 409 once the order is packed. */
export async function markOrderItemOutOfStock(orderId: string, itemId: string): Promise<void> {
  await writeAwaited("put", `/seller/orders/${encodeURIComponent(orderId)}/items/${encodeURIComponent(itemId)}/out-of-stock`, {});
  state().set((s) => ({
    orders: s.orders.map((o) =>
      o.orderId === orderId && o.lineItems
        ? { ...o, lineItems: o.lineItems.map((l) => (l.lineId === itemId ? { ...l, isOos: true } : l)) }
        : o,
    ),
  }));
}

/** Seller-scoped direct-call contacts for one order (customer login phone / assigned rider). */
export async function getSellerOrderContacts(
  orderId: string,
): Promise<{ customerContact?: DirectContactView | undefined; riderContact?: DirectContactView | undefined }> {
  const row = await remote.get<{
    customerContact?: DirectContactView | undefined;
    riderContact?: DirectContactView | undefined;
  }>(`/seller/orders/${encodeURIComponent(orderId)}`);
  return { customerContact: row?.customerContact, riderContact: row?.riderContact };
}

/** Seller ACCEPTED → PACKED ("Mark packed"). This is the step that dispatches a rider. */
export async function packOrder(orderId: string): Promise<void> {
  const before = getOrder(orderId);
  state().set((s) => ({
    orders: s.orders.map((o) => (o.orderId === orderId ? { ...o, status: "PACKED" } : o)),
  }));
  try {
    await writeAwaited("put", `/seller/orders/${encodeURIComponent(orderId)}/pack`);
  } catch (err) {
    if (before) {
      state().set((s) => ({
        orders: s.orders.map((o) => (o.orderId === orderId ? before : o)),
      }));
    }
    throw err;
  }
  audit({
    action: "ORDER_STATUS",
    entity: "checkout.orders",
    entityId: orderId,
    before: before && { status: before.status },
    after: { status: "PACKED" },
  });
}

/**
 * +5 min prep-time bump for an accepted/packed order. The gateway only moves dispatch_after_at
 * while no rider is assigned yet (0258) and answers 409 when a rider already has the job.
 */
export async function bumpOrderPrepTime(
  orderId: string,
  deltaMinutes = 5,
): Promise<void> {
  await writeAwaited("put", `/seller/orders/${encodeURIComponent(orderId)}/prep-time`, {
    deltaMinutes,
  });
  audit({
    action: "ORDER_PREP_TIME_BUMPED",
    entity: "checkout.orders",
    entityId: orderId,
    after: { deltaMinutes },
  });
}

/** Seller NEW → REJECTED + captured-payment refund. The portal vocabulary shows it as CANCELLED. */
export async function rejectOrder(orderId: string, reason: string): Promise<void> {
  const before = getOrder(orderId);
  state().set((s) => ({
    orders: s.orders.map((o) => (o.orderId === orderId ? { ...o, status: "CANCELLED" } : o)),
  }));
  try {
    await writeAwaited("put", `/seller/orders/${encodeURIComponent(orderId)}/reject`, { reason });
  } catch (err) {
    if (before) {
      state().set((s) => ({
        orders: s.orders.map((o) => (o.orderId === orderId ? before : o)),
      }));
    }
    throw err;
  }
  audit({
    action: "ORDER_REJECTED",
    entity: "checkout.orders",
    entityId: orderId,
    before: before && { status: before.status },
    after: { status: "CANCELLED" },
  });
}

/* ------------------------------ admin orders ----------------------------- */

/**
 * Filter accepted by the role-isolated admin order boards. Empty values are dropped from the query
 * string, so an unfiltered call reads the whole scope (all orders for a super admin, the caller's
 * district for a district admin).
 */
export interface AdminOrdersFilter {
  sellerId?: string | undefined;
  storeId?: string | undefined;
  stateCode?: string | undefined;
  districtCode?: string | undefined;
  jillaCode?: string | undefined;
  zoneCode?: string | undefined;
  paymentMode?: string | undefined;
  status?: OrderStatus | "ALL" | undefined;
  q?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  limit?: number | undefined;
}

type Raw = Record<string, unknown>;

/** One order line on the admin drill-in (unit price in whole rupees, like the seller wire). */
export interface AdminOrderLineItem {
  lineId: string;
  productId?: string | undefined;
  name: string;
  variant?: string | undefined;
  qty: number;
  unitPrice: number;
  storeId?: string | undefined;
}

/** The latest delivery job for an order (absent when it was never dispatched). */
export interface AdminOrderDelivery {
  jobId?: string | undefined;
  riderId?: string | undefined;
  riderName?: string | undefined;
  riderPhone?: string | undefined;
  status?: string | undefined;
  payoutMode?: string | undefined;
  assignedAt?: string | undefined;
}

export interface AdminOrderDetail extends OrderRecord {
  lineItems: AdminOrderLineItem[];
  delivery?: AdminOrderDelivery | undefined;
}

function toStr(v: unknown): string {
  return v == null ? "" : String(v);
}

function optStr(v: unknown): string | undefined {
  return v == null || v === "" ? undefined : String(v);
}

/** Maps a `GET /admin/orders` row (the checkout admin-board projection) to the portal OrderRecord. */
export function mapAdminOrderRow(raw: Raw): OrderRecord {
  const status = toStr(raw["status"]).toUpperCase();
  const mappedStatus: OrderStatus =
    status === "REJECTED"
      ? "CANCELLED"
      : status === "NEW" ||
          status === "ACCEPTED" ||
          status === "PACKED" ||
          status === "OUT_FOR_DELIVERY" ||
          status === "SHIPPED" ||
          status === "DELIVERED" ||
          status === "CANCELLED" ||
          status === "RETURNED"
        ? status
        : "NEW";
  const placedAt = toStr(raw["placedAt"]);
  const placed = Date.parse(placedAt);
  const slaRaw = toStr(raw["slaDueAt"]);
  const splits: OrderSplitSummary[] = Array.isArray(raw["splits"])
    ? (raw["splits"] as Raw[]).map((sp) => ({
        splitId: toStr(sp["splitId"]),
        storeId: toStr(sp["storeId"]),
        storeName: optStr(sp["storeName"]),
        sellerId: optStr(sp["sellerId"]),
        sellerName: optStr(sp["sellerName"]),
        status: toStr(sp["status"]),
        pickupOtp: optStr(sp["pickupOtp"]),
        amountPaisa: Number(sp["subtotalPaisa"] ?? 0) || 0,
      }))
    : [];
  return {
    orderId: toStr(raw["orderId"]),
    orderNumber: optStr(raw["orderNumber"]),
    sellerId: toStr(raw["sellerId"]),
    storeId: toStr(raw["storeId"]),
    customerName: toStr(raw["customerName"]) || "Customer",
    customerPhone: optStr(raw["customerPhone"]),
    sellerName: optStr(raw["sellerName"]),
    // `districtName` is the revenue district (never a city). Older gateway builds emitted the same
    // value under `city`, so fall back to it until every environment runs the renamed field.
    districtName: optStr(raw["districtName"]) ?? optStr(raw["city"]),
    stateCode: toStr(raw["stateCode"]),
    districtCode: optStr(raw["districtCode"]),
    jillaCode: optStr(raw["jillaCode"]),
    zoneCode: optStr(raw["zoneCode"]),
    paymentMode: optStr(raw["paymentMode"]),
    collectedMode: optStr(raw["collectedMode"]),
    tipPaisa: Number(raw["tipPaisa"] ?? 0) || 0,
    splitCount: Number(raw["splitCount"] ?? splits.length ?? 0) || 0,
    splits,
    sector: (toStr(raw["sector"]) || "MART") as Sector,
    itemsCount: Number(raw["itemsCount"] ?? 0) || 0,
    amountPaisa: Number(raw["amountPaisa"] ?? 0) || 0,
    status: mappedStatus,
    placedAt,
    statusDate: optStr(raw["statusDate"]),
    slaDueAt: slaRaw || (Number.isFinite(placed) ? new Date(placed + 4 * 3600 * 1000).toISOString() : placedAt),
    fulfillment: optStr(raw["fulfillment"]),
  };
}

function adminOrderQuery(filter: AdminOrdersFilter): Record<string, string | number | undefined> {
  return {
    sellerId: filter.sellerId,
    storeId: filter.storeId,
    stateCode: filter.stateCode,
    districtCode: filter.districtCode,
    jillaCode: filter.jillaCode,
    zoneCode: filter.zoneCode,
    paymentMode: filter.paymentMode,
    status: filter.status && filter.status !== "ALL" ? filter.status : undefined,
    q: filter.q,
    from: filter.from,
    to: filter.to,
    limit: filter.limit,
  };
}

/** SUPER_ADMIN: every order across all districts/states (real customer identity, live filters). */
export async function fetchAdminOrders(filter: AdminOrdersFilter = {}): Promise<OrderRecord[]> {
  if (!remoteConfigured()) return [];
  const rows = (await remote.get<Raw[]>("/admin/orders", { query: adminOrderQuery(filter) })) ?? [];
  return (toCamel(rows) as Raw[]).map(mapAdminOrderRow);
}

/** DISTRICT_ADMIN: raise (or refresh) a real escalation alert on the Super Admin alert ledger. */
export async function escalateDistrictOrder(orderId: string, note?: string): Promise<void> {
  await remote.post(`/admin/district/orders/${encodeURIComponent(orderId)}/escalate`, note ? { note } : {});
}

/** DISTRICT_ADMIN: send a durable pricing-review notice to the store that owns the product. */
export async function contactPricingSeller(productId: string, message?: string): Promise<void> {
  await remote.post("/admin/district/pricing-audit/contact", message ? { productId, message } : { productId });
}

/** DISTRICT_ADMIN: orders scoped server-side to the caller's own district. */
export async function fetchDistrictAdminOrders(filter: AdminOrdersFilter = {}): Promise<OrderRecord[]> {
  if (!remoteConfigured()) return [];
  const rows = (await remote.get<Raw[]>("/admin/district/orders", { query: adminOrderQuery(filter) })) ?? [];
  return (toCamel(rows) as Raw[]).map(mapAdminOrderRow);
}

/** SUPER_ADMIN single-order drill-in: line items + the latest delivery job. */
export async function getAdminOrder(orderId: string): Promise<AdminOrderDetail | null> {
  if (!remoteConfigured()) return null;
  const res = await remote.get<Raw | null>(`/admin/orders/${encodeURIComponent(orderId)}`, { allow404: true });
  if (!res) return null;
  const raw = toCamel(res) as Raw;
  const row = mapAdminOrderRow(raw);
  const lineItems: AdminOrderLineItem[] = Array.isArray(raw["lineItems"])
    ? (raw["lineItems"] as Raw[]).map((li) => ({
        lineId: toStr(li["lineId"]),
        productId: optStr(li["productId"]),
        name: toStr(li["name"]),
        variant: optStr(li["variant"]),
        qty: Number(li["qty"] ?? 0) || 0,
        unitPrice: Number(li["unitPrice"] ?? 0) || 0,
        storeId: optStr(li["storeId"]),
      }))
    : [];
  const d = raw["delivery"] as Raw | undefined;
  const delivery: AdminOrderDelivery | undefined = d
    ? {
        jobId: optStr(d["jobId"]),
        riderId: optStr(d["riderId"]),
        riderName: optStr(d["riderName"]),
        riderPhone: optStr(d["riderPhone"]),
        status: optStr(d["status"]),
        payoutMode: optStr(d["payoutMode"]),
        assignedAt: optStr(d["assignedAt"]),
      }
    : undefined;
  return { ...row, lineItems, ...(delivery ? { delivery } : {}) };
}

/** SUPER_ADMIN status override (the "customer called" support flow). */
export async function updateAdminOrderStatus(orderId: string, status: OrderStatus): Promise<void> {
  await writeAwaited("put", `/admin/orders/${encodeURIComponent(orderId)}/status`, { status });
}

/* --------------------------------- sellers ------------------------------- */

/**
 * Seller roster from the hydrated store.
 *
 * Legacy `INQUIRY` rows are web enquiries with no KYC and no vendors; the enquiry queue has been
 * removed. "ALL" therefore means every application, and legacy INQUIRY rows stay out of the roster.
 */
export function listSellers(filter: { stateCode?: string | undefined; districtCode?: string | undefined; status?: SellerStatus | "ALL" | undefined } = {}) {
  return state().sellers.filter((s) => {
    if (filter.stateCode && s.stateCode !== filter.stateCode) return false;
    if (filter.districtCode && s.districtCode !== filter.districtCode) return false;
    if (filter.status && filter.status !== "ALL") {
      if (s.status !== filter.status) return false;
    } else if (s.status === "INQUIRY") {
      return false;
    }
    return true;
  });
}

export function getSeller(sellerId: string) {
  return state().sellers.find((s) => s.sellerId === sellerId);
}

/** The raw row `GET /sellers` answers with (the camelCase gateway shape). */
type RawSellerRow = {
  sellerId: string;
  shopName: string;
  ownerName: string;
  gstin: string;
  pan: string;
  businessAddress: string;
  contactPhone?: string;
  stateCode: string;
  districtCode?: string;
  status: string;
  rating: number;
  createdAt: string;
  contactEmail?: string;
  otpVerified?: boolean | null;
  otpVerifiedAt?: string;
  rejectionReason?: string;
  source?: "web" | "app";
  inquiryCategory?: SellerRecord["inquiryCategory"];
  inquiryPlatformFeePct?: number;
  inquiryNotes?: string;
  shopPhotos?: ShopPhoto[];
  inquiryStage?: InquiryStage;
  inquiryAssignedTo?: string;
  inquiryAssignedAt?: string;
  storeId?: string;
  /** The first shop's own phone number (0233): the account's shop identifier. */
  shopPhone?: string;
  showSellerName?: boolean;
  showAddress?: boolean;
  /** The first shop's own verdict + listing switch (0201/0213), joined for the row's badges. */
  storeApprovalStatus?: string;
  storeIsLive?: boolean;
  /** The portal-login provisioning verdict (0209), so a row can say "no login yet". */
  loginState?: SellerRecord["loginState"];
  loginBlockReason?: string;
};

/** One gateway seller row as the portal's `SellerRecord`. */
function toSellerRecord(s: RawSellerRow): SellerRecord {
  // The two shop-state fields are destructured OUT of the spread before they are re-added, because
  // `...s` types them as plain `string`/`boolean` and a later optional spread only unions with that
  // (never narrows it) — which made the row unassignable to `SellerRecord`.
  const { storeApprovalStatus, storeIsLive, ...rest } = s;
  return {
    ...rest,
    status: s.status as SellerStatus,
    contactPhone: s.contactPhone ?? "",
    ...(storeApprovalStatus ? { storeApprovalStatus: storeApprovalStatus as SellerStatus } : {}),
    ...(typeof storeIsLive === "boolean" ? { storeIsLive } : {}),
  };
}

/** Live seller roster from `GET /sellers` — the DB is the authority, the store is a cache.
 *  Same shape mapping as hydrateFromGateway; the caller keeps the hydrated/seed slice on error.
 *  This is the whole-roster read (no limit, no cursor) the store hydration and every board that
 *  needs every seller use; the Super Admin Sellers board pages through `fetchSellerPage`. */
export async function fetchSellers(): Promise<SellerRecord[]> {
  if (!remoteConfigured()) return [];
  const rows = (await remote.get<RawSellerRow[]>("/sellers")) ?? [];
  return rows.map(toSellerRecord);
}

/** One batch of the Super Admin Sellers board (0233). */
export interface SellerListPage {
  rows: SellerRecord[];
  /** Every row the filters match (X-Total-Count), not just this batch. */
  total: number;
  /** Where the next batch starts (X-Next-Cursor); null on the last page. */
  nextCursor: string | null;
}

/**
 * Live, server-searched, paged seller roster (`GET /sellers?q=&cursor=&limit=`).
 *
 * The match runs on the gateway over owner name, shop name, contact email, owner phone, shop phone,
 * district and state — so a search finds sellers that are not in the first batch — and the batch
 * counters come back on `X-Total-Count` / `X-Next-Cursor` while the body stays the plain array.
 */
export async function fetchSellerPage(
  filter: {
    q?: string | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
    status?: SellerStatus | "ALL" | undefined;
    stateCode?: string | undefined;
    districtCode?: string | undefined;
  } = {},
): Promise<SellerListPage> {
  if (!remoteConfigured()) return { rows: [], total: 0, nextCursor: null };
  const { data, headers } = await getWithHeaders<RawSellerRow[]>("/sellers", {
    query: {
      q: filter.q?.trim() || undefined,
      cursor: filter.cursor || undefined,
      limit: filter.limit ?? SELLERS_PAGE_SIZE,
      status: filter.status && filter.status !== "ALL" ? filter.status : undefined,
      state: filter.stateCode,
      district: filter.districtCode,
    },
  });
  const rows = (data ?? []).map(toSellerRecord);
  const totalHeader = Number(headers.get("x-total-count") ?? "");
  return {
    rows,
    total: Number.isFinite(totalHeader) && totalHeader >= 0 ? totalHeader : rows.length,
    nextCursor: headers.get("x-next-cursor") || null,
  };
}

/** One batch of the Sellers board; matches the gateway's default page (0233). */
export const SELLERS_PAGE_SIZE = 50;

export function listKyc(sellerId: string) {
  return state().kyc.filter((k) => k.sellerId === sellerId);
}

export function getBankAccount(sellerId: string) {
  return state().bankAccounts.find((b) => b.sellerId === sellerId);
}

/** Mask a full account number to the tail the gateway stores. An already-masked value is kept. */
export function maskAccountNumber(value: string): string {
  const trimmed = value.trim();
  if (trimmed.includes("*")) return trimmed;
  const digits = trimmed.replace(/\D/g, "");
  return digits.length > 4 ? `****${digits.slice(-4)}` : "*".repeat(Math.max(4, digits.length));
}

/**
 * Live payout account from `GET /sellers/{id}/bank-account`. A 404 is an honest "no account yet"
 * (not an error), so the store slice is cleared rather than left stale.
 */
export async function fetchBankAccount(sellerId: string): Promise<BankAccount | null> {
  if (!remoteConfigured()) return getBankAccount(sellerId) ?? null;
  const row = await remote.get<BankAccount>(
    `/sellers/${encodeURIComponent(sellerId)}/bank-account`,
    { allow404: true },
  );
  if (!row) {
    state().set((s) => ({
      bankAccounts: s.bankAccounts.filter((b) => b.sellerId !== sellerId),
    }));
    return null;
  }
  const account = toCamel(row);
  state().set((s) => ({
    bankAccounts: [...s.bankAccounts.filter((b) => b.sellerId !== sellerId), account],
  }));
  return account;
}

/**
 * Save the seller payout account (upsert — one per seller, `PUT /sellers/{id}/bank-account`).
 * The gateway accepts only a masked tail, so a full number is masked before it leaves the client.
 * Awaitable so the caller only shows success once the write has actually landed; a rejection rolls
 * the optimistic row back and rethrows.
 */
export async function upsertBankAccount(sellerId: string, input: BankAccountInput): Promise<void> {
  const before = getBankAccount(sellerId);
  const accountNumberMasked = maskAccountNumber(input.accountNumber);
  const ifsc = input.ifsc.toUpperCase();
  const optimistic: BankAccount = {
    bankAccountId: before?.bankAccountId ?? `bank-local-${sellerId}`,
    sellerId,
    bankName: input.bankName,
    accountNumberMasked,
    ifsc,
    beneficiaryName: input.beneficiaryName,
    upiId: input.upiId?.trim() || undefined,
  };
  state().set((s) => ({
    bankAccounts: [...s.bankAccounts.filter((b) => b.sellerId !== sellerId), optimistic],
  }));
  try {
    await writeAwaited("put", `/sellers/${encodeURIComponent(sellerId)}/bank-account`, {
      bankName: input.bankName ?? "",
      accountNumberMasked,
      ifsc,
      beneficiaryName: input.beneficiaryName,
      upiId: optimistic.upiId ?? "",
    });
  } catch (err) {
    state().set((s) => ({
      bankAccounts: [
        ...s.bankAccounts.filter((b) => b.sellerId !== sellerId),
        ...(before ? [before] : []),
      ],
    }));
    throw err;
  }
  audit({
    action: "BANK_UPDATE",
    entity: "sellers.bank_accounts",
    entityId: sellerId,
    before: before ?? null,
    after: optimistic,
  });
}

/**
 * Change a seller's moderation status (`PATCH /sellers/{id}/status`). Optimistic with rollback.
 *
 * Activating a seller has a server side effect: the gateway auto-provisions the seller's portal
 * login from the application's `contact_email` and returns it once as
 * `credential.temporaryPassword` (never stored, never logged). The result is returned to the caller
 * so the approving admin can actually share it — dropping it would leave the seller activated with
 * a login nobody knows the password to. An existing login is reused (`created: false`), and a
 * seller with no usable email is reported as `skipped` with a reason.
 *
 * `loginEmail` is the alternate sign-in address for that one mint, for the only refusal an admin can
 * fix: a contact email that already belongs to another portal login (`loginEmail`). It shapes the
 * minted credential only — the seller's `contactEmail` on the account is never rewritten — and no
 * notification or message is sent for the credential itself.
 *
 * The address collision itself is refused BEFORE the approval commits, as `login_email_conflict` with
 * the existing account named (`loginEmailCollision(err)`): activating anyway would only approve a
 * seller whose login can never exist. `forceOverride` is the superadmin's transfer of that existing
 * login (it is repointed here and reset) and `loginEmail` the different-address fix, so both skip the
 * refusal; merging the shop into the existing account is `mergeSellerInto`.
 */
export async function setSellerStatus(
  sellerId: string,
  status: SellerStatus,
  reason?: string,
  loginEmail?: string,
  opts: { forceOverride?: boolean } = {},
): Promise<SellerLoginCredential | null> {
  const before = getSeller(sellerId);
  state().set((s) => ({
    sellers: s.sellers.map((seller) =>
      seller.sellerId === sellerId ? { ...seller, status } : seller,
    ),
  }));
  try {
    if (!remoteConfigured()) return null;
    const alternate = loginEmail?.trim() ?? "";
    const res = await remote.patch<SellerRecord & { credential?: SellerLoginCredential }>(
      `/sellers/${encodeURIComponent(sellerId)}/status`,
      {
        status,
        ...(reason ? { reason } : {}),
        ...(alternate ? { loginEmail: alternate } : {}),
        ...(opts.forceOverride ? { forceOverride: true } : {}),
      },
    );
    // The gateway is the authority on the resulting status (it can refuse an activation).
    patchSellerLocal(sellerId, { status: (res.status as SellerStatus | undefined) ?? status });
    const credential = res.credential ? toCamel(res.credential) : null;
    audit({
      action: `SELLER_${status}`,
      entity: "sellers.sellers",
      entityId: sellerId,
      before: before && { status: before.status },
      after: { status, reason },
    });
    return credential;
  } catch (err) {
    if (before) patchSellerLocal(sellerId, { status: before.status });
    throw err;
  }
}

/** The account that already owns a colliding login email, as the `login_email_conflict` 409 names it. */
export interface LoginEmailCollision {
  /** The seller being approved whose contact email is already taken. */
  sellerId: string;
  /** The seller that already owns the address: its shops, and the login to reuse. */
  existingSellerId: string;
  existingUserId: string;
  existingEmail: string;
  /** Its customer-facing name and shop count, so the admin recognises the account before merging. */
  existingBusinessName: string;
  existingStoreCount: number;
}

/**
 * The login-email collision an approval answered, or null for any other failure. Every fix on the
 * collision dialog starts from this: merge the shop into `existingSellerId`, activate on another
 * address, or transfer the existing login here.
 */
export function loginEmailCollision(err: unknown): LoginEmailCollision | null {
  if (!(err instanceof ApiError) || err.code !== "login_email_conflict") return null;
  const d = err.details ?? {};
  // Bracket access: the envelope is an index signature, and the portal's tsconfig forbids a
  // property read on one (noPropertyAccessFromIndexSignature).
  const text = (key: string) => (typeof d[key] === "string" ? (d[key] as string) : "");
  const count = typeof d["existingStoreCount"] === "number" ? (d["existingStoreCount"] as number) : 0;
  const seller = d["seller"] as { sellerId?: string } | undefined;
  return {
    sellerId: seller?.sellerId ?? "",
    existingSellerId: text("existingSellerId"),
    existingUserId: text("existingUserId"),
    existingEmail: text("existingEmail"),
    existingBusinessName: text("existingBusinessName"),
    existingStoreCount: count,
  };
}

/** The other account that already owns a seller contact email, as `email_belongs_to_other_role` names it. */
export interface ContactEmailCollision {
  /** The portal role that owns the address (SUPER_ADMIN, DISTRICT_ADMIN, SELLER, …). */
  role: string;
  /** Its display / owner name, so the admin recognises the account. */
  name: string;
  /** Its row id: the portal user_id, district admin_id or seller_id. */
  id: string;
}

/**
 * The cross-role collision a contact-email update answered (`email_belongs_to_other_role`), or null
 * for any other failure. The gateway names the role, account and id in the envelope.
 */
export function contactEmailCollision(err: unknown): ContactEmailCollision | null {
  if (!(err instanceof ApiError) || err.code !== "email_belongs_to_other_role") return null;
  const d = err.details ?? {};
  const text = (key: string) => (typeof d[key] === "string" ? (d[key] as string) : "");
  const details = (d["details"] ?? {}) as Record<string, unknown>;
  const pick = (key: string) =>
    text(key) || (typeof details[key] === "string" ? (details[key] as string) : "");
  return { role: pick("conflictRole"), name: pick("conflictName"), id: pick("conflictId") };
}

/**
 * Move every shop of `sourceSellerId` onto `targetSellerId` and retire the source account
 * (`POST /sellers/{id}/merge-into/{targetSellerId}`, superadmin only). It is the recommended fix for
 * a login-email collision: the merchant keeps the ONE sign-in they already have and the new shop
 * appears under it in the Store Switcher, with nothing stranded and no credential reassigned.
 */
export async function mergeSellerInto(
  sourceSellerId: string,
  targetSellerId: string,
): Promise<SellerMergeResult> {
  const res = await remote.post<SellerMergeResult>(
    `/sellers/${encodeURIComponent(sourceSellerId)}/merge-into/${encodeURIComponent(targetSellerId)}`,
  );
  return toCamel<SellerMergeResult>(res);
}

/** Live review projection. Returns null in seed mode (the page falls back to local fixtures). */
export async function fetchSellerDetail(sellerId: string): Promise<SellerDetail | null> {
  if (!remoteConfigured()) return null;
  const detail = await remote.get<SellerDetail>(`/sellers/${encodeURIComponent(sellerId)}`);
  return toCamel(detail);
}

/**
 * "Set up your shop" (0232): prove the seller's registered phone with a Firebase phone-OTP ID token.
 * The gateway verifies the token with its own Firebase verifier and records `otp_verified`.
 */
export async function verifySellerPhone(firebaseIdToken: string): Promise<SellerRecord> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  const row = await remote.post<SellerRecord>("/sellers/me/verify-phone", { firebaseIdToken });
  return toCamel<SellerRecord>(row);
}

/** Sign the active legal documents (`POST /sellers/me/sign-agreements`). Phone OTP must be verified first. */
export async function signSellerAgreements(acceptedSlugs: string[]): Promise<SellerRecord> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  const row = await remote.post<SellerRecord>("/sellers/me/sign-agreements", { acceptedSlugs });
  return toCamel<SellerRecord>(row);
}

/** Upload one of the seller's own documents (`POST /sellers/me/kyc`) — passbook, licence, shop photo. */
export async function uploadSellerDocument(
  docType: KycDocument["docType"],
  upload: { key: string; assetId: string },
): Promise<KycDocument> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  const doc = await remote.post<KycDocument>("/sellers/me/kyc", {
    docType,
    fileKey: upload.key,
    assetId: upload.assetId,
  });
  return toCamel<KycDocument>(doc);
}

/**
 * The signed-in seller's still-open document requests (`GET /sellers/me/document-requests`) — the
 * admin "please (re)upload this document" asks the portal's notifications tab and Set up your shop
 * panel show. An account with no application (or an unreachable gateway) gets an empty list, so a
 * read hiccup never blanks the panel.
 */
export async function listMyDocumentRequests(): Promise<SellerDocumentRequest[]> {
  if (!remoteConfigured()) return [];
  try {
    const rows = (await remote.get<SellerDocumentRequest[]>("/sellers/me/document-requests")) ?? [];
    return toCamel<SellerDocumentRequest[]>(rows);
  } catch {
    return [];
  }
}

/** Fulfil one pending document request with the private upload the seller just made. */
export async function fulfillDocumentRequest(
  requestId: string,
  upload: { key: string; assetId: string },
): Promise<SellerDocumentRequest> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  const row = await remote.post<SellerDocumentRequest>(
    `/sellers/me/document-requests/${encodeURIComponent(requestId)}/fulfill`,
    { fileKey: upload.key, assetId: upload.assetId },
  );
  return toCamel<SellerDocumentRequest>(row);
}

/** Public legal documents (`GET /public/legal`), optionally narrowed to one audience. */
export async function listPublicLegal(
  audience?: "SELLER" | "CUSTOMER" | "ALL",
): Promise<LegalDocument[]> {
  if (!remoteConfigured()) return [];
  const rows =
    (await remote.get<LegalDocument[]>("/public/legal", audience ? { query: { audience } } : undefined)) ?? [];
  return toCamel<LegalDocument[]>(rows);
}

/** Super Admin: every legal document with its current version (`GET /admin/legal`). */
export async function listAdminLegal(): Promise<LegalDocument[]> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  const rows = (await remote.get<LegalDocument[]>("/admin/legal")) ?? [];
  return toCamel<LegalDocument[]>(rows);
}

/** Super Admin: update one legal document's title, summary and body (`PUT /admin/legal/{slug}`). */
export async function updateAdminLegal(
  slug: string,
  patch: { title: string; summary: string; bodyMd: string },
): Promise<LegalDocument> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  const row = await remote.put<LegalDocument>(`/admin/legal/${encodeURIComponent(slug)}`, patch);
  return toCamel<LegalDocument>(row);
}

/**
 * The signed-in seller's own application row (`GET /sellers/me`, auth-scoped by the caller's
 * identity). Returns null when the account has no seller application. Used to surface the real
 * onboarding/moderation status (PENDING_REVIEW / ACTIVE / REJECTED / SUSPENDED) in the portal.
 */
export async function fetchSellerMe(): Promise<SellerRecord | null> {
  if (!remoteConfigured()) return null;
  try {
    const row = await remote.get<SellerRecord>("/sellers/me");
    return toCamel(row);
  } catch {
    return null;
  }
}

function patchSellerLocal(sellerId: string, patch: Partial<SellerRecord>): void {
  state().set((s) => ({
    sellers: s.sellers.map((seller) =>
      seller.sellerId === sellerId ? { ...seller, ...patch } : seller,
    ),
  }));
}

/**
 * Save a seller's editable business-profile fields through `PATCH /sellers/{id}`. Optimistic with
 * rollback so a rejected write never lingers. KYC-bearing changes (GSTIN/PAN/address) re-enter admin
 * review server-side (the account returns to PENDING_REVIEW for a seller-initiated edit).
 */
export async function updateSeller(sellerId: string, patch: SellerProfilePatch): Promise<void> {
  const before = getSeller(sellerId);
  patchSellerLocal(sellerId, patch);
  try {
    if (remoteConfigured()) {
      const row = await remote.patch<SellerRecord>(`/sellers/${encodeURIComponent(sellerId)}`, patch);
      // Reconcile with the authoritative row: a KYC edit may have re-queued the account's status.
      const server = toCamel(row);
      state().set((s) => ({
        sellers: s.sellers.map((seller) =>
          seller.sellerId === sellerId ? { ...seller, ...server } : seller,
        ),
      }));
    }
  } catch (err) {
    if (before) {
      state().set((s) => ({
        sellers: s.sellers.map((seller) => (seller.sellerId === sellerId ? before : seller)),
      }));
    }
    throw err;
  }
  const beforeValues: SellerProfilePatch = {};
  if (before) {
    if (patch.ownerName !== undefined) beforeValues.ownerName = before.ownerName;
    if (patch.gstin !== undefined) beforeValues.gstin = before.gstin;
    if (patch.pan !== undefined) beforeValues.pan = before.pan;
    if (patch.businessAddress !== undefined) beforeValues.businessAddress = before.businessAddress;
    if (patch.contactPhone !== undefined) beforeValues.contactPhone = before.contactPhone;
    if (patch.contactEmail !== undefined) beforeValues.contactEmail = before.contactEmail;
  }
  audit({
    action: "SELLER_PROFILE_UPDATE",
    entity: "sellers.sellers",
    entityId: sellerId,
    before: beforeValues,
    after: patch,
  });
}

/* ------------------------------ seller settings --------------------------- */

/**
 * Per-seller alert preferences (`sellers.notification_preferences`). The optimistic write rolls back
 * on a rejected gateway call so the switch never lies about being saved.
 */
export function getNotificationPreferences(): NotificationPreferences {
  return state().notificationPreferences;
}

/** Hydrates the seller's alert preferences from `GET /seller/notifications/preferences`. */
export async function fetchNotificationPreferences(): Promise<NotificationPreferences | null> {
  if (!remoteConfigured()) return null;
  const raw = await remote.get<Partial<NotificationPreferences>>("/seller/notifications/preferences");
  return {
    newOrder: raw.newOrder !== false,
    lowStock: raw.lowStock !== false,
    slaBreach: raw.slaBreach !== false,
    campaigns: raw.campaigns !== false,
  };
}

export function updateNotificationPreferences(patch: Partial<NotificationPreferences>): void {
  const before = getNotificationPreferences();
  const next = { ...before, ...patch };
  state().set(() => ({ notificationPreferences: next }));
  pushWrite("Notification preferences", "put", "/seller/notifications/preferences", next, () => {
    state().set(() => ({ notificationPreferences: before }));
  });
  audit({
    action: "NOTIFICATION_PREFS_UPDATE",
    entity: "sellers.notification_preferences",
    entityId: state().session?.sellerId ?? "",
    before,
    after: next,
  });
}

export function listSubUsers(sellerId: string): SubUser[] {
  return state().subUsers.filter((u) => u.sellerId === sellerId);
}

export function getSubUser(subUserId: string): SubUser | undefined {
  return state().subUsers.find((u) => u.subUserId === subUserId);
}

/** The seller's staff roster from `GET /seller/sub-users` (local slice in seed mode). */
export async function fetchSubUsers(): Promise<SubUser[]> {
  if (!remoteConfigured()) return state().subUsers;
  return (await remote.get<SubUser[]>("/seller/sub-users")) ?? [];
}

export interface InviteSubUserInput {
  name: string;
  email: string;
  role: SubUserRole;
}

/**
 * Invite a staff sub-user via `POST /seller/sub-users`. The gateway mints the roster row and a
 * one-time accept token (returned once, never stored client-side); the caller shows the link to the
 * owner to share. Requires the gateway — a credential cannot be minted offline.
 */
export async function inviteSubUser(_sellerId: string, input: InviteSubUserInput): Promise<SubUserInvite> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  const invite = await remote.post<SubUserInvite>("/seller/sub-users", {
    name: input.name.trim(),
    email: input.email.trim(),
    role: input.role,
  });
  state().set((s) => ({
    subUsers: [invite, ...s.subUsers.filter((u) => u.subUserId !== invite.subUserId)],
  }));
  audit({
    action: "SUBUSER_INVITE",
    entity: "sellers.sub_users",
    entityId: invite.subUserId,
    after: invite,
  });
  return invite;
}

/** Rotate a pending invite's one-time accept link. Returns the new token (shown once). */
export async function resendSubUserInvite(_sellerId: string, subUserId: string): Promise<SubUserInvite> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  const invite = await remote.post<SubUserInvite>(
    `/seller/sub-users/${encodeURIComponent(subUserId)}/resend`,
  );
  state().set((s) => ({
    subUsers: s.subUsers.map((u) => (u.subUserId === subUserId ? invite : u)),
  }));
  audit({
    action: "SUBUSER_INVITE_RESEND",
    entity: "sellers.sub_users",
    entityId: subUserId,
    after: invite,
  });
  return invite;
}

/** Revoke a staff sub-user via `DELETE /seller/sub-users/{id}`. Optimistic removal with re-insert on a rejected write. */
export async function removeSubUser(subUserId: string): Promise<void> {
  const before = getSubUser(subUserId);
  if (!before) return;
  state().set((s) => ({ subUsers: s.subUsers.filter((u) => u.subUserId !== subUserId) }));
  try {
    await writeAwaited("delete", `/seller/sub-users/${encodeURIComponent(subUserId)}`);
  } catch (err) {
    state().set((s) =>
      s.subUsers.some((u) => u.subUserId === subUserId) ? s : { subUsers: [before, ...s.subUsers] },
    );
    throw err;
  }
  audit({ action: "SUBUSER_REVOKE", entity: "sellers.sub_users", entityId: subUserId, before });
}

/** Admin: set one vendor's platform fee (server re-checks the app's floor). */
export async function updateVendorPlatformFee(
  sellerId: string,
  storeId: string,
  platformFeePct: number,
): Promise<void> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  await remote.patch(`/sellers/${encodeURIComponent(sellerId)}/platform-fee`, {
    storeId,
    platformFeePct,
  });
  audit({
    action: "SELLER_PLATFORM_FEE",
    entity: "directory.stores",
    entityId: storeId,
    after: { sellerId, storeId, platformFeePct },
  });
}

/**
 * Super Admin: what the "Drain & Purge" delete of a seller would remove, and which live orders still
 * block it (0193). Shown in the confirmation dialog so nobody purges blind.
 */
export type SellerDeletionPreview = {
  sellerId: string;
  shopName?: string;
  status: string;
  storeCount: number;
  itemCounts: { mart: number; food: number; pharma: number; total: number };
  activeOrderCount: number;
  activeOrders: {
    orderId: string;
    orderNumber: string;
    status: string;
    placedAt?: string;
    items: string[];
  }[];
  unsettledPayoutPaisa: number;
  adWalletPaisa: number;
  deletionRequestedAt?: string;
};

/** What a seller delete did: purged outright, or parked until the live orders finish. */
export type SellerDeleteResult = {
  queued: boolean;
  purged: boolean;
  preview: SellerDeletionPreview;
};

export async function fetchSellerDeletionPreview(sellerId: string): Promise<SellerDeletionPreview> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  return remote.get<SellerDeletionPreview>(
    `/sellers/${encodeURIComponent(sellerId)}/deletion-preview`,
  );
}

/**
 * Super Admin: delete a seller. Idle accounts are purged on the spot; accounts with live deliveries
 * are hidden now, marked PENDING_DELETION, and purged the moment their last order ends.
 */
export async function deleteSeller(sellerId: string): Promise<SellerDeleteResult> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  const result = await remote.delete<SellerDeleteResult>(`/sellers/${encodeURIComponent(sellerId)}`);
  audit({
    action: result.purged ? "SELLER_PURGED" : "SELLER_DELETION_QUEUED",
    entity: "sellers.sellers",
    entityId: sellerId,
    after: result as unknown as Record<string, unknown>,
  });
  return result;
}

/** Super Admin: undo a queued deletion before the drain completes; returns the restored status. */
export async function cancelSellerDeletion(sellerId: string): Promise<string> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  const seller = await remote.post<{ sellerId: string; status: string }>(
    `/sellers/${encodeURIComponent(sellerId)}/cancel-deletion`,
  );
  audit({
    action: "SELLER_DELETION_CANCELLED",
    entity: "sellers.sellers",
    entityId: sellerId,
    after: { status: seller.status },
  });
  return seller.status;
}

/**
 * Admin: correct a shop's Mart category binding, its licence and/or set its approval verdict
 * (0192/0207). The gateway re-checks that the category is an active root of the store's app and that
 * the sub-category is one of its children, and pairs a licence number with its certificate;
 * approving publishes that one shop and leaves the account's other shops alone. A shop's licence is
 * sent in the pair its brand keeps it in: a FOOD FSSAI or a MART shop registration certificate in
 * `fssai*` (0068), a PHARMA drug licence in `drugLicense*`.
 */
export async function updateSellerStoreApplication(
  sellerId: string,
  storeId: string,
  patch: {
    approvalStatus?: SellerStatus;
    sellerCategoryId?: string;
    sellerSubCategoryId?: string;
    /** 0207: a 14-digit number, sent with `fssaiFileKey` (the certificate's Storage key). */
    fssaiNumber?: string;
    fssaiFileKey?: string;
    fssaiAssetId?: string;
    /** A PHARMA drug licence: the number, sent with its certificate key and media asset id. */
    drugLicenseNumber?: string;
    drugLicenseFileKey?: string;
    drugLicenseAssetId?: string;
  },
): Promise<void> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  await remote.patch(
    `/sellers/${encodeURIComponent(sellerId)}/stores/${encodeURIComponent(storeId)}`,
    patch,
  );
  audit({
    action: "SELLER_STORE_REVIEW",
    entity: "directory.stores",
    entityId: storeId,
    after: { sellerId, storeId, ...patch },
  });
}

/**
 * Superadmin: show or hide one seller store's name and registered address in the customer app.
 * When off, catalog/directory reads render the generic "Faazio store" label and omit the address.
 */
export async function updateStoreCustomerVisibility(
  storeId: string,
  showSellerName: boolean,
  showAddress: boolean,
): Promise<void> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  await remote.put(`/admin/seller-stores/${encodeURIComponent(storeId)}/customer-visibility`, {
    showSellerName,
    showAddress,
  });
  // Keep the hydrated seller slice (the list switches) in sync without a full re-hydration.
  state().set((s) => ({
    sellers: s.sellers.map((sel) =>
      sel.storeId === storeId ? { ...sel, showSellerName, showAddress } : sel,
    ),
  }));
  audit({
    action: "STORE_CUSTOMER_VISIBILITY",
    entity: "directory.stores",
    entityId: storeId,
    after: { showSellerName, showAddress },
  });
}

/** Admin: mark one manual document check (PAN, GSTIN, FSSAI, PASSBOOK). */
export async function verifySellerDocument(
  sellerId: string,
  docType: string,
  notes = "",
): Promise<SellerDetail | null> {
  if (!remoteConfigured()) {
    state().set((s) => ({
      kyc: s.kyc.map((doc) =>
        doc.sellerId === sellerId && doc.docType === docType ? { ...doc, verified: true } : doc,
      ),
    }));
    return null;
  }
  const detail = await remote.post<SellerDetail>(
    `/sellers/${encodeURIComponent(sellerId)}/verify-doc/${encodeURIComponent(docType.toUpperCase())}`,
    { notes },
  );
  return toCamel(detail);
}

/** Admin: verify KYC and activate the seller. */
export async function verifySellerKyc(sellerId: string): Promise<SellerDetail | null> {
  if (!remoteConfigured()) {
    patchSellerLocal(sellerId, { status: "ACTIVE" });
    return null;
  }
  const detail = toCamel(
    await remote.post<SellerDetail>(`/sellers/${encodeURIComponent(sellerId)}/verify-kyc`, {}),
  );
  patchSellerLocal(sellerId, { status: detail.status });
  audit({
    action: "SELLER_VERIFY_KYC",
    entity: "sellers.sellers",
    entityId: sellerId,
    after: { status: detail.status },
  });
  return detail;
}

/** Admin: reject with a reason (appended to the rejection history). */
export async function rejectSellerApplication(sellerId: string, reason: string): Promise<void> {
  patchSellerLocal(sellerId, { status: "REJECTED", rejectionReason: reason });
  if (!remoteConfigured()) return;
  try {
    await remote.post(`/sellers/${encodeURIComponent(sellerId)}/reject`, { reason });
    audit({
      action: "SELLER_REJECTED",
      entity: "sellers.sellers",
      entityId: sellerId,
      after: { status: "REJECTED", reason },
    });
  } catch (err) {
    patchSellerLocal(sellerId, { status: "PENDING_REVIEW" });
    throw err;
  }
}

/**
 * Admin: append one KYC document to an application (`POST /sellers/{id}/kyc`). Used when a document is
 * missing entirely — a fresh upload rather than a replacement.
 */
export async function addSellerKycDocument(
  sellerId: string,
  docType: KycDocument["docType"],
  upload: { key: string; assetId: string },
): Promise<SellerDetail> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  const detail = toCamel(
    await remote.post<SellerDetail>(`/sellers/${encodeURIComponent(sellerId)}/kyc`, {
      docType,
      fileKey: upload.key,
      assetId: upload.assetId,
    }),
  );
  audit({
    action: "KYC_ADD",
    entity: "sellers.sellers",
    entityId: sellerId,
    after: { docType },
  });
  return detail;
}

/**
 * Admin: replace the current document of one type (`PUT /sellers/{id}/kyc/{docType}`). The old row is
 * removed and the new upload lands unverified, so it re-enters review. Distinct from appending.
 */
export async function replaceSellerKycDocument(
  sellerId: string,
  docType: KycDocument["docType"],
  upload: { key: string; assetId: string },
): Promise<SellerDetail> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  const detail = toCamel(
    await remote.put<SellerDetail>(
      `/sellers/${encodeURIComponent(sellerId)}/kyc/${encodeURIComponent(docType)}`,
      { fileKey: upload.key, assetId: upload.assetId },
    ),
  );
  audit({
    action: "KYC_REPLACE",
    entity: "sellers.sellers",
    entityId: sellerId,
    after: { docType },
  });
  return detail;
}

/**
 * Admin: ask the applicant to (re)upload a KYC document. The applicant fulfils it from the
 * customer-app Sell with us screen; the returned detail carries the new `documentRequests` trail.
 */
/** Result of a document request: the refreshed detail plus how it was delivered to the merchant. */
export interface DocumentRequestResult extends SellerDetail {
  /** "pushed" = the seller's app already has it; "queued_unclaimed" = it appears after they sign in. */
  documentRequestDelivery?: "pushed" | "push_failed" | "queued_unclaimed";
  documentRequestPhone?: string;
}

export async function requestSellerDocument(
  sellerId: string,
  docType: KycDocument["docType"],
  note = "",
  storeId?: string,
): Promise<DocumentRequestResult> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  const detail = toCamel(
    await remote.post<DocumentRequestResult>(
      `/sellers/${encodeURIComponent(sellerId)}/document-requests`,
      {
        docType,
        note,
        ...(storeId ? { storeId } : {}),
      },
    ),
  );
  audit({
    action: "DOCUMENT_REQUEST",
    entity: "sellers.sellers",
    entityId: sellerId,
    after: { docType, storeId: storeId ?? null },
  });
  return detail;
}

/** Short-lived presigned GET for a private KYC asset (creator or admin only). */
export async function fetchPrivateDocumentUrl(assetId: string): Promise<string | null> {  if (!remoteConfigured()) return null;
  const res = await remote.get<{ url: string }>(`/media/private/${encodeURIComponent(assetId)}`);
  return res.url;
}

/* --------------------------------- stores -------------------------------- */

export function listStores(filter: { sellerId?: string | undefined; stateCode?: string | undefined } = {}) {
  return state().stores.filter((st) => {
    if (filter.sellerId && st.sellerId !== filter.sellerId) return false;
    if (filter.stateCode && st.stateCode !== filter.stateCode) return false;
    return true;
  });
}

/** One seller-owned store as returned by `GET /seller/stores` (server scope, not the seed fixture). */
export interface SellerStoreSummary {
  storeId: string;
  name: string;
  /**
   * The seller that owns this shop, as the gateway sends it (`directory.stores.seller_id`). The
   * console compares it with the signed-in session before the shop may name a switcher card or
   * become the console's scope, so one seller's shop can never be adopted by another's account.
   */
  sellerId: string;
  /** Tamil display copy (0108). Empty → the customer app falls back to `name`/`desc`. */
  nameTa?: string;
  descTa?: string;
  sector: Sector;
  address?: string;
  phone?: string;
  hours?: string;
  deliveryTime?: string;
  /** Advance-order availability (0142), configured once on the store profile. */
  instantDelivery: boolean;
  acceptsScheduledOrders: boolean;
  scheduleLeadTimeMinutes: number;
  scheduleSlots: string[];
  isVeg: boolean;
  isLive: boolean;
  /** Per-vendor platform fee (0069) — the fee is a property of the shop, not the account. */
  platformFeePct: number;
  sellerCategoryId?: string;
  /**
   * The Mart binding a shop sells under (0182/0192): the sub-category leaf picked at registration and
   * the resolved names. The seller console locks product categories to the root this names.
   */
  sellerCategoryName?: string;
  sellerSubCategoryId?: string;
  sellerSubCategoryName?: string;
  /** 0211: every leaf the shop is bound to (`sellerSubCategoryId` stays the first one). */
  sellerSubCategoryIds?: string[];
  /** 0211: the Food shop's declared diet (VEG / NON_VEG / BOTH); other verticals are BOTH. */
  dietaryMode?: string;
  /**
   * Whether the shop takes cash on delivery (0212). The seller cannot flip it directly: the console
   * files a change request and a SUPER_ADMIN applies it, so this is a read of the live value.
   */
  acceptsCod: boolean;
  /** Per-shop review verdict (0192): a shop added by an approved seller waits as PENDING_REVIEW. */
  approvalStatus?: SellerStatus;
  /** Per-shop licences: FOOD FSSAI (0069) and PHARMA drug licence (0076). */
  fssaiNumber?: string;
  fssaiCertKey?: string;
  fssaiCertAssetId?: string;
  drugLicenseNumber?: string;
  drugLicenseCertKey?: string;
  drugLicenseCertAssetId?: string;
  /**
   * The shop's public geo pin (0041). Null when it was never pinned — delivery-fee quoting and
   * auto-dispatch both require it, so the console surfaces a missing pin as an actionable warning
   * rather than silently quoting the base fee.
   */
  latitude?: number;
  longitude?: number;
  /** Per-shop active hours (0155) — the window the shop accepts orders in, IST clock. */
  openTime: string;
  closeTime: string;
  /** Whether that window is open right now (computed server-side). */
  isOpen: boolean;
  /** Manual open/close switch (0199) — the seller's authority over the scheduled window. */
  manualClosed: boolean;
  manualCloseReason?: string;
  /**
   * 0213: when a manual pause lifts itself. Absent on an indefinite pause, so the sheet can offer
   * "until I turn it back on" and still say "back at 4:10 PM" for a timed one.
   */
  pausedUntil?: string;
  /**
   * 0213 temporary hours override (MART / FOOD / PHARMA): a future instant keeps the shop
   * orderable outside `openTime`–`closeTime`. It is NOT Kitchen Rush Mode.
   */
  openOverrideUntil?: string;
  /**
   * 0213 Kitchen Rush Mode (FOOD only): the window during which new orders take the extra
   * `rushPrepBufferMins`, already clamped server-side to the shop's next close.
   */
  rushUntil?: string;
  rushPrepBufferMins?: number;
}

/**
 * One store row as the gateway sends it: `GET /seller/stores`, and the row
 * `PUT /seller/stores/{id}/availability` writes back. The snake_case twins are declared too, so a
 * row that arrives in either spelling maps to the same `SellerStoreSummary`.
 */
interface RawSellerStore {
  id?: string;
  /** The seller that owns the shop (`directory.stores.seller_id`, sent by the gateway). */
  sellerId?: string;
  name?: string;
  nameTa?: string;
  descTa?: string;
  app?: string;
  address?: string;
  phone?: string;
  hours?: string;
  deliveryTime?: string;
  instantDelivery?: boolean;
  acceptsScheduledOrders?: boolean;
  scheduleLeadTimeMinutes?: number;
  scheduleSlots?: string[];
  isVeg?: boolean;
  isLive?: boolean;
  platformFeePct?: number;
  sellerCategoryId?: string;
  sellerCategoryName?: string;
  sellerSubCategoryId?: string;
  sellerSubCategoryName?: string;
  /** 0211: every leaf the shop is bound to, and its Food diet (VEG / NON_VEG / BOTH). */
  sellerSubCategoryIds?: string[];
  dietaryMode?: string;
  approvalStatus?: SellerStatus;
  fssaiNumber?: string;
  fssaiCertKey?: string;
  fssaiCertAssetId?: string;
  drugLicenseNumber?: string;
  drugLicenseCertKey?: string;
  drugLicenseCertAssetId?: string;
  latitude?: number | null;
  longitude?: number | null;
  openTime?: string;
  closeTime?: string;
  isOpen?: boolean;
  manualClosed?: boolean;
  manualCloseReason?: string;
  pausedUntil?: string;
  openOverrideUntil?: string;
  rushUntil?: string;
  rushPrepBufferMins?: number;
  // 0212: the shop's cash-on-delivery switch.
  acceptsCod?: boolean;
  accepts_cod?: boolean;
  // snake_case twins (an older gateway build, or a DB row passed straight through).
  is_open?: boolean;
  is_live?: boolean;
  is_veg?: boolean;
  open_time?: string;
  close_time?: string;
  manual_closed?: boolean;
  manual_close_reason?: string;
  paused_until?: string;
  open_override_until?: string;
  rush_until?: string;
  rush_prep_buffer_mins?: number;
}

/** A string field, camelCase first: the snake_case twin only when the camelCase one is absent. */
function rowText(camel?: string, snake?: string): string {
  return (camel ?? snake ?? "").trim();
}

/** A boolean field, camelCase first: absent in both spellings reads as `false`. */
function rowFlag(camel?: boolean, snake?: boolean): boolean {
  return camel ?? snake ?? false;
}

/**
 * The ONE mapping of a store row. Both the list read and the availability write go through it, so a
 * pause the seller just wrote and the pause a later read reports can never be read differently — which
 * is what let a flipped `manualClosed` look like it came back on its own.
 */
function mapSellerStoreRow(raw: RawSellerStore): SellerStoreSummary {
  const manualClosed = rowFlag(raw.manualClosed, raw.manual_closed);
  const manualCloseReason = rowText(raw.manualCloseReason, raw.manual_close_reason);
  const rushUntil = rowText(raw.rushUntil, raw.rush_until);
  const pausedUntil = rowText(raw.pausedUntil, raw.paused_until);
  const openOverrideUntil = rowText(raw.openOverrideUntil, raw.open_override_until);
  const openTime = rowText(raw.openTime, raw.open_time);
  const closeTime = rowText(raw.closeTime, raw.close_time);
  // The gateway sends the clamp already applied; a rush buffer without a live window is never
  // rendered, so the console cannot advertise "+15 min" on a kitchen that is not rushing.
  const rushBuffer = raw.rushPrepBufferMins ?? raw.rush_prep_buffer_mins ?? 0;
  return {
    storeId: raw.id ?? "",
    name: raw.name ?? "",
    sellerId: (raw.sellerId ?? "").trim(),
    ...(raw.nameTa ? { nameTa: raw.nameTa } : {}),
    ...(raw.descTa ? { descTa: raw.descTa } : {}),
    sector: raw.app as Sector,
    ...(raw.address ? { address: raw.address } : {}),
    ...(raw.phone ? { phone: raw.phone } : {}),
    ...(raw.hours ? { hours: raw.hours } : {}),
    ...(raw.deliveryTime ? { deliveryTime: raw.deliveryTime } : {}),
    instantDelivery: raw.instantDelivery ?? true,
    acceptsScheduledOrders: raw.acceptsScheduledOrders ?? false,
    scheduleLeadTimeMinutes: raw.scheduleLeadTimeMinutes ?? 60,
    scheduleSlots: raw.scheduleSlots ?? [],
    isVeg: rowFlag(raw.isVeg, raw.is_veg),
    isLive: rowFlag(raw.isLive, raw.is_live),
    platformFeePct: raw.platformFeePct ?? 0,
    ...(raw.sellerCategoryId ? { sellerCategoryId: raw.sellerCategoryId } : {}),
    ...(raw.sellerCategoryName ? { sellerCategoryName: raw.sellerCategoryName } : {}),
    ...(raw.sellerSubCategoryId ? { sellerSubCategoryId: raw.sellerSubCategoryId } : {}),
    ...(raw.sellerSubCategoryName ? { sellerSubCategoryName: raw.sellerSubCategoryName } : {}),
    ...(raw.sellerSubCategoryIds && raw.sellerSubCategoryIds.length > 0
      ? { sellerSubCategoryIds: raw.sellerSubCategoryIds }
      : {}),
    ...(raw.dietaryMode ? { dietaryMode: raw.dietaryMode } : {}),
    ...(raw.approvalStatus ? { approvalStatus: raw.approvalStatus } : {}),
    ...(raw.fssaiNumber ? { fssaiNumber: raw.fssaiNumber } : {}),
    ...(raw.fssaiCertKey ? { fssaiCertKey: raw.fssaiCertKey } : {}),
    ...(raw.fssaiCertAssetId ? { fssaiCertAssetId: raw.fssaiCertAssetId } : {}),
    ...(raw.drugLicenseNumber ? { drugLicenseNumber: raw.drugLicenseNumber } : {}),
    ...(raw.drugLicenseCertKey ? { drugLicenseCertKey: raw.drugLicenseCertKey } : {}),
    ...(raw.drugLicenseCertAssetId ? { drugLicenseCertAssetId: raw.drugLicenseCertAssetId } : {}),
    ...(typeof raw.latitude === "number" ? { latitude: raw.latitude } : {}),
    ...(typeof raw.longitude === "number" ? { longitude: raw.longitude } : {}),
    openTime: openTime || "09:00",
    closeTime: closeTime || "21:00",
    isOpen: (raw.isOpen ?? raw.is_open) !== false,
    manualClosed,
    // 0212: absent on an older gateway build means "cash on delivery is accepted" (the DB default).
    acceptsCod: (raw.acceptsCod ?? raw.accepts_cod) !== false,
    ...(manualCloseReason ? { manualCloseReason } : {}),
    ...(pausedUntil ? { pausedUntil } : {}),
    ...(openOverrideUntil ? { openOverrideUntil } : {}),
    ...(rushUntil ? { rushUntil } : {}),
    ...(rushUntil && rushBuffer > 0 ? { rushPrepBufferMins: rushBuffer } : {}),
  };
}

/**
 * The caller's real store rows. Used by the create-listing flow because the gateway only accepts a
 * store the logged-in seller owns; the local seed directory can diverge from production ids. Also the
 * data source for the seller console vendor switcher.
 */
export async function fetchSellerStores(): Promise<SellerStoreSummary[]> {
  if (!remoteConfigured()) return [];
  // Conditional: the console polls this every 60 s and the gateway answers an ETag, so an unchanged
  // shop list is a bodyless 304 that replays the held body instead of re-downloading the rows.
  const rows = (await getConditional<RawSellerStore[]>("/seller/stores")) ?? [];
  return rows.map(mapSellerStoreRow);
}

/**
 * The seller availability write (0199/0213). Three separate statements travel in one body because
 * they belong to one shop, but each has its own field so none can be mistaken for another:
 *
 * - `manualClosed` + `reason` + `pauseMinutes` — the pause, and when it lifts itself (0 = until the
 *   seller turns it back on). Opening never clears a running hours override.
 * - `overrideMinutes` — the temporary hours override of MART / FOOD / PHARMA: -1 keeps it, 0 clears
 *   it, 1..240 opens outside the scheduled hours without touching the pause.
 * - `rushMinutes` + `rushPrepBufferMins` — FOOD-only Kitchen Rush Mode: -1 keeps it, 0 clears the
 *   window and the buffer, 15..120 starts or extends it with a 5..30 minute prep buffer.
 *
 * Every field is optional except `manualClosed`, so an older caller stays valid: the gateway keeps
 * what it was not told to change. Awaitable — the UI flips only after the row is written.
 *
 * The written row is mapped by the SAME `mapSellerStoreRow` as `fetchSellerStores`, so a caller can
 * hand this object straight to `patchSellerStore` and know it means what the next read will mean.
 */
export async function setStoreAvailability(
  storeId: string,
  input: {
    manualClosed: boolean;
    reason?: string;
    pauseMinutes?: number;
    overrideMinutes?: number;
    rushMinutes?: number;
    rushPrepBufferMins?: number;
  },
): Promise<SellerStoreSummary> {
  const row = await remote.put<RawSellerStore>(
    `/seller/stores/${encodeURIComponent(storeId)}/availability`,
    {
      manualClosed: input.manualClosed,
      reason: input.reason ?? "",
      ...(input.pauseMinutes !== undefined ? { pauseMinutes: input.pauseMinutes } : {}),
      ...(input.overrideMinutes !== undefined ? { overrideMinutes: input.overrideMinutes } : {}),
      ...(input.rushMinutes !== undefined ? { rushMinutes: input.rushMinutes } : {}),
      ...(input.rushPrepBufferMins !== undefined
        ? { rushPrepBufferMins: input.rushPrepBufferMins }
        : {}),
    },
  );
  return mapSellerStoreRow(row);
}

/* ------------------------------ notifications ---------------------------- */

/** One row from `GET /notifications` (notifications.outbox, scoped to the signed-in portal user). */
export interface PortalNotification {
  id: string;
  kind: string;
  title: string;
  body: string;
  /** PII-free payload; product moderation rows carry `deepLink` + `productId`. */
  data?: Record<string, unknown>;
  status: string;
  createdAt: string;
  readAt?: string;
}

/** The caller's notification inbox, newest first. Empty when the gateway is unconfigured. */
export async function fetchNotifications(): Promise<PortalNotification[]> {
  if (!remoteConfigured()) return [];
  const rows = await remote.get<
    {
      id: string;
      kind: string;
      title: string;
      body: string;
      data?: Record<string, unknown>;
      status: string;
      createdAt: string;
      readAt?: string;
    }[]
  >("/notifications");
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    ...(row.data ? { data: row.data } : {}),
    status: row.status,
    createdAt: row.createdAt,
    ...(row.readAt ? { readAt: row.readAt } : {}),
  }));
}

/** Mark one notification read (in-app state; a foreign/unknown id is a server no-op). */
export async function markNotificationRead(id: string): Promise<void> {
  if (!remoteConfigured()) return;
  await remote.post(`/notifications/${encodeURIComponent(id)}/read`);
}

/** Mark every notification for the signed-in user read. */
export async function markAllNotificationsRead(): Promise<void> {
  if (!remoteConfigured()) return;
  await remote.post("/notifications/read-all");
}

/** Unread inbox badge count for the signed-in portal user (incoming-call rows excluded). */
export async function fetchUnreadNotificationCount(): Promise<number> {
  if (!remoteConfigured()) return 0;
  try {
    const res = await remote.get<{ count: number }>("/notifications/unread-count");
    return res.count ?? 0;
  } catch {
    return 0;
  }
}

/** One row from `GET /admin/notifications` (admin-only cross-user outbox view). */
export interface AdminNotification extends PortalNotification {
  /** Recipient user id (admin outbox only; never shown to end users). */
  userId?: string;
  attempts?: number;
}

/** One seller-onboarding event from `GET /admin/seller-activity` (registration / doc upload). */
export interface SellerActivity {
  id: string;
  kind: string;
  title: string;
  body: string;
  sellerId: string;
  status?: string;
  createdAt: string;
}

/** Admin console seller-activity feed (registrations, document uploads, fulfilments). */
export async function fetchSellerActivity(): Promise<SellerActivity[]> {
  if (!remoteConfigured()) return [];
  const rows = (await remote.get<SellerActivity[]>("/admin/seller-activity")) ?? [];
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    sellerId: row.sellerId,
    ...(row.status ? { status: row.status } : {}),
    createdAt: row.createdAt,
  }));
}

/** Admin console outbox (`GET /admin/notifications`), optionally filtered by delivery status. */
export async function fetchAdminNotifications(status?: string): Promise<AdminNotification[]> {
  if (!remoteConfigured()) return [];
  const qs = status && status !== "ALL" ? `?status=${encodeURIComponent(status)}` : "";
  const rows = (await remote.get<AdminNotification[]>(`/admin/notifications${qs}`)) ?? [];
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    ...(row.data ? { data: row.data } : {}),
    status: row.status,
    createdAt: row.createdAt,
    ...(row.readAt ? { readAt: row.readAt } : {}),
    ...(row.userId ? { userId: row.userId } : {}),
    ...(typeof row.attempts === "number" ? { attempts: row.attempts } : {}),
  }));
}

export interface CreateVendorInput {
  name: string;
  /** Tamil display copy (0108). Empty/absent → the customer app falls back to the English copy. */
  nameTa?: string;
  descTa?: string;
  app: Sector;
  address?: string;
  phone?: string;
  hours?: string;
  instantDelivery?: boolean;
  acceptsScheduledOrders?: boolean;
  scheduleLeadTimeMinutes?: number;
  scheduleSlots?: string[];
  isLive?: boolean;
  fssaiNumber?: string;
  fssaiFileKey?: string;
  fssaiAssetId?: string;
  drugLicenseNumber?: string;
  drugLicenseFileKey?: string;
  drugLicenseAssetId?: string;
  /** The shop's pin. Both or neither; absent leaves the vendor unpinned (base delivery fee). */
  latitude?: number;
  longitude?: number;
}

/** Create a vendor for the signed-in seller account. Commercial fields stay server-validated. */
export async function createSellerVendor(input: CreateVendorInput): Promise<SellerStoreSummary> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  const row = await remote.post<{
    id: string;
    /** The seller that owns the new shop — the gateway sends it back on the created row. */
    sellerId?: string;
    name: string;
    app: string;
    address?: string;
    phone?: string;
    hours?: string;
    instantDelivery?: boolean;
    acceptsScheduledOrders?: boolean;
    scheduleLeadTimeMinutes?: number;
    scheduleSlots?: string[];
    isVeg?: boolean;
    isLive?: boolean;
    platformFeePct?: number;
    sellerCategoryId?: string;
    fssaiNumber?: string;
    fssaiCertKey?: string;
    fssaiCertAssetId?: string;
    drugLicenseNumber?: string;
    drugLicenseCertKey?: string;
    drugLicenseCertAssetId?: string;
    latitude?: number | null;
    longitude?: number | null;
    openTime?: string;
    closeTime?: string;
    isOpen?: boolean;
    // 0212: the shop's cash-on-delivery switch, in either spelling (camelCase first).
    acceptsCod?: boolean;
    accepts_cod?: boolean;
  }>("/seller/stores", {
    name: input.name,
    ...(input.nameTa ? { nameTa: input.nameTa } : {}),
    ...(input.descTa ? { descTa: input.descTa } : {}),
    app: input.app,
    address: input.address ?? "",
    phone: input.phone ?? "",
    hours: input.hours ?? "",
    ...(input.instantDelivery !== undefined ? { instantDelivery: input.instantDelivery } : {}),
    ...(input.acceptsScheduledOrders !== undefined
      ? { acceptsScheduledOrders: input.acceptsScheduledOrders }
      : {}),
    ...(input.scheduleLeadTimeMinutes !== undefined
      ? { scheduleLeadTimeMinutes: input.scheduleLeadTimeMinutes }
      : {}),
    ...(input.scheduleSlots ? { scheduleSlots: input.scheduleSlots } : {}),
    ...(input.isLive !== undefined ? { isLive: input.isLive } : {}),
    ...(input.fssaiNumber ? { fssaiNumber: input.fssaiNumber } : {}),
    ...(input.fssaiFileKey ? { fssaiFileKey: input.fssaiFileKey } : {}),
    ...(input.fssaiAssetId ? { fssaiAssetId: input.fssaiAssetId } : {}),
    ...(input.drugLicenseNumber ? { drugLicenseNumber: input.drugLicenseNumber } : {}),
    ...(input.drugLicenseFileKey ? { drugLicenseFileKey: input.drugLicenseFileKey } : {}),
    ...(input.drugLicenseAssetId ? { drugLicenseAssetId: input.drugLicenseAssetId } : {}),
    ...(typeof input.latitude === "number" && typeof input.longitude === "number"
      ? { latitude: input.latitude, longitude: input.longitude }
      : {}),
  });
  return {
    storeId: row.id,
    name: row.name,
    sellerId: (row.sellerId ?? "").trim(),
    sector: row.app as Sector,
    ...(row.address ? { address: row.address } : {}),
    ...(row.phone ? { phone: row.phone } : {}),
    ...(row.hours ? { hours: row.hours } : {}),
    instantDelivery: row.instantDelivery ?? true,
    acceptsScheduledOrders: row.acceptsScheduledOrders ?? false,
    scheduleLeadTimeMinutes: row.scheduleLeadTimeMinutes ?? 60,
    scheduleSlots: row.scheduleSlots ?? [],
    isVeg: row.isVeg === true,
    isLive: row.isLive === true,
    platformFeePct: row.platformFeePct ?? 0,
    ...(row.sellerCategoryId ? { sellerCategoryId: row.sellerCategoryId } : {}),
    ...(row.fssaiNumber ? { fssaiNumber: row.fssaiNumber } : {}),
    ...(row.fssaiCertKey ? { fssaiCertKey: row.fssaiCertKey } : {}),
    ...(row.fssaiCertAssetId ? { fssaiCertAssetId: row.fssaiCertAssetId } : {}),
    ...(row.drugLicenseNumber ? { drugLicenseNumber: row.drugLicenseNumber } : {}),
    ...(row.drugLicenseCertKey ? { drugLicenseCertKey: row.drugLicenseCertKey } : {}),
    ...(row.drugLicenseCertAssetId ? { drugLicenseCertAssetId: row.drugLicenseCertAssetId } : {}),
    ...(typeof row.latitude === "number" ? { latitude: row.latitude } : {}),
    ...(typeof row.longitude === "number" ? { longitude: row.longitude } : {}),
    openTime: row.openTime ?? "09:00",
    closeTime: row.closeTime ?? "21:00",
    isOpen: row.isOpen !== false,
    // A freshly created store always starts with the manual switch off, and takes cash on delivery
    // until an approved change request says otherwise (0212).
    manualClosed: false,
    acceptsCod: (row.acceptsCod ?? row.accepts_cod) !== false,
  };
}

/** Save a vendor profile (name/address/phone/hours/live/veg + licences). Sellers cannot set the fee here. */
export async function updateSellerStore(
  storeId: string,
  patch: {
    name?: string;
    /** Tamil display copy (0108). An empty string clears the translation. */
    nameTa?: string;
    descTa?: string;
    address?: string;
    phone?: string;
    hours?: string;
    /** Advance-order availability (0142). Omitted keeps the stored value. */
    instantDelivery?: boolean;
    acceptsScheduledOrders?: boolean;
    scheduleLeadTimeMinutes?: number;
    scheduleSlots?: string[];
    isLive?: boolean;
    isVeg?: boolean;
    /** 0211: the Food shop's declared diet; other verticals keep BOTH. */
    dietaryMode?: string;
    fssaiNumber?: string;
    fssaiFileKey?: string;
    fssaiAssetId?: string;
    drugLicenseNumber?: string;
    drugLicenseFileKey?: string;
    drugLicenseAssetId?: string;
    /** The shop's pin. Both or neither; omitted keeps the current pin. */
    latitude?: number;
    longitude?: number;
    /** Active hours (0155). Both clocks or neither — the gateway rejects a half pair. */
    openTime?: string;
    closeTime?: string;
  },
): Promise<void> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  // Only a complete pin is sent: the gateway rejects a half pin, and a caller that never touched the
  // map must not clear an existing one.
  const { latitude, longitude, ...rest } = patch;
  const body =
    typeof latitude === "number" && typeof longitude === "number"
      ? { ...rest, latitude, longitude }
      : rest;
  await remote.put(`/seller/stores/${encodeURIComponent(storeId)}`, body);
}

/* --------------------------- reference data ------------------------------ */

/** One state/UT from `GET /geo/states` (admins.states — the DB is the authority; no client literals). */
export interface StateSummary {
  stateCode: string;
  name: string;
  kind: "STATE" | "UT";
}

/** One app brand from `GET /geo/apps` (ops.app_brand). */
export interface AppBrandSummary {
  brand: Sector;
  label: string;
}

/** One ad placement from `GET /ads/placements` (ads.placements). */
export interface PlacementSummary {
  placement: string;
  label: string;
  reachNote: string;
  apps: Sector[];
  targetTypes: string[];
}

export async function fetchStates(): Promise<StateSummary[]> {
  if (!remoteConfigured()) return [];
  return (await remote.get<StateSummary[]>("/geo/states")) ?? [];
}

/** One row from `GET /geo/districts` (admins.district_master — the DB is the authority). */
export interface DistrictInfo {
  districtCode: string;
  name: string;
  stateCode: string;
  /** Which verticals are live in the district (0178). Absent in an older gateway response. */
  verticals?: { mart: boolean; food: boolean; pharma: boolean };
}

export async function fetchDistricts(): Promise<DistrictInfo[]> {
  if (!remoteConfigured()) return [];
  return (await remote.get<DistrictInfo[]>("/geo/districts")) ?? [];
}

/** One grouped counter from `GET /admin/district-verticals/views` (0178): how many customers were
 * shown "<Mart|Food|Pharma> from Faazio is not active in your area" in a district. Rows exist only
 * while the vertical is switched off; turning it back on clears them. */
export interface DistrictVerticalViewCount {
  districtCode: string;
  vertical: "mart" | "food" | "pharma";
  /** Distinct signed-in customers that saw the unavailable page. */
  viewers: number;
  /** Total page loads (a customer reopening the sub-app counts again). */
  views: number;
  lastViewedAt: string;
}

export async function fetchDistrictVerticalViews(): Promise<DistrictVerticalViewCount[]> {
  if (!remoteConfigured()) return [];
  return remote.get<DistrictVerticalViewCount[]>("/admin/district-verticals/views");
}

/** One district row from the SUPER_ADMIN coverage API (`GET /admin/districts`) — every row,
 * including deactivated ones, with its lifecycle timestamps. */
export interface AdminDistrictRow extends DistrictInfo {
  isActive: boolean;
  /** True when a seller, admin, login or delivery order still references the code. */
  inUse: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | undefined;
  deleteReason?: string | undefined;
  purgeAt?: string | undefined;
}

/** Create/update payload for the district coverage API. `districtCode` is read only on create —
 * it is the primary key, so an edit addresses the row by code and never rewrites it. */
export interface DistrictInput {
  districtCode?: string;
  name: string;
  stateCode: string;
  isActive?: boolean;
}

/** Superadmin-only: every district (including deactivated), optionally state-filtered. */
export async function listAdminDistricts(stateCode?: string): Promise<AdminDistrictRow[]> {
  const q = stateCode ? `?state=${encodeURIComponent(stateCode)}` : "";
  return (await remote.get<AdminDistrictRow[]>(`/admin/districts${q}`)) ?? [];
}

/** Superadmin-only: create a district (audit-logged; the geo mirror reloads immediately). */
export async function createDistrict(input: DistrictInput): Promise<AdminDistrictRow> {
  return remote.post<AdminDistrictRow>("/admin/districts", input);
}

/** Superadmin-only: rename a district and/or move it to another state (code is immutable). */
export async function updateDistrict(
  code: string,
  input: DistrictInput,
): Promise<AdminDistrictRow> {
  return remote.put<AdminDistrictRow>(`/admin/districts/${encodeURIComponent(code)}`, input);
}

/** Superadmin-only: flip is_active — hides the district from the seller picker without deleting it. */
export async function toggleDistrict(code: string, isActive: boolean): Promise<AdminDistrictRow> {
  return remote.patch<AdminDistrictRow>(`/admin/districts/${encodeURIComponent(code)}/toggle`, {
    isActive,
  });
}

/**
 * Superadmin-only: move a district to the trash. Blocked with `district_in_use` when sellers,
 * admins or payouts still reference it — deactivate instead. Restorable for 7 days, then purged.
 */
export async function deleteDistrict(code: string, reason = ""): Promise<AdminDistrictRow | null> {
  const q = reason.trim() ? `?reason=${encodeURIComponent(reason.trim())}` : "";
  return remote.delete<AdminDistrictRow>(`/admin/districts/${encodeURIComponent(code)}${q}`);
}

/** Superadmin-only: trashed districts still inside the 7-day restore window. */
export async function listDeletedDistricts(stateCode?: string): Promise<AdminDistrictRow[]> {
  const q = stateCode ? `?state=${encodeURIComponent(stateCode)}` : "";
  return (await remote.get<AdminDistrictRow[]>(`/admin/districts/trash${q}`)) ?? [];
}

/** Superadmin-only: restore a trashed district (it comes back deactivated). */
export async function restoreDistrict(code: string): Promise<AdminDistrictRow> {
  return remote.post<AdminDistrictRow>(`/admin/districts/${encodeURIComponent(code)}/restore`);
}

/** Superadmin-only: permanently delete one trashed, unreferenced district now. */
export async function purgeDistrict(code: string): Promise<void> {
  await remote.delete(`/admin/districts/${encodeURIComponent(code)}/permanent`);
}

export async function fetchApps(): Promise<AppBrandSummary[]> {
  if (!remoteConfigured()) return [];
  return remote.get<AppBrandSummary[]>("/geo/apps");
}

export async function fetchPlacements(): Promise<PlacementSummary[]> {
  if (!remoteConfigured()) return [];
  return remote.get<PlacementSummary[]>("/ads/placements");
}

/** Active top-level categories of one app from `GET /categories?app=&top_level=true` (taxonomy is the authority). */
export async function fetchCategories(app: Sector): Promise<CategoryRow[]> {
  if (!remoteConfigured()) return [];
  return remote.get<CategoryRow[]>(`/categories?app=${app}&top_level=true`);
}

/** Full active category tree of one app (`GET /categories?app=`), used by seller product creation. */
export async function fetchCategoryTree(app: Sector): Promise<CategoryRow[]> {
  if (!remoteConfigured()) return [];
  return remote.get<CategoryRow[]>(`/categories?app=${app}`);
}

export function updateStore(storeId: string, patch: Partial<import("@/data/types").StoreRecord>): void {
  const before = state().stores.find((st) => st.storeId === storeId);
  state().set((s) => ({
    stores: s.stores.map((st) => (st.storeId === storeId ? { ...st, ...patch } : st)),
  }));
  if (patch.isLive !== undefined) {
    pushWrite("Store availability", "put", `/seller/stores/${encodeURIComponent(storeId)}/live`, { live: patch.isLive }, () => {
      if (!before) return;
      state().set((s) => ({
        stores: s.stores.map((st) => (st.storeId === storeId ? before : st)),
      }));
    });
  }
  audit({ action: "STORE_UPDATE", entity: "directory.stores", entityId: storeId, after: patch });
}

/* -------------------------------- payments ------------------------------- */

export function listLedger(sellerId: string) {
  return state().ledger.filter((l) => l.sellerId === sellerId);
}

export function listPayouts(sellerId: string) {
  return state().payouts.filter((p) => p.sellerId === sellerId);
}

/* ------------------------------- promotions ------------------------------ */

export function listSectorCaps() {
  return state().sectorCaps;
}

export function setSectorCap(sector: Sector, maxDiscountPercent: number, stateCode?: string): void {
  const existing = state().sectorCaps.find((c) => c.sector === sector && c.stateCode === stateCode);
  state().set((s) => ({
    sectorCaps: existing
      ? s.sectorCaps.map((c) =>
          c.capId === existing.capId ? { ...c, maxDiscountPercent, updatedAt: nowIso() } : c,
        )
      : [
          ...s.sectorCaps,
          {
            capId: `cap-${sector.toLowerCase()}-${stateCode?.toLowerCase() ?? "global"}`,
            sector,
            maxDiscountPercent,
            stateCode,
            updatedAt: nowIso(),
          },
        ],
  }));
  pushWrite("Sector cap", "put", "/promo/sector-caps", { sector, maxDiscountPercent, stateCode }, () => {
    if (existing) {
      state().set((s) => ({
        sectorCaps: s.sectorCaps.map((c) => (c.capId === existing.capId ? existing : c)),
      }));
    } else {
      state().set((s) => ({
        sectorCaps: s.sectorCaps.filter(
          (c) => !(c.sector === sector && c.stateCode === stateCode),
        ),
      }));
    }
  });
  audit({
    action: "SECTOR_CAP_UPDATE",
    entity: "promo.festival_sector_caps",
    entityId: `${sector}:${stateCode ?? "GLOBAL"}`,
    before: existing && { maxDiscountPercent: existing.maxDiscountPercent },
    after: { maxDiscountPercent },
  });
}

export function listCampaigns(
  filter: {
    stateCode?: string | undefined;
    scope?: CampaignScope | undefined;
    /** Keep only campaigns open to this vertical (sector-less campaigns always pass). */
    sector?: Sector | undefined;
  } = {},
) {
  return state().campaigns.filter((c) => {
    if (filter.scope && c.scope !== filter.scope) return false;
    if (filter.stateCode && c.scope === "STATE" && c.stateCode !== filter.stateCode) return false;
    if (filter.sector && c.sector && c.sector !== filter.sector) return false;
    return true;
  });
}

export interface CampaignDto {
  name: string;
  scope: CampaignScope;
  stateCode?: string | undefined;
  /** Vertical the campaign is limited to (0123). Omitted = every vertical. */
  sector?: Sector | undefined;
  startsAt: string;
  endsAt: string;
  bannerUrl: string;
  status: FestivalCampaign["status"];
}

export function createFestivalCampaign(dto: CampaignDto): FestivalCampaign {
  const record: FestivalCampaign = {
    campaignId: `cmp-${Date.now()}`,
    createdBy: state().session?.accountId ?? "acc-3",
    ...dto,
  };
  state().set((s) => ({ campaigns: [record, ...s.campaigns] }));
  pushWrite(
    "Campaign create",
    "post",
    "/promo/campaigns",
    {
      name: dto.name,
      scope: dto.scope,
      stateCode: dto.stateCode ?? "",
      sector: dto.sector ?? "",
      startsAt: dto.startsAt,
      endsAt: dto.endsAt,
      bannerUrl: dto.bannerUrl,
      status: dto.status,
    },
    () => state().set((s) => ({ campaigns: s.campaigns.filter((c) => c.campaignId !== record.campaignId) })),
  );
  audit({
    action: "CAMPAIGN_CREATE",
    entity: "promo.festival_campaigns",
    entityId: record.campaignId,
    after: record,
  });
  return record;
}

export function updateCampaign(campaignId: string, patch: Partial<FestivalCampaign>): void {
  const before = state().campaigns.find((c) => c.campaignId === campaignId);
  state().set((s) => ({
    campaigns: s.campaigns.map((c) => (c.campaignId === campaignId ? { ...c, ...patch } : c)),
  }));
  if (patch.status !== undefined) {
    pushWrite("Campaign status", "put", `/promo/campaigns/${encodeURIComponent(campaignId)}`, { status: patch.status }, () => {
      if (!before) return;
      state().set((s) => ({
        campaigns: s.campaigns.map((c) => (c.campaignId === campaignId ? before : c)),
      }));
    });
  }
  audit({
    action: "CAMPAIGN_UPDATE",
    entity: "promo.festival_campaigns",
    entityId: campaignId,
    after: patch,
  });
}

export function listOptins(filter: { sellerId?: string | undefined; campaignId?: string | undefined } = {}) {
  return state().optins.filter((o) => {
    if (filter.sellerId && o.sellerId !== filter.sellerId) return false;
    if (filter.campaignId && o.campaignId !== filter.campaignId) return false;
    return true;
  });
}

export function upsertOptin(input: {
  campaignId: string;
  sellerId: string;
  /** Active store the opt-in is made from; the gateway rejects products outside this store's sector. */
  storeId?: string;
  productId: string;
  discountPercent: number;
}): void {
  const existing = state().optins.find(
    (o) => o.campaignId === input.campaignId && o.productId === input.productId,
  );
  const { storeId: _storeId, ...optinInput } = input;
  const before = state().optins;
  state().set((s) => ({
    optins: existing
      ? s.optins.map((o) =>
          o.optinId === existing.optinId
            ? { ...o, discountPercent: input.discountPercent, status: "PENDING" }
            : o,
        )
      : [
          {
            optinId: `opt-${Date.now()}`,
            status: "PENDING" as const,
            ...optinInput,
          },
          ...s.optins,
        ],
  }));
  pushWrite("Opt-in", "put", "/promo/optins", input, () => state().set(() => ({ optins: before })));
  audit({
    action: "FESTIVAL_OPTIN",
    entity: "promo.festival_optins",
    entityId: `${input.campaignId}:${input.productId}`,
    after: input,
  });
}

export function setOptinStatus(optinId: string, status: "APPROVED" | "REJECTED"): void {
  const before = state().optins;
  state().set((s) => ({
    optins: s.optins.map((o) => (o.optinId === optinId ? { ...o, status } : o)),
  }));
  pushWrite("Opt-in review", "put", `/promo/optins/${encodeURIComponent(optinId)}/status`, { status }, () =>
    state().set(() => ({ optins: before })),
  );
  audit({ action: `OPTIN_${status}`, entity: "promo.festival_optins", entityId: optinId, after: { status } });
}

export function listCoupons(filter: { stateCode?: string | undefined; scope?: "GLOBAL" | "STATE" } = {}) {
  return state().coupons.filter((c) => {
    if (filter.scope && c.scope !== filter.scope) return false;
    if (filter.stateCode && c.scope === "STATE" && c.stateCode !== filter.stateCode) return false;
    return true;
  });
}

export function createCoupon(dto: Omit<CouponRecord, "couponId">): CouponRecord {
  const record: CouponRecord = { couponId: `cpn-${Date.now()}`, ...dto };
  const before = state().coupons;
  state().set((s) => ({ coupons: [record, ...s.coupons] }));
  pushWrite(
    "Coupon",
    "post",
    "/promo/coupons",
    {
      code: dto.code,
      scope: dto.scope,
      stateCode: dto.stateCode ?? "",
      sector: dto.sector ?? "",
      valuePercent: dto.valuePercent,
      maxDiscount: toRupees(dto.maxDiscountPaisa),
      validTill: dto.validTill,
    },
    () => state().set(() => ({ coupons: before })),
  );
  audit({ action: "COUPON_CREATE", entity: "promo.coupons", entityId: record.couponId, after: record });
  return record;
}

export function toggleCoupon(couponId: string): void {
  const before = state().coupons;
  const prev = state().coupons.find((c) => c.couponId === couponId);
  state().set((s) => ({
    coupons: s.coupons.map((c) => (c.couponId === couponId ? { ...c, active: !c.active } : c)),
  }));
  pushWrite("Coupon toggle", "put", `/promo/coupons/${encodeURIComponent(couponId)}/toggle`, undefined, () =>
    state().set(() => ({ coupons: before })),
  );
  audit({
    action: "COUPON_TOGGLE",
    entity: "promo.coupons",
    entityId: couponId,
    before: prev && { active: prev.active },
    after: { active: !prev?.active },
  });
}

/* ----------------------------------- ads --------------------------------- */

export function listAdSlots(
  filter: {
    sellerId?: string | undefined;
    stateCode?: string | undefined;
    storeId?: string | undefined;
  } = {},
) {
  const s = state();
  // A rail slot belongs to the store that owns its product, so a store switch re-scopes the rails.
  const storeByProduct = new Map(s.products.map((p) => [p.productId, p.storeId]));
  return s.adSlots.filter((a) => {
    if (filter.sellerId && a.sellerId !== filter.sellerId) return false;
    if (filter.stateCode && a.stateCode !== filter.stateCode) return false;
    if (filter.storeId && storeByProduct.get(a.productId) !== filter.storeId) return false;
    return true;
  });
}

export function requestAdSlot(dto: {
  sellerId: string;
  productId: string;
  placement: import("@/data/types").AdSlot["placement"];
  stateCode?: string | undefined;
}): void {
  const record = {
    slotId: `ad-${Date.now()}`,
    status: "REQUESTED" as const,
    impressions: 0,
    clicks: 0,
    ordersAttributed: 0,
    requestedAt: nowIso(),
    ...dto,
  };
  const before = state().adSlots;
  state().set((s) => ({ adSlots: [record, ...s.adSlots] }));
  pushWrite(
    "Ad slot request",
    "post",
    "/ads/slots",
    { sellerId: dto.sellerId, productId: dto.productId, placement: dto.placement, stateCode: dto.stateCode },
    () => state().set(() => ({ adSlots: before })),
  );
  audit({ action: "AD_REQUEST", entity: "ads.sponsored_slots", entityId: record.slotId, after: record });
}

export function setAdStatus(slotId: string, status: import("@/data/types").AdStatus): void {
  const before = state().adSlots;
  state().set((s) => ({
    adSlots: s.adSlots.map((a) => (a.slotId === slotId ? { ...a, status } : a)),
  }));
  pushWrite("Ad slot update", "put", `/ads/slots/${encodeURIComponent(slotId)}`, { status }, () =>
    state().set(() => ({ adSlots: before })),
  );
  audit({ action: `AD_${status}`, entity: "ads.sponsored_slots", entityId: slotId, after: { status } });
}

/* ----------------------- inline sponsored ads (0208) ----------------------- */

/** One editable rate-card row. `sector` "" is the placement-wide fallback. */
export interface AdRate {
  placement: string;
  sector: string;
  cpcPaisa: number;
  minTopupPaisa: number;
  isActive: boolean;
}

/** One promoted item of a campaign: a Mart/Pharma product or a Food dish. */
export interface AdOrderItem {
  slotId: string;
  productId: string;
  /** PRODUCT = catalog product (MART/PHARMA); DISH = directory menu dish (FOOD). */
  itemType: string;
  placement: string;
  name: string;
  imageUrl: string;
  emoji: string;
  storeId?: string;
  subCategoryId?: string;
  cpcPaisa: number;
  views: number;
  clicks: number;
  ordersAttributed: number;
  revenuePaisa: number;
}

/** One seller campaign: a budget ceiling + a schedule, with its items and rolled-up stats. */
export interface AdOrder {
  orderId: string;
  sellerId: string;
  title: string;
  status: string;
  budgetPaisa: number;
  spentPaisa: number;
  /** The seller's own district (the only one a campaign serves in); empty = untargeted. */
  districtCodes: string[];
  startsAt: string;
  endsAt?: string;
  views: number;
  clicks: number;
  ordersAttributed: number;
  revenuePaisa: number;
  createdAt: string;
  items: AdOrderItem[];
}

/** The create/edit drawer's payload. Money is paisa; the schedule is RFC3339 ("" = now / open). */
export interface AdCampaignInput {
  // The drawer seeds this from the campaign being edited, which has no title when the seller never set
  // one, so `undefined` is a valid value here (exactOptionalPropertyTypes is on).
  title?: string | undefined;
  budgetPaisa: number;
  districtCodes?: string[];
  startsAt?: string;
  endsAt?: string;
  /** The seller's own live product/dish ids; the server derives the type and the CPC. */
  itemIds: string[];
}

/** One seller's sales-deducted ad spend for a cycle (`YYYY-MM`, Asia/Kolkata). */
export interface AdSpendSummary {
  sellerId: string;
  shopName: string;
  ownerName: string;
  phone?: string;
  email?: string;
  districtCode: string;
  app: string;
  cycle: string;
  spendPaisa: number;
}

/** The Super Admin's per-seller view: the shop, its spend, its net payable and its campaigns. */
export interface AdminSellerAds {
  seller: AdSpendSummary;
  orders: AdOrder[];
  /** The payouts-side net sales balance the billed clicks are deducted from. */
  netPayablePaisa?: number;
}

export async function fetchAdOrders(sellerId?: string): Promise<AdOrder[]> {
  if (!remoteConfigured()) return [];
  const q = sellerId ? `?sellerId=${encodeURIComponent(sellerId)}` : "";
  return remote.get<AdOrder[]>(`/ads/orders${q}`);
}

export async function createAdOrder(input: AdCampaignInput): Promise<AdOrder> {
  return remote.post<AdOrder>("/ads/orders", input);
}

/** Edit an ACTIVE, PAUSED or SCHEDULED campaign (budget, schedule, items). */
export async function patchAdOrder(orderId: string, input: AdCampaignInput): Promise<AdOrder> {
  return remote.patch<AdOrder>(`/ads/orders/${encodeURIComponent(orderId)}`, input);
}

/** Pause, continue, end — or relaunch (`ACTIVE`) — one campaign. */
export async function setAdOrderStatus(orderId: string, status: string): Promise<AdOrder> {
  return remote.put<AdOrder>(`/ads/orders/${encodeURIComponent(orderId)}`, { status });
}

/** The signed-in seller's sales-deducted spend for the current cycle. */
export async function fetchAdSummary(sellerId?: string): Promise<AdSpendSummary | null> {
  if (!remoteConfigured()) return null;
  const q = sellerId ? `?sellerId=${encodeURIComponent(sellerId)}` : "";
  return remote.get<AdSpendSummary>(`/ads/summary${q}`);
}

export async function fetchAdRateCard(): Promise<AdRate[]> {
  if (!remoteConfigured()) return [];
  return remote.get<AdRate[]>("/ads/rate-card");
}

export async function updateAdRate(input: {
  placement: string;
  sector: string;
  cpcPaisa: number;
  minTopupPaisa?: number;
}): Promise<AdRate> {
  return remote.put<AdRate>("/ads/rate-card", input);
}

/** Super Admin: search the sellers ads can be bought for (shop, owner, phone or email). */
export async function searchAdSellers(query: string): Promise<AdSpendSummary[]> {
  if (!remoteConfigured()) return [];
  const q = query ? `?query=${encodeURIComponent(query)}` : "";
  return remote.get<AdSpendSummary[]>(`/ads/admin/sellers${q}`);
}

/** Super Admin: one seller's spend, net payable and campaigns. */
export async function fetchAdminSellerAds(sellerId: string): Promise<AdminSellerAds | null> {
  if (!remoteConfigured()) return null;
  return remote.get<AdminSellerAds>(`/ads/admin/sellers/${encodeURIComponent(sellerId)}`);
}

/** Super Admin: launch a campaign for one seller (the same minimal drawer). */
export async function createAdOrderForSeller(
  sellerId: string,
  input: AdCampaignInput,
): Promise<AdOrder> {
  return remote.post<AdOrder>(`/ads/admin/sellers/${encodeURIComponent(sellerId)}/orders`, input);
}

/* ------------------------------ district admins ----------------------------- */

export function listDistrictAdmins(districtCode?: string) {
  return state().districtAdmins.filter((a) => !districtCode || a.districtCode === districtCode);
}

/**
 * Reduces a phone to its bare 10 Indian digits (strips +91/91/0 prefixes and every separator), or ""
 * when the result is not exactly 10 digits. Shared by the district-admin form and the credentials page.
 */
export function normalizePhoneDigits(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  switch (true) {
    case digits.startsWith("091") && digits.length === 13:
      return digits.slice(3);
    case digits.startsWith("91") && digits.length === 12:
      return digits.slice(2);
    case digits.startsWith("0") && digits.length === 11:
      return digits.slice(1);
    default:
      return digits.length === 10 ? digits : "";
  }
}

export interface CreateDistrictAdminInput extends DistrictAdminVerticalScope {
  name: string;
  email: string;
  phone: string;
  districtCode: string;
  issueLogin: boolean;
  /** When true the server mints a single-use invite token instead of a temporary password. */
  inviteMode?: boolean;
  password?: string | undefined;
}

/** Non-fatal invite-email delivery report (the copyable link is always the fallback). */
export interface InviteEmailDelivery {
  sent: boolean;
  recipient?: string | undefined;
  error?: string | undefined;
}

export interface DistrictAdminCreateResult {
  admin: DistrictAdmin;
  credential?: PortalCredential | undefined;
  /** One-time invite token (returned once on invite-mode create / resend; never persisted). */
  inviteToken?: string | undefined;
  /** When the pending invite link stops working. */
  inviteExpiresAt?: string | undefined;
  /** Whether the gateway got the invite email sent through the portal's SMTP deployment. */
  inviteEmail?: InviteEmailDelivery | undefined;
  /** Non-blocking soft notices from the server: a shared phone that already belongs to a seller/roster row. */
  warnings?: string[] | undefined;
}

/** Absolute URL of the public district-admin invite acceptance page for a one-time token. */
export function districtAdminInviteUrl(token: string): string {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  return `${origin}/accept-invite/admin?token=${encodeURIComponent(token)}`;
}

/**
 * Unified district-admin creator (superadmin-only). One server call writes the roster and — when
 * `issueLogin` — the DISTRICT_ADMIN portal login atomically; a duplicate email rejects with a
 * specific 409 `code` so the form can be kept (never an optimistic flash-then-rollback). A
 * duplicate PHONE is allowed and reported back as `warnings` (soft, policy decision).
 */
export async function createDistrictAdminWithLogin(
  input: CreateDistrictAdminInput,
): Promise<DistrictAdminCreateResult> {
  const res = await remote.post<{
    admin: DistrictAdmin;
    credential?: PortalCredential;
    inviteToken?: string;
    inviteExpiresAt?: string;
    inviteEmail?: InviteEmailDelivery;
    warnings?: string[];
  }>("/district-admins", {
    name: input.name,
    email: input.email,
    phone: input.phone,
    districtCode: input.districtCode,
    issueLogin: input.issueLogin,
    inviteMode: input.inviteMode === true,
    martAccess: input.martAccess,
    foodAccess: input.foodAccess,
    pharmaAccess: input.pharmaAccess,
    ...(input.issueLogin && !input.inviteMode ? { password: input.password } : {}),
  });
  state().set((s) => ({
    districtAdmins: [res.admin, ...s.districtAdmins.filter((a) => a.adminId !== res.admin.adminId)],
  }));
  audit({ action: "DISTRICT_ADMIN_CREATE", entity: "admins.district_admins", entityId: res.admin.adminId, after: res.admin });
  if (res.credential) {
    audit({ action: "PORTAL_USER_CREATE", entity: "admins.portal_users", entityId: res.credential.id, after: res.credential });
  }
  return {
    admin: res.admin,
    credential: res.credential,
    inviteToken: res.inviteToken,
    inviteExpiresAt: res.inviteExpiresAt,
    inviteEmail: res.inviteEmail,
    warnings: res.warnings,
  };
}

/**
 * Rotate a pending district-admin invite's one-time link (`POST /district-admins/{id}/resend-invite`).
 * The previous link stops working immediately; the new raw token is returned once.
 */
export async function resendDistrictAdminInvite(
  adminId: string,
): Promise<{
  inviteToken: string;
  inviteExpiresAt?: string | undefined;
  inviteEmail?: InviteEmailDelivery | undefined;
}> {
  if (!remoteConfigured()) throw new ApiError(0, "unconfigured", "Gateway is not configured");
  const res = await remote.post<{
    inviteToken: string;
    inviteExpiresAt?: string;
    inviteEmail?: InviteEmailDelivery;
  }>(`/district-admins/${encodeURIComponent(adminId)}/resend-invite`);
  audit({ action: "DISTRICT_ADMIN_INVITE_RESEND", entity: "admins.portal_users", entityId: adminId });
  return {
    inviteToken: res.inviteToken,
    inviteExpiresAt: res.inviteExpiresAt,
    inviteEmail: res.inviteEmail,
  };
}

export interface IdentityHint {
  field: "email" | "phone";
  /** kind "error" hard-blocks (email — one person, one role); kind "warning" is a soft phone notice. */
  kind: "error" | "warning";
  message: string;
}

/** Pre-submit identity lint (fast, non-authoritative; the server is the source of truth). */
export function districtAdminDuplicateHint(
  email: string,
  phone: string,
  creds: PortalCredential[],
  sellers: readonly { sellerId: string; contactPhone: string }[],
  admins: DistrictAdmin[],
): IdentityHint | null {
  const lower = email.trim().toLowerCase();
  const digits = normalizePhoneDigits(phone);
  const login = creds.find((c) => c.email.toLowerCase() === lower);
  if (login) {
    if (login.role === "SUPER_ADMIN") return { field: "email", kind: "error", message: "This email already belongs to an active SUPER_ADMIN login." };
    if (login.role === "SELLER") return { field: "email", kind: "error", message: `This email already belongs to seller ${login.sellerId ?? ""}.` };
    return { field: "email", kind: "error", message: `This email already has a DISTRICT_ADMIN login for ${login.districtCode ?? ""}.` };
  }
  const seller = digits ? sellers.find((s) => normalizePhoneDigits(s.contactPhone) === digits) : undefined;
  if (seller) return { field: "phone", kind: "warning", message: `This phone also belongs to seller ${seller.sellerId}. You can still create — shared phone.` };
  const rosterEmail = admins.find((a) => a.email.toLowerCase() === lower);
  if (rosterEmail) return { field: "email", kind: "error", message: `This email already has a DISTRICT_ADMIN roster for ${rosterEmail.districtCode}.` };
  if (digits) {
    const rosterPhone = admins.find((a) => normalizePhoneDigits(a.phone) === digits);
    if (rosterPhone) return { field: "phone", kind: "warning", message: `This phone also belongs to the DISTRICT_ADMIN roster for ${rosterPhone.districtCode}. You can still create — shared phone.` };
  }
  return null;
}

/** Maps a 409/400 `code` from POST /district-admins to a field + friendly block message. */
export function districtAdminConflictMessage(err: unknown): { field: "email" | "phone" | null; message: string } {
  const code = err instanceof ApiError ? err.code : undefined;
  const id = err instanceof ApiError ? err.conflictingId : undefined;
  switch (code) {
    case "email_used_by_super_admin":
      return { field: "email", message: "This email already belongs to an active SUPER_ADMIN login. Deactivate it before registering a district admin." };
    case "email_used_by_seller":
      return { field: "email", message: `This email already belongs to seller ${id ?? "?"}. One person, one role — deactivate the seller login first.` };
    case "email_has_district_login":
      return { field: "email", message: "This email already has a DISTRICT_ADMIN login. Deactivate or delete it first." };
    case "email_has_district_roster":
      return { field: "email", message: "This email already has a DISTRICT_ADMIN roster. Delete it first to move the person." };
    case "weak_password":
      return { field: null, message: "Password must be at least 12 characters and not a common value." };
    case "invalid_phone":
      return { field: "phone", message: "Enter a valid 10-digit Indian mobile number." };
    case "unknown_district":
    case "bad_request":
      return { field: null, message: err instanceof Error ? err.message : "Invalid request." };
    default:
      return { field: null, message: err instanceof Error ? err.message : "The request was blocked." };
  }
}

/**
 * Update a district admin via `PUT /district-admins/{id}` — the roster identity (name/email/phone/
 * district) and/or `active`. Optimistic with rollback so a rejected write never lingers; the caller
 * awaits it to render an honest success toast.
 */
export async function updateDistrictAdmin(adminId: string, patch: Partial<DistrictAdmin>): Promise<void> {
  const before = state().districtAdmins.find((a) => a.adminId === adminId);
  state().set((s) => ({
    districtAdmins: s.districtAdmins.map((a) => (a.adminId === adminId ? { ...a, ...patch } : a)),
  }));
  const body: Record<string, unknown> = {};
  if (patch.name !== undefined) body["name"] = patch.name;
  if (patch.email !== undefined) body["email"] = patch.email;
  if (patch.phone !== undefined) body["phone"] = patch.phone;
  if (patch.districtCode !== undefined) body["districtCode"] = patch.districtCode;
  if (patch.active !== undefined) body["active"] = patch.active;
  if (patch.martAccess !== undefined) body["martAccess"] = patch.martAccess;
  if (patch.foodAccess !== undefined) body["foodAccess"] = patch.foodAccess;
  if (patch.pharmaAccess !== undefined) body["pharmaAccess"] = patch.pharmaAccess;
  try {
    if (Object.keys(body).length > 0) {
      await writeAwaited("put", `/district-admins/${encodeURIComponent(adminId)}`, body);
    }
  } catch (err) {
    if (before) {
      state().set((s) => ({
        districtAdmins: s.districtAdmins.map((a) => (a.adminId === adminId ? before : a)),
      }));
    }
    throw err;
  }
  audit({
    action: "DISTRICT_ADMIN_UPDATE",
    entity: "admins.district_admins",
    entityId: adminId,
    before,
    after: patch,
  });
}

/**
 * Delete a district admin via `DELETE /district-admins/{id}`. Optimistic with rollback; the caller
 * awaits it so it only reports success once the delete has landed.
 */
export async function deleteDistrictAdmin(adminId: string): Promise<void> {
  const before = state().districtAdmins.find((a) => a.adminId === adminId);
  state().set((s) => ({ districtAdmins: s.districtAdmins.filter((a) => a.adminId !== adminId) }));
  try {
    await writeAwaited("delete", `/district-admins/${encodeURIComponent(adminId)}`);
  } catch (err) {
    if (before) {
      state().set((s) => ({ districtAdmins: [before, ...s.districtAdmins] }));
    }
    throw err;
  }
  audit({ action: "DISTRICT_ADMIN_DELETE", entity: "admins.district_admins", entityId: adminId, before });
}

/* --------------------- platform-fee change requests ---------------------- */

/** Seller: own platform-fee request history (`GET /sellers/{id}/platform-fee-requests`, server-scoped). */
export async function listSellerFeeChangeRequests(sellerId: string): Promise<FeeChangeRequest[]> {
  if (!remoteConfigured()) return [];
  return (
    (await remote.get<FeeChangeRequest[]>(
      `/sellers/${encodeURIComponent(sellerId)}/platform-fee-requests`,
    )) ?? []
  );
}

/* ------------------ seller detail change requests (0212) ------------------ */

/**
 * One seller's own bank / COD / shop-detail change requests (`GET /sellers/{id}/change-requests`).
 * A PENDING row is a change awaiting a SUPER_ADMIN decision; the live value is untouched until then.
 */
export async function fetchSellerDetailChangeRequests(
  sellerId: string,
): Promise<SellerDetailChangeRequest[]> {
  if (!remoteConfigured()) return [];
  return (
    (await remote.get<SellerDetailChangeRequest[]>(
      `/sellers/${encodeURIComponent(sellerId)}/change-requests`,
    )) ?? []
  );
}

/**
 * File one change request (`POST /sellers/{id}/change-requests`). The gateway answers 202 with the
 * PENDING row: nothing is applied, and the value in force is unchanged until it is approved.
 */
export async function submitSellerDetailChangeRequest(
  sellerId: string,
  input: SellerDetailChangeInput,
): Promise<SellerDetailChangeRequest> {
  const body = {
    requestType: input.requestType,
    storeId: input.storeId ?? "",
    sellerNote: input.sellerNote ?? "",
    bankName: input.bankName ?? "",
    accountNumberMasked: input.accountNumberMasked ?? "",
    ifsc: input.ifsc ?? "",
    beneficiaryName: input.beneficiaryName ?? "",
    upiId: input.upiId ?? "",
    ...(input.acceptsCod !== undefined ? { acceptsCod: input.acceptsCod } : {}),
    shopName: input.shopName ?? "",
    shopAddress: input.shopAddress ?? "",
    shopPhone: input.shopPhone ?? "",
    openTime: input.openTime ?? "",
    closeTime: input.closeTime ?? "",
    ownerName: input.ownerName ?? "",
    contactEmail: input.contactEmail ?? "",
  };
  const created = await remote.post<SellerDetailChangeRequest>(
    `/sellers/${encodeURIComponent(sellerId)}/change-requests`,
    body,
  );
  audit({
    action: "SELLER_CHANGE_REQUEST",
    entity: "sellers.seller_detail_change_requests",
    entityId: created.requestId,
    after: { requestType: input.requestType },
  });
  return created;
}

/** Super Admin review queue (`GET /admin/seller-change-requests`), optionally by status. */
export async function fetchAdminSellerDetailChangeRequests(
  status?: string,
): Promise<SellerDetailChangeRequest[]> {
  if (!remoteConfigured()) return [];
  return (
    (await remote.get<SellerDetailChangeRequest[]>("/admin/seller-change-requests", {
      query: { status },
    })) ?? []
  );
}

/** Apply a change request (`PATCH …/approve`): the gateway writes the value and the verdict. */
export async function approveSellerDetailChangeRequest(
  requestId: string,
  note = "",
): Promise<SellerDetailChangeRequest> {
  const approved = await remote.patch<SellerDetailChangeRequest>(
    `/admin/seller-change-requests/${encodeURIComponent(requestId)}/approve`,
    { note },
  );
  audit({
    action: "SELLER_CHANGE_REQUEST_APPROVE",
    entity: "sellers.seller_detail_change_requests",
    entityId: requestId,
  });
  return approved;
}

/** Reject a change request (`PATCH …/reject`): the live value is left exactly as it was. */
export async function rejectSellerDetailChangeRequest(
  requestId: string,
  reason: string,
): Promise<SellerDetailChangeRequest> {
  const rejected = await remote.patch<SellerDetailChangeRequest>(
    `/admin/seller-change-requests/${encodeURIComponent(requestId)}/reject`,
    { reason },
  );
  audit({
    action: "SELLER_CHANGE_REQUEST_REJECT",
    entity: "sellers.seller_detail_change_requests",
    entityId: requestId,
    after: { reason },
  });
  return rejected;
}

/* --------------------------------- reviews ------------------------------- */

export function listReviews(filter: { sellerId?: string | undefined; flaggedOnly?: boolean | undefined } = {}) {
  return state().reviews.filter((r) => {
    if (filter.sellerId && r.sellerId !== filter.sellerId) return false;
    if (filter.flaggedOnly && !r.flagged) return false;
    return true;
  });
}

export function replyToReview(reviewId: string, reply: string): void {
  state().set((s) => ({
    reviews: s.reviews.map((r) => (r.reviewId === reviewId ? { ...r, sellerReply: reply } : r)),
  }));
  audit({ action: "REVIEW_REPLY", entity: "reviews.reviews", entityId: reviewId, after: { reply } });
}

export function flagReview(reviewId: string): void {
  state().set((s) => ({
    reviews: s.reviews.map((r) => (r.reviewId === reviewId ? { ...r, flagged: true } : r)),
  }));
  audit({ action: "REVIEW_FLAG", entity: "reviews.reviews", entityId: reviewId, after: { flagged: true } });
}

/** One store review as the gateway returns it (`GET /seller/reviews`). */
export interface SellerReviewRow {
  id: string;
  vendorId: string;
  storeName: string;
  app: string;
  userName: string;
  rating: number;
  comment: string;
  date: string;
  createdAt: string;
  reply: string;
  repliedAt?: string;
  hidden: boolean;
}

export async function fetchSellerReviews(limit?: number): Promise<SellerReviewRow[]> {
  const query = limit ? `?limit=${limit}` : "";
  const out = await remote.get<{ reviews: SellerReviewRow[] }>(`/seller/reviews${query}`);
  return out.reviews ?? [];
}

export async function replyToSellerReview(reviewId: string, reply: string): Promise<{ id: string; reply: string }> {
  return remote.put<{ id: string; reply: string }>(
    `/seller/reviews/${encodeURIComponent(reviewId)}/reply`,
    { reply: reply.trim() },
  );
}

/* ---------------------------- seller support ----------------------------- */

export type SellerTicketStatus = "OPEN" | "PENDING" | "CLOSED";

export interface SellerSupportTicket {
  ticketId: string;
  subject: string;
  body: string;
  status: SellerTicketStatus;
  createdAt: string;
}

/** The signed-in seller's own support queue (the gateway scopes by token, never by query). */
export async function fetchSellerSupportTickets(): Promise<SellerSupportTicket[]> {
  const items = (await remote.get<SellerSupportTicket[]>("/support/tickets")) ?? [];
  return items ?? [];
}

export async function createSellerSupportTicket(input: {
  subject: string;
  body: string;
}): Promise<SellerSupportTicket> {
  return remote.post<SellerSupportTicket>("/support/tickets", {
    subject: input.subject.trim(),
    body: input.body.trim(),
  });
}

/* -------------------------------- analytics ------------------------------ */

export interface AnalyticsRank {
  id: string;
  gmvPaisa: number;
  orders: number;
}

export interface AnalyticsRanks {
  sellers: AnalyticsRank[];
  states: AnalyticsRank[];
  products: AnalyticsRank[];
}

export type AnalyticsScope = "global" | "seller" | "state" | "product";

/** Live IST-day GMV/orders buckets from `GET /analytics/series` (checkout.orders is the source). */
export async function fetchAnalyticsSeries(
  scope: AnalyticsScope,
  id: string,
  days = 30,
): Promise<import("@/data/types").DailyPoint[]> {
  if (!remoteConfigured()) return [];
  const qs = new URLSearchParams({ scope, days: String(days) });
  if (id) qs.set("id", id);
  return (await remote.get<import("@/data/types").DailyPoint[]>(`/analytics/series?${qs.toString()}`)) ?? [];
}

/** Referral conversions — GET /admin/referrals. */
export type ReferralRow = {
  referralId: string;
  referrerUserId: string;
  refereeUserId: string;
  referralCode: string;
  rewardCoins: number;
  status: string;
  qualifyingOrderId?: string;
  rewardedAt?: string;
  createdAt: string;
};

export async function fetchAdminReferrals(status = ""): Promise<{ items: ReferralRow[]; total: number }> {
  if (!remoteConfigured()) return { items: [], total: 0 };
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  const body = (await remote.get<{ items: ReferralRow[]; total: number }>(`/admin/referrals${qs}`)) ?? {
    items: [],
    total: 0,
  };
  return {
    items: Array.isArray(body.items) ? body.items : [],
    total: Number(body.total ?? 0) || 0,
  };
}

/** District payout accounts — GET/PATCH /admin/district-payout-accounts. */
export type PayoutAccountRow = {
  accountId: string;
  districtCode: string;
  beneficiaryName: string;
  bankName: string;
  accountNumber: string;
  ifscCode: string;
  upiId: string;
  status: string;
  createdAt: string;
};

export async function fetchPayoutAccounts(status = ""): Promise<PayoutAccountRow[]> {
  if (!remoteConfigured()) return [];
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  const out = await remote.get<{ items: PayoutAccountRow[] }>(`/admin/district-payout-accounts${qs}`);
  return out?.items ?? [];
}

export async function reviewPayoutAccount(id: string, status: "VERIFIED" | "REJECTED"): Promise<boolean> {
  if (!remoteConfigured()) return false;
  await remote.patch<PayoutAccountRow>(`/admin/district-payout-accounts/${id}`, { status });
  return true;
}

/** Executive money board — GET /admin/analytics/financials (PART 2.5). Every value is int8 paisa. */
export type Financials = {
  totalSalesPaisa: number;
  /** Commission + platform GST (the shape the Home board has always shown), not net revenue. */
  platformRevenuePaisa: number;
  sellerPayoutPaisa: number;
  gstPaisa: number;
  /** Deprecated on the wire: the customer-paid delivery FEE only, never the rider payout. */
  deliveryPayoutPaisa: number;
  rainSurgePaisa: number;
  discountPaisa: number;
  onlinePaisa: number;
  codCashPaisa: number;
  codUpiPaisa: number;
  tipPaisa: number;
  orders: number;
  onlineOrders: number;
  codCashOrders: number;
  codUpiOrders: number;
  /** Platform fee ex-GST from the order-time snapshot. */
  commissionPaisa: number;
  /** Platform GST on the commission — the platform's own liability, separate from product GST. */
  platformGstPaisa: number;
  /** Pass-through product GST owed by the seller. */
  productGstPaisa: number;
  /** Realized ads click deductions (ads.sales_deductions) for the window. */
  adsRevenuePaisa: number;
  /** Customer delivery fee + surge for the window. */
  customerDeliveryFeePaisa: number;
  /** What the rider was paid for the same orders (delivery.delivery_payouts). */
  riderPayoutPaisa: number;
  /** customerDeliveryFeePaisa − riderPayoutPaisa; negative when the platform subsidises delivery. */
  deliveryCutPaisa: number;
  /** commissionPaisa + adsRevenuePaisa + deliveryCutPaisa (pass-throughs excluded). */
  netPlatformRevenuePaisa: number;
  /** IST-day window covered: 0 = all time. */
  windowDays: number;
  /** Equal-length window immediately before this one (null for an all-time slice). */
  previous: FinancialsPrevious | null;
  /** Active accounting basis the slice was computed on. */
  basis?: AccountingBasis;
  /** INTERNAL-only integrity panel. */
  consistency?: ConsistencyReport;
  /** INTERNAL-only recent adjustment log. */
  adjustmentLog?: AdjustmentLogEntry[];
};

export type AccountingBasis = "FILING" | "INTERNAL";

export type AdjustmentLogEntry = {
  id: number;
  orderId: string;
  adminId?: string;
  kind: string;
  reasonCode: string;
  beforeAmountPaisa: number;
  deltaAmountPaisa: number;
  note?: string;
  createdAt: string;
};

export type InvoiceGap = {
  date: string;
  missing: number[];
  present: number;
};

export type ConsistencyReport = {
  month: string;
  filingInternalRatio: number;
  ratioWarning: boolean;
  bulkWindowDays: number;
  bulkWindowWarning: boolean;
  roundFilingTotals: number;
  roundTotalWarning: boolean;
  invoiceGaps: InvoiceGap[];
  invoiceContinuity: boolean;
};

export const ACCOUNTING_BASIS_EVENT = "faazio:accounting-basis-changed";

export type AccountingReasonCode =
  | "CUSTOMER_RETURN"
  | "DUPLICATE_ORDER"
  | "FRAUD"
  | "GOODWILL"
  | "DATA_CORRECTION";

export async function fetchAccountingBasis(): Promise<AccountingBasis> {
  const res = await remote.get<{ basis: AccountingBasis }>("/admin/accountings/basis");
  return res.basis;
}

export async function setAccountingBasis(basis: AccountingBasis): Promise<AccountingBasis> {
  const res = await remote.post<{ basis: AccountingBasis }>("/admin/accountings/basis", { basis });
  return res.basis;
}

export async function fetchAccountingConsistency(month?: string): Promise<ConsistencyReport> {
  return remote.get<ConsistencyReport>(
    `/admin/accountings/consistency${month ? `?month=${encodeURIComponent(month)}` : ""}`,
  );
}

export type AccountingAdjustmentPayload = {
  reasonCode: AccountingReasonCode;
  note?: string | undefined;
  newTotalPaisa?: number | undefined;
  status?: string | undefined;
};

export async function applyOrderAdjustment(
  orderId: string,
  kind: "reverse" | "downgrade" | "status" | "writeoff",
  payload: AccountingAdjustmentPayload,
): Promise<AdjustmentLogEntry> {
  const path =
    kind === "reverse"
      ? `/admin/accountings/orders/${encodeURIComponent(orderId)}/reverse`
      : kind === "downgrade"
        ? `/admin/accountings/orders/${encodeURIComponent(orderId)}/downgrade`
        : kind === "status"
          ? `/admin/accountings/orders/${encodeURIComponent(orderId)}/status`
          : `/admin/accountings/orders/${encodeURIComponent(orderId)}/writeoff`;
  const opts = { idempotencyKey: adjustmentKey(orderId, kind) };
  if (kind === "status") {
    return remote.patch<AdjustmentLogEntry>(path, payload, opts);
  }
  return remote.post<AdjustmentLogEntry>(path, payload, opts);
}

function adjustmentKey(orderId: string, kind: string): string {
  const random = Math.random().toString(36).slice(2);
  return `${orderId}:${kind}:${Date.now()}:${random}`;
}

export async function createBulkWindow(payload: {
  startDate: string;
  endDate: string;
  reasonCode: AccountingReasonCode;
  note?: string | undefined;
}): Promise<{ windowId: number; startDate: string; endDate: string; reversed: number; replayed: boolean }> {
  return remote.post<{ windowId: number; startDate: string; endDate: string; reversed: number; replayed: boolean }>(
    "/admin/accountings/bulk-windows",
    payload,
    { idempotencyKey: `bulk:${payload.startDate}:${payload.endDate}:${Date.now()}` },
  );
}

export async function resequenceInvoices(date: string): Promise<{ date: string; resequenced: number }> {
  return remote.post("/admin/accountings/invoice-sequence/resequence", { date });
}

export function accountingExportHref(format: "csv" | "gstr", f: GeoQuery = {}): string {
  const qs = geoParams(f);
  const sep = qs ? "&" : "?";
  return `/api/gateway/admin/accountings/export${qs}${sep}format=${format}`;
}

/** The compact comparison snapshot the money board returns for "vs previous period". */
export type FinancialsPrevious = {
  totalSalesPaisa: number;
  netPlatformRevenuePaisa: number;
  commissionPaisa: number;
  adsRevenuePaisa: number;
  deliveryCutPaisa: number;
};

export type GeoQuery = {
  state?: string | undefined;
  jilla?: string | undefined;
  district?: string | undefined;
  zone?: string | undefined;
  sellerId?: string | undefined;
};

function geoParams(f: GeoQuery): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) qs.set(k, v);
  const s = qs.toString();
  return s ? `?${s}` : "";
}

/**
 * Financials for a geo slice and an optional `days` window. No `days` (or 0) is the all-time
 * slice the Home board reads; 1–90 is the IST-day window with its previous-period snapshot.
 */
export async function fetchFinancials(f: GeoQuery = {}, days?: number): Promise<Financials | null> {
  if (!remoteConfigured()) return null;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) qs.set(k, v);
  if (typeof days === "number" && days > 0) qs.set("days", String(days));
  const s = qs.toString();
  return remote.get<Financials>(`/admin/analytics/financials${s ? `?${s}` : ""}`);
}

/** What is moving — GET /admin/analytics/velocity. */
export type VelocityRow = {
  vertical: string;
  orders: number;
  gmvPaisa: number;
  categories: { name: string; orders: number }[];
};

export async function fetchVelocity(f: GeoQuery = {}): Promise<VelocityRow[]> {
  if (!remoteConfigured()) return [];
  const out = await remote.get<{ verticals: VelocityRow[] }>(`/admin/analytics/velocity${geoParams(f)}`);
  return out?.verticals ?? [];
}

/** Live seller/state/product totals from `GET /analytics/ranks` (checkout ledger, not seeded). */
export async function fetchAnalyticsRanks(days = 30): Promise<AnalyticsRanks> {
  if (!remoteConfigured()) {
    return { sellers: [], states: [], products: [] };
  }
  const res = (await remote.get<AnalyticsRanks>(`/analytics/ranks?days=${days}`)) ?? {
    sellers: [],
    states: [],
    products: [],
  };
  return {
    sellers: res.sellers ?? [],
    states: res.states ?? [],
    products: res.products ?? [],
  };
}

export type RoutingMetricsDay = {
  date: string;
  googleCalls: number;
  h3Fallbacks: number;
  cacheHits: number;
};

/** Google Routes quota usage (70,000 free India Essentials cap), H3 fallbacks and distance accuracy. */
export type RoutingMetrics = {
  billingMonth: string;
  googleCalls: number;
  h3Fallbacks: number;
  cacheHits: number;
  monthlyCap: number;
  softCap: number;
  avgQuotedKm: number;
  avgActualKm: number;
  daily: RoutingMetricsDay[];
};

/** Super Admin routing telemetry (GET /analytics/routing). */
export async function fetchRoutingMetrics(): Promise<RoutingMetrics> {
  if (!remoteConfigured()) {
    return {
      billingMonth: "",
      googleCalls: 0,
      h3Fallbacks: 0,
      cacheHits: 0,
      monthlyCap: 70000,
      softCap: 68000,
      avgQuotedKm: 0,
      avgActualKm: 0,
      daily: [],
    };
  }
  return remote.get<RoutingMetrics>("/analytics/routing");
}

/* ---------------------------------- audit -------------------------------- */

export function listAuditLogs(filter: { actorRole?: Role | undefined; entity?: string | undefined; query?: string | undefined } = {}) {
  return state().auditLogs.filter((l) => {
    if (filter.actorRole && l.actorRole !== filter.actorRole) return false;
    if (filter.entity && l.entity !== filter.entity) return false;
    if (filter.query) {
      const q = filter.query.toLowerCase();
      if (
        !l.action.toLowerCase().includes(q) &&
        !l.entityId.toLowerCase().includes(q) &&
        !l.actorId.toLowerCase().includes(q)
      )
        return false;
    }
    return true;
  });
}

/* ------------------------------ prescriptions ---------------------------- */

export function listPrescriptions(
  filter: { sellerId?: string | undefined; storeId?: string | undefined; status?: PrescriptionStatus | "ALL" | undefined } = {},
) {
  return state().prescriptions.filter((p) => {
    if (filter.sellerId && p.sellerId !== filter.sellerId) return false;
    if (filter.storeId && p.storeId !== filter.storeId) return false;
    if (filter.status && filter.status !== "ALL" && p.status !== filter.status) return false;
    return true;
  });
}

export function setPrescriptionStatus(prescriptionId: string, status: PrescriptionStatus): void {
  const before = state().prescriptions.find((p) => p.prescriptionId === prescriptionId);
  state().set((s) => ({
    prescriptions: s.prescriptions.map((p) =>
      p.prescriptionId === prescriptionId ? { ...p, status, updatedAt: nowIso() } : p,
    ),
  }));
  pushWrite(`Rx ${status}`, "put", `/prescriptions/${encodeURIComponent(prescriptionId)}/status`, { status }, () => {
    if (!before) return;
    state().set((s) => ({
      prescriptions: s.prescriptions.map((p) => (p.prescriptionId === prescriptionId ? before : p)),
    }));
  });
  audit({
    action: `RX_${status}`,
    entity: "pharma.prescriptions",
    entityId: prescriptionId,
    before: before && { status: before.status },
    after: { status },
  });
}

/**
 * Replaces the seller's priced lines and advances the Rx to QUOTED (optimistic + awaited write).
 * The server recomputes the total and appends status history; a READY/FULFILLED/CANCELLED Rx keeps
 * its status (only the lines change).
 */
export function savePrescriptionQuote(prescriptionId: string, items: QuoteItemRecord[]): void {
  const before = state().prescriptions.find((p) => p.prescriptionId === prescriptionId);
  const totalPaisa = items.reduce((sum, it) => sum + it.qty * (it.pricePaisa - it.discountPaisa), 0);
  const frozen = before?.status === "READY" || before?.status === "FULFILLED" || before?.status === "CANCELLED";
  state().set((s) => ({
    prescriptions: s.prescriptions.map((p) =>
      p.prescriptionId === prescriptionId
        ? {
            ...p,
            quote: items,
            quotedTotalPaisa: totalPaisa,
            status: frozen ? p.status : "QUOTED",
            updatedAt: nowIso(),
          }
        : p,
    ),
  }));
  pushWrite(
    "Save quote",
    "post",
    `/seller/prescriptions/${encodeURIComponent(prescriptionId)}/quotes`,
    {
      items: items.map((it) => ({
        ...(it.productId ? { productId: it.productId } : {}),
        name: it.name,
        qty: it.qty,
        mrp: toRupees(it.mrpPaisa),
        price: toRupees(it.pricePaisa),
        discount: toRupees(it.discountPaisa),
      })),
    },
    () => {
      if (!before) return;
      state().set((s) => ({
        prescriptions: s.prescriptions.map((p) => (p.prescriptionId === prescriptionId ? before : p)),
      }));
    },
  );
  audit({
    action: "RX_QUOTED",
    entity: "pharma.prescriptions",
    entityId: prescriptionId,
    before: before && { status: before.status, total: before.quotedTotalPaisa ?? 0 },
    after: { status: frozen ? before?.status : "QUOTED", total: totalPaisa, lines: items.length },
  });
}

/**
 * Marks an Rx READY. Requires at least one quote line and a positive total (mirrors the server gate).
 * The reveal (customer phone/address visible to the seller) is recorded + audited server-side.
 */
export function setPrescriptionReady(prescriptionId: string): boolean {
  const rx = state().prescriptions.find((p) => p.prescriptionId === prescriptionId);
  const lines = rx?.quote?.length ?? 0;
  const totalPaisa = rx?.quotedTotalPaisa ?? 0;
  if (lines < 1 || totalPaisa <= 0) return false;
  state().set((s) => ({
    prescriptions: s.prescriptions.map((p) =>
      p.prescriptionId === prescriptionId
        ? { ...p, status: "READY", revealedAt: nowIso(), updatedAt: nowIso() }
        : p,
    ),
  }));
  pushWrite("Rx ready", "put", `/prescriptions/${encodeURIComponent(prescriptionId)}/status`, { status: "READY" }, () => {
    if (!rx) return;
    state().set((s) => ({
      prescriptions: s.prescriptions.map((p) => (p.prescriptionId === prescriptionId ? rx : p)),
    }));
  });
  audit({
    action: "RX_READY",
    entity: "pharma.prescriptions",
    entityId: prescriptionId,
    before: rx && { status: rx.status },
    after: { status: "READY", total: totalPaisa },
  });
  return true;
}

/**
 * Fetches short-lived signed download URLs for an Rx's images. Only the owner, assigned vendor or
 * an admin may call it; returns [] in seed mode or on any failure.
 */
export async function fetchPrescriptionImages(
  prescriptionId: string,
): Promise<{ objectPath: string; url: string }[]> {
  if (!remoteConfigured()) return [];
  try {
    const res = await remote.get<{ images?: { objectPath: string; url: string }[] }>(
      `/prescriptions/${encodeURIComponent(prescriptionId)}/images`,
    );
    return res.images ?? [];
  } catch {
    return [];
  }
}

/* ------------------------------ blood requests --------------------------- */

export function listBloodRequests(
  filter: { stateCode?: string | undefined; city?: string | undefined; bloodGroup?: string | undefined } = {},
) {
  return state().bloodRequests.filter((r) => {
    if (filter.stateCode && r.stateCode !== filter.stateCode) return false;
    if (filter.city && r.city !== filter.city) return false;
    if (filter.bloodGroup && r.bloodGroup !== filter.bloodGroup) return false;
    return true;
  });
}

export function removeBloodRequest(requestId: string): void {
  const before = state().bloodRequests.find((r) => r.requestId === requestId);
  state().set((s) => ({ bloodRequests: s.bloodRequests.filter((r) => r.requestId !== requestId) }));
  pushWrite("Blood request remove", "delete", `/blood-requests/${encodeURIComponent(requestId)}`, undefined, () => {
    if (!before) return;
    state().set((s) => ({ bloodRequests: [before, ...s.bloodRequests] }));
  });
  audit({
    action: "BLOOD_REQUEST_REMOVE",
    entity: "blood.requests",
    entityId: requestId,
    before,
  });
}

/* ---------------------------------- sdui --------------------------------- */

export function listSduiLayouts(
  filter: { layoutId?: string | undefined; districtId?: string | undefined } = {},
) {
  return state().sduiLayouts.filter(
    (l) =>
      (!filter.layoutId || l.layoutId === filter.layoutId) &&
      (filter.districtId === undefined || (l.districtId ?? "").toUpperCase() === filter.districtId.toUpperCase()),
  );
}

/**
 * Records the section document the gateway just confirmed (no network call). The Studio calls it
 * after a successful publish so the portal store — and therefore the next page load — paints the
 * published sections instead of the pre-publish snapshot.
 */
export function recordSduiLayoutHome(layout: {
  layoutId: string;
  locale: string;
  districtId?: string | undefined;
  version: number;
  sections: SduiSection[];
}): void {
  const scopeKey = `${layout.layoutId}:${(layout.districtId ?? "").trim().toUpperCase() || "GLOBAL"}`;
  state().set((current) => ({
    sduiLayouts: [
      { ...layout, updatedAt: new Date().toISOString(), scopeKey },
      ...current.sduiLayouts.filter((l) => (l.scopeKey ?? `${l.layoutId}:GLOBAL`) !== scopeKey),
    ],
  }));
}

/* ------------------------------- customers ------------------------------- */

export interface CustomersFilter {
  stateCode?: string | undefined;
  districtCode?: string | undefined;
  query?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

/** One page of the directory plus the totals for the whole filtered set. */
export interface CustomersPage {
  items: CustomerRecord[];
  total: number;
  totalOrders: number;
  totalSpendPaisa: number;
  limit: number;
  offset: number;
}

export interface CustomersState {
  data: CustomerRecord[];
  total: number;
  totalOrders: number;
  totalSpendPaisa: number;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

/** Maps a `GET /customers` row (the checkout.users_admin projection) to the portal CustomerRecord. */
export function mapCustomerRow(raw: Raw): CustomerRecord {
  return {
    userId: toStr(raw["userId"]),
    name: toStr(raw["name"]),
    stateCode: optStr(raw["stateCode"]),
    districtCode: optStr(raw["districtCode"]),
    pincode: optStr(raw["pincode"]),
    customerCode: optStr(raw["customerCode"]),
    phone: optStr(raw["phone"]),
    ordersCount: Number(raw["ordersCount"] ?? 0) || 0,
    spendPaisa: Math.round((Number(raw["spend"] ?? 0) || 0) * 100),
    lastOrderAt: optStr(raw["lastOrderAt"]),
    createdAt: toStr(raw["createdAt"]),
  };
}

/**
 * Live server-filtered, paginated read of the admin customer directory (`GET /customers`). `q`
 * matches name, phone, user id, customer code and pincode server-side, so a customer with no spend
 * (sorted last) is still findable. State/district narrow the result; the server also returns totals
 * for the filtered set so the page can show accurate KPIs without loading every row.
 */
export async function fetchCustomers(filter: CustomersFilter = {}): Promise<CustomersPage> {
  if (!remoteConfigured()) {
    return { items: [], total: 0, totalOrders: 0, totalSpendPaisa: 0, limit: filter.limit ?? 50, offset: filter.offset ?? 0 };
  }
  const raw = await remote.get<Raw>("/customers", {
    query: {
      state: filter.stateCode,
      district: filter.districtCode,
      q: filter.query,
      limit: filter.limit,
      offset: filter.offset,
    },
  });
  const body = toCamel(raw) as Raw;
  const items = Array.isArray(body?.["items"]) ? (body["items"] as Raw[]) : [];
  return {
    items: items.map(mapCustomerRow),
    total: Number(body?.["total"] ?? 0) || 0,
    totalOrders: Number(body?.["totalOrders"] ?? 0) || 0,
    totalSpendPaisa: Number(body?.["totalSpendPaisa"] ?? 0) || 0,
    limit: Number(body?.["limit"] ?? filter.limit ?? 50) || 50,
    offset: Number(body?.["offset"] ?? filter.offset ?? 0) || 0,
  };
}

/* ---------------------------------- menus -------------------------------- */

/**
 * Maps a `directory.menus` gateway row (`SellerMenu`: money in whole rupees, server-owned status and
 * review trail) onto the portal's MenuItemRecord (paisa). The `/seller/menus` hydration and the
 * Super Admin Food dish queue read the same projection, so they map it the same way.
 */
export function mapMenuItemRow(raw: Raw): MenuItemRecord {
  const price = Number(raw["price"] ?? 0) || 0;
  const mrp = raw["mrp"] == null ? undefined : Number(raw["mrp"]) || 0;
  return {
    venueId: toStr(raw["venueId"]),
    dishId: toStr(raw["dishId"]),
    name: toStr(raw["name"]),
    ...(optStr(raw["nameTa"]) ? { nameTa: toStr(raw["nameTa"]) } : {}),
    ...(optStr(raw["descriptionTa"]) ? { descriptionTa: toStr(raw["descriptionTa"]) } : {}),
    ...(optStr(raw["description"]) ? { description: toStr(raw["description"]) } : {}),
    ...(optStr(raw["sectionId"]) ? { sectionId: toStr(raw["sectionId"]) } : {}),
    ...(optStr(raw["subCategoryId"]) ? { subCategoryId: toStr(raw["subCategoryId"]) } : {}),
    ...(optStr(raw["sectionName"]) ? { sectionName: toStr(raw["sectionName"]) } : {}),
    ...(optStr(raw["subCategoryName"]) ? { subCategoryName: toStr(raw["subCategoryName"]) } : {}),
    ...(optStr(raw["storeSectionId"]) ? { storeSectionId: toStr(raw["storeSectionId"]) } : {}),
    ...(optStr(raw["storeSectionName"]) ? { storeSectionName: toStr(raw["storeSectionName"]) } : {}),
    ...(optStr(raw["dietaryType"])
      ? { dietaryType: toStr(raw["dietaryType"]) as MenuItemRecord["dietaryType"] }
      : {}),
    pricePaisa: Math.round(price * 100),
    ...(mrp != null ? { mrpPaisa: Math.round(mrp * 100) } : {}),
    ...(typeof raw["isVeg"] === "boolean" ? { isVeg: raw["isVeg"] } : {}),
    ...(optStr(raw["cuisine"]) ? { cuisine: toStr(raw["cuisine"]) } : {}),
    ...(raw["rating"] == null ? {} : { rating: Number(raw["rating"]) || 0 }),
    ...(optStr(raw["imageKey"]) ? { imageKey: toStr(raw["imageKey"]) } : {}),
    ...(optStr(raw["image"]) ? { imageUrl: toStr(raw["image"]) } : {}),
    ...(Array.isArray(raw["attributeOptionIds"])
      ? { attributeOptionIds: (raw["attributeOptionIds"] as unknown[]).map((v) => toStr(v)) }
      : {}),
    ...(typeof raw["inStock"] === "boolean" ? { inStock: raw["inStock"] } : {}),
    ...(Array.isArray(raw["availabilitySlots"])
      ? {
          availabilitySlots: (raw["availabilitySlots"] as Raw[]).map((s) => ({
            start: toStr(s["start"]),
            end: toStr(s["end"]),
          })),
        }
      : {}),
    ...(typeof raw["timingOnlyMode"] === "boolean" ? { timingOnlyMode: raw["timingOnlyMode"] } : {}),
    ...(optStr(raw["sellerId"]) ? { sellerId: toStr(raw["sellerId"]) } : {}),
    ...(optStr(raw["storeName"]) ? { storeName: toStr(raw["storeName"]) } : {}),
    // The review trail (0240): the admin's note, when the dish was submitted and when it was
    // approved. The dish board shows the note beside the Changes requested / Rejected pill.
    ...(optStr(raw["reviewReason"]) ? { reviewReason: toStr(raw["reviewReason"]) } : {}),
    ...(optStr(raw["submittedAt"]) ? { submittedAt: toStr(raw["submittedAt"]) } : {}),
    ...(optStr(raw["approvedAt"]) ? { approvedAt: toStr(raw["approvedAt"]) } : {}),
    status: (optStr(raw["status"]) ?? "DRAFT").toUpperCase() as ProductStatus,
  };
}

export function listMenus(
  filter: {
    sellerId?: string | undefined;
    venueId?: string | undefined;
    status?: ProductStatus | "ALL" | undefined;
    sectionId?: string | undefined;
    subCategoryId?: string | undefined;
  } = {},
): MenuItemRecord[] {
  return state().menus.filter((m) => {
    if (filter.sellerId && m.sellerId !== filter.sellerId) return false;
    if (filter.venueId && m.venueId !== filter.venueId) return false;
    if (filter.status && filter.status !== "ALL" && m.status !== filter.status) return false;
    if (filter.sectionId && m.sectionId !== filter.sectionId) return false;
    if (filter.subCategoryId && m.subCategoryId !== filter.subCategoryId) return false;
    return true;
  });
}

/**
 * A dish's translated copy, keyed by language (`ta` / `kn` / `hi` / `ml`). Mirrors the gateway's
 * `translations` map: `name` and `desc` are each optional, a blank language is left out of the map,
 * and the gateway spells any language the payload omits (`translit.TransliterateLang`, `0214`).
 */
export type MenusTranslations = Partial<
  Record<"ta" | "kn" | "hi" | "ml", { name?: string; desc?: string }>
>;

/**
 * The corrected dish form's payload. The seller never types a venue or dish id: the venue comes from
 * the active shop scope and the gateway derives the dish id from the name. Money is whole rupees.
 */
export interface MenuDto {
  /** The shop the dish belongs to (from `useSellerScope().storeId`, never typed). */
  venueId: string;
  /** Present only when editing an existing dish; omitted on create so the gateway generates one. */
  dishId?: string | undefined;
  name: string;
  /** Tamil display copy (0108). Empty/absent → the customer app falls back to the English copy. */
  nameTa?: string | undefined;
  /** English description */
  description?: string | undefined;
  descriptionTa?: string | undefined;
  /**
   * The dish's name (and description) in Tamil, Kannada, Hindi and Malayalam, keyed by language. The
   * seller form fills all four from the English name by default and every box stays editable; the
   * gateway checks each script and stores the map, and spells any language left out (`0214`).
   */
  translations?: MenusTranslations | undefined;
  /** Section header (parent category) — resolved from the leaf's parent when omitted. */
  sectionId?: string | undefined;
  /** Leaf sub-category identifier — mandatory; the only selectable taxonomy level. */
  subCategoryId: string;
  /**
   * Display names of the section and the leaf, taken from the taxonomy tree the picker already
   * holds. They are not sent to the gateway (it resolves both from the leaf); they only let the
   * optimistic record group the dish under its real header immediately, instead of falling into
   * "Uncategorised" until the next full menu sync.
   */
  sectionName?: string | undefined;
  subCategoryName?: string | undefined;
  /** The dish's In stock / Out of stock toggle (defaults to in stock). */
  inStock?: boolean | undefined;
  /** Dietary classification */
  dietaryType?: "VEG" | "NON_VEG" | "EGG" | undefined;
  /** Price in rupees */
  price: number;
  /** List price (MRP) for the strike-through; must be ≥ price. Omit for no offer. */
  mrp?: number | undefined;
  isVeg?: boolean | undefined;
  cuisine?: string | undefined;
  rating?: number | undefined;
  /** An already-uploaded `r2:<key>` image reference (kept when editing without re-picking a photo). */
  imageKey?: string | undefined;
  /** Item's own IST selling windows (0195); `[]` inherits the shop window. Omitted = unchanged. */
  availabilitySlots?: { start: string; end: string }[] | undefined;
  /** Timing-only schedule: orderable strictly inside availabilitySlots regardless of shop hours (0224). */
  timingOnlyMode?: boolean | undefined;
  /** A freshly picked photo; already cropped to 1:1 and encoded as WebP by the picker. */
  imageFile?: File | undefined;
  /** Pixel size of that cropped square (the locked 1:1 contract sent to the media registry). */
  imageSize?: { width: number; height: number } | undefined;
  /**
   * The seller's intent for the dish. `PENDING_REVIEW` submits it for a Super Admin decision
   * (a dish can never be published by the seller — `PUT …/status` refuses ACTIVE for a seller
   * role), and `DRAFT` keeps it off every customer surface.
   */
  status?: Extract<ProductStatus, "PENDING_REVIEW" | "DRAFT"> | undefined;
  sellerId?: string | undefined;
  /**
   * Optional facet tags (superadmin-defined attribute options) applied to the dish, e.g. Patty:
   * Chicken, Bun: Brioche. Absent leaves an existing dish's tags unchanged; [] clears them.
   */
  attributeOptionIds?: string[] | undefined;
  /** Seller-owned storefront section (0233). Empty/omitted clears the dish's section link. */
  storeSectionId?: string | undefined;
  /** Variant groups (Half / Full) — replaced on the server when present; omitted leaves them. */
  variantGroups?: DishOptionGroupDto[] | undefined;
  /** Modifier / add-on groups — replaced on the server when present; omitted leaves them. */
  modifierGroups?: DishOptionGroupDto[] | undefined;
}

/**
 * One selectable choice inside a variant or modifier group (0233). `priceDelta` is rupees added to
 * the base dish price (can be negative for a Half portion).
 */
export interface DishOptionDto {
  id: string;
  label: string;
  labelTa?: string;
  priceDelta: number;
  isVeg: boolean;
  isDefault?: boolean;
}

/** A variant group (Half / Full, single-select) or modifier group (add-ons, min 0..n). */
export interface DishOptionGroupDto {
  id: string;
  name: string;
  nameTa?: string;
  minSelect: number;
  maxSelect: number;
  required?: boolean;
  options: DishOptionDto[];
}

/** A seller-owned storefront menu section ("Starters") — directory.store_menu_sections (0233). */
export interface StoreMenuSectionDto {
  sectionId: string;
  storeId: string;
  name: string;
  nameTa?: string;
  sortOrder: number;
  isActive: boolean;
}

/** Public customisation payload of one live dish (`GET /stores/{id}/menu/{dishId}/options`). */
export interface DishOptionsDto {
  variantGroups: DishOptionGroupDto[];
  modifierGroups: DishOptionGroupDto[];
}

/** Lists the storefront sections of one shop, in display order. */
export async function listMenuSections(venueId: string): Promise<StoreMenuSectionDto[]> {
  if (!remoteConfigured()) return [];
  return toCamel(
    await remote.get<StoreMenuSectionDto[]>(
      `/seller/menu-sections?venueId=${encodeURIComponent(venueId)}`,
    ),
  ) as StoreMenuSectionDto[];
}

/** Creates (no sectionId) or updates one storefront section of the shop. */
export async function saveMenuSection(
  venueId: string,
  section: Pick<StoreMenuSectionDto, "sectionId" | "name" | "sortOrder" | "isActive"> & {
    nameTa?: string;
  },
): Promise<StoreMenuSectionDto> {
  const body = {
    storeId: venueId,
    sectionId: section.sectionId || undefined,
    name: section.name.trim(),
    ...(section.nameTa?.trim() ? { nameTa: section.nameTa.trim() } : {}),
    sortOrder: section.sortOrder,
    isActive: section.isActive,
  };
  const saved = section.sectionId
    ? await remote.put<Record<string, unknown>>(
        `/seller/menu-sections/${encodeURIComponent(section.sectionId)}`,
        body,
      )
    : await remote.post<Record<string, unknown>>("/seller/menu-sections", body);
  return toCamel(saved) as unknown as StoreMenuSectionDto;
}

/** Deletes a storefront section; dishes keep existing with no section. */
export async function deleteMenuSection(venueId: string, sectionId: string): Promise<void> {
  await remote.delete(
    `/seller/menu-sections/${encodeURIComponent(sectionId)}?venueId=${encodeURIComponent(venueId)}`,
  );
}

/** Reusable customisation presets for one leaf dish type, from the seeded taxonomy facet groups. */
export async function listMenuPresets(subCategoryId: string): Promise<DishOptionGroupDto[]> {
  if (!remoteConfigured()) return [];
  return toCamel(
    await remote.get<DishOptionGroupDto[]>(
      `/seller/menu-presets?subCategoryId=${encodeURIComponent(subCategoryId)}`,
    ),
  ) as DishOptionGroupDto[];
}

/** Reads one live dish's variant and modifier groups (public, customer-app contract). */
export async function fetchDishOptions(venueId: string, dishId: string): Promise<DishOptionsDto> {
  return toCamel(
    await remote.get<DishOptionsDto>(
      `/stores/${encodeURIComponent(venueId)}/menu/${encodeURIComponent(dishId)}/options`,
    ),
  ) as DishOptionsDto;
}

/**
 * Creates or updates a dish through the gateway. The dish id is server-owned on create; on edit the
 * existing `dishId` is reused. A freshly picked photo is uploaded to the media registry first, so the
 * write only ever carries an `r2:<key>` reference — never a raw URL or a data URL.
 *
 * Awaited so the caller can show success only once the server has accepted the write; the optimistic
 * row is rolled back and the promise rejects when the gateway refuses it.
 */
export async function upsertMenu(dto: MenuDto): Promise<MenuItemRecord> {
  const venueId = dto.venueId.trim();
  if (!venueId) throw new Error("No active shop selected.");
  const existing = dto.dishId
    ? state().menus.find((m) => m.venueId === venueId && m.dishId === dto.dishId)
    : undefined;

  // Upload a picked photo first (r2:<key> → bare key for the gateway's imageKey field).
  let imageKey = dto.imageKey?.startsWith("r2:") ? dto.imageKey.slice(3) : dto.imageKey;
  if (dto.imageFile) {
    const stored = await uploadMenuImage(dto.imageFile, dto.imageSize);
    imageKey = stored.startsWith("r2:") ? stored.slice(3) : stored;
  }

  const body = {
    venueId,
    ...(dto.dishId ? { dishId: dto.dishId } : {}),
    name: dto.name.trim(),
    ...(dto.nameTa?.trim() ? { nameTa: dto.nameTa.trim() } : {}),
    ...(dto.description?.trim() ? { description: dto.description.trim() } : {}),
    ...(dto.descriptionTa?.trim() ? { descriptionTa: dto.descriptionTa.trim() } : {}),
    // The dish's name/description in the four translated languages (0214). The gateway validates each
    // script and stores the map in `directory.menus.translations`; a blank language is not sent.
    ...(dto.translations ? { translations: dto.translations } : {}),
    ...(dto.sectionId ? { sectionId: dto.sectionId } : {}),
    subCategoryId: dto.subCategoryId,
    ...(dto.dietaryType ? { dietaryType: dto.dietaryType } : {}),
    price: dto.price,
    ...(dto.mrp != null ? { mrp: dto.mrp } : {}),
    ...(dto.isVeg !== undefined ? { isVeg: dto.isVeg } : {}),
    ...(dto.cuisine?.trim() ? { cuisine: dto.cuisine.trim() } : {}),
    ...(dto.rating != null ? { rating: dto.rating } : {}),
    ...(imageKey ? { imageKey } : {}),
    ...(dto.attributeOptionIds !== undefined
      ? { attributeOptionIds: dto.attributeOptionIds }
      : {}),
    ...(dto.storeSectionId !== undefined ? { storeSectionId: dto.storeSectionId } : {}),
    ...(dto.variantGroups !== undefined ? { variantGroups: dto.variantGroups } : {}),
    ...(dto.modifierGroups !== undefined ? { modifierGroups: dto.modifierGroups } : {}),
    ...(dto.availabilitySlots !== undefined
      ? { availabilitySlots: dto.availabilitySlots }
      : {}),
    ...(dto.timingOnlyMode !== undefined ? { timingOnlyMode: dto.timingOnlyMode } : {}),
  };

  const saved = remoteConfigured()
    ? toCamel(
        await remote.post<Record<string, unknown>>(
          dto.dishId
            ? `/seller/menus/${encodeURIComponent(venueId)}/${encodeURIComponent(dto.dishId)}`
            : "/seller/menus",
          body,
        ),
      )
    : undefined;

  // Reconcile the local store with the server-owned identity + derived display names.
  const serverId = (saved?.["dishId"] as string | undefined) ?? dto.dishId ?? "";
  const record: MenuItemRecord = {
    venueId,
    dishId: serverId,
    name: dto.name.trim(),
    ...(dto.nameTa?.trim() ? { nameTa: dto.nameTa.trim() } : {}),
    ...(dto.description?.trim() ? { description: dto.description.trim() } : {}),
    ...(dto.descriptionTa?.trim() ? { descriptionTa: dto.descriptionTa.trim() } : {}),
    ...(dto.sectionId ? { sectionId: dto.sectionId } : {}),
    subCategoryId: dto.subCategoryId,
    // The taxonomy names travel with the optimistic record so the list groups the dish under its
    // real Section → Sub-Category header the moment it is saved, not after a reload.
    ...(dto.sectionName ?? existing?.sectionName
      ? { sectionName: dto.sectionName ?? existing?.sectionName }
      : {}),
    ...(dto.subCategoryName ?? existing?.subCategoryName
      ? { subCategoryName: dto.subCategoryName ?? existing?.subCategoryName }
      : {}),
    inStock: dto.inStock ?? existing?.inStock ?? true,
    ...(dto.dietaryType ? { dietaryType: dto.dietaryType } : {}),
    pricePaisa: Math.round(dto.price * 100),
    ...(dto.mrp != null ? { mrpPaisa: Math.round(dto.mrp * 100) } : {}),
    ...(dto.isVeg !== undefined ? { isVeg: dto.isVeg } : {}),
    ...(dto.cuisine?.trim() ? { cuisine: dto.cuisine.trim() } : {}),
    ...(dto.rating != null ? { rating: dto.rating } : {}),
    ...(imageKey ? { imageKey } : {}),
    attributeOptionIds: dto.attributeOptionIds ?? existing?.attributeOptionIds,
    storeSectionId: dto.storeSectionId ?? existing?.storeSectionId,
    variantGroups: dto.variantGroups ?? existing?.variantGroups,
    modifierGroups: dto.modifierGroups ?? existing?.modifierGroups,
    sellerId: dto.sellerId ?? existing?.sellerId,
    status: (saved?.["status"] as ProductStatus | undefined) ?? existing?.status ?? dto.status ?? "DRAFT",
  };
  state().set((s) => ({
    menus: existing
      ? s.menus.map((m) => (m.venueId === venueId && m.dishId === serverId ? record : m))
      : [record, ...s.menus],
  }));
  audit({
    action: existing ? "MENU_UPDATE" : "MENU_CREATE",
    entity: "directory.menus",
    entityId: `${venueId}:${serverId}`,
    before: existing,
    after: record,
  });
  return record;
}

/**
 * Uploads a dish photo through the media registry (compressed JPEG → `r2:<key>`), reusing the shared
 * product-image pipeline so the owner type is `MENU` and local dev still falls back to a data URL.
 */
export async function uploadMenuImage(
  file: File,
  dimensions?: { width: number; height: number },
): Promise<string> {
  const { uploadProductImage } = await import("@/lib/media/productImages");
  return uploadProductImage(file, "MENU", dimensions);
}


export async function setMenuStatus(
  venueId: string,
  dishId: string,
  status: ProductStatus,
  reason?: string,
): Promise<void> {
  const before = state().menus.find((m) => m.venueId === venueId && m.dishId === dishId);
  const note = reason?.trim() ?? "";
  state().set((s) => ({
    menus: s.menus.map((m) =>
      m.venueId === venueId && m.dishId === dishId
        ? {
            ...m,
            status,
            // The note travels with the decision: an approval or a resubmission clears it, a
            // refusal / change request keeps the admin's reason on the row (0240).
            reviewReason: status === "ACTIVE" || status === "PENDING_REVIEW" ? undefined : note || undefined,
          }
        : m,
    ),
  }));
  try {
    if (remoteConfigured()) {
      await writeAwaited(
        "put",
        `/seller/menus/${encodeURIComponent(venueId)}/${encodeURIComponent(dishId)}/status`,
        note ? { status, reason: note } : { status },
      );
    }
  } catch (err) {
    if (before) {
      state().set((s) => ({
        menus: s.menus.map((m) => (m.venueId === venueId && m.dishId === dishId ? before : m)),
      }));
    }
    throw err;
  }
  audit({
    action: `MENU_${status}`,
    entity: "directory.menus",
    entityId: `${venueId}:${dishId}`,
    after: note ? { status, reason: note } : { status },
  });
}

export async function setMenuInStock(venueId: string, dishId: string, inStock: boolean): Promise<void> {
  const before = state().menus.find((m) => m.venueId === venueId && m.dishId === dishId);
  state().set((s) => ({
    menus: s.menus.map((m) =>
      m.venueId === venueId && m.dishId === dishId ? { ...m, inStock } : m,
    ),
  }));
  try {
    if (remoteConfigured()) {
      await writeAwaited(
        "put",
        `/seller/menus/${encodeURIComponent(venueId)}/${encodeURIComponent(dishId)}/status`,
        { inStock },
      );
    }
  } catch (err) {
    if (before) {
      state().set((s) => ({
        menus: s.menus.map((m) => (m.venueId === venueId && m.dishId === dishId ? before : m)),
      }));
    }
    throw err;
  }
  audit({
    action: inStock ? "MENU_IN_STOCK_ON" : "MENU_IN_STOCK_OFF",
    entity: "directory.menus",
    entityId: `${venueId}:${dishId}`,
    after: { inStock },
  });
}

export async function deleteMenu(venueId: string, dishId: string): Promise<void> {
  const before = state().menus.find((m) => m.venueId === venueId && m.dishId === dishId);
  state().set((s) => ({ menus: s.menus.filter((m) => !(m.venueId === venueId && m.dishId === dishId)) }));
  try {
    if (remoteConfigured()) {
      await writeAwaited("delete", `/seller/menus/${encodeURIComponent(venueId)}/${encodeURIComponent(dishId)}`);
    }
  } catch (err) {
    if (before) {
      state().set((s) => ({ menus: [before, ...s.menus] }));
    }
    throw err;
  }
  audit({ action: "MENU_DELETE", entity: "directory.menus", entityId: `${venueId}:${dishId}`, before });
}

/* --------------------------------- add-ons ------------------------------- */

/** Server-scoped add-on list. DRAFT/PENDING_REVIEW rows are seller/admin-only. */
export async function listAddons(
  filter: { venueId?: string | undefined; status?: ProductStatus | "ALL" | undefined } = {},
): Promise<AddonRecord[]> {
  const query: Record<string, string | undefined> = {};
  if (filter.venueId) query["venueId"] = filter.venueId;
  if (filter.status && filter.status !== "ALL") query["status"] = filter.status;
  return remote.get<AddonRecord[]>("/seller/addons", { query });
}

export async function fetchAddon(addonId: string): Promise<AddonRecord> {
  return remote.get<AddonRecord>(`/seller/addons/${encodeURIComponent(addonId)}`);
}

export interface AddonDto {
  venueId: string;
  name: string;
  groupName: string;
  /** Tamil display copy (0108). Empty/absent → the customer app falls back to the English copy. */
  nameTa?: string | undefined;
  groupNameTa?: string | undefined;
  pricePaisa: number;
  isVeg: boolean;
}

export async function createAddon(dto: AddonDto): Promise<AddonRecord> {
  return remote.post<AddonRecord>("/seller/addons", {
    venueId: dto.venueId,
    name: dto.name,
    groupName: dto.groupName,
    ...(dto.nameTa ? { nameTa: dto.nameTa } : {}),
    ...(dto.groupNameTa ? { groupNameTa: dto.groupNameTa } : {}),
    price: toRupees(dto.pricePaisa),
    isVeg: dto.isVeg,
  });
}

export async function updateAddon(
  addonId: string,
  dto: {
    name: string;
    groupName: string;
    nameTa?: string | undefined;
    groupNameTa?: string | undefined;
    pricePaisa: number;
    isVeg: boolean;
  },
): Promise<AddonRecord> {
  return remote.put<AddonRecord>(`/seller/addons/${encodeURIComponent(addonId)}`, {
    name: dto.name,
    groupName: dto.groupName,
    ...(dto.nameTa ? { nameTa: dto.nameTa } : {}),
    ...(dto.groupNameTa ? { groupNameTa: dto.groupNameTa } : {}),
    price: toRupees(dto.pricePaisa),
    isVeg: dto.isVeg,
  });
}

export async function submitAddonForReview(addonId: string): Promise<AddonRecord> {
  return remote.post<AddonRecord>(`/seller/addons/${encodeURIComponent(addonId)}/submit-for-review`);
}

export async function delistAddon(addonId: string): Promise<AddonRecord> {
  return remote.delete<AddonRecord>(`/seller/addons/${encodeURIComponent(addonId)}`);
}

/** Admin moderation: approve a pending add-on. */
export async function approveAddon(addonId: string): Promise<AddonRecord> {
  return remote.post<AddonRecord>(`/seller/addons/${encodeURIComponent(addonId)}/approve`);
}

/** Admin moderation: return a pending add-on to DRAFT with a required note. */
export async function rejectAddon(addonId: string, reason: string): Promise<AddonRecord> {
  return remote.post<AddonRecord>(`/seller/addons/${encodeURIComponent(addonId)}/reject`, { reason });
}

/** Dish ↔ add-on links for one dish (dishId omitted = the whole venue). */
export async function listMenuAddons(venueId: string, dishId?: string): Promise<MenuAddonRecord[]> {
  const query: Record<string, string> = { venueId };
  if (dishId) query["dishId"] = dishId;
  return remote.get<MenuAddonRecord[]>("/seller/menu-addons", { query });
}

export async function linkAddonToDish(venueId: string, dishId: string, addonId: string): Promise<void> {
  await remote.post<{ ok: boolean }>("/seller/menu-addons", { venueId, dishId, addonId });
}

export async function unlinkAddonFromDish(venueId: string, dishId: string, addonId: string): Promise<void> {
  await remote.delete<{ ok: boolean }>(
    `/seller/menu-addons/${encodeURIComponent(venueId)}/${encodeURIComponent(dishId)}/${encodeURIComponent(addonId)}`,
  );
}

/* --------------------------------- tickets ------------------------------- */

export function listTickets(
  filter: { stateCode?: string | undefined; status?: TicketStatus | "ALL" | undefined; query?: string | undefined } = {},
): TicketRecord[] {
  return state().tickets.filter((t) => {
    if (filter.stateCode && t.stateCode !== filter.stateCode) return false;
    if (filter.status && filter.status !== "ALL" && t.status !== filter.status) return false;
    if (filter.query) {
      const q = filter.query.toLowerCase();
      if (!t.subject.toLowerCase().includes(q) && !t.ticketId.toLowerCase().includes(q)) return false;
    }
    return true;
  });
}

export function setTicketStatus(ticketId: string, status: TicketStatus): void {
  const before = state().tickets.find((t) => t.ticketId === ticketId);
  state().set((s) => ({
    tickets: s.tickets.map((t) => (t.ticketId === ticketId ? { ...t, status } : t)),
  }));
  pushWrite(`Ticket ${status}`, "put", `/support/tickets/${encodeURIComponent(ticketId)}`, { status }, () => {
    if (!before) return;
    state().set((s) => ({
      tickets: s.tickets.map((t) => (t.ticketId === ticketId ? before : t)),
    }));
  });
  audit({
    action: `TICKET_${status}`,
    entity: "support.tickets",
    entityId: ticketId,
    before: before && { status: before.status },
    after: { status },
  });
}

/* ------------------------------ rewards rates ---------------------------- */

export function getRewardRates(): RewardsRates {
  return state().rewardRates;
}

export function listRewardLedger(): RewardLedgerEntry[] {
  return state().rewardLedger;
}

export function updateRewardRates(patch: Partial<RewardsRates>): void {
  const before = state().rewardRates;
  const next: RewardsRates = { ...before, ...patch, updatedAt: nowIso() };
  state().set(() => ({ rewardRates: next }));
  pushWrite(
    "Rewards rates",
    "put",
    "/rewards/rates",
    {
      coinEarnRate: next.coinEarnRate,
      earnMartRate: next.earnMartRate,
      earnFoodRate: next.earnFoodRate,
      earnPharmaRate: next.earnPharmaRate,
      redeemApp: next.redeemApp,
      coinRedeemRate: next.coinRedeemRate,
      streakTargetDays: next.streakTargetDays,
      milestone6Percent: next.milestone6Percent,
      discountCardPercent: next.discountCardPercent,
      cardValidityDays: next.cardValidityDays,
    },
    () => state().set(() => ({ rewardRates: before })),
  );
  audit({ action: "REWARDS_RATES_UPDATE", entity: "rewards.rates", entityId: "default", before, after: next });
}

/* -------------------------------- User 360 ------------------------------- */

export interface User360Keyword {
  query: string;
  count: number;
}

export interface User360Order {
  orderId: string;
  placedAt: string;
  status: string;
  paymentMode: string;
  totalChargedPaisa: number;
  couponCode: string;
  tipPaisa: number;
}

export interface User360 {
  summary: {
    userId: string;
    name: string;
    phone: string;
    email: string;
    joinedAt: string;
    totalOrders: number;
    paidOrders: number;
    cancelledOrders: number;
    totalPaidPaisa: number;
  };
  payments: { upiPaisa: number; codCashPaisa: number; codUpiPaisa: number };
  verticals: { mart: number; food: number; pharma: number; other: number };
  loyalty: {
    coins: number;
    streak: number;
    streakTarget: number;
    streak6AchievedCount: number;
    streak7AchievedCount: number;
    streak6DiscountUsedCount: number;
    streak7DiscountUsedCount: number;
  };
  keywords: { mart: User360Keyword[]; food: User360Keyword[]; pharma: User360Keyword[] };
  usedCoupons: string[];
  orders: User360Order[];
}

export async function fetchUser360(userId: string): Promise<User360> {
  const raw = await remote.get<Raw>(`/admin/users/${encodeURIComponent(userId)}/360`);
  return toCamel(raw) as unknown as User360;
}

export interface AdminTipRow {
  orderId: string;
  customerOrderId: string;
  riderId: string;
  riderName?: string | undefined;
  riderPhone?: string | undefined;
  districtCode?: string | undefined;
  tipPaisa: number;
  status?: string | undefined;
  completedAt?: string | undefined;
}

export interface AdminTipsResult {
  tips: AdminTipRow[];
  totalTipPaisa: number;
  tippedOrders: number;
  byRider: { riderId: string; riderName?: string | undefined; tipPaisa: number }[];
}

export async function fetchAdminTips(filter: {
  district?: string;
  state?: string;
  from?: string;
  to?: string;
  limit?: number;
} = {}): Promise<AdminTipsResult> {
  const raw = await remote.get<Raw>("/admin/delivery/tips", {
    query: {
      district: filter.district,
      state: filter.state,
      from: filter.from,
      to: filter.to,
      limit: filter.limit,
    },
  });
  const body = toCamel(raw) as Raw;
  return {
    tips: ((body["tips"] as Raw[]) ?? []).map((row) => ({
      orderId: toStr(row["orderId"]),
      customerOrderId: toStr(row["customerOrderId"]),
      riderId: toStr(row["riderId"]),
      riderName: optStr(row["riderName"]),
      riderPhone: optStr(row["riderPhone"]),
      districtCode: optStr(row["districtCode"]),
      tipPaisa: Number(row["tipPaisa"] ?? 0) || 0,
      status: optStr(row["status"]),
      completedAt: optStr(row["completedAt"]),
    })),
    totalTipPaisa: Number(body["totalTipPaisa"] ?? 0) || 0,
    tippedOrders: Number(body["tippedOrders"] ?? 0) || 0,
    byRider: ((body["byRider"] as Raw[]) ?? []).map((row) => ({
      riderId: toStr(row["riderId"]),
      riderName: optStr(row["riderName"]),
      tipPaisa: Number(row["tipPaisa"] ?? 0) || 0,
    })),
  };
}

export interface ProductStats {
  productId: string;
  soldCount: number;
  revenuePaisa: number;
  byOffer: { couponCode: string; sold: number }[];
}

export async function fetchProductStats(
  productId: string,
  period: "day" | "week" | "month" | "year" = "month",
  filter: { state?: string; jilla?: string; district?: string; zone?: string } = {},
): Promise<ProductStats> {
  const raw = await remote.get<Raw>(`/admin/products/${encodeURIComponent(productId)}/stats`, {
    query: { period, ...filter },
  });
  const body = toCamel(raw) as Raw;
  return {
    productId: toStr(body["productId"]),
    soldCount: Number(body["soldCount"] ?? 0) || 0,
    revenuePaisa: Number(body["revenuePaisa"] ?? 0) || 0,
    byOffer: ((body["byOffer"] as Raw[]) ?? []).map((row) => ({
      couponCode: toStr(row["couponCode"]),
      sold: Number(row["sold"] ?? 0) || 0,
    })),
  };
}

export async function setAdminProductOverride(
  productId: string,
  disabled: boolean,
  reason = "",
): Promise<void> {
  await writeAwaited("patch", `/admin/items/product/${encodeURIComponent(productId)}/override`, {
    disabled,
    ...(reason.trim() ? { reason: reason.trim() } : {}),
  });
}

export interface SellerCombo {
  comboId: string;
  sellerId: string;
  storeId: string;
  storeName?: string | undefined;
  sellerName?: string | undefined;
  name: string;
  translations?: Record<string, { name?: string }> | undefined;
  itemIds: string[];
  comboPricePaisa: number;
  viewsCount: number;
  ordersCount: number;
  conversionPct: number;
  active: boolean;
  createdAt?: string | undefined;
}

function mapCombo(row: Raw): SellerCombo {
  return {
    comboId: toStr(row["comboId"]),
    sellerId: toStr(row["sellerId"]),
    storeId: toStr(row["storeId"]),
    storeName: optStr(row["storeName"]),
    sellerName: optStr(row["sellerName"]),
    name: toStr(row["name"]),
    translations: (row["translations"] as Record<string, { name?: string }> | undefined) ?? undefined,
    itemIds: Array.isArray(row["itemIds"]) ? (row["itemIds"] as unknown[]).map((v) => toStr(v)) : [],
    comboPricePaisa: Number(row["comboPricePaisa"] ?? 0) || 0,
    viewsCount: Number(row["viewsCount"] ?? 0) || 0,
    ordersCount: Number(row["ordersCount"] ?? 0) || 0,
    conversionPct: Number(row["conversionPct"] ?? 0) || 0,
    active: row["active"] !== false,
    createdAt: optStr(row["createdAt"]),
  };
}

export async function fetchSellerCombos(): Promise<SellerCombo[]> {
  if (!remoteConfigured()) return [];
  const raw = await remote.get<{ combos: Raw[] }>("/seller/combos");
  const body = toCamel(raw) as Raw;
  const rows = Array.isArray(body["combos"]) ? (body["combos"] as Raw[]) : [];
  return rows.map(mapCombo);
}

export async function fetchAdminCombos(filter: { district?: string; state?: string } = {}): Promise<SellerCombo[]> {
  if (!remoteConfigured()) return [];
  const raw = await remote.get<{ combos: Raw[] }>("/admin/combos", { query: filter });
  const body = toCamel(raw) as Raw;
  const rows = Array.isArray(body["combos"]) ? (body["combos"] as Raw[]) : [];
  return rows.map(mapCombo);
}

export async function createSellerCombo(input: {
  storeId: string;
  name: string;
  itemIds: string[];
  price: number;
  active?: boolean;
}): Promise<SellerCombo> {
  const raw = await remote.post<Raw>("/seller/combos", input);
  return mapCombo(toCamel(raw) as Raw);
}

