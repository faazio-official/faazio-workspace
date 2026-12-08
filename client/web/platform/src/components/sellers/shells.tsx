"use client";
// Seller console shells ported from the seller app vite reference. The seller layout renders
// `SellerAppShell` (RoleGate + desktop sidebar + mobile frame + floating tab bar); pages compose
// their own headers from OrdersTopBar / OutletHeader / PageHeader. Admin consoles never import
// these — the seller shell owns the frame + nav, pages are just content.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import {
  ArrowLeftRight,
  BadgePercent,
  Bell,
  BookOpen,
  Boxes,
  ChevronRight,
  ClipboardList,
  Menu as MenuIcon,
  MessageSquareText,
  Package,
  ScanLine,
  Search,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  useActiveStore,
  useLiveSellerOrders,
  useSellerMe,
  useStoreSwitching,
  useUnreadNotifications,
} from "@/lib/api/hooks";
import { useSession } from "@/lib/hooks/useSession";
import { RoleGate } from "@/components/layout/RoleGate";
import { SellerPushBridge } from "@/components/layout/SellerPushBridge";
import { SellerDesktopShell } from "@/components/sellers/desktop-shell";
import { StoreSwitcher } from "@/components/sellers/StoreSwitcher";
import { sectorLabel } from "@/lib/sector";
import type { Sector } from "@/data/types";

type NavItem = { to: string; label: string; icon: typeof ClipboardList };

/** Orders-mode tab bar (reference OrdersShell). Short, plain words shop owners already use.
 *  Food shops get Menu (dish editor); Mart/Pharmacy shops get the product-first Offers surface. */
function ordersNav(sector?: Sector | null): NavItem[] {
  return [
    { to: "/seller/orders", label: "Orders", icon: ClipboardList },
    { to: "/seller/inventory", label: "Stock", icon: Boxes },
    sector === "FOOD"
      ? { to: "/seller/menus", label: "Menu", icon: BookOpen }
      : { to: "/seller/offers", label: "Offers", icon: BadgePercent },
    { to: "/seller/reviews", label: "Reviews", icon: MessageSquareText },
  ];
}

/** Hub-mode tab bar (reference HubShell). Products anchors the bar; Ads/Payments map onto the
 *  platform's routes. There is no Home tab — /seller/hub is gone and seller analytics is not a
 *  nav destination. */
function hubNav(sector?: Sector | null): NavItem[] {
  return [
    { to: "/seller/products", label: "Products", icon: Package },
    { to: "/seller/ads", label: "Ads", icon: TrendingUp },
    sector === "FOOD"
      ? { to: "/seller/menus", label: "Menu", icon: BookOpen }
      : { to: "/seller/offers", label: "Offers", icon: BadgePercent },
    { to: "/seller/payments", label: "Payments", icon: Wallet },
  ];
}

/** Routes that render with the hub-mode tab bar.
 *  /seller/analytics, /seller/products and /seller/pricing could also be considered catalog (hub)
 *  surfaces; they share the hub bar so the catalog group feels consistent on mobile. Notifications
 *  and outlet-info are reached from the HubHeader (bell + shop avatar), so they keep hub mode too. */
const HUB_MODE_PATHS = [
  "/seller/ads",
  "/seller/analytics",
  "/seller/products",
  "/seller/pricing",
  "/seller/payments",
  "/seller/menus",
  "/seller/notifications",
  "/seller/outlet-info",
  "/seller/onboarding",
  "/seller/fee-change-request",
  "/seller/fee-history",
];

export function sellerNavMode(pathname: string): "orders" | "hub" {
  return HUB_MODE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`)) ? "hub" : "orders";
}

/** Full-screen transition shown while switching between the Orders and Shop modes (reference pattern).
 *  The copy matches the tab each mode lands on: shop mode opens Products (/seller/products), orders
 *  mode opens Orders (/seller/orders). */
export function SwitchingOverlay({ to }: { to: "hub" | "orders" }) {
  return (
    <div className="fixed inset-0 z-[60] flex animate-fade flex-col items-center justify-center bg-card px-10 text-center font-seller">
      <div className="mb-4 flex h-12 w-12 animate-pulse items-center justify-center rounded-full bg-foreground text-background">
        <ArrowLeftRight className="h-5 w-5" />
      </div>
      <p className="text-lg font-bold">Opening {to === "hub" ? "Shop" : "Orders"}</p>
      <p className="mt-1 text-xs text-muted-foreground">Loading your shop…</p>
    </div>
  );
}

/**
 * Floating dark pill tab bar, fixed above the bottom edge. Renders either the orders-mode or the
 * hub-mode tab set; the round switch button (left in hub mode, right in orders mode) flips modes.
 */
export function SellerBottomNav({
  mode,
  sector,
  onSwitch,
  className,
}: {
  mode: "orders" | "hub";
  sector?: Sector | null | undefined;
  onSwitch: () => void;
  className?: string;
}) {
  const pathname = usePathname();
  const items = mode === "orders" ? ordersNav(sector) : hubNav(sector);
  // Single short word on the switch button: the arrow icon already says "switch".
  const switchLabel = mode === "orders" ? "Shop" : "Orders";
  const switchLeft = mode === "hub";
  const sw = (
    <button
      onClick={onSwitch}
      aria-label={mode === "orders" ? "Switch to Shop" : "Switch to Orders"}
      className="flex h-[var(--seller-nav-h)] w-[var(--seller-nav-h)] shrink-0 flex-col items-center justify-center gap-1 rounded-full bg-nav text-[11px] font-semibold leading-none text-nav-foreground shadow-lg"
    >
      <ArrowLeftRight className="h-4 w-4" />
      <span>{switchLabel}</span>
    </button>
  );
  return (
    <nav
      className={cn(
        "fixed bottom-[calc(var(--seller-nav-gap)+env(safe-area-inset-bottom))] left-1/2 z-40 flex h-[var(--seller-nav-h)] w-full max-w-[430px] -translate-x-1/2 items-center gap-2 px-4",
        className,
      )}
    >
      {switchLeft && sw}
      <div className="flex h-full flex-1 items-center justify-around gap-1 rounded-full bg-nav p-1 shadow-lg">
        {items.map((item) => {
          const Icon = item.icon;
          const active =
            pathname === item.to ||
            pathname.startsWith(`${item.to}/`) ||
            (item.to === "/seller/orders" && pathname === "/seller");
          return (
            <Link
              key={item.to}
              href={item.to}
              className={cn(
                "flex h-full flex-1 flex-col items-center justify-center gap-1 rounded-full px-1 text-[11px] font-semibold leading-none transition-colors",
                active ? "bg-background/15 text-background" : "text-nav-foreground",
              )}
            >
              <Icon className="h-4 w-4" />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </div>
      {!switchLeft && sw}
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
          className="relative shrink-0 rounded-full p-1.5 hover:bg-muted"
        >
          <Bell className="h-5 w-5" />
          {unread > 0 && (
            <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold leading-none text-primary-foreground">
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </Link>
        <Link
          href="/seller/outlet-info"
          aria-label="Profile"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-info text-[11px] font-bold text-primary-foreground"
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

/** Sticky hub-mode header (reference HubShell): shop context + bell/avatar + optional actions + explore + optional tabs. */
export function HubHeader({
  actions,
  sticky,
}: {
  actions?: ReactNode;
  sticky?: ReactNode;
}) {
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-card px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
      <div className="flex min-w-0 items-center gap-2">
        <OutletHeader showData />
        {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
        <Link
          href="/seller/explore"
          aria-label="Explore more"
          className="shrink-0 rounded-full p-1.5 hover:bg-muted"
        >
          <MenuIcon className="h-5 w-5" />
        </Link>
      </div>
      {sticky && <div className="mt-3">{sticky}</div>}
    </header>
  );
}

/** Sticky orders header: outlet name + open/closed chip + header icons + hamburger. */
export function OrdersTopBar({ extra }: { extra?: ReactNode }) {
  const { activeStore } = useActiveStore();
  const online = Boolean(activeStore?.isLive) && !activeStore?.manualClosed;
  const closedBySeller = Boolean(activeStore?.manualClosed);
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
          className={cn(
            "flex shrink-0 items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-semibold",
            online
              ? "border-success text-success"
              : "border-border text-muted-foreground",
          )}
        >
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              online ? "bg-success" : "bg-muted-foreground",
            )}
          />
          {online ? "Online" : closedBySeller ? "Closed" : "Offline"} <ChevronRight className="h-3 w-3" />
        </Link>
        {extra ? <div className="flex shrink-0 items-center gap-1">{extra}</div> : null}
        <Link
          href="/seller/explore"
          aria-label="Explore more"
          className="shrink-0 rounded-full p-1.5 hover:bg-muted"
        >
          <MenuIcon className="h-5 w-5" />
        </Link>
      </div>
    </header>
  );
}

export const OrdersHeaderIcons = ({
  onSearch,
  onScan,
}: {
  onSearch: () => void;
  onScan: () => void;
}) => (
  <>
    <button
      aria-label="Pickup QR"
      onClick={onScan}
      className="rounded-full p-1.5 hover:bg-muted"
    >
      <ScanLine className="h-5 w-5" />
    </button>
    <button
      aria-label="Search orders"
      onClick={onSearch}
      className="rounded-full p-1.5 hover:bg-muted"
    >
      <Search className="h-5 w-5" />
    </button>
  </>
);

/**
 * The seller's real account state, stated plainly at the top of every console page: a shop under
 * review, or one that is not live, cannot take orders — say so instead of letting the seller find
 * out from an empty order list.
 */
function SellerStatusBanner() {
  const { me } = useSellerMe();
  const { activeStore } = useActiveStore();
  const underReview =
    me?.status === "PENDING_REVIEW" || activeStore?.approvalStatus === "PENDING_REVIEW";
  const notLive = Boolean(activeStore) && !activeStore?.isLive;
  if (!underReview && !notLive) return null;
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
 * The seller console chrome: RoleGate + push bridge + Figtree + desktop sidebar (≥ md) + a mobile
 * frame with a floating tab bar. Replaces the old width-1440 SellerShell for every /seller route.
 */
export function SellerAppShell({ children }: { children: ReactNode }) {
  const session = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const [switching, setSwitching] = useState<null | "hub" | "orders">(null);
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

  const mode = sellerNavMode(pathname);

  const go = (to: "hub" | "orders") => {
    setSwitching(to);
    setTimeout(() => {
      router.push(to === "hub" ? "/seller/products" : "/seller/orders");
      setSwitching(null);
    }, 900);
  };

  return (
    <RoleGate allow={["SELLER"]}>
      <SellerPushBridge />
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
            <SellerStatusBanner />
            {scopeSwitching ? (
              <div className="pointer-events-none absolute inset-x-0 top-0 z-40 h-0.5 animate-fade bg-info/70" />
            ) : null}
            {children}
          </main>
          <SellerBottomNav
            mode={mode}
            sector={activeStore?.sector}
            onSwitch={() => go(mode === "orders" ? "hub" : "orders")}
            className="md:hidden"
          />
        </div>
      </div>
      {switching && <SwitchingOverlay to={switching} />}
    </RoleGate>
  );
}