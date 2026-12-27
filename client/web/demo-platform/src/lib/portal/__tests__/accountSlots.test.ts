import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The module reads `window.localStorage` directly and the test environment is node, so the browser
// storage is stubbed per test. The portal store and the auth seam are mocked: this file is about the
// cards, not about React state or the network.
const backing = new Map<string, string>();

vi.mock("@/lib/api/store", () => ({
  usePortalStore: { getState: () => ({ setActiveStoreId: vi.fn() }) },
}));

vi.mock("@/lib/portal/auth", () => ({
  switchPortalSession: vi.fn(),
}));

import {
  activeAccountSlot,
  healActiveAccountCard,
  readAccounts,
  reconcileAccountSlots,
  recordActiveStore,
  recordSellerProfile,
  setActiveSlot,
  upsertAccount,
  upsertAccountSlot,
} from "@/lib/portal/accountSlots";
import { noteServerSlotCleared } from "@/lib/portal/slotEvents";
import type { SellerRecord, Sector } from "@/data/types";

const FOOD: Sector = "FOOD";
const MART: Sector = "MART";

beforeEach(() => {
  backing.clear();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => void backing.set(key, value),
      removeItem: (key: string) => void backing.delete(key),
      clear: () => backing.clear(),
      key: (index: number) => [...backing.keys()][index] ?? null,
      get length() {
        return backing.size;
      },
    },
    location: { assign: vi.fn() },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The `Food App Testing · MART` card, active in slot 1. */
function seedMartCard(): void {
  upsertAccountSlot({
    slot: 1,
    accountId: "pu-mart",
    sellerId: "sel-mart",
    email: "mart@shop.in",
  });
  upsertAccount({
    slot: 1,
    sellerId: "sel-mart",
    shopName: "Food App Testing",
    sector: MART,
  });
  setActiveSlot(1);
}

describe("switcher card ownership", () => {
  it("never writes another seller's shop onto a card", () => {
    seedMartCard();

    // `hdhf · FOOD` read in place of the active account's own shops: the row names its seller, and
    // that seller is not the card's, so the card must not be renamed.
    recordActiveStore({ name: "hdhf", sector: FOOD, sellerId: "sel-food" }, 1, "sel-mart");

    expect(readAccounts().find((a) => a.slot === 1)).toMatchObject({
      shopName: "Food App Testing",
      sector: MART,
    });
  });

  it("writes the active shop when the row and the session agree", () => {
    seedMartCard();

    recordActiveStore({ name: "Food App Testing 2", sector: MART, sellerId: "sel-mart" }, 1, "sel-mart");

    expect(readAccounts().find((a) => a.slot === 1)?.shopName).toBe("Food App Testing 2");
  });

  it("drops an owner-less shop patch instead of renaming an owned card", () => {
    seedMartCard();

    upsertAccount({ slot: 1, shopName: "hdhf", sector: FOOD });

    expect(readAccounts().find((a) => a.slot === 1)).toMatchObject({
      shopName: "Food App Testing",
      sector: MART,
    });
  });

  it("repairs a card that belongs to another seller rather than filling it", () => {
    seedMartCard();

    // A `/sellers/me` answer for a different seller than the card names: the card is dead, so it is
    // removed rather than stamped with that seller's owner and contact fields.
    recordSellerProfile(
      {
        sellerId: "sel-food",
        ownerName: "hdhf owner",
        contactEmail: "hdhf@shop.in",
      } as unknown as SellerRecord,
      1,
    );

    expect(readAccounts().find((a) => a.slot === 1)).toBeUndefined();
  });

  it("ignores another seller's shops when healing the card from the live list", () => {
    seedMartCard();

    healActiveAccountCard({
      slot: 1,
      sellerId: "sel-mart",
      stores: [{ storeId: "st-hdhf", name: "hdhf", sector: FOOD, sellerId: "sel-food" }],
      storesLoaded: true,
      activeStoreId: "st-hdhf",
    });

    expect(readAccounts().find((a) => a.slot === 1)).toMatchObject({
      shopName: "Food App Testing",
      sector: MART,
    });
  });

  it("never heals a card it cannot attribute to a seller", () => {
    seedMartCard();

    healActiveAccountCard({
      slot: 1,
      sellerId: "",
      stores: [{ storeId: "st-hdhf", name: "hdhf", sector: FOOD }],
      storesLoaded: true,
      activeStoreId: null,
    });

    expect(readAccounts().find((a) => a.slot === 1)?.shopName).toBe("Food App Testing");
  });
});

describe("server-authoritative slots", () => {
  it("prunes a card whose slot no longer holds a server session", () => {
    seedMartCard();
    upsertAccountSlot({ slot: 2, accountId: "pu-food", sellerId: "sel-food", email: "hdhf@shop.in" });
    setActiveSlot(1);

    reconcileAccountSlots({ activeSlot: 1, validSlots: [1] });

    expect(readAccounts().map((a) => a.slot)).toEqual([1]);
    expect(activeAccountSlot()).toBe(1);
  });

  it("drops a pointer the server no longer has", () => {
    seedMartCard();

    reconcileAccountSlots({ activeSlot: null, validSlots: [] });

    expect(activeAccountSlot()).toBeNull();
    expect(readAccounts()).toEqual([]);
  });

  it("never points at a slot that is not signed in", () => {
    upsertAccountSlot({ slot: 1, accountId: "pu-mart", sellerId: "sel-mart", email: "mart@shop.in" });
    setActiveSlot(1);

    reconcileAccountSlots({ activeSlot: 3, validSlots: [1] });

    expect(activeAccountSlot()).toBeNull();
  });

  it("replaces a stale slot-0 card that names another seller with the live session card", () => {
    upsertAccountSlot({ slot: 0, accountId: "pu-old", sellerId: "sel-old", email: "old@shop.in" });
    upsertAccount({ slot: 0, sellerId: "sel-old", shopName: "Old Shop", sector: MART });
    setActiveSlot(0);

    reconcileAccountSlots({
      activeSlot: 0,
      validSlots: [0],
      sellerId: "sel-new",
      accountId: "pu-new",
      email: "new@shop.in",
    });

    expect(readAccounts()).toHaveLength(1);
    expect(readAccounts()[0]).toMatchObject({
      slot: 0,
      accountId: "pu-new",
      sellerId: "sel-new",
      email: "new@shop.in",
    });
    // The previous seller's shop never survives on the new session's card.
    expect(readAccounts()[0]?.shopName).toBe("");
    expect(activeAccountSlot()).toBe(0);
  });

  it("keeps a slot-0 card that matches the live session", () => {
    upsertAccountSlot({ slot: 0, accountId: "pu-new", sellerId: "sel-new", email: "new@shop.in" });
    upsertAccount({ slot: 0, sellerId: "sel-new", shopName: "New Shop", sector: FOOD });
    setActiveSlot(0);

    reconcileAccountSlots({
      activeSlot: 0,
      validSlots: [0],
      sellerId: "sel-new",
      accountId: "pu-new",
      email: "new@shop.in",
    });

    expect(readAccounts()[0]).toMatchObject({ slot: 0, sellerId: "sel-new", shopName: "New Shop" });
  });

  it("purges every stale card on a clean sign-in reset", () => {
    seedMartCard();
    upsertAccountSlot({ slot: 0, accountId: "pu-old", sellerId: "sel-old", email: "old@shop.in" });
    setActiveSlot(0);

    noteServerSlotCleared(
      new Response(null, { headers: { "X-Portal-Reset-Other-Slots": "1" } }),
    );

    // Only the active slot's own card survives the clean sign-in reset.
    expect(readAccounts().map((a) => a.slot)).toEqual([0]);
    expect(readAccounts()[0]?.sellerId).toBe("sel-old");
  });
});
