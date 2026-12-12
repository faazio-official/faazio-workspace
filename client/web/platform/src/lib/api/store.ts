"use client";
// Portal state. Every slice is hydrated from the Go gateway by `hydrateFromGateway`; there are no
// bundled demo rows. Pages never import src/data/** directly — they call src/lib/api/* services.
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { config } from "@/lib/config";
import { notifyVendorChange } from "@/lib/appContext";
import type { SellerStoreSummary } from "./index";
import type {
  AdSlot,
  AuditLog,
  AuthUser,
  BankAccount,
  BloodRequestRecord,
  CouponRecord,
  CustomerRecord,
  FestivalCampaign,
  KycDocument,
  LedgerEntry,
  MenuItemRecord,
  NotificationPreferences,
  OrderRecord,
  PayoutRecord,
  PrescriptionRecord,
  ProductRecord,
  ReviewRecord,
  RewardLedgerEntry,
  RewardsRates,
  SduiLayout,
  SectorCap,
  SellerOptin,
  SellerRecord,
  DistrictAdmin,
  StockRecord,
  SubUser,
  StoreRecord,
  TicketRecord,
} from "@/data/types";

/** Tracks the restore lifecycle so gates can distinguish "reconnecting" from "signed out". */
export type SessionStatus = "unknown" | "signed-in" | "reconnecting" | "signed-out";

export interface PortalState {
  session: AuthUser | null;
  sessionStatus: SessionStatus;
  /** True once the first gateway hydration pass has completed (success or failure). Drives the
   *  portal's real loading state instead of a fabricated timer. Never persisted. */
  hydrated: boolean;
  /** The vendor (directory.stores id) the seller console is currently scoped to. Persisted so a
   *  reload keeps the seller on the same shop; null means "not chosen yet" (fall back to the first). */
  activeStoreId: string | null;
  /** Bumped every time `activeStoreId` actually changes so store-scoped data hooks and shells can
   *  react to a shop switch even when their filter value stays empty (e.g. restore, first load). */
  storeScopeVersion: number;
  sellers: SellerRecord[];
  kyc: KycDocument[];
  bankAccounts: BankAccount[];
  stores: StoreRecord[];
  products: ProductRecord[];
  stock: StockRecord[];
  orders: OrderRecord[];
  ledger: LedgerEntry[];
  payouts: PayoutRecord[];
  sectorCaps: SectorCap[];
  campaigns: FestivalCampaign[];
  optins: SellerOptin[];
  coupons: CouponRecord[];
  adSlots: AdSlot[];
  districtAdmins: DistrictAdmin[];
  auditLogs: AuditLog[];
  reviews: ReviewRecord[];
  prescriptions: PrescriptionRecord[];
  bloodRequests: BloodRequestRecord[];
  sduiLayouts: SduiLayout[];
  customers: CustomerRecord[];
  menus: MenuItemRecord[];
  tickets: TicketRecord[];
  rewardRates: RewardsRates;
  rewardLedger: RewardLedgerEntry[];
  /** Seller staff logins (`sellers.sub_users`, hydrated for SELLER). */
  subUsers: SubUser[];
  /** Per-seller alert preferences (`sellers.notification_preferences`, hydrated for SELLER). */
  notificationPreferences: NotificationPreferences;
  /**
   * The caller's shops (`GET /seller/stores`) — ONE copy for the whole console. The Orders header
   * chip, the status strip, the shop pages and the vendor switcher all read this slice, so they can
   * never disagree about which shop is online. Never persisted: it is server data.
   */
  sellerStores: SellerStoreSummary[];
  /** True once a shop read has completed (even an empty one), so a page can tell "no shops" from
   *  "still loading" instead of spinning a skeleton forever. */
  sellerStoresLoaded: boolean;
  /**
   * Why the last `GET /seller/stores` failed, or null. A failed read is reported rather than
   * swallowed: the console keeps the last known shops, but says they may be out of date and offers a
   * retry instead of painting a confident header over stale data.
   */
  sellerStoresError: string | null;
  /**
   * Monotonic sequence over this slice: every accepted read and every local write bumps it. A read
   * captures the value it starts with, and `setSellerStores` discards a response whose capture no
   * longer matches — so a `GET /seller/stores` that was in flight while the seller flipped a switch
   * can never repaint the state that switch just wrote.
   */
  sellerStoresSeq: number;
  /**
   * Per-shop write epoch: the `sellerStoresSeq` value of the last local write to that shop. A read
   * captures this map when it starts and `setSellerStores` keeps the local row for any shop whose
   * epoch moved since — so a `GET /seller/stores` that was issued between the flip and the write
   * landing (and answers with the pre-write row) can never repaint the switch the seller just turned.
   */
  sellerStoreWrites: Record<string, number>;
  set: (updater: (state: PortalState) => Partial<PortalState>) => void;
  setActiveStoreId: (id: string | null) => void;
  /** Accept one read's rows, but only if nothing moved under it since it started. */
  setSellerStores: (
    rows: SellerStoreSummary[],
    startedAt: number,
    writesAtStart: Record<string, number>,
  ) => void;
  /** Record (or clear) the reason the last shop read failed. */
  setSellerStoresError: (message: string | null) => void;
  /** Apply a local write (or an optimistic flip) to one shop and invalidate reads in flight. */
  patchSellerStore: (storeId: string, patch: Partial<SellerStoreSummary>) => void;
}

const emptySeed = {
  session: null as AuthUser | null,
  sessionStatus: "unknown" as SessionStatus,
  hydrated: false,
  activeStoreId: null as string | null,
  storeScopeVersion: 0,
  sellers: [] as SellerRecord[],
  kyc: [] as KycDocument[],
  bankAccounts: [] as BankAccount[],
  stores: [] as StoreRecord[],
  products: [] as ProductRecord[],
  stock: [] as StockRecord[],
  orders: [] as OrderRecord[],
  ledger: [] as LedgerEntry[],
  payouts: [] as PayoutRecord[],
  sectorCaps: [] as SectorCap[],
  campaigns: [] as FestivalCampaign[],
  optins: [] as SellerOptin[],
  coupons: [] as CouponRecord[],
  adSlots: [] as AdSlot[],
  districtAdmins: [] as DistrictAdmin[],
  auditLogs: [] as AuditLog[],
  reviews: [] as ReviewRecord[],
  prescriptions: [] as PrescriptionRecord[],
  bloodRequests: [] as BloodRequestRecord[],
  sduiLayouts: [] as SduiLayout[],
  customers: [] as CustomerRecord[],
  menus: [] as MenuItemRecord[],
  tickets: [] as TicketRecord[],
  rewardRates: {
    coinEarnRate: 1000,
    earnMartRate: 100,
    earnFoodRate: 50,
    earnPharmaRate: 50,
    redeemApp: "FOOD",
    coinRedeemRate: 100,
    streakTargetDays: 7,
    milestone6Percent: 5,
    discountCardPercent: 10,
    cardValidityDays: 5,
  } as RewardsRates,
  rewardLedger: [] as RewardLedgerEntry[],
  subUsers: [] as SubUser[],
  notificationPreferences: {
    newOrder: true,
    lowStock: true,
    slaBreach: true,
    campaigns: true,
  } as NotificationPreferences,
  sellerStores: [] as SellerStoreSummary[],
  sellerStoresLoaded: false,
  sellerStoresError: null as string | null,
  sellerStoresSeq: 0,
  sellerStoreWrites: {} as Record<string, number>,
};

export const usePortalStore = create<PortalState>()(
  persist(
    (setState) => ({
      ...emptySeed,
      set: (updater) => setState((state) => updater(state)),
      setActiveStoreId: (id) =>
        setState((state) => {
          if (state.activeStoreId === id) return state;
          // Re-scope announcement: bump the version for store-scoped hooks/shells and tell the
          // native seller shell, so a cold start reopens the portal on the newly chosen shop.
          notifyVendorChange(id);
          return { activeStoreId: id, storeScopeVersion: state.storeScopeVersion + 1 };
        }),
      setSellerStores: (rows, startedAt, writesAtStart) =>
        setState((state) => {
          // A read that began before the latest write is stale by definition: accepting it would
          // flip a switch the seller has just changed back to its old position. It still counts as
          // a completed read, so the page stops showing a skeleton.
          if (state.sellerStoresSeq !== startedAt) return { sellerStoresLoaded: true };
          // Per shop: a switch flipped while this request was in the air keeps the row the write
          // put there (the response it is waiting for is the write, not the read); every other
          // shop takes the server's latest.
          const merged = rows.map((row) => {
            if (state.sellerStoreWrites[row.storeId] === writesAtStart[row.storeId]) return row;
            return state.sellerStores.find((st) => st.storeId === row.storeId) ?? row;
          });
          return {
            sellerStores: merged,
            sellerStoresLoaded: true,
            sellerStoresError: null,
            sellerStoresSeq: state.sellerStoresSeq + 1,
          };
        }),
      setSellerStoresError: (message) =>
        setState((state) =>
          state.sellerStoresError === message ? state : { sellerStoresError: message },
        ),
      patchSellerStore: (storeId, patch) =>
        setState((state) => ({
          sellerStores: state.sellerStores.map((st) => (st.storeId === storeId ? { ...st, ...patch } : st)),
          sellerStoresSeq: state.sellerStoresSeq + 1,
          // Mark this shop as written, so any read still in the air keeps this row.
          sellerStoreWrites: {
            ...state.sellerStoreWrites,
            [storeId]: state.sellerStoresSeq + 1,
          },
        })),
    }),
    {
      name: config.storageKey,
      storage: createJSONStorage(() =>
        typeof window === "undefined"
          ? {
              getItem: () => null,
              setItem: () => undefined,
              removeItem: () => undefined,
            }
          : window.localStorage,
      ),
      partialize: (state) => {
        const {
          set: _set,
          setActiveStoreId: _setActive,
          setSellerStoresError: _setStoresError,
          sessionStatus: _status,
          hydrated: _hydrated,
          subUsers: _subUsers,
          notificationPreferences: _notificationPreferences,
          ...rest
        } = state;
        // The portal session and hydration flag are never persisted: the session is refreshed from
        // the HttpOnly cookie and hydration always starts fresh on load. Seller-scoped staff/PII
        // slices are also excluded so a different seller signing in never sees the previous
        // account's roster or preferences flash before hydration overwrites them.
        return {
          ...rest,
          session: null,
          // The shop list is server data: a stale copy must never paint the console before the
          // first read lands, so it always starts empty.
          sellerStores: [],
          sellerStoresLoaded: false,
          // A failed-read notice belongs to the session that saw it, never to the next load.
          sellerStoresError: null,
          sellerStoresSeq: 0,
          sellerStoreWrites: {},
          subUsers: [],
          notificationPreferences: {
            newOrder: true,
            lowStock: true,
            slaBreach: true,
            campaigns: true,
          },
        };
      },
    },
  ),
);
