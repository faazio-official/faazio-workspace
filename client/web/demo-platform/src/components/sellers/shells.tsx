"use client";
// Seller console shells ported from the seller app vite reference. The seller layout renders
// `SellerAppShell` (RoleGate + desktop sidebar + mobile frame + floating tab bar); pages compose
// their own headers from OrdersTopBar / OutletHeader / PageHeader. Admin consoles never import
// these — the seller shell owns the frame + nav, pages are just content.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import {
  Bell,
  ChevronRight,
  ClipboardList,
  ScanLine,
  Store,
  Wallet,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  useActiveStore,
  useLiveSellerOrders,
  useSellerMe,
  useSellerStores,
  useStoreSwitching,
  useUnreadNotifications,
} from "@/lib/api/hooks";
import { usePortalStore } from "@/lib/api/store";
import { useSession } from "@/lib/hooks/useSession";
import { RoleGate } from "@/components/layout/RoleGate";
import { SellerPushBridge } from "@/components/layout/SellerPushBridge";
import { AlertPermissionBanner } from "@/components/notifications/AlertPermissionBanner";
import { IncomingOrderOverlay } from "@/components/sellers/IncomingOrderOverlay";
import { useSessionExpired } from "@/lib/api/sessionExpired";
import { enableOrderAlerts, soundOptIn, soundReady } from "@/lib/notifications/newOrderAlarm";
import { AlertStatusDot } from "@/components/notifications/AlertStatusDot";
import { NotificationPushBridge } from "@/components/notifications/NotificationPushBridge";
import { SellerDesktopShell } from "@/components/sellers/desktop-shell";
import { StoreSwitcher } from "@/components/sellers/StoreSwitcher";
import { SellerLocaleProvider, useSellerT } from "@/lib/i18n/seller";
import { sectorLabel } from "@/lib/sector";
import type { Sector } from "@/data/types";

type SellerTab = {
  key: "orders" | "shop" | "money" | "notifications";
  label: string;
  icon: typeof ClipboardList;
  /** Where the tab lands. Shop is sector-aware: a Food shop sells dishes, the rest sell pack listings. */
  to: string;
  /** Every route that keeps this tab lit, so no screen is ever left with an empty tab bar. */
  matches: string[];
};

/**
 * The three console tabs, and the only navigation the mobile bar and the desktop sidebar share.
 * Orders = daily operations, Shop = catalog plus stock, Money = earnings plus every account surface.
 * One definition, so the two shells can never disagree about where a route belongs.
 */
export function sellerTabs(sector?: Sector | null): SellerTab[] {
  return [
    {
      key: "orders",
      label: "Orders",
      icon: ClipboardList,
      to: "/seller/orders",
      matches: ["/seller/orders", "/seller/prescriptions"],
    },
    {
      key: "shop",
      label: "Shop",
      icon: Store,
      to: sector === "FOOD" ? "/seller/menus" : "/seller/products",
      matches: [
        "/seller/products",
        "/seller/menus",
        "/seller/inventory",
        "/seller/offers",
        "/seller/pricing",
        "/seller/stores",
        "/seller/outlet-info",
      ],
    },
    {
      key: "money",
      label: "Money",
      icon: Wallet,
      to: "/seller/money",
      matches: [
        "/seller/money",
        "/seller/payments",
        "/seller/ads",
        "/seller/analytics",
        "/seller/reviews",
        "/seller/settings",
        "/seller/alert-health",
        "/seller/support",
        "/seller/explore",
        "/seller/fee-history",
      ],
    },
    {
      // The inbox is its own destination (it was nested under Money): an order alert or a review
      // decision is what a seller acts on next, so it gets a tab and an unread badge.
      key: "notifications",
      label: "Notifications",
      icon: Bell,
      to: "/seller/notifications",
      matches: ["/seller/notifications"],
    },
  ];
}

/** The tab a pathname belongs to. `/seller` is the console root and belongs to Orders. */
export function activeSellerTab(pathname: string, tabs: SellerTab[]): SellerTab | null {
  if (pathname === "/seller") return tabs.find((t) => t.key === "orders") ?? null;
  return (
    tabs.find(
      (t) => t.to === pathname || t.matches.some((m) => pathname === m || pathname.startsWith(`${m}/`)),
    ) ?? null
  );
}

/** The four states the console can show for a shop, derived from the gateway's own row. */
export type ShopStatus = "NOT_LIVE" | "PAUSED" | "OFF_HOURS" | "OPEN";

type ShopStatusFields = {
  isLive?: boolean | undefined;
  manualClosed?: boolean | undefined;
  isOpen?: boolean | undefined;
  openTime?: string | undefined;
  closeTime?: string | undefined;
};

/**
 * The one sentence for a shop the Super Admin has not approved yet. The status page and the Orders
 * strip both read it, so the seller never sees two different explanations for the same lock.
 */
export const NOT_LIVE_PENDING_COPY =
  "Pending Super Admin verification — your shop will go live once approved";

/**
 * ONE definition of "what is this shop doing right now" for the whole console. `isOpen` is the
 * gateway's orderable flag (live + approved + not paused + inside the active hours or a rush
 * window), so the toggle, the header and the order list can never promise orders that checkout
 * refuses — the false "Online" a seller saw during their scheduled closed hours is this reading.
 */
export function shopStatus(store?: ShopStatusFields | null): ShopStatus {
  if (!store || !store.isLive) return "NOT_LIVE";
  if (store.manualClosed === true) return "PAUSED";
  if (store.isOpen === false) return "OFF_HOURS";
  return "OPEN";
}

/** The plain-English status line shown next to the switch and in the header. */
export function shopStatusLabel(store?: ShopStatusFields | null): string {
  switch (shopStatus(store)) {
    case "PAUSED":
      return "Paused by you";
    case "OFF_HOURS":
      // The window is the reason the switch is off, so it is named on the switch itself (and the
      // same line links to /seller/stores on the status page to change it).
      return store?.openTime || store?.closeTime
        ? `Closed (Scheduled hours: ${store?.openTime || "—"} – ${store?.closeTime || "—"})`
        : "Closed (outside your scheduled hours)";
    case "OPEN":
      return "Accepting orders";
    default:
      return "Not live yet";
  }
}

/** The shop is taking orders right now. Reads the same state as `shopStatus`, never a second rule. */
export function storeIsOpen(store?: ShopStatusFields | null): boolean {
  return shopStatus(store) === "OPEN";
}

/**
 * The floating three-tab bar, fixed above the bottom edge: Orders, Shop, Money. One destination per
 * job — no mode switch, no intermediate hub, and a tab stays lit on every screen it owns.
 */
export function SellerBottomNav({
  sector,
  className,
}: {
  sector?: Sector | null | undefined;
  className?: string;
}) {
  const pathname = usePathname();
  const tabs = sellerTabs(sector);
  const current = activeSellerTab(pathname, tabs);
  // The tab labels are chrome the console authors, so they follow the seller's language like every
  // other label below the shell.
  const t = useSellerT();
  // The same count the header bell reads (60 s poll + on focus), so the tab and the bell can never
  // disagree about how much is waiting.
  const { unread } = useUnreadNotifications();
  return (
    <nav
      className={cn(
        "fixed bottom-[calc(var(--seller-nav-gap)+env(safe-area-inset-bottom))] left-1/2 z-40 w-full max-w-[430px] -translate-x-1/2 px-4",
        className,
      )}
    >
      <div className="flex h-[var(--seller-nav-h)] items-center justify-around gap-1 rounded-full bg-nav p-1">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = current?.key === tab.key;
          const badge = tab.key === "notifications" && unread > 0;
          return (
            <Link
              key={tab.key}
              href={tab.to}
              aria-current={active ? "page" : undefined}
              aria-label={badge ? `${t(tab.label)}, ${unread} unread` : undefined}
              className={cn(
                "flex h-full flex-1 flex-col items-center justify-center gap-1 rounded-full px-1 text-[11px] font-semibold leading-none transition-colors",
                active ? "bg-background/15 text-background" : "text-nav-foreground",
              )}
            >
              <span className="relative">
                <Icon className="h-4 w-4" />
                {tab.key === "notifications" ? <AlertStatusDot /> : null}
                {badge && (
                  <span className="absolute -right-2.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold leading-none text-primary-foreground">
                    {unread > 99 ? "99+" : unread}
                  </span>
                )}
              </span>
              <span>{t(tab.label)}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

/** First 2 initials of a shop name for the header avatar (reference HubShell "BJ" badge). */
const initialsFor = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || "S";

/** "Showing data for <name>" block used by hub/history headers.
 *  Matches the reference HubShell header actions: bell → notifications, round shop avatar → outlet-info. */
export function OutletHeader({
  showData,
  right,
}: {
  showData?: boolean;
  right?: ReactNode;
}) {
  const { activeStore } = useActiveStore();
  const name = activeStore?.name ?? "Your shop";
  const { unread } = useUnreadNotifications();
  return (
    <div className="min-w-0 flex-1">
      <div className="flex min-w-0 items-center gap-2">
        <StoreSwitcher caption={showData ? "Showing data for" : undefined}>
          <span className="block truncate text-[15px] font-bold">{name}</span>
        </StoreSwitcher>
        <Link
          href="/seller/notifications"
          aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
          className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-muted sm:h-8 sm:w-8"
        >
          <Bell className="h-5 w-5" />
          <AlertStatusDot />
          {unread > 0 && (
            <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold leading-none text-primary-foreground">
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </Link>
        <Link
          href="/seller/stores"
          aria-label="Store profile"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-info text-[11px] font-bold text-primary-foreground sm:h-7 sm:w-7"
        >
          {initialsFor(name)}
        </Link>
      </div>
      {!showData && (
        <p className="truncate text-[11px] text-muted-foreground">
          {sectorLabel(activeStore?.sector) || "Seller console"}
        </p>
      )}
      {right}
    </div>
  );
}

/** Sticky hub-mode header (reference HubShell): shop context + bell/avatar + optional actions + money hub. */
export function HubHeader({
  actions,
  sticky,
}: {
  actions?: ReactNode;
  sticky?: ReactNode;
}) {
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-card px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <OutletHeader showData />
        {actions ? <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div> : null}
      </div>
      {sticky && <div className="mt-3">{sticky}</div>}
    </header>
  );
}

/**
 * Sticky orders header: outlet name + page actions. The open/closed state is NOT repeated here —
 * `ShopStatusStrip` on the page is the one authoritative indicator (two chips deriving the same
 * flags from different rows is what showed a green "Online" beside a paused switch). This chip is a
 * plain route into the full status page.
 */
export function OrdersTopBar({ extra }: { extra?: ReactNode }) {
  const { activeStore } = useActiveStore();
  const area = activeStore ? (activeStore.address ?? sectorLabel(activeStore.sector)) : "Seller console";
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-card px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
      <div className="flex min-w-0 items-center gap-2">
        <StoreSwitcher>
          <span className="block truncate text-[15px] font-bold">{activeStore?.name ?? "Your shop"}</span>
          <span className="block truncate text-[11px] text-muted-foreground">{area}</span>
        </StoreSwitcher>
        <Link
          href="/seller/restaurant-status"
          aria-label="Shop status and opening hours"
          className="flex min-h-11 shrink-0 items-center gap-1 rounded-full border border-border px-2 py-1 text-[11px] font-semibold text-muted-foreground sm:min-h-0"
        >
          Shop status <ChevronRight className="h-3 w-3" />
        </Link>
        {extra ? <div className="flex shrink-0 items-center gap-1">{extra}</div> : null}
      </div>
    </header>
  );
}

/**
 * The seller's real account state, stated plainly at the top of every console page: a shop under
 * review, or one that is not live, cannot take orders — say so instead of letting the seller find
 * out from an empty order list.
 *
 * `/seller/restaurant-status` is the page that owns this state (it names the reason and the switch
 * for it), so the shell's banner is not repeated there: the same warning twice on one screen reads
 * like two different problems.
 */
function SellerStatusBanner() {
  const { me } = useSellerMe();
  const { activeStore } = useActiveStore();
  const pathname = usePathname();
  const underReview =
    me?.status === "PENDING_REVIEW" || activeStore?.approvalStatus === "PENDING_REVIEW";
  const notLive = Boolean(activeStore) && !activeStore?.isLive;
  if (!underReview && !notLive) return null;
  if (pathname === "/seller/restaurant-status") return null;
  return (
    <div className="mx-4 mt-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5 text-[12px] leading-relaxed text-warning">
      {underReview ? (
        <>
          <span className="font-bold">Account under review.</span> Your shop is saved, but customers
          cannot see or order from it until Faazio approves it. You can keep building your menu and
          stock in the meantime.
        </>
      ) : (
        <>
          <span className="font-bold">Shop not live.</span> Customers cannot find or order from your
          shop right now.{" "}
          <Link href="/seller/restaurant-status" className="font-semibold underline">
            Turn it on in Shop status
          </Link>
          .
        </>
      )}
    </div>
  );
}

/**
 * A failed shop read, said plainly: the console keeps the last known shops but they may be out of
 * date, so the header's shop name is not presented as current — a retry re-reads `/seller/stores`.
 */
function SellerStoresRetryNotice() {
  const error = usePortalStore((s) => s.sellerStoresError);
  const { reload } = useSellerStores();
  if (!error) return null;
  return (
    <div
      role="alert"
      className="mx-4 mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px] leading-relaxed text-destructive"
    >
      <span className="min-w-0 flex-1">
        <span className="font-bold">Your shops could not be loaded.</span> What you see may be out of
        date. {error}
      </span>
      <button
        type="button"
        onClick={reload}
        className="min-h-8 rounded-md border border-destructive/50 px-2.5 text-[12px] font-semibold text-destructive"
      >
        Retry
      </button>
    </div>
  );
}

/**
 * The seller console chrome: RoleGate + push bridge + Figtree + desktop sidebar (≥ md) + a mobile
 * frame with a floating tab bar. Replaces the old width-1440 SellerShell for every /seller route.
 */
/** Persistent, non-dismissible warning that live polling got a 401: the seller must sign in again. */
function SellerSessionExpiredBanner() {
  const expired = useSessionExpired();
  if (!expired) return null;
  return (
    <div
      role="alert"
      className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px] text-destructive"
    >
      <span>Your seller session has expired — new orders are not live until you sign in again.</span>
      <a
        href="/login"
        className="shrink-0 rounded-md bg-destructive px-2.5 py-1 text-[12px] font-semibold text-white"
      >
        Sign in again
      </a>
    </div>
  );
}

/** Opt-in banner: browsers block sound until a gesture, so the console asks before claiming a ring. */
function SellerSoundBanner() {
  const [enabled, setEnabled] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (soundOptIn() && soundReady()) setEnabled(true);
  }, []);
  if (enabled || dismissed) return null;
  return (
    <div
      role="status"
      className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-[12px] text-info"
    >
      <span>New orders will not ring or notify you on this device until you enable order alerts.</span>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => {
            void enableOrderAlerts().then(() => {
              if (soundReady()) setEnabled(true);
            });
          }}
          className="inline-flex min-h-11 items-center rounded-md bg-info px-2.5 py-1 text-[12px] font-semibold text-white sm:min-h-0"
        >
          Enable
        </button>
        <button
          type="button"
          aria-label="Dismiss order sound alert banner"
          onClick={() => setDismissed(true)}
          className="inline-flex h-11 w-11 items-center justify-center text-info/80 sm:h-auto sm:w-auto sm:px-1"
        >
          ×
        </button>
      </div>
    </div>
  );
}

export function SellerAppShell({ children }: { children: ReactNode }) {
  const session = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const scopeSwitching = useStoreSwitching();
  const { activeStore } = useActiveStore();
  // One 6 s poll for the whole seller console: the orders slice stays live on every page, and a
  // new order rings the native shell even while the store is not looking at the Orders tab.
  useLiveSellerOrders(!!session);

  useEffect(() => {
    if (session?.mustChange && session.role !== "SUPER_ADMIN" && pathname !== "/security") {
      router.replace("/security");
    }
  }, [pathname, router, session?.mustChange, session?.role]);

  return (
    <RoleGate allow={["SELLER"]}>
      {/* One provider for the whole console: a page below reads the seller's language without a
          second store, and a switch re-renders this shell (nav labels included) immediately. */}
      <SellerLocaleProvider>
        <SellerPushBridge />
        <NotificationPushBridge scope="seller" />
        <div className="font-seller flex min-h-[100dvh] bg-background">
          <SellerDesktopShell />
          <div className="flex min-w-0 flex-1 flex-col">
            {/* SellerPageFrame owns its own bottom clearance — don't stack the shell padding under it. */}
            <main className="relative mx-auto w-full flex-1 pb-[calc(var(--seller-nav-gap)+var(--seller-nav-h)+1.5rem+env(safe-area-inset-bottom))] md:max-w-[1024px] md:pb-10 has-[[data-seller-frame]]:pb-0! md:has-[[data-seller-frame]]:pb-0!">
              {session?.subRole === "VIEWER" ? (
                <div className="mx-4 mt-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-[12px] text-warning">
                  Viewer access — you can browse the console but cannot make changes.
                </div>
              ) : null}
              <AlertPermissionBanner />
              <SellerSessionExpiredBanner />
              <SellerSoundBanner />
              <SellerStatusBanner />
              <SellerStoresRetryNotice />
              {scopeSwitching ? (
                <div className="pointer-events-none absolute inset-x-0 top-0 z-40 h-0.5 animate-fade bg-info/70" />
              ) : null}
              {children}
            </main>
            <SellerBottomNav sector={activeStore?.sector} className="md:hidden" />
          </div>
          <IncomingOrderOverlay />
        </div>
      </SellerLocaleProvider>
    </RoleGate>
  );
}