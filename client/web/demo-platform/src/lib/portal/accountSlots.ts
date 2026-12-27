"use client";
// Instagram-style account cards for the seller console.
//
// Only NON-SECRET display metadata lives here. The tokens themselves stay in per-slot HttpOnly
// cookies (`faazio_pat.<slot>` / `faazio_prt.<slot>`) and the browser only ever learns the slot
// index, so nothing in localStorage can be replayed as a session.
//
//   faazio.seller.accounts.v1     — up to MAX_ACCOUNTS account cards
//   faazio.seller.active-slot.v1  — which card this browser is showing
//
// Every card is owned: a write only lands on the card whose `sellerId` already matches (or on a card
// that has none yet), and a card naming another seller is repaired rather than overwritten. That is
// what stops one seller's shop name or pill from appearing on another seller's card.
import type { SellerRecord, Sector } from "@/data/types";
import { switchPortalSession } from "@/lib/portal/auth";
import { usePortalStore } from "@/lib/api/store";
import {
  resetAccountScopedCaches,
  subscribeServerResetOtherSlots,
  subscribeServerSlotCleared,
} from "@/lib/portal/slotEvents";

/** Mirrors MAX_ACCOUNT_SLOTS in src/lib/portal/server.ts. */
export const MAX_ACCOUNTS = 5;

const ACCOUNTS_KEY = "faazio.seller.accounts.v1";
const ACTIVE_SLOT_KEY = "faazio.seller.active-slot.v1";

export interface SavedAccount {
  slot: number;
  accountId: string;
  sellerId: string;
  shopName: string;
  ownerName: string;
  email: string;
  phone: string;
  sector: Sector | "";
  /** This slot's refresh token is dead: the card needs the password again before it can be used. */
  expired?: boolean | undefined;
}

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    // Private mode / storage disabled: the console still works, just without saved cards.
    return null;
  }
}

function isSlot(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < MAX_ACCOUNTS;
}

/** A seller id, trimmed; "" when the caller could not say whose row it is. */
function sellerKey(value: string | undefined | null): string {
  return (value ?? "").trim();
}

/** Every saved card, lowest slot first. Never throws on malformed storage. */
export function readAccounts(): SavedAccount[] {
  const raw = storage()?.getItem(ACCOUNTS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<number>();
    const out: SavedAccount[] = [];
    for (const row of parsed) {
      if (!row || typeof row !== "object") continue;
      const candidate = row as Partial<SavedAccount>;
      if (!isSlot(candidate.slot) || seen.has(candidate.slot)) continue;
      seen.add(candidate.slot);
      out.push({
        slot: candidate.slot,
        accountId: candidate.accountId ?? "",
        sellerId: candidate.sellerId ?? "",
        shopName: candidate.shopName ?? "",
        ownerName: candidate.ownerName ?? "",
        email: candidate.email ?? "",
        phone: candidate.phone ?? "",
        sector: (candidate.sector ?? "") as Sector | "",
        expired: candidate.expired === true,
      });
    }
    return out.sort((a, b) => a.slot - b.slot);
  } catch {
    return [];
  }
}

function writeAccounts(accounts: SavedAccount[]): void {
  try {
    storage()?.setItem(ACCOUNTS_KEY, JSON.stringify(accounts));
  } catch {
    // Quota / disabled storage: the cards are a convenience, never a requirement.
  }
}

/** One comparable key for a sign-in email: the gateway lowercases and trims it too. */
export function normalizeAccountEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Every card still worth showing: an `expired` card's refresh token is dead. */
export function getSavedAccountSlots(): SavedAccount[] {
  return readAccounts().filter((a) => a.expired !== true);
}

/** The usable card already holding this email, or null. Case/space-insensitive. */
export function findSavedAccountByEmail(email: string): SavedAccount | null {
  const key = normalizeAccountEmail(email);
  if (!key) return null;
  return getSavedAccountSlots().find((a) => normalizeAccountEmail(a.email) === key) ?? null;
}

/** The seller id one card already names, or "" when it has none yet. */
export function cardSellerId(slot: number): string {
  return sellerKey(readAccounts().find((a) => a.slot === slot)?.sellerId);
}

/**
 * Adds or patches one card. Only the fields the caller passes are touched, so a shop-name update from
 * `/seller/stores` cannot blank the phone a `/sellers/me` read filled in. An explicit empty string
 * clears the field.
 *
 * `shopName`/`sector` name a SHOP, so they are only written to a card that either has no seller yet
 * or belongs to the seller the patch names: a patch that does not say whose shop it is can never
 * rename a card that is already stamped with another seller's id.
 */
export function upsertAccount(patch: Partial<SavedAccount> & { slot: number }): void {
  if (!isSlot(patch.slot)) return;
  const accounts = readAccounts();
  const index = accounts.findIndex((a) => a.slot === patch.slot);
  const base: SavedAccount =
    index >= 0
      ? accounts[index]!
      : {
          slot: patch.slot,
          accountId: "",
          sellerId: "",
          shopName: "",
          ownerName: "",
          email: "",
          phone: "",
          sector: "",
        };
  const patchSeller = sellerKey(patch.sellerId);
  const baseSeller = sellerKey(base.sellerId);
  const touchesShop = patch.shopName !== undefined || patch.sector !== undefined;
  // A shop/diet write must name the seller the card belongs to. An owner-less patch is dropped
  // outright rather than blanking the card, so a read that landed across an account change can never
  // erase — or rename — the card it no longer describes.
  if (touchesShop && baseSeller !== "" && patchSeller === "") return;
  // A card whose `sellerId` is another seller's is not this account's card (an older build stamped
  // it from a read that landed after a switch): its shop, owner and contact fields describe that
  // other account, so they are dropped rather than merged into this seller's card.
  const sameSeller = baseSeller === "" || patchSeller === baseSeller;
  const carried: SavedAccount = sameSeller
    ? base
    : { ...base, shopName: "", ownerName: "", email: "", phone: "", sector: "" };
  const next: SavedAccount = {
    ...carried,
    ...(patch.accountId !== undefined ? { accountId: patch.accountId } : {}),
    ...(patch.sellerId !== undefined ? { sellerId: patch.sellerId } : {}),
    ...(patch.shopName !== undefined ? { shopName: patch.shopName } : {}),
    ...(patch.ownerName !== undefined ? { ownerName: patch.ownerName } : {}),
    ...(patch.email !== undefined ? { email: patch.email } : {}),
    ...(patch.phone !== undefined ? { phone: patch.phone } : {}),
    ...(patch.sector !== undefined ? { sector: patch.sector } : {}),
    ...(patch.expired !== undefined ? { expired: patch.expired } : {}),
  };
  if (index >= 0) accounts[index] = next;
  else accounts.push(next);
  writeAccounts(accounts.sort((a, b) => a.slot - b.slot).slice(0, MAX_ACCOUNTS));
}

export function removeAccount(slot: number): void {
  writeAccounts(readAccounts().filter((a) => a.slot !== slot));
}

/** The slot's refresh token is dead: keep the card (so the email can be prefilled) but say so. */
export function markAccountExpired(slot: number): void {
  upsertAccount({ slot, expired: true });
}

/** Forget every card (a full "log out all accounts"). */
export function clearAccounts(): void {
  try {
    storage()?.removeItem(ACCOUNTS_KEY);
    storage()?.removeItem(ACTIVE_SLOT_KEY);
  } catch {
    // ignore
  }
}

/** The slot the console is showing, or null before a sign-in has been recorded. */
export function activeAccountSlot(): number | null {
  const raw = storage()?.getItem(ACTIVE_SLOT_KEY);
  if (!raw) return null;
  const n = Number.parseInt(raw, 10);
  return isSlot(n) ? n : null;
}

export function setActiveSlot(slot: number | null): void {
  try {
    if (slot === null) storage()?.removeItem(ACTIVE_SLOT_KEY);
    else storage()?.setItem(ACTIVE_SLOT_KEY, String(slot));
  } catch {
    // ignore
  }
}

export function activeAccount(): SavedAccount | null {
  const slot = activeAccountSlot();
  if (slot === null) return null;
  return readAccounts().find((a) => a.slot === slot) ?? null;
}

/**
 * Record one live sign-in as the ONE card for that seller.
 *
 * A card already on file for the same account id, seller id or (normalized) email is the same
 * account: every other card naming it is removed, so `faazio.seller.accounts.v1` can never show two
 * cards — and two slots — for one seller. `setActiveSlot` is the caller's job (a re-auth of a saved
 * card keeps its slot, an added account becomes the active one).
 */
export function upsertAccountSlot(input: {
  slot: number;
  accountId: string;
  sellerId: string;
  email: string;
}): void {
  if (!isSlot(input.slot)) return;
  const email = normalizeAccountEmail(input.email);
  for (const stale of readAccounts()) {
    if (stale.slot === input.slot) continue;
    const sameAccount =
      (input.accountId !== "" && stale.accountId === input.accountId) ||
      (input.sellerId !== "" && stale.sellerId === input.sellerId) ||
      (email !== "" && normalizeAccountEmail(stale.email) === email);
    if (sameAccount) removeAccount(stale.slot);
  }
  upsertAccount({
    slot: input.slot,
    accountId: input.accountId,
    sellerId: input.sellerId,
    email: input.email,
    expired: false,
  });
}

/** Record the account a sign-in / restore just made active (identity comes from the login response). */
export function recordSignedInAccount(input: {
  slot: number;
  accountId: string;
  sellerId: string;
  email: string;
}): void {
  setActiveSlot(input.slot);
  upsertAccountSlot(input);
}

/**
 * Fill the card's owner and contact fields from that slot's own `GET /sellers/me`.
 *
 * `targetSlot` is the slot the request was issued for, captured **before** the read left: the card a
 * response may fill is that one — never whichever slot happens to be active when it lands. A write for a
 * slot that is no longer active (the seller added or switched account meanwhile) is dropped, which is
 * what stops one account's profile from being stamped onto another account's card. A row that names
 * another seller than the card's is not this card's profile at all: the card is repaired, never filled.
 */
export function recordSellerProfile(me: SellerRecord, targetSlot: number | null): void {
  if (targetSlot === null || targetSlot !== activeAccountSlot()) return;
  const sellerId = sellerKey(me.sellerId);
  if (sellerId === "") return;
  const onCard = cardSellerId(targetSlot);
  if (onCard !== "" && onCard !== sellerId) {
    removeAccount(targetSlot);
    return;
  }
  // The seller's own shop name (its first shop, server-derived) and the shop's sector, so a
  // switcher card names the shop the account sells for instead of falling back to the owner's
  // personal `session.name` — with several accounts saved, that fallback made every card read the
  // same. A name identical to the owner name carries no shop information, so it is not written and
  // `GET /seller/stores` fills the card instead.
  const shopName = (me.shopName ?? "").trim();
  const namesShop = shopName !== "" && shopName !== (me.ownerName ?? "").trim();
  const sector = me.vendorApps?.[0];
  upsertAccount({
    slot: targetSlot,
    sellerId,
    // `/sellers/me` is the authority for these three: a field it no longer reports is cleared
    // instead of leaving the previous account's value on the card.
    ownerName: me.ownerName ?? "",
    phone: me.contactPhone ?? "",
    email: me.contactEmail ?? "",
    ...(namesShop ? { shopName } : {}),
    ...(sector ? { sector } : {}),
  });
}

/**
 * `GET /seller/stores` resolved: fill the card's sector and, when the seller row had no name, the
 * active shop's name. `targetSlot` is the slot the read was issued for (see recordSellerProfile),
 * and `sellerId` is the seller that read ran as: a shop row naming another seller is never written
 * to this card, and a card already belonging to another seller is repaired instead.
 */
export function recordActiveStore(
  store: { name?: string | undefined; sector?: Sector; sellerId?: string | undefined } | null,
  targetSlot: number | null,
  sellerId: string,
): void {
  if (!store || targetSlot === null || targetSlot !== activeAccountSlot()) return;
  const owner = sellerKey(sellerId);
  if (owner === "") return;
  const rowSeller = sellerKey(store.sellerId);
  if (rowSeller !== "" && rowSeller !== owner) return;
  const onCard = cardSellerId(targetSlot);
  if (onCard !== "" && onCard !== owner) {
    removeAccount(targetSlot);
    return;
  }
  upsertAccount({
    slot: targetSlot,
    sellerId: owner,
    ...(store.sector ? { sector: store.sector } : {}),
    ...(store.name ? { shopName: store.name } : {}),
  });
}

/** What the live reads say about the slot that is signed in right now. */
export interface AccountCardFacts {
  /** The slot the rows were read for, captured before the requests left. */
  slot: number | null;
  /** The seller the slot's own session belongs to (empty when the gateway does not say). */
  sellerId: string;
  /** Every shop that slot owns, as `GET /seller/stores` answered (each naming its seller). */
  stores: readonly { storeId: string; name: string; sector: Sector; sellerId?: string }[];
  /** True once the live shop read has answered — including with no shop at all. */
  storesLoaded: boolean;
  /** The shop the console is scoped to, so the card names the shop actually showing. */
  activeStoreId: string | null;
}

/**
 * Overwrite the active slot's card from the live shop list, on boot, after a switch, and when the
 * switcher opens.
 *
 * The card is display metadata that several reads may have written at the wrong moment, so it is
 * reconciled rather than patched: `shopName`/`sector` are set to what the gateway reports for THIS
 * seller (an empty list when the read succeeded but the seller has no shop), a shop row naming a
 * different seller is ignored, and a card naming a different seller than the live session is dropped —
 * an account card must never show a shop that account does not own.
 */
export function healActiveAccountCard(facts: AccountCardFacts): void {
  const { slot, sellerId, stores, storesLoaded, activeStoreId } = facts;
  if (slot === null || slot !== activeAccountSlot()) return;
  const card = readAccounts().find((a) => a.slot === slot);
  if (!card) return;
  const owner = sellerKey(sellerId);
  if (sellerKey(card.sellerId) !== "" && owner !== "" && sellerKey(card.sellerId) !== owner) {
    removeAccount(slot);
    return;
  }
  // A list that cannot be attributed to a seller is never written: an owner-less card would then
  // show whichever shop happened to be first in another account's response.
  if (owner === "") return;
  const owned = stores.filter((row) => sellerKey(row.sellerId) === "" || sellerKey(row.sellerId) === owner);
  const shop = owned.find((row) => row.storeId === activeStoreId) ?? owned[0];
  if (shop) {
    upsertAccount({ slot, sellerId: owner, shopName: shop.name, sector: shop.sector });
    return;
  }
  // A read that succeeded but listed no shop at all is the truth too: the card drops the shop it
  // named. A list holding only other sellers' rows is not an answer about this card, so it is
  // ignored rather than used to blank it.
  if (storesLoaded && stores.length === 0) {
    upsertAccount({ slot, sellerId: owner, shopName: "", sector: "" });
  }
}

/**
 * Align the saved cards with the server's own account state (`GET /api/auth/portal/me`).
 *
 * `validSlots` is every slot that still holds a refresh token server-side, so a card whose slot is
 * not in it is dead however it looks locally (its cookies were cleared by an expiry, a sign-out in
 * another tab, a password change). `activeSlot` is the server's pointer, written here too: a browser
 * whose `faazio_active_slot` cookie was dropped can never keep naming an account it lost, and a
 * pointer the server no longer has can never keep this console reading another slot's rows.
 *
 * `sellerId` / `accountId` / `email` are the live session's own identity (from that answer). When
 * the only server session is slot 0 and its saved card names ANOTHER seller, the browser was left
 * with a previous account's console state: every saved card is purged and replaced with the single
 * card the live session belongs to, so a reload can never boot into the account that signed in
 * earlier.
 */
export function reconcileAccountSlots(input: {
  activeSlot: number | null;
  validSlots: readonly number[];
  sellerId?: string | undefined;
  accountId?: string | undefined;
  email?: string | undefined;
}): void {
  const valid = new Set(input.validSlots.filter((slot) => isSlot(slot)));
  for (const card of readAccounts()) {
    if (!valid.has(card.slot)) removeAccount(card.slot);
  }
  const activeSlot = input.activeSlot !== null && valid.has(input.activeSlot) ? input.activeSlot : null;
  setActiveSlot(activeSlot);
  const liveSeller = sellerKey(input.sellerId);
  if (liveSeller === "" || activeSlot !== 0 || valid.size !== 1 || !valid.has(0)) return;
  const card = readAccounts().find((a) => a.slot === 0);
  if (card && sellerKey(card.sellerId) === liveSeller) return;
  // A clean sign-in leaves ONE slot (slot 0) signed in the server: a slot-0 card naming another
  // seller is the previous account's card, so it is replaced with the live session's own.
  clearAccounts();
  upsertAccountSlot({
    slot: 0,
    accountId: input.accountId ?? "",
    sellerId: liveSeller,
    email: input.email ?? "",
  });
  setActiveSlot(0);
}

/**
 * A clean sign-in replaced every slot on the server (`X-Portal-Reset-Other-Slots: 1`): the login
 * route cleared slots 0..4, wrote the new session to slot 0 and pointed the active slot there, so
 * every saved card is stale. Only the card of the slot the console is showing survives — and when
 * the pointer names none yet, all of them go; the new sign-in records its own card right after.
 */
function applyServerResetOtherSlots(): void {
  const slot = activeAccountSlot();
  const keep = slot === null ? undefined : readAccounts().find((a) => a.slot === slot);
  if (keep) {
    writeAccounts([keep]);
    return;
  }
  clearAccounts();
}

subscribeServerResetOtherSlots(applyServerResetOtherSlots);

/**
 * A route dropped the active-slot pointer and said which slot it cleared (`X-Portal-Slot-Cleared`):
 * the card naming it is dead, and the pointer goes with it when it pointed there. The card stays on
 * file as `expired` so its email can be prefilled by the next sign-in, and it stops being listed.
 */
function applyServerSlotCleared(value: string): void {
  if (value === "all") {
    clearAccounts();
    return;
  }
  const slot = Number.parseInt(value, 10);
  if (!isSlot(slot)) return;
  markAccountExpired(slot);
  if (activeAccountSlot() === slot) setActiveSlot(null);
}

subscribeServerSlotCleared(applyServerSlotCleared);

export interface SwitchResult {
  ok: boolean;
  /** That slot's refresh token is dead; the console already sent the seller to sign in again. */
  expired?: boolean;
}

/**
 * Make a saved account the active one.
 *
 * The switch route verifies/rotates that slot's own cookies and points `faazio_active_slot` at it. A
 * full navigation then reloads the console, which is what guarantees no cache, store slice or in-flight
 * poll from the previous account survives — and re-scopes the shop from the new seller's own stores.
 * Both HTTP body caches are dropped here too, so even the pre-navigation window cannot replay a row
 * that was read as the account that just left.
 */
export async function switchAccount(slot: number): Promise<SwitchResult> {
  let restored: Awaited<ReturnType<typeof switchPortalSession>>;
  try {
    restored = await switchPortalSession(slot);
  } catch {
    // The gateway could not answer: keep every cookie and card as they are and let the seller retry.
    return { ok: false };
  }
  if (!restored) {
    markAccountExpired(slot);
    const card = readAccounts().find((a) => a.slot === slot);
    const query = new URLSearchParams({ mode: "add", slot: String(slot) });
    if (card?.email) query.set("email", card.email);
    if (typeof window !== "undefined") window.location.assign(`/login?${query.toString()}`);
    return { ok: false, expired: true };
  }
  recordSignedInAccount({
    slot: restored.slot,
    accountId: restored.user.accountId,
    sellerId: restored.user.sellerId ?? "",
    email: restored.user.email,
  });
  // The previous account's chosen shop must not carry over: the next load resolves the new seller's.
  usePortalStore.getState().setActiveStoreId(null);
  resetAccountScopedCaches();
  if (typeof window !== "undefined") window.location.assign("/seller");
  return { ok: true };
}
