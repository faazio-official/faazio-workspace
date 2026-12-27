"use client";
// Reactive read hooks over the service layer. Pages use these instead of src/data/**.
// Every live read also re-fetches when a gateway write lands or the tab resumes (usePortalDataVersion),
// so a change made on another device or by another admin appears without a manual refresh.
import { usePortalDataVersion } from "./freshness";
import { useLiveJson, type LiveRead } from "./live";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePortalStore } from "@/lib/api/store";
import { isNativeApp } from "@/lib/appContext";
import {
  SELLER_ALARM_BURST_MS,
  showNewOrderNotification,
  startSellerOrderAlarm,
  stopSellerOrderAlarm,
} from "@/lib/notifications/newOrderAlarm";
import { remote } from "@/lib/api/http";
import { remoteConfigured } from "@/lib/config";
import * as api from "@/lib/api";
import { mapSellerProductRow, applyLiveSellerOrders } from "@/lib/api/sync";
import {
  activeAccountSlot,
  healActiveAccountCard,
  recordSellerProfile,
} from "@/lib/portal/accountSlots";

import type {
  BankAccount,
  CustomerRecord,
  FeeChangeRequest,
  MenuItemRecord,
  NotificationPreferences,
  OrderRecord,
  OrderStatus,
  ProductRecord,
  Role,
  SellerDetailChangeRequest,
  SellerRecord,
  SellerStatus,
  SellerDraftRecord,
  StreakAchiever,
  SubUser,
} from "@/data/types";

/** One ID-only behaviour event (`GET /admin/user-trail`); never carries a raw user id or PII. */
export interface UserTrailEvent {
  event: string;
  productId: string;
  at: string;
}

/**
 * Admin-only user behaviour trail. Fetched on demand (per selected customer) rather than hydrated
 * into the store — it is a live monitoring read, not a control-plane slice.
 */
export function useUserTrail(userId: string | null): { events: UserTrailEvent[]; loading: boolean } {
  const [events, setEvents] = useState<UserTrailEvent[]>([]);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!userId || !remoteConfigured()) {
      setEvents([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    remote
      .get<Record<string, unknown>[]>("/admin/user-trail", { query: { userId, limit: 100 } })
      .then((rows) => {
        if (cancelled) return;
        setEvents(
          rows.map((r) => ({
            event: String(r["event"] ?? ""),
            productId: String(r["productId"] ?? ""),
            at: String(r["at"] ?? ""),
          })),
        );
      })
      .catch(() => {
        if (!cancelled) setEvents([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);
  return { events, loading };
}

/**
 * Real portal loading state: true while the first gateway hydration pass is in flight (or before
 * it starts). Replaces the retired fabricated `useMockLoading` timer — no artificial delay.
 */
export function usePortalLoading(): boolean {
  return usePortalStore((s) => !s.hydrated);
}

export function useProducts(filter: api.ProductFilter = {}) {
  const products = usePortalStore((s) => s.products);
  const stores = usePortalStore((s) => s.stores);
  const key = JSON.stringify(filter);
  return useMemo(() => api.listProducts(filter), [products, stores, key]);
}

export interface LiveProductsState {
  data: ProductRecord[];
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

/**
 * Authoritative moderation board read (`GET /seller/pricing`, scoped by the gateway: a super admin
 * sees every district, a district admin their own). It is polled live, so a newly submitted seller
 * request or a status change another admin just made lands without a manual refresh; `refresh` still
 * revalidates immediately after this tab's own moderation writes. The cadence is 15 s and stretches
 * to 45 s once the board stops moving, and the read is conditional (an unchanged board answers 304).
 */
export function useLiveProducts(filter: api.ProductFilter = {}): LiveProductsState {
  const key = JSON.stringify(filter);
  const { data: raw, error, loading, refresh } = useLiveJson<api.SellerConsoleRow[]>(
    remoteConfigured() ? "/seller/pricing" : null,
    { intervalMs: 15_000, idleIntervalMs: 45_000 },
  );

  const data = useMemo(() => {
    if (!raw) return [];
    return api.filterProducts(raw.map(mapSellerProductRow), JSON.parse(key) as api.ProductFilter);
  }, [raw, key]);

  return {
    data,
    loading: loading && raw === undefined,
    error: raw === undefined && error ? "Could not load the catalog" : null,
    refresh: () => void refresh(),
  };
}

export function useStock(sellerId?: string, storeId?: string) {
  const stock = usePortalStore((s) => s.stock);
  const products = usePortalStore((s) => s.products);
  return useMemo(() => api.listStock(sellerId, storeId), [stock, products, sellerId, storeId]);
}

export function useOrders(
  filter: { sellerId?: string | undefined; storeId?: string | undefined; stateCode?: string | undefined; status?: OrderStatus | "ALL" | undefined } = {},
) {
  const orders = usePortalStore((s) => s.orders);
  const key = JSON.stringify(filter);
  return useMemo(() => api.listOrders(filter), [orders, key]);
}

/**
 * Seller board live poll (`GET /seller/orders`, 12 s, stretching to 30 s when idle). Each successful
 * body is merged into the portal `orders` slice, so an order the store just placed — or its status
 * change made on another device — appears without a manual reload. A failed poll keeps the last good
 * slice. The read is conditional: the gateway answers an ETag, so an unchanged board is a bodyless
 * 304 instead of the full history every 6 s.
 *
 * Inside the native seller WebView a newly arrived NEW order also posts `faazio:new-order` to the
 * shell, which plays the native ring; the portal itself never claims the sound played.
 */
export function useLiveSellerOrders(enabled = true): void {
  const seen = useRef<Set<string> | null>(null);
  const alarm = useRef<"start" | "stop">("stop");
  const { data } = useLiveJson<unknown[]>(
    enabled && remoteConfigured() ? "/seller/orders" : null,
    { intervalMs: 12_000, idleIntervalMs: 30_000, refreshWhenHidden: true },
  );
  useEffect(() => {
    if (!Array.isArray(data)) return;
    const rows = data as Parameters<typeof applyLiveSellerOrders>[0];
    applyLiveSellerOrders(rows);
    const fresh: string[] = [];
    for (const row of rows) {
      const record = row as Record<string, unknown>;
      if (record["status"] !== "NEW") continue;
      // The seller wire keys the row `id`; older payloads used `orderId`. Read both so a NEW
      // order rings the moment it lands instead of being silently skipped.
      const rawId = record["id"] ?? record["orderId"];
      const id = typeof rawId === "string" ? rawId : "";
      if (id) fresh.push(id);
    }
    // The first payload only seeds the set: an order already on the board when the console opens
    // must not ring.
    const firstPayload = seen.current === null;
    if (firstPayload) seen.current = new Set(fresh);
    const arrived = firstPayload ? [] : fresh.filter((id) => !seen.current?.has(id));
    for (const id of fresh) seen.current?.add(id);
    // `faazio:new-order` is the alarm contract: start loops the native ring until the NEW queue
    // empties (stop). The portal itself never claims the sound played.
    const next: "start" | "stop" = firstPayload || fresh.length === 0 ? "stop" : "start";
    if (arrived.length === 0 && next === alarm.current) return;
    alarm.current = next;
    if (isNativeApp() && window.ReactNativeWebView) {
      window.ReactNativeWebView.postMessage(
        JSON.stringify({
          type: "faazio:new-order",
          state: next,
          orderId: arrived[0] ?? "",
          count: fresh.length,
          burstMs: SELLER_ALARM_BURST_MS,
        }),
      );
      return;
    }
    if (next === "stop") {
      stopSellerOrderAlarm();
      return;
    }
    if (arrived.length === 0) return;
    startSellerOrderAlarm(arrived[0] ?? fresh[0] ?? "");
    for (const id of arrived.slice(0, 3)) showNewOrderNotification(id);
  }, [data]);
}

export interface AdminOrdersState {
  data: OrderRecord[];
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

/**
 * SUPER_ADMIN "All orders" board (`GET /admin/orders`). A live server-filtered read (not the
 * hydrated `orders` slice), so status/state/search filters apply across every district instantly.
 */
export function useAdminOrders(filter: api.AdminOrdersFilter = {}, enabled = true): AdminOrdersState {
  return useAdminOrdersSource(filter, api.fetchAdminOrders, enabled);
}

/** DISTRICT_ADMIN board (`GET /admin/district/orders`), scoped server-side to the caller's district. */
export function useDistrictAdminOrders(filter: api.AdminOrdersFilter = {}, enabled = true): AdminOrdersState {
  return useAdminOrdersSource(filter, api.fetchDistrictAdminOrders, enabled);
}

function useAdminOrdersSource(
  filter: api.AdminOrdersFilter,
  fetcher: (f: api.AdminOrdersFilter) => Promise<OrderRecord[]>,
  enabled = true,
): AdminOrdersState {
  const key = JSON.stringify(filter);
  const [data, setData] = useState<OrderRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const dataVersion = usePortalDataVersion();
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    if (!enabled || !remoteConfigured()) {
      setData([]);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    fetcher(JSON.parse(key) as api.AdminOrdersFilter)
      .then((rows) => {
        if (cancelled) return;
        setData(rows);
        setError(null);
      })
      .catch(() => {
        if (cancelled) return;
        setData([]);
        setError("Could not load orders");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fetcher, key, version, dataVersion, enabled]);
  return { data, loading, error, refresh };
}

export function useSellers(
  filter: {
    stateCode?: string | undefined;
    districtCode?: string | undefined;
    status?: SellerStatus | "ALL" | undefined;
  } = {},
) {
  const sellers = usePortalStore((s) => s.sellers);
  const key = JSON.stringify(filter);
  return useMemo(() => api.listSellers(filter), [sellers, key]);
}

/** How often a focus/visibility change may re-read the roster (a tab switch is not a new read). */
const SELLERS_BOARD_FOCUS_MS = 5_000;

/** What the Super Admin Sellers board renders: the loaded batches plus the batch read's counters. */
export interface SellersBoardState {
  /** The rows loaded so far, in the server's order (newest first). */
  rows: SellerRecord[];
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  /** Every row the server's filters match (X-Total-Count), not just the loaded batches. */
  total: number;
  /** True while the server has another batch after the loaded rows. */
  hasMore: boolean;
  refresh: () => void;
  loadMore: () => void;
}

/**
 * The live superadmin seller roster (`GET /sellers?q=&cursor=&limit=`), searched and batched
 * server-side (0233).
 *
 * A search term or status change starts a fresh first batch, so the match runs on the gateway across
 * every seller (owner name, shop name, contact email, owner phone, shop phone, district, state) —
 * not only the rows already loaded. "Load more" appends the next batch from the cursor the server
 * answered with, and `total` drives the board's "N of M shown" counter. The rows live here rather
 * than in the shared store slice: the store keeps the whole-roster hydration every other board reads,
 * and a filtered batch must never shrink it. A failed read is reported (the board keeps its rows,
 * says so, and offers a retry) instead of presenting a stale roster as current.
 */
export function useSellersBoard(
  filter: { q?: string | undefined; status?: SellerStatus | "ALL" | undefined } = {},
): SellersBoardState {
  const q = filter.q?.trim() ?? "";
  const status = filter.status ?? "ALL";
  const [rows, setRows] = useState<SellerRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const lastRun = useRef(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const cursorRef = useRef<string | null>(null);

  useEffect(() => {
    if (!remoteConfigured()) return;
    let cancelled = false;
    const load = () => {
      lastRun.current = Date.now();
      setLoading(true);
      api
        .fetchSellerPage({ q, status, limit: api.SELLERS_PAGE_SIZE })
        .then((page) => {
          if (cancelled) return;
          cursorRef.current = page.nextCursor;
          setRows(page.rows);
          setTotal(page.total);
          setNextCursor(page.nextCursor);
          setError(null);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setError(err instanceof Error ? err.message : "Could not load the seller roster");
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    };
    load();
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastRun.current < SELLERS_BOARD_FOCUS_MS) return;
      load();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [q, status, version]);

  const loadMore = useCallback(() => {
    const cursor = cursorRef.current;
    if (!remoteConfigured() || !cursor || loading || loadingMore) return;
    setLoadingMore(true);
    api
      .fetchSellerPage({ q, status, cursor, limit: api.SELLERS_PAGE_SIZE })
      .then((page) => {
        cursorRef.current = page.nextCursor;
        setNextCursor(page.nextCursor);
        setTotal(page.total);
        setRows((prev) => {
          const seen = new Set(prev.map((seller) => seller.sellerId));
          return [...prev, ...page.rows.filter((seller) => !seen.has(seller.sellerId))];
        });
        setError(null);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : "Could not load the next batch of sellers");
      })
      .finally(() => setLoadingMore(false));
  }, [q, status, loading, loadingMore]);

  return {
    rows,
    loading,
    loadingMore,
    error,
    total,
    hasMore: nextCursor !== null,
    refresh,
    loadMore,
  };
}

export function useStores(filter: { sellerId?: string | undefined; stateCode?: string | undefined } = {}) {
  const stores = usePortalStore((s) => s.stores);
  const key = JSON.stringify(filter);
  return useMemo(() => api.listStores(filter), [stores, key]);
}

/**
 * The caller's real vendors (`GET /seller/stores`) — the data source for the seller console switcher
 * and for scoping seller pages to one shop. Empty when the gateway is unconfigured (local dev).
 *
 * The rows live in ONE shared Zustand slice (`usePortalStore.sellerStores`), so the Orders header
 * chip, the status strip, /seller/restaurant-status and /seller/stores read the same objects: a
 * pause written on one surface is visible on every other without a reload, and a switch can be
 * flipped optimistically without a private copy going stale underneath it.
 */
export function useSellerStores(): {
  stores: api.SellerStoreSummary[];
  loading: boolean;
  reload: () => void;
} {
  const stores = usePortalStore((s) => s.sellerStores);
  const loaded = usePortalStore((s) => s.sellerStoresLoaded);
  const error = usePortalStore((s) => s.sellerStoresError);
  const [version, setVersion] = useState(0);
  const dataVersion = usePortalDataVersion();
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  // Keep the shared 15s revalidation alive for as long as any surface is mounted.
  useEffect(retainSellerStoresPoll, []);

  useEffect(() => {
    if (!remoteConfigured()) return;
    // A landed write or a resumed tab invalidates the list: re-read instead of trusting a copy
    // that predates it.
    readSellerStores();
  }, [version, dataVersion]);

  // A failed read ends the skeleton and shows the retry notice instead of spinning forever. `!error`
  // (not `error === null`) also covers a snapshot persisted before this field existed.
  return { stores, loading: remoteConfigured() && !loaded && !error, reload };
}

/**
 * How often the console re-reads the shop list while it is on screen. Every shop write (live, fee,
 * availability, cover, menu) purges the cached list, so this poll only has to catch a change made
 * on another device — which converges within a minute. The read is conditional (`GET /seller/stores`
 * answers an ETag), so an unchanged list costs one Valkey GET and a bodyless 304 per open console.
 */
const SELLER_STORES_POLL_MS = 60_000;

let sellerStoresReaders = 0;
let sellerStoresTimer: ReturnType<typeof setInterval> | null = null;
let sellerStoresFocusBound = false;

/**
 * One `GET /seller/stores` into the shared slice. It captures the slice's sequence and its per-shop
 * write epochs first, so the response is dropped when a local write (an optimistic pause, another
 * tab) moved the state while the request was in the air — that race is exactly what made a flipped
 * switch snap back, including the window between the flip and the write landing.
 * A failed read keeps the last good list but records why in `sellerStoresError`: the console says the
 * shops may be out of date and offers a retry instead of silently showing stale rows.
 */
export function readSellerStores(): void {
  if (!remoteConfigured()) return;
  const { sellerStoresSeq, sellerStoreWrites } = usePortalStore.getState();
  api
    .fetchSellerStores()
    .then((rows) =>
      usePortalStore.getState().setSellerStores(rows, sellerStoresSeq, sellerStoreWrites),
    )
    .catch((err: unknown) => {
      usePortalStore
        .getState()
        .setSellerStoresError(err instanceof Error ? err.message : "Could not load your shops");
    });
}

function onSellerStoresVisible(): void {
  if (document.visibilityState === "visible") readSellerStores();
}

/**
 * Bring up the console's single shop poller (ref-counted, so N mounted surfaces still cost one
 * timer) and bind the focus/visibility revalidation that makes a status changed on another device
 * or in another tab converge without a manual reload.
 */
function retainSellerStoresPoll(): () => void {
  sellerStoresReaders += 1;
  if (sellerStoresTimer === null) {
    sellerStoresTimer = setInterval(() => {
      if (document.visibilityState !== "hidden") readSellerStores();
    }, SELLER_STORES_POLL_MS);
  }
  if (!sellerStoresFocusBound) {
    document.addEventListener("visibilitychange", onSellerStoresVisible);
    window.addEventListener("focus", onSellerStoresVisible);
    sellerStoresFocusBound = true;
  }
  return () => {
    sellerStoresReaders -= 1;
    if (sellerStoresReaders > 0) return;
    if (sellerStoresTimer !== null) {
      clearInterval(sellerStoresTimer);
      sellerStoresTimer = null;
    }
    if (sellerStoresFocusBound) {
      document.removeEventListener("visibilitychange", onSellerStoresVisible);
      window.removeEventListener("focus", onSellerStoresVisible);
      sellerStoresFocusBound = false;
    }
  };
}

/**
 * The signed-in seller's own platform-fee change requests (`GET /sellers/{id}/platform-fee-requests`).
 * The gateway scopes the read to the caller, so no client-side seller filter is needed.
 */
export function useSellerFeeChangeRequests(sellerId: string): {
  requests: FeeChangeRequest[];
  loading: boolean;
  reload: () => void;
} {
  const [requests, setRequests] = useState<FeeChangeRequest[]>([]);
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState(0);
  const dataVersion = usePortalDataVersion();
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    if (!sellerId || !remoteConfigured()) {
      setRequests([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .listSellerFeeChangeRequests(sellerId)
      .then((rows) => {
        if (!cancelled) setRequests(rows);
      })
      .catch(() => {
        if (!cancelled) setRequests([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sellerId, version, dataVersion]);
  return { requests, loading, reload };
}

/**
 * The seller's own bank / COD / shop-detail change requests (`GET /sellers/{id}/change-requests`,
 * 0212). The gateway scopes the read to the caller; a PENDING row is a change awaiting a
 * SUPER_ADMIN decision, and a REJECTED one carries the reason on the row.
 */
export function useSellerDetailChangeRequests(sellerId: string): {
  requests: SellerDetailChangeRequest[];
  loading: boolean;
  reload: () => void;
} {
  const [requests, setRequests] = useState<SellerDetailChangeRequest[]>([]);
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState(0);
  const dataVersion = usePortalDataVersion();
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    if (!sellerId || !remoteConfigured()) {
      setRequests([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .fetchSellerDetailChangeRequests(sellerId)
      .then((rows) => {
        if (!cancelled) setRequests(rows);
      })
      .catch(() => {
        if (!cancelled) setRequests([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sellerId, version, dataVersion]);
  return { requests, loading, reload };
}

/**
 * The signed-in portal user's notification inbox (`GET /notifications`, notifications.outbox).
 * Read state persists through `POST /notifications/{id}/read` and `/notifications/read-all`.
 */
export function useNotifications(): {
  items: api.PortalNotification[];
  loading: boolean;
  markRead: (id: string) => void;
  markAllRead: () => void;
  reload: () => void;
} {
  const [items, setItems] = useState<api.PortalNotification[]>([]);
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState(0);
  const dataVersion = usePortalDataVersion();
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    if (!remoteConfigured()) {
      setItems([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .fetchNotifications()
      .then((rows) => {
        if (!cancelled) setItems(rows);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [version, dataVersion]);

  const markRead = useCallback((id: string) => {
    setItems((current) =>
      current.map((n) => (n.id === id && !n.readAt ? { ...n, readAt: new Date().toISOString() } : n)),
    );
    api.markNotificationRead(id).catch(() => {
      /* keep the optimistic row; the next reload reconciles with the server */
    });
  }, []);

  const markAllRead = useCallback(() => {
    setItems((current) =>
      current.map((n) => (n.readAt ? n : { ...n, readAt: new Date().toISOString() })),
    );
    api.markAllNotificationsRead().catch(() => {
      /* keep the optimistic rows; the next reload reconciles with the server */
    });
  }, []);

  return { items, loading, markRead, markAllRead, reload };
}

/**
 * The signed-in seller's own application status (`GET /sellers/me`). Drives the real onboarding
 * checklist + status banner so the portal never claims "KYC verified" for an unapproved account.
 */
export function useSellerMe(): { me: SellerRecord | null; loading: boolean } {
  const [me, setMe] = useState<SellerRecord | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!remoteConfigured()) {
      setMe(null);
      return;
    }
    let cancelled = false;
    // The slot this profile may fill is the one the request runs as, captured before it leaves: a
    // response that lands after the seller added or switched account fills nothing.
    const reqSlot = activeAccountSlot();
    setLoading(true);
    api
      .fetchSellerMe()
      .then((row) => {
        if (!cancelled) setMe(row);
        // The account switcher's card: owner, phone and contact email, so a saved account is
        // recognisable before it is the active one (never a token — display metadata only).
        if (!cancelled && row) recordSellerProfile(row, reqSlot);
      })
      .catch(() => {
        if (!cancelled) setMe(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return { me, loading };
}

/**
 * Unread badge count for the seller console bell (`GET /notifications/unread-count`). Polls every
 * 60s while mounted so the bell reflects new order/moderation alerts without a socket, and refetches
 * when the tab regains visibility. Returns 0 (no badge) when the gateway is unconfigured.
 */
export function useUnreadNotifications(): { unread: number } {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!remoteConfigured()) return;
    let cancelled = false;
    const tick = () => {
      api
        .fetchUnreadNotificationCount()
        .then((n) => {
          if (!cancelled) setUnread(n);
        })
        .catch(() => {
          /* keep the last known count; the badge simply doesn't update */
        });
    };
    tick();
    const timer = setInterval(tick, 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return { unread };
}

/**
 * Admin console outbox (`GET /admin/notifications`). Cross-user view of the notification pipeline
 * for delivery monitoring, polled every 30s while mounted. `status` filters by delivery state
 * (PENDING / SENT / FAILED); "ALL" leaves it unfiltered.
 */
export function useAdminNotifications(status: string, enabled = true): {
  items: api.AdminNotification[];
  loading: boolean;
  reload: () => void;
} {
  const [items, setItems] = useState<api.AdminNotification[]>([]);
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState(0);
  const dataVersion = usePortalDataVersion();
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    if (!enabled || !remoteConfigured()) {
      setItems([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    const load = () => {
      setLoading(true);
      api
        .fetchAdminNotifications(status)
        .then((rows) => {
          if (!cancelled) setItems(rows ?? []);
        })
        .catch(() => {
          if (!cancelled) setItems([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    };
    load();
    const timer = setInterval(load, 30_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [status, version, dataVersion, enabled]);

  return { items, loading, reload };
}

/**
 * Admin seller-activity feed (`GET /admin/seller-activity`): new registrations, uploaded KYC
 * documents and fulfilled document requests, polled every 30s while mounted.
 */
export function useSellerActivity(enabled = true): {
  items: api.SellerActivity[];
  loading: boolean;
} {
  const [items, setItems] = useState<api.SellerActivity[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!enabled || !remoteConfigured()) {
      setItems([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    const load = () => {
      setLoading(true);
      api
        .fetchSellerActivity()
        .then((rows) => {
          if (!cancelled) setItems(rows);
        })
        .catch(() => {
          if (!cancelled) setItems([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    };
    load();
    const timer = setInterval(load, 30_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [enabled]);

  return { items, loading };
}

/** States/UTs from `admins.states` (the DB is the authority). */
export function useStates(): api.StateSummary[] {
  const [items, setItems] = useState<api.StateSummary[]>([]);
  useEffect(() => {
    if (!remoteConfigured()) return;
    let cancelled = false;
    api
      .fetchStates()
      .then((rows) => {
        if (!cancelled) setItems(rows ?? []);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return items;
}

/** Districts from `admins.district_master` via GET /geo/districts (the DB is the authority). */
export function useDistricts(): api.DistrictInfo[] {
  const [items, setItems] = useState<api.DistrictInfo[]>([]);
  useEffect(() => {
    if (!remoteConfigured()) return;
    let cancelled = false;
    api
      .fetchDistricts()
      .then((rows) => {
        if (!cancelled) setItems(rows ?? []);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return items;
}

/**
 * Unavailable-page counters for the district roster board (`GET /admin/district-verticals/views`,
 * migration 0178): distinct customers and page loads per district + vertical while that vertical is
 * switched off. Polled live, so a customer hitting the notice shows up without a manual refresh; the
 * rows disappear on the poll after the vertical is switched back on.
 */
export function useDistrictVerticalViews(): {
  data: api.DistrictVerticalViewCount[];
  loading: boolean;
  error: string | null;
} {
  const { data, error, loading } = useLiveJson<api.DistrictVerticalViewCount[]>(
    remoteConfigured() ? "/admin/district-verticals/views" : null,
  );
  return {
    data: data ?? [],
    loading: loading && data === undefined,
    error: data === undefined && error ? "Could not load unavailable views" : null,
  };
}export function useAdminDistricts(stateCode?: string) {
  const [items, setItems] = useState<api.AdminDistrictRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const dataVersion = usePortalDataVersion();

  const reload = useCallback(() => {
    if (!remoteConfigured()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    api
      .listAdminDistricts(stateCode)
      .then((rows) => {
        setItems(rows ?? []);
        setError(null);
      })
      .catch((err: unknown) => {
        setItems([]);
        setError(err instanceof Error ? err.message : "Could not load the district master.");
      })
      .finally(() => setLoading(false));
  }, [stateCode]);

  useEffect(() => {
    reload();
  }, [reload, dataVersion]);

  return { items, loading, error, reload };
}

/**
 * Trashed districts (GET /admin/districts/trash) still inside the 7-day restore window.
 * `enabled` keeps the read lazy: the coverage page only asks for the trash when its Deleted
 * chip is on, so opening the page no longer fires two district reads.
 */
export function useDeletedDistricts(stateCode?: string, enabled = true) {
  const [items, setItems] = useState<api.AdminDistrictRow[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const dataVersion = usePortalDataVersion();

  const reload = useCallback(() => {
    if (!enabled) return;
    if (!remoteConfigured()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    api
      .listDeletedDistricts(stateCode)
      .then((rows) => {
        setItems(rows);
        setError(null);
      })
      .catch((err: unknown) => {
        setItems([]);
        setError(err instanceof Error ? err.message : "Could not load deleted districts.");
      })
      .finally(() => setLoading(false));
  }, [enabled, stateCode]);

  useEffect(() => {
    if (!enabled) {
      setItems([]);
      setError(null);
      setLoading(false);
      return;
    }
    reload();
  }, [enabled, reload, dataVersion]);

  return { items, loading, error, reload };
}

/** Ad placements from `ads.placements` via GET /ads/placements (the DB is the authority). */
export function usePlacements(): api.PlacementSummary[] {
  const [items, setItems] = useState<api.PlacementSummary[]>([]);
  useEffect(() => {
    if (!remoteConfigured()) return;
    let cancelled = false;
    api
      .fetchPlacements()
      .then((rows) => {
        if (!cancelled) setItems(rows);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return items;
}

/** Active top-level categories of one app from `GET /categories?app=` (taxonomy is the authority). */
export function useCategories(app: import("@/data/types").Sector): api.CategoryRow[] {
  const [items, setItems] = useState<api.CategoryRow[]>([]);
  useEffect(() => {
    if (!remoteConfigured()) return;
    let cancelled = false;
    api
      .fetchCategories(app)
      .then((rows) => {
        if (!cancelled) setItems(rows);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [app]);
  return items;
}

/** Full active category tree of one app (`GET /categories?app=`), for seller product creation. */
export function useCategoryTree(app: import("@/data/types").Sector): api.CategoryRow[] {
  const [items, setItems] = useState<api.CategoryRow[]>([]);
  useEffect(() => {
    if (!remoteConfigured()) return;
    let cancelled = false;
    api
      .fetchCategoryTree(app)
      .then((rows) => {
        if (!cancelled) setItems(rows);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [app]);
  return items;
}

/**
 * The taxonomy tree the SDUI Studio's sub-category picker offers for one surface. A Mart/Food/Pharma
 * screen edits rails that fill from its own app, so it gets that app's tree; a Main Home rail may
 * merchandize across MART, FOOD and PHARMA, so Home gets all three merged. Offering only the MART
 * tree on every screen is what let a Food rail be published with a leaf of the wrong app and compile
 * to 0 rows.
 */
export function useStudioCategoryTree(
  screen: "home" | "mart" | "food" | "pharma",
): api.CategoryRow[] {
  const [items, setItems] = useState<api.CategoryRow[]>([]);
  useEffect(() => {
    if (!remoteConfigured()) return;
    const apps: import("@/data/types").Sector[] =
      screen === "home"
        ? ["MART", "FOOD", "PHARMA"]
        : [screen.toUpperCase() as import("@/data/types").Sector];
    let cancelled = false;
    Promise.all(
      apps.map((app) => api.fetchCategoryTree(app).catch(() => [] as api.CategoryRow[])),
    )
      .then((trees) => {
        if (!cancelled) setItems(trees.flat());
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [screen]);
  return items;
}

/**
 * Facet groups + options defined for a sub-category (`GET /categories/{id}/attribute-groups`). The
 * seller dish form renders these dynamically and the chip auto-tagger matches option keywords against
 * the dish name.
 */
export function useSubcategoryAttributes(subcategoryId: string | null | undefined): {
  groups: api.MenuAttributeGroup[];
  loading: boolean;
} {
  const [groups, setGroups] = useState<api.MenuAttributeGroup[]>([]);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!subcategoryId || !remoteConfigured()) {
      setGroups([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .fetchSubcategoryAttributes(subcategoryId)
      .then((rows) => {
        if (!cancelled) setGroups(rows);
      })
      .catch(() => {
        if (!cancelled) setGroups([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [subcategoryId]);
  return { groups, loading };
}

/**
 * GST rate pick-list (`GET /admin/tax/gst-rate-categories`). `reload` re-fetches after a portal write
 * so the categories sheet and the GST rates page never show a stale slab.
 */
export function useGSTRateCategories() {
  const [items, setItems] = useState<api.GSTRateCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const dataVersion = usePortalDataVersion();
  useEffect(() => {
    if (!remoteConfigured()) {
      setItems([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .listGSTRateCategories()
      .then((rows) => {
        if (!cancelled) setItems(rows);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load GST rates.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [nonce, dataVersion]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { items, loading, error, reload };
}

/**
 * Trashed categories (`GET /admin/categories/trash`) still inside the 7-day restore window. Mirrors
 * `useDeletedDistricts` so both admin trash tabs share one shape.
 */
export function useDeletedCategories(app?: api.CategoryApp | "ALL") {
  const [items, setItems] = useState<api.CategoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const dataVersion = usePortalDataVersion();

  const reload = useCallback(() => {
    if (!remoteConfigured()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    api
      .listDeletedCategories(app)
      .then((rows) => {
        setItems(rows);
        setError(null);
      })
      .catch((err: unknown) => {
        setItems([]);
        setError(err instanceof Error ? err.message : "Could not load deleted categories.");
      })
      .finally(() => setLoading(false));
  }, [app]);

  useEffect(() => {
    reload();
  }, [reload, dataVersion]);

  return { items, loading, error, reload };
}

/** One IST-day analytics bucket (from checkout.orders via GET /analytics/series). */type AnalyticsDailyPoint = import("@/data/types").DailyPoint;

/** Live daily GMV/orders for a scope (global | seller | state | product) — the DB is the source. */
export function useAnalyticsSeries(
  scope: api.AnalyticsScope,
  id: string,
  days = 30,
): AnalyticsDailyPoint[] {
  const [items, setItems] = useState<AnalyticsDailyPoint[]>([]);
  useEffect(() => {
    if (!remoteConfigured()) return;
    if (scope !== "global" && id === "") {
      setItems([]);
      return;
    }
    let cancelled = false;
    api
      .fetchAnalyticsSeries(scope, id, days)
      .then((rows) => {
        if (!cancelled) setItems(rows);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [scope, id, days]);
  return items;
}

/**
 * Executive money board (GET /admin/analytics/financials), refreshed when the geo slice or the
 * window changes. `days` omitted is the all-time slice the Home board reads; 7/30/90 is the
 * IST-day window with its previous-period snapshot.
 */
export function useFinancials(
  f: api.GeoQuery = {},
  days?: number,
  refreshKey = 0,
): { data: api.Financials | null; failed: boolean } {
  const [data, setData] = useState<api.Financials | null>(null);
  const [failed, setFailed] = useState(false);
  const key = [f.state, f.jilla, f.district, f.zone, f.sellerId, days ?? 0, refreshKey].join("|");
  useEffect(() => {
    if (!remoteConfigured()) return;
    let cancelled = false;
    api
      .fetchFinancials(f, days)
      .then((rows) => {
        if (!cancelled) {
          setData(rows);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { data, failed };
}

/** Vertical velocity (GET /admin/analytics/velocity). */
export function useVelocity(f: api.GeoQuery = {}): api.VelocityRow[] {
  const [rows, setRows] = useState<api.VelocityRow[]>([]);
  const key = [f.state, f.district, f.zone].join("|");
  useEffect(() => {
    if (!remoteConfigured()) return;
    let cancelled = false;
    api
      .fetchVelocity(f)
      .then((r) => {
        if (!cancelled) setRows(r);
      })
      .catch(() => {
        if (!cancelled) setRows([]);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return rows;
}

/** Live seller/state/product totals from GET /analytics/ranks (used by the overview rankings). */
export function useAnalyticsRanks(days = 30): api.AnalyticsRanks {
  const [ranks, setRanks] = useState<api.AnalyticsRanks>({ sellers: [], states: [], products: [] });
  useEffect(() => {
    if (!remoteConfigured()) return;
    let cancelled = false;
    api
      .fetchAnalyticsRanks(days)
      .then((rows) => {
        if (!cancelled) setRanks(rows);
      })
      .catch(() => {
        if (!cancelled) setRanks({ sellers: [], states: [], products: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [days]);
  return ranks;
}

/**
 * Super Admin routing telemetry (`GET /analytics/routing`): Google Routes quota usage against
 * the 70,000 India Essentials free cap, H3 fallback count, quote-lock cache hits and the average
 * quoted vs actual rider distance. Live DB read — no seeded numbers.
 */
export function useRoutingMetrics(): { data: api.RoutingMetrics | null; failed: boolean } {
  const [data, setData] = useState<api.RoutingMetrics | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!remoteConfigured()) return;
    let cancelled = false;
    api
      .fetchRoutingMetrics()
      .then((rows) => {
        if (!cancelled) {
          setData(rows);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return { data, failed };
}

/**
 * Store reviews for the signed-in seller (`GET /seller/reviews`). Returns rows plus a reload so a
 * written reply refetches from Postgres instead of mutating a local copy.
 */
export function useSellerReviews(limit = 100): {
  reviews: api.SellerReviewRow[];
  loading: boolean;
  reload: () => void;
} {
  const [reviews, setReviews] = useState<api.SellerReviewRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!remoteConfigured()) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .fetchSellerReviews(limit)
      .then((rows) => {
        if (!cancelled) setReviews(rows);
      })
      .catch(() => {
        if (!cancelled) setReviews([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [limit, tick]);
  return { reviews, loading, reload: () => setTick((n) => n + 1) };
}

/** The seller's own support queue, read from `GET /support/tickets`. */
export function useSellerSupportTickets(): {
  tickets: api.SellerSupportTicket[];
  loading: boolean;
  reload: () => void;
} {
  const [tickets, setTickets] = useState<api.SellerSupportTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!remoteConfigured()) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .fetchSellerSupportTickets()
      .then((rows) => {
        if (!cancelled) setTickets(rows);
      })
      .catch(() => {
        if (!cancelled) setTickets([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tick]);
  return { tickets, loading, reload: () => setTick((n) => n + 1) };
}

/**
 * Resolves the active vendor for the console: the persisted `activeStoreId` when it still exists among
 * the caller's vendors, else the first vendor. Returns the vendor plus a setter.
 *
 * The persisted id can outlive its shop (a vendor was removed, or the seller signed in on another
 * account in the same browser), and the native shell's injected `vendorId` can name a shop this
 * seller does not own. Both cases are reconciled here — falling back to a real shop and persisting
 * the choice — so no store-scoped page is ever left scoped to a vendor that is not in the list.
 */
export function useActiveStore(): {
  stores: api.SellerStoreSummary[];
  loading: boolean;
  activeStore: api.SellerStoreSummary | null;
  storeScopeVersion: number;
  setActiveStoreId: (id: string | null) => void;
} {
  const { stores, loading } = useSellerStores();
  const activeStoreId = usePortalStore((s) => s.activeStoreId);
  const storesLoaded = usePortalStore((s) => s.sellerStoresLoaded);
  const role = usePortalStore((s) => s.session?.role);
  const sellerId = usePortalStore((s) => s.session?.sellerId ?? "");
  const storeScopeVersion = usePortalStore((s) => s.storeScopeVersion);
  const setActiveStoreId = usePortalStore((s) => s.setActiveStoreId);
  // A session that names another seller is a different account: the shop chosen for the seller
  // who left must never scope the console for the new one. The chosen shop is reset the moment
  // the session's seller changes (sign-in, account switch, sign-out), BEFORE the new seller's
  // shop list is read, so the console always scopes to the seller the session belongs to.
  const scopedSeller = useRef<string | null>(null);
  useEffect(() => {
    const previous = scopedSeller.current;
    scopedSeller.current = sellerId;
    if (previous === null || previous === sellerId) return;
    setActiveStoreId(null);
  }, [sellerId, setActiveStoreId]);
  // Only the signed-in seller's own shops. A row that names another seller — a read that landed
  // across a switch, a list replayed from before it — is never offered as this console's scope nor
  // allowed to name this account's card; a row with no owner is kept (an older gateway build does
  // not send one) and is covered by the card's own seller check.
  const ownedStores = useMemo(() => {
    const owner = sellerId.trim();
    if (role !== "SELLER" || owner === "") return stores;
    return stores.filter((s) => s.sellerId === "" || s.sellerId === owner);
  }, [stores, role, sellerId]);
  useEffect(() => {
    if (ownedStores.length === 0) return;
    const owned = ownedStores.some((s) => s.storeId === activeStoreId);
    if (owned) return;
    // Prefer the vendor the native seller shell had active, then the first shop the seller owns.
    const injected = typeof window !== "undefined" ? window.__faazio?.vendorId : undefined;
    const next =
      injected && ownedStores.some((s) => s.storeId === injected) ? injected : ownedStores[0]!.storeId;
    setActiveStoreId(next);
  }, [activeStoreId, ownedStores, setActiveStoreId]);
  const activeStore =
    ownedStores.find((s) => s.storeId === activeStoreId) ??
    (ownedStores.length > 0 ? ownedStores[0]! : null);
  useEffect(() => {
    // Boot, switch, or a landed shop list: the card is overwritten from what the gateway reports for
    // the slot signed in now (shop name + sector pill), so a card that another account's read
    // stamped can never survive a console load — and a shop another seller owns never names it.
    if (!storesLoaded && stores.length === 0) return;
    healActiveAccountCard({
      slot: activeAccountSlot(),
      sellerId,
      stores: ownedStores,
      storesLoaded,
      activeStoreId: activeStore?.storeId ?? null,
    });
  }, [activeStore, ownedStores, stores.length, storesLoaded, sellerId]);
  return { stores: ownedStores, loading, activeStore, storeScopeVersion, setActiveStoreId };
}

/** Seller console scope: the signed-in account plus its active vendor. */
export function useSellerScope(): {
  sellerId: string;
  stores: api.SellerStoreSummary[];
  activeStore: api.SellerStoreSummary | null;
  storeId: string;
  storeScopeVersion: number;
  loading: boolean;
  /** Why the last `GET /seller/stores` read failed, or null — a page says so instead of guessing. */
  sellerStoresError: string | null;
  /** Re-read the shop list after a failed read (the retry a page offers). */
  reloadStores: () => void;
  setActiveStoreId: (id: string | null) => void;
} {
  const sellerId = usePortalStore((s) => s.session?.sellerId ?? "");
  const sellerStoresError = usePortalStore((s) => s.sellerStoresError);
  const { stores, activeStore, loading, storeScopeVersion, setActiveStoreId } = useActiveStore();
  const { reload } = useSellerStores();
  return {
    sellerId,
    stores,
    activeStore,
    storeId: activeStore?.storeId ?? "",
    storeScopeVersion,
    loading,
    sellerStoresError,
    reloadStores: reload,
    setActiveStoreId,
  };
}

/** True briefly after the active store changes, so a shell can show a subtle scope-changed cue. */
export function useStoreSwitching(ms = 400): boolean {
  const storeScopeVersion = usePortalStore((s) => s.storeScopeVersion);
  const [switching, setSwitching] = useState(false);
  useEffect(() => {
    if (storeScopeVersion === 0) return;
    setSwitching(true);
    const timer = window.setTimeout(() => setSwitching(false), ms);
    return () => window.clearTimeout(timer);
  }, [storeScopeVersion, ms]);
  return switching;
}

export function useCampaigns(filter: { stateCode?: string | undefined } = {}) {
  const campaigns = usePortalStore((s) => s.campaigns);
  const key = JSON.stringify(filter);
  return useMemo(() => api.listCampaigns(filter), [campaigns, key]);
}

export function useSectorCaps() {
  return usePortalStore((s) => s.sectorCaps);
}

export function useOptins(filter: { sellerId?: string | undefined; campaignId?: string | undefined } = {}) {
  const optins = usePortalStore((s) => s.optins);
  const key = JSON.stringify(filter);
  return useMemo(() => api.listOptins(filter), [optins, key]);
}

export function useCoupons(filter: { stateCode?: string | undefined; scope?: "GLOBAL" | "STATE" } = {}) {
  const coupons = usePortalStore((s) => s.coupons);
  const key = JSON.stringify(filter);
  return useMemo(() => api.listCoupons(filter), [coupons, key]);
}

export function useAdSlots(
  filter: { sellerId?: string | undefined; stateCode?: string | undefined; storeId?: string | undefined } = {},
) {
  const adSlots = usePortalStore((s) => s.adSlots);
  const key = JSON.stringify(filter);
  return useMemo(() => api.listAdSlots(filter), [adSlots, key]);
}

/** Seller campaigns with item stats, or every campaign for an admin board. */
export function useAdOrders(sellerId?: string, enabled = true): LiveRead<api.AdOrder[]> {
  const q = sellerId ? `?sellerId=${encodeURIComponent(sellerId)}` : "";
  return useLiveJson<api.AdOrder[]>(enabled && remoteConfigured() ? `/ads/orders${q}` : null);
}

/** The signed-in seller's sales-deducted spend for the current cycle. */
export function useAdSummary(sellerId?: string, enabled = true): LiveRead<api.AdSpendSummary | null> {
  const q = sellerId ? `?sellerId=${encodeURIComponent(sellerId)}` : "";
  return useLiveJson<api.AdSpendSummary | null>(enabled && remoteConfigured() ? `/ads/summary${q}` : null);
}

export function useAdRateCard(): LiveRead<api.AdRate[]> {
  return useLiveJson<api.AdRate[]>(remoteConfigured() ? "/ads/rate-card" : null, { poll: false });
}

/** Super Admin: the sellers a campaign can be bought for, searched by shop/owner/phone/email. */
export function useAdSellerSearch(query: string): LiveRead<api.AdSpendSummary[]> {
  const q = query.trim() ? `?query=${encodeURIComponent(query.trim())}` : "";
  return useLiveJson<api.AdSpendSummary[]>(
    remoteConfigured() ? `/ads/admin/sellers${q}` : null,
    { poll: false },
  );
}

/** Super Admin: one seller's spend, net payable and campaigns. */
export function useAdminSellerAds(sellerId: string): LiveRead<api.AdminSellerAds | null> {
  return useLiveJson<api.AdminSellerAds | null>(
    remoteConfigured() && sellerId ? `/ads/admin/sellers/${encodeURIComponent(sellerId)}` : null,
  );
}

export function useDistrictAdmins(districtCode?: string) {
  const admins = usePortalStore((s) => s.districtAdmins);
  return useMemo(() => api.listDistrictAdmins(districtCode), [admins, districtCode]);
}

export function useReviews(filter: { sellerId?: string | undefined; flaggedOnly?: boolean | undefined } = {}) {
  const reviews = usePortalStore((s) => s.reviews);
  const key = JSON.stringify(filter);
  return useMemo(() => api.listReviews(filter), [reviews, key]);
}

export function useAuditLogs(
  filter: { actorRole?: Role | undefined; entity?: string | undefined; query?: string | undefined } = {},
) {
  const logs = usePortalStore((s) => s.auditLogs);
  const key = JSON.stringify(filter);
  return useMemo(() => api.listAuditLogs(filter), [logs, key]);
}

export function useLedger(sellerId: string) {
  const ledger = usePortalStore((s) => s.ledger);
  return useMemo(() => api.listLedger(sellerId), [ledger, sellerId]);
}

export function usePayouts(sellerId: string) {
  const payouts = usePortalStore((s) => s.payouts);
  return useMemo(() => api.listPayouts(sellerId), [payouts, sellerId]);
}

export function useProduct(productId: string) {
  const products = usePortalStore((s) => s.products);
  return useMemo(() => api.getProduct(productId), [products, productId]);
}

export function useOrder(orderId: string) {
  const orders = usePortalStore((s) => s.orders);
  return useMemo(() => api.getOrder(orderId), [orders, orderId]);
}

/** SUPER_ADMIN single-order drill-in (`GET /admin/orders/{id}`): line items + latest delivery job. */
export function useAdminOrder(orderId: string): {
  order: api.AdminOrderDetail | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
} {
  const [order, setOrder] = useState<api.AdminOrderDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const dataVersion = usePortalDataVersion();
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    if (!orderId || !remoteConfigured()) {
      setOrder(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .getAdminOrder(orderId)
      .then((detail) => {
        if (cancelled) return;
        setOrder(detail);
        setError(detail ? null : "Order not found");
      })
      .catch(() => {
        if (cancelled) return;
        setOrder(null);
        setError("Could not load order");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [orderId, version, dataVersion]);
  return { order, loading, error, refresh };
}

export function useSeller(sellerId: string) {
  const sellers = usePortalStore((s) => s.sellers);
  return useMemo(() => api.getSeller(sellerId), [sellers, sellerId]);
}

/**
 * The seller's payout account (`GET /sellers/{id}/bank-account`), hydrated on mount. A 404 is an
 * honest empty (no account yet); a transport error leaves the last-known slice in place.
 */
export function useBankAccount(sellerId: string): {
  account: BankAccount | undefined;
  loading: boolean;
  reload: () => void;
} {
  const accounts = usePortalStore((s) => s.bankAccounts);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const dataVersion = usePortalDataVersion();
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    if (!sellerId || !remoteConfigured()) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .fetchBankAccount(sellerId)
      .catch(() => {
        /* keep the last-known slice; the gateway is the only source */
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sellerId, version, dataVersion]);
  const account = useMemo(() => api.getBankAccount(sellerId), [accounts, sellerId]);
  return { account, loading, reload };
}

/** The seller's staff sub-users (hydrated from `sellers.sub_users`). */
export function useSubUsers(sellerId: string): SubUser[] {
  const subUsers = usePortalStore((s) => s.subUsers);
  return useMemo(() => api.listSubUsers(sellerId), [subUsers, sellerId]);
}

/** The seller's alert preferences (hydrated from `sellers.notification_preferences`). */
export function useNotificationPreferences(): NotificationPreferences {
  const prefs = usePortalStore((s) => s.notificationPreferences);
  return useMemo(() => api.getNotificationPreferences(), [prefs]);
}

export function usePrescriptions(
  filter: { sellerId?: string | undefined; storeId?: string | undefined; status?: import("@/data/types").PrescriptionStatus | "ALL" | undefined } = {},
) {
  const prescriptions = usePortalStore((s) => s.prescriptions);
  const key = JSON.stringify(filter);
  return useMemo(() => api.listPrescriptions(filter), [prescriptions, key]);
}

export function useBloodRequests(
  filter: { stateCode?: string | undefined; city?: string | undefined; bloodGroup?: string | undefined } = {},
) {
  const bloodRequests = usePortalStore((s) => s.bloodRequests);
  const key = JSON.stringify(filter);
  return useMemo(() => api.listBloodRequests(filter), [bloodRequests, key]);
}

export function useSduiLayouts(
  filter: { layoutId?: string | undefined; districtId?: string | undefined } = {},
) {
  const sduiLayouts = usePortalStore((s) => s.sduiLayouts);
  const key = JSON.stringify(filter);
  return useMemo(() => api.listSduiLayouts(filter), [sduiLayouts, key]);
}

// In-memory page cache for the admin customer directory. A page is 50 PII rows with a join, so a
// pagination click back to a page seen moments ago should paint instantly instead of re-reading the
// gateway. 30 s matches the gateway's Valkey TTL (cache.TTLAdminCustomers); the portal freshness bus
// (dataVersion) and refresh() bust it. Single-flight so two readers of the same page share a request.
const CUSTOMERS_TTL_MS = 30_000;
const customersCache = new Map<string, { page: api.CustomersPage; at: number }>();
const customersInflight = new Map<string, Promise<api.CustomersPage>>();
// Admin sessions page through many filter/window combinations; keep the most recent 40 pages only.
const CUSTOMERS_CACHE_MAX = 40;

function rememberCustomersPage(key: string, page: api.CustomersPage) {
  customersCache.delete(key);
  customersCache.set(key, { page, at: Date.now() });
  while (customersCache.size > CUSTOMERS_CACHE_MAX) {
    const oldest = customersCache.keys().next().value;
    if (oldest === undefined) break;
    customersCache.delete(oldest);
  }
}

function customersPage(key: string, filter: api.CustomersFilter): Promise<api.CustomersPage> {
  const running = customersInflight.get(key);
  if (running) return running;
  const p = api
    .fetchCustomers(filter)
    .then((page) => {
      rememberCustomersPage(key, page);
      return page;
    })
    .finally(() => {
      customersInflight.delete(key);
    });
  customersInflight.set(key, p);
  return p;
}

export function useCustomers(filter: api.CustomersFilter = {}): api.CustomersState {
  const dataVersion = usePortalDataVersion();
  // dataVersion is part of the key: a write elsewhere (freshness bus) never reads a pre-write page.
  const key = `${dataVersion}|${JSON.stringify(filter)}`;
  const keyRef = useRef(key);
  keyRef.current = key;
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const seeded = customersCache.get(key);
  const [data, setData] = useState<CustomerRecord[]>(seeded?.page.items ?? []);
  const [total, setTotal] = useState(seeded?.page.total ?? 0);
  const [totalOrders, setTotalOrders] = useState(seeded?.page.totalOrders ?? 0);
  const [totalSpendPaisa, setTotalSpendPaisa] = useState(seeded?.page.totalSpendPaisa ?? 0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => {
    customersCache.delete(keyRef.current);
    setVersion((v) => v + 1);
  }, []);
  useEffect(() => {
    if (!remoteConfigured()) {
      setData([]);
      return;
    }
    const hit = customersCache.get(key);
    const apply = (page: api.CustomersPage) => {
      setData(page.items);
      setTotal(page.total);
      setTotalOrders(page.totalOrders);
      setTotalSpendPaisa(page.totalSpendPaisa);
      setError(null);
    };
    if (hit) {
      apply(hit.page);
      // Fresh enough: serve from memory and skip the network entirely.
      if (Date.now() - hit.at < CUSTOMERS_TTL_MS) {
        setLoading(false);
        return;
      }
    }
    // No cache (or stale): a stale page stays on screen while one background refresh runs.
    setLoading(!hit);
    let cancelled = false;
    customersPage(key, filterRef.current)
      .then((page) => {
        if (!cancelled) apply(page);
      })
      .catch(() => {
        if (cancelled) return;
        if (!hit) {
          setData([]);
          setTotal(0);
          setTotalOrders(0);
          setTotalSpendPaisa(0);
          setError("Could not load customers");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [key, version]);
  return { data, total, totalOrders, totalSpendPaisa, loading, error, refresh };
}

export function useMenus(
  filter: { sellerId?: string | undefined; venueId?: string | undefined; status?: import("@/data/types").ProductStatus | "ALL" | undefined } = {},
) {
  const menus = usePortalStore((s) => s.menus);
  const key = JSON.stringify(filter);
  return useMemo(() => api.listMenus(filter), [menus, key]);
}

export function useTickets(
  filter: { stateCode?: string | undefined; status?: import("@/data/types").TicketStatus | "ALL" | undefined; query?: string | undefined } = {},
) {
  const tickets = usePortalStore((s) => s.tickets);
  const key = JSON.stringify(filter);
  return useMemo(() => api.listTickets(filter), [tickets, key]);
}

export function useRewardRates() {
  const rate = usePortalStore((s) => s.rewardRates);
  return useMemo(() => api.getRewardRates(), [rate]);
}

export function useRewardLedger() {
  const ledger = usePortalStore((s) => s.rewardLedger);
  return useMemo(() => api.listRewardLedger(), [ledger]);
}

/** Customers who reached a streak milestone (day 6 by default), newest/best first. */
export function useStreakAchievers(
  milestone = 6,
): LiveRead<{ milestone: number; items: StreakAchiever[] }> {
  return useLiveJson<{ milestone: number; items: StreakAchiever[] }>(
    remoteConfigured() ? `/rewards/achievers?milestone=${milestone}` : null,
  );
}

/** One customer's User 360 (GET /admin/users/{id}/360): metrics, loyalty, keywords and ledger. */
export function useUser360(userId: string | null): {
  data: api.User360 | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
} {
  const [data, setData] = useState<api.User360 | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    if (!userId || !remoteConfigured()) {
      setData(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .fetchUser360(userId)
      .then((view) => {
        if (!cancelled) setData(view);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load the customer");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId, version]);
  return { data, loading, error, reload };
}

/** Half-filled "Sell with us" forms mirrored from the app, most recently touched first. */
export function useSellerDrafts(enabled = true): LiveRead<SellerDraftRecord[]> {
  return useLiveJson<SellerDraftRecord[]>(
    enabled && remoteConfigured() ? "/seller-drafts" : null,
  );
}

/**
 * Super Admin Food dish review queue (`GET /admin/menus/queue?status=&storeId=&q=`). Every dish is
 * read newest submission first, and the scope is resolved server-side: a super admin sees every
 * store, a district admin only their own sellers. Polled live so a dish a seller just submitted
 * lands without a manual reload. `status: null` reads every status (the ALL tab); omitting the
 * filter key pauses the read entirely.
 */
export function useAdminMenuQueue(
  filter: { status?: string | null | undefined; storeId?: string | undefined; q?: string | undefined } = {},
): LiveRead<MenuItemRecord[]> {
  const query = new URLSearchParams();
  if (filter.status) query.set("status", filter.status);
  if (filter.storeId) query.set("storeId", filter.storeId);
  if (filter.q?.trim()) query.set("q", filter.q.trim());
  const qs = query.toString();
  const path =
    filter.status === undefined ? null : `/admin/menus/queue${qs ? `?${qs}` : ""}`;
  const { data: raw, error, loading, refreshing, refresh } = useLiveJson<Record<string, unknown>[]>(
    remoteConfigured() ? path : null,
    { intervalMs: 15_000, idleIntervalMs: 45_000 },
  );
  const data = useMemo(
    () => (raw ? raw.map((row) => api.mapMenuItemRow(row)) : undefined),
    [raw],
  );
  // Revalidate with the mapped rows so a refresh returns what the board renders, not the wire shape.
  const refreshMenus = useCallback(
    () => refresh().then((rows) => rows?.map((row) => api.mapMenuItemRow(row))),
    [refresh],
  );
  return { data, error, loading, refreshing, refresh: refreshMenus };
}

/** The signed-in seller's payout cadence (sellers.sellers.payout_cycle, migration 0150). */
export function usePayoutCycle(enabled = true): {
  cycle: api.PayoutCycle | null;
  loading: boolean;
  reload: () => void;
} {
  const [cycle, setCycle] = useState<api.PayoutCycle | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [version, setVersion] = useState(0);
  const dataVersion = usePortalDataVersion();
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    if (!enabled || !remoteConfigured()) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .fetchPayoutCycle()
      .then((next) => {
        if (!cancelled) setCycle(next);
      })
      .catch(() => {
        /* the gateway is the only source; keep the last-known value */
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, version, dataVersion]);
  return { cycle, loading, reload };
}
