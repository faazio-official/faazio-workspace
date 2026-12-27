import type { LucideIcon } from "lucide-react";
import type { Sector } from "@/data/types";
import type { CapabilityKey } from "@/lib/auth/capabilities.generated";
import {
  Activity,
  BadgePercent,
  Banknote,
  BarChart3,
  Bell,
  BookOpen,
  CheckSquare,
  ClipboardList,
  Coins,
  Droplet,
  Eye,
  FileSearch,
  FileText,
  Gauge,
  Grid2x2,
  Inbox,
  LayoutGrid,
  LayoutTemplate,
  Layers,
  Map as MapIcon,
  KeyRound,
  LifeBuoy,
  Megaphone,
  MessageSquare,
  Package,
  PartyPopper,
  Receipt,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  ShoppingCart,
  Store,
  Tags,
  Ticket,
  TrendingUp,
  UtensilsCrossed,
  Gift,
  Truck,
  UserCog,
  Users,
  Wallet,
} from "lucide-react";

export interface NavItem {
  label: string;
  to: string;
  icon: LucideIcon;
  group: string;
  /** Match only this exact path (used by each console's root dashboard). */
  exact?: boolean;
  /**
   * The capability that makes this entry usable. A signed-in admin without it does not see the
   * entry, and a deep link to it renders the no-access state (0179). Omitted = always visible.
   */
  capability?: CapabilityKey;
  /**
   * Either-of guard for a screen two grants can reach (Zones: the Map & Zones console under
   * `districts.read`, the Dispatch tab under `delivery.dispatch`). Holding the single
   * `capability` or any one of these keys admits the entry, so folding a route into a shared
   * screen never locks a grant out.
   */
  anyOf?: readonly CapabilityKey[];
  /**
   * The hub whose tab strip lives under this entry (e.g. Rider Payouts under Payouts). Each tab
   * keeps its own capability, so folding a route into a hub never widens or narrows a grant —
   * `navGuard` is what decides access, `activeNavHref` is what highlights the sidebar.
   */
  hub?: SuperHubKey;
}

/** One tab of a Super Admin hub. `to` is the full route, so links never depend on a base path. */
export interface SuperHubTab {
  label: string;
  to: string;
  icon: LucideIcon;
  /** Same rule as `NavItem.capability`: the tab is hidden (and deep links are refused) without it. */
  capability?: CapabilityKey | undefined;
  /** Same rule as `NavItem.anyOf`: either-of guard when no single capability fits. */
  anyOf?: readonly CapabilityKey[] | undefined;
}

/**
 * Super Admin hubs: the 39 old sidebar links fold into these tab strips, so the sidebar stays
 * 14 plain-English entries while every old route (bookmarks, push deep links, `?productId=`,
 * `?dishId=`, `?email=&role=&district=`…) keeps its own page and its own capability guard.
 */
export const SUPER_HUBS = {
  insights: [
    { label: "Overview", to: "/admin/super/analytics", icon: BarChart3, capability: "analytics.read" },
    { label: "Speed", to: "/admin/super/velocity", icon: TrendingUp, capability: "analytics.read" },
    { label: "Views", to: "/admin/super/product-views", icon: Eye, capability: "productViews.read" },
    { label: "Data Map", to: "/admin/super/coverage", icon: Grid2x2, capability: "coverage.read" },
    { label: "Maps & API Costs", to: "/admin/costs/maps", icon: MapIcon, capability: "mapsCosts.read" },
  ],
  orders: [
    { label: "All Orders", to: "/admin/super/orders", icon: Activity, capability: "orders.read" },
    // Assign Rider folded into Settings → Zones as its Dispatch tab: one screen for the map, the
    // zones and the manual allocation board they drive.
  ],
  sellers: [
    { label: "All Sellers", to: "/admin/super/sellers", icon: Store, capability: "sellers.read" },
    { label: "New Drafts", to: "/admin/super/sell-with-us-drafts", icon: Inbox, capability: "sellerDrafts.manage" },
    { label: "Edit Requests", to: "/admin/super/seller-change-requests", icon: Banknote, capability: "sellers.review" },
  ],
  riders: [
    { label: "Riders & applications", to: "/admin/super/delivery-boys", icon: Truck, capability: "riders.read" },
    { label: "Rules & Limits", to: "/admin/super/delivery/controls", icon: ShieldCheck, capability: "riders.read" },
    { label: "Incentives", to: "/admin/super/incentives", icon: Coins, capability: "riders.manage" },
  ],
  items: [
    { label: "Products", to: "/admin/super/products", icon: Package, capability: "catalog.read" },
    { label: "Food Dishes", to: "/admin/super/menus", icon: UtensilsCrossed, capability: "catalog.read" },
  ],
  categories: [
    { label: "Categories", to: "/admin/super/categories", icon: Tags, capability: "catalog.read" },
    { label: "Food List", to: "/admin/super/food-master", icon: BookOpen, capability: "catalog.read" },
  ],
  customers: [
    { label: "Directory", to: "/admin/super/users", icon: Users, capability: "customers.read" },
    { label: "Rewards", to: "/admin/super/rewards", icon: Coins, capability: "rewards.manage" },
    { label: "Referrals", to: "/admin/super/referrals", icon: Gift, capability: "rewards.manage" },
  ],
  offers: [
    { label: "Coupons", to: "/admin/super/coupons", icon: Ticket, capability: "promo.read" },
    { label: "Festival", to: "/admin/super/festival", icon: PartyPopper, capability: "festival.read" },
    { label: "Ads", to: "/admin/super/ads", icon: Megaphone, capability: "ads.read" },
  ],
  "app-look": [
    { label: "Home Layout", to: "/admin/super/sdui", icon: LayoutTemplate, capability: "sdui.read" },
    { label: "Past Versions", to: "/admin/super/layouts", icon: Layers, capability: "sdui.read" },
  ],
  payouts: [
    { label: "Seller Payouts", to: "/admin/super/payouts", icon: Banknote, capability: "payouts.read" },
    { label: "Rider Payouts", to: "/admin/super/delivery/payouts", icon: Receipt, capability: "deliveryPayouts.read" },
    { label: "Rider Tips", to: "/admin/super/delivery/tips", icon: Coins, capability: "deliveryPayouts.read" },
    { label: "District Payouts", to: "/admin/super/district-payouts", icon: Wallet, capability: "districtAdmins.read" },
  ],
  fees: [
    { label: "Order Fees", to: "/admin/super/pricing", icon: Receipt, capability: "pricing.read" },
    { label: "GST Rates", to: "/admin/super/gst-rates", icon: Tags, capability: "tax.read" },
  ],
  setup: [
    { label: "Districts", to: "/admin/super/districts", icon: Grid2x2, capability: "districts.read" },
    // Zones now also hosts the Dispatch (manual allocation) tab, so it is reachable with either
    // grant: `districts.read` for the Map & Zones console, `delivery.dispatch` for the dispatcher
    // tab. Without the either-of guard a SUPER_ZONAL_ADMIN / JILLA_ADMIN (dispatch, no district
    // read) would hit the no-access state on the merged page.
    { label: "Zones", to: "/admin/super/zones", icon: Layers, anyOf: ["districts.read", "delivery.dispatch"] },
    // The District Admins board is the Team & Access console on its District tier chip, so it
    // needs the same read gate the console calls (hierarchy admins + catalog + geo).
    { label: "District Admins", to: "/admin/super/district-admins", icon: UserCog, capability: "portalUsers.read" },
    { label: "Team & Access", to: "/admin/super/hierarchy", icon: Users, capability: "portalUsers.read" },
    { label: "Logins & Keys", to: "/admin/super/credentials", icon: KeyRound, capability: "portalUsers.read" },
    { label: "App Config", to: "/admin/super/app-config", icon: SlidersHorizontal, capability: "appConfig.read" },
    { label: "Legal", to: "/admin/super/legal", icon: FileText, capability: "appConfig.read" },
    { label: "Activity Log", to: "/admin/super/audit", icon: ShieldCheck, capability: "audit.read" },
    { label: "Account & Theme", to: "/admin/super/settings", icon: Settings, capability: undefined },
  ],
} as const satisfies Record<string, readonly SuperHubTab[]>;

export type SuperHubKey = keyof typeof SUPER_HUBS;

/** Same table, widened: indexing a union of literal tuples cannot be mapped over directly. */
const HUB_TABS: Record<SuperHubKey, readonly SuperHubTab[]> = SUPER_HUBS;

export function normalizeNavPath(value: string) {
  return value.replace(/\/+$/, "") || "/";
}

/**
 * Every path a nav entry owns: the entry itself plus the hub tabs folded under it. A path matches
 * exactly, or as a parent of a deeper route when the entry is not `exact`.
 */
function navMatches(item: NavItem, current: string): string | null {
  const tabs = item.hub ? HUB_TABS[item.hub].map((tab) => tab.to) : [];
  let best: string | null = null;
  let bestLen = -1;
  for (const candidate of [item.to, ...tabs]) {
    const href = normalizeNavPath(candidate);
    const exactOnly = candidate === item.to && Boolean(item.exact);
    const matches = current === href || (!exactOnly && current.startsWith(`${href}/`));
    if (matches && href.length > bestLen) {
      best = href;
      bestLen = href.length;
    }
  }
  return best;
}

/**
 * Longest matching nav prefix wins, so a base route (e.g. `/admin/district`)
 * is not marked active on a child page (`/admin/district/sellers`), and a hub tab
 * (e.g. Rider Payouts) keeps its own entry highlighted.
 */
export function activeNavHref(pathname: string, nav: NavItem[]) {
  const current = normalizeNavPath(pathname);
  let best = "";
  let bestLen = -1;
  for (const item of nav) {
    const matched = navMatches(item, current);
    if (matched && matched.length > bestLen) {
      best = normalizeNavPath(item.to);
      bestLen = matched.length;
    }
  }
  return best;
}

/**
 * The route that owns `pathname` and the capability that guards it. A hub tab is guarded by its
 * own capability (never the hub entry's), so folding route into a hub changes only the sidebar:
 * `/admin/super/delivery/payouts` still needs `deliveryPayouts.read`, not `payouts.read`. A
 * route with an `anyOf` guard carries it too, so a shared screen (Zones → Dispatch) admits
 * either grant instead of the longest match's single key.
 */
export function navGuard(
  pathname: string,
  nav: NavItem[],
): {
  label: string;
  capability: CapabilityKey | undefined;
  anyOf?: readonly CapabilityKey[] | undefined;
} | null {
  const current = normalizeNavPath(pathname);
  let best: {
    label: string;
    capability: CapabilityKey | undefined;
    anyOf?: readonly CapabilityKey[] | undefined;
  } | null = null;
  let bestLen = -1;
  for (const item of nav) {
    const routes: {
      label: string;
      to: string;
      capability: CapabilityKey | undefined;
      anyOf?: readonly CapabilityKey[] | undefined;
    }[] = [
      { label: item.label, to: item.to, capability: item.capability, anyOf: item.anyOf },
      ...(item.hub
        ? HUB_TABS[item.hub].map((tab) => ({
            label: tab.label,
            to: tab.to,
            capability: tab.capability,
            anyOf: tab.anyOf,
          }))
        : []),
    ];
    for (const route of routes) {
      const href = normalizeNavPath(route.to);
      const exactOnly = route.to === item.to && Boolean(item.exact);
      const matches = current === href || (!exactOnly && current.startsWith(`${href}/`));
      if (matches && href.length > bestLen) {
        best = { label: route.label, capability: route.capability, anyOf: route.anyOf };
        bestLen = href.length;
      }
    }
  }
  return best;
}

/**
 * Seller console sidebar. The same three groups the mobile bar shows — Orders, Shop, Money & Account
 * — so the two shells never disagree and no route is left reachable on only one of them. Shop lands
 * on the unified catalog screen for the sector (dishes for Food, pack listings for Mart/Pharmacy),
 * which is also where stock lives.
 */
export function sellerNavItems(sector?: Sector | null): NavItem[] {
  const items: NavItem[] = [
    { label: "Orders", to: "/seller/orders", icon: ShoppingCart, group: "Orders" },
    ...(sector === "PHARMA"
      ? [
          {
            label: "Prescriptions",
            to: "/seller/prescriptions",
            icon: FileText,
            group: "Orders",
          } satisfies NavItem,
        ]
      : []),
    {
      label: sector === "FOOD" ? "Menu & stock" : "Products & stock",
      to: sector === "FOOD" ? "/seller/menus" : "/seller/products",
      icon: Package,
      group: "Shop",
    },
    { label: "Offers", to: "/seller/offers", icon: BadgePercent, group: "Shop" },
    { label: "Combos", to: "/seller/combos", icon: Layers, group: "Shop" },
    { label: "Pricing", to: "/seller/pricing", icon: Tags, group: "Shop" },
    { label: "Store hours & info", to: "/seller/stores", icon: Store, group: "Shop" },
    { label: "Money", to: "/seller/money", icon: Wallet, group: "Money & Account" },
    { label: "Ads", to: "/seller/ads", icon: Megaphone, group: "Money & Account" },
    { label: "Analytics", to: "/seller/analytics", icon: BarChart3, group: "Money & Account" },
    { label: "Reviews", to: "/seller/reviews", icon: MessageSquare, group: "Money & Account" },
    { label: "Notifications", to: "/seller/notifications", icon: Bell, group: "Money & Account" },
    { label: "Settings", to: "/seller/settings", icon: Settings, group: "Money & Account" },
    { label: "Support", to: "/seller/support", icon: LifeBuoy, group: "Money & Account" },
  ];
  return items;
}

export const DISTRICT_ADMIN_NAV: NavItem[] = [
  {
    label: "Dashboard",
    to: "/admin/district",
    icon: Gauge,
    group: "Overview",
    exact: true,
    capability: "analytics.read",
  },
  {
    label: "Team",
    to: "/admin/district/team",
    icon: UserCog,
    group: "Overview",
    anyOf: ["portalUsers.read", "hierarchy.districtTeam.allow"],
  },
  { label: "Sellers", to: "/admin/district/sellers", icon: Users, group: "Supply", capability: "sellers.read" },
  { label: "Customers", to: "/admin/district/customers", icon: Users, group: "Supply", capability: "customers.read" },
  { label: "Riders", to: "/admin/district/delivery-boys", icon: Truck, group: "Supply", capability: "riders.read" },
  { label: "Rider controls", to: "/admin/district/delivery/controls", icon: ShieldCheck, group: "Supply", capability: "riders.read" },
  { label: "Products", to: "/admin/district/products", icon: Package, group: "Supply", capability: "catalog.read" },
  { label: "Listing queue", to: "/admin/district/products/queue", icon: ClipboardList, group: "Supply", capability: "catalog.read" },
  { label: "Add-on queue", to: "/admin/district/addons/queue", icon: ClipboardList, group: "Supply", capability: "catalog.read" },
  { label: "Pricing audit", to: "/admin/district/pricing-audit", icon: FileSearch, group: "Supply", capability: "pricing.read" },
  { label: "Festival", to: "/admin/district/festival", icon: PartyPopper, group: "Growth", capability: "festival.read" },
  { label: "Content", to: "/admin/district/content", icon: LayoutGrid, group: "Growth", capability: "content.manage" },
  { label: "Coupons", to: "/admin/district/coupons", icon: Ticket, group: "Growth", capability: "promo.read" },
  { label: "Orders monitor", to: "/admin/district/orders", icon: Activity, group: "Operations", capability: "orders.read" },
  { label: "Manual allocation", to: "/admin/district/delivery/manual-allocation", icon: Truck, group: "Operations", capability: "delivery.dispatch" },
  { label: "Delivery payouts", to: "/admin/district/delivery/payouts", icon: Receipt, group: "Operations", capability: "deliveryPayouts.read" },
  { label: "Blood bank", to: "/admin/district/blood", icon: Droplet, group: "Operations", capability: "blood.manage" },
  { label: "Support", to: "/admin/district/support", icon: LifeBuoy, group: "Operations", capability: "support.read" },
  { label: "Analytics", to: "/admin/district/analytics", icon: BarChart3, group: "Operations", capability: "analytics.read" },
  { label: "Audit log", to: "/admin/district/audit", icon: ShieldCheck, group: "Operations", capability: "audit.read" },
  { label: "Settings", to: "/admin/district/settings", icon: Settings, group: "Operations" },
];

export const SUPER_ADMIN_NAV: NavItem[] = [
  { label: "Accountings", to: "/admin/super/accountings", icon: Wallet, group: "Home", exact: true },
  { label: "Insights", to: "/admin/super/analytics", icon: BarChart3, group: "Home", capability: "analytics.read", hub: "insights" },
  { label: "Orders", to: "/admin/super/orders", icon: Activity, group: "Orders", capability: "orders.read", hub: "orders" },
  { label: "Sellers", to: "/admin/super/sellers", icon: Store, group: "Partners", capability: "sellers.read", hub: "sellers" },
  { label: "Riders", to: "/admin/super/delivery-boys", icon: Truck, group: "Partners", capability: "riders.read", hub: "riders" },
  { label: "Items to Review", to: "/admin/super/products", icon: Package, group: "Catalog", capability: "catalog.read", hub: "items" },
  { label: "Categories", to: "/admin/super/categories", icon: Tags, group: "Catalog", capability: "catalog.read", hub: "categories" },
  { label: "Customers", to: "/admin/super/users", icon: Users, group: "Customers & Offers", capability: "portalUsers.read", hub: "customers" },
  { label: "Offers & Ads", to: "/admin/super/coupons", icon: Ticket, group: "Customers & Offers", capability: "promo.read", hub: "offers" },
  { label: "App Look", to: "/admin/super/sdui", icon: LayoutTemplate, group: "Customers & Offers", capability: "sdui.read", hub: "app-look" },
  { label: "Payouts", to: "/admin/super/payouts", icon: Banknote, group: "Money", capability: "payouts.read", hub: "payouts" },
  { label: "Fees & Tax", to: "/admin/super/pricing", icon: Receipt, group: "Money", capability: "pricing.read", hub: "fees" },
  { label: "Approvals", to: "/admin/super/approvals", icon: CheckSquare, group: "Setup", capability: "approvals.read" },
  { label: "Settings", to: "/admin/super/settings", icon: Settings, group: "Setup", hub: "setup" },
];
