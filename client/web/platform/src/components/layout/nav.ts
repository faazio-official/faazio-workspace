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
}

export function normalizeNavPath(value: string) {
  return value.replace(/\/+$/, "") || "/";
}

/**
 * Longest matching nav prefix wins, so a base route (e.g. `/admin/district`)
 * is not marked active on a child page (`/admin/district/sellers`).
 */
export function activeNavHref(pathname: string, nav: NavItem[]) {
  const current = normalizeNavPath(pathname);
  let best = "";
  for (const item of nav) {
    const href = normalizeNavPath(item.to);
    const matches = current === href || (!item.exact && current.startsWith(`${href}/`));
    if (matches && href.length > best.length) {
      best = href;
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
  { label: "Dashboard", to: "/admin/district", icon: Gauge, group: "Overview", exact: true },
  { label: "Team", to: "/admin/district/team", icon: UserCog, group: "Overview", capability: "portalUsers.read" },
  { label: "Sellers", to: "/admin/district/sellers", icon: Users, group: "Supply", capability: "sellers.read" },
  { label: "Customers", to: "/admin/district/customers", icon: Users, group: "Supply", capability: "orders.read" },
  { label: "Delivery partners", to: "/admin/district/delivery-boys", icon: Truck, group: "Supply", capability: "riders.read" },
  { label: "Rider controls", to: "/admin/district/delivery/controls", icon: ShieldCheck, group: "Supply", capability: "riders.read" },
  { label: "Products", to: "/admin/district/products", icon: Package, group: "Supply", capability: "catalog.read" },
  { label: "Listing queue", to: "/admin/district/products/queue", icon: ClipboardList, group: "Supply", capability: "catalog.read" },
  { label: "Add-on queue", to: "/admin/district/addons/queue", icon: ClipboardList, group: "Supply", capability: "catalog.read" },
  { label: "Fee change requests", to: "/admin/district/fee-change-requests", icon: Receipt, group: "Supply", capability: "sellers.read" },
  { label: "Pricing audit", to: "/admin/district/pricing-audit", icon: FileSearch, group: "Supply", capability: "pricing.read" },
  { label: "Festival", to: "/admin/district/festival", icon: PartyPopper, group: "Growth", capability: "festival.read" },
  { label: "Content", to: "/admin/district/content", icon: LayoutGrid, group: "Growth", capability: "content.read" },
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
  { label: "Command center", to: "/admin/super", icon: Gauge, group: "Overview", exact: true },
  { label: "Team & Access", to: "/admin/super/hierarchy", icon: UserCog, group: "Governance", capability: "portalUsers.read" },
  { label: "Approvals", to: "/admin/super/approvals", icon: CheckSquare, group: "Governance", capability: "approvals.read" },
  { label: "Credentials", to: "/admin/super/credentials", icon: KeyRound, group: "Governance", capability: "portalUsers.read" },
  { label: "App config", to: "/admin/super/app-config", icon: SlidersHorizontal, group: "Governance", capability: "appConfig.read" },
  { label: "Legal & policies", to: "/admin/super/legal", icon: FileText, group: "Governance", capability: "appConfig.read" },
  { label: "District coverage", to: "/admin/super/districts", icon: Grid2x2, group: "Governance", capability: "districts.read" },
  { label: "Customers", to: "/admin/super/users", icon: Users, group: "Operations", capability: "portalUsers.read" },
  { label: "Sellers", to: "/admin/super/sellers", icon: Users, group: "Supply", capability: "sellers.read" },
  { label: "Sell with us drafts", to: "/admin/super/sell-with-us-drafts", icon: Inbox, group: "Supply", capability: "sellerDrafts.manage" },
  { label: "Fee change requests", to: "/admin/super/fee-change-requests", icon: Receipt, group: "Supply", capability: "sellers.read" },
  { label: "Seller change requests", to: "/admin/super/seller-change-requests", icon: Banknote, group: "Supply", capability: "sellers.review" },
  { label: "Delivery partners", to: "/admin/super/delivery-boys", icon: Truck, group: "Supply", capability: "riders.read" },
  { label: "Rider controls", to: "/admin/super/delivery/controls", icon: ShieldCheck, group: "Supply", capability: "riders.read" },
  { label: "Products", to: "/admin/super/products", icon: Package, group: "Supply", capability: "catalog.read" },
  // Food dishes are `directory.menus` rows, not catalog products, so they have their own queue (0240).
  { label: "Food Dish Queue", to: "/admin/super/menus", icon: UtensilsCrossed, group: "Supply", capability: "catalog.read" },
  { label: "GST rates", to: "/admin/super/gst-rates", icon: Tags, group: "Supply", capability: "tax.read" },
  { label: "Order pricing", to: "/admin/super/pricing", icon: Receipt, group: "Supply", capability: "pricing.read" },
  { label: "Categories", to: "/admin/super/categories", icon: Tags, group: "Supply", capability: "catalog.read" },
  { label: "Food master", to: "/admin/super/food-master", icon: BookOpen, group: "Supply", capability: "catalog.read" },
  { label: "Festival", to: "/admin/super/festival", icon: PartyPopper, group: "Growth", capability: "festival.read" },
  { label: "Coupons", to: "/admin/super/coupons", icon: Ticket, group: "Growth", capability: "promo.read" },
  { label: "Ads", to: "/admin/super/ads", icon: Megaphone, group: "Growth", capability: "ads.read" },
  { label: "App layout", to: "/admin/super/sdui", icon: LayoutTemplate, group: "Growth", capability: "sdui.read" },
  { label: "Layout history", to: "/admin/super/layouts", icon: Layers, group: "Growth", capability: "sdui.read" },
  { label: "Analytics", to: "/admin/super/analytics", icon: BarChart3, group: "Operations", capability: "analytics.read" },
  { label: "Velocity", to: "/admin/super/velocity", icon: TrendingUp, group: "Operations", capability: "analytics.read" },
  { label: "Referrals", to: "/admin/super/referrals", icon: Gift, group: "Operations", capability: "rewards.manage" },
  { label: "District payouts", to: "/admin/super/district-payouts", icon: Banknote, group: "Operations", capability: "districtAdmins.read" },
  { label: "Product visits", to: "/admin/super/product-views", icon: Eye, group: "Operations", capability: "productViews.read" },
  { label: "All orders", to: "/admin/super/orders", icon: Activity, group: "Operations", capability: "orders.read" },
  { label: "Manual allocation", to: "/admin/super/delivery/manual-allocation", icon: Truck, group: "Operations", capability: "delivery.dispatch" },
  { label: "Manual payouts", to: "/admin/super/payouts", icon: Banknote, group: "Operations", capability: "payouts.read" },
  { label: "Delivery payouts", to: "/admin/super/delivery/payouts", icon: Receipt, group: "Operations", capability: "deliveryPayouts.read" },
  { label: "Rider tips", to: "/admin/super/delivery/tips", icon: Coins, group: "Operations", capability: "deliveryPayouts.read" },
  { label: "Audit log", to: "/admin/super/audit", icon: ShieldCheck, group: "Operations", capability: "audit.read" },
  { label: "Coverage", to: "/admin/super/coverage", icon: LayoutGrid, group: "Operations", capability: "coverage.read" },
  { label: "Rewards", to: "/admin/super/rewards", icon: Coins, group: "Operations", capability: "rewards.manage" },
  { label: "Settings", to: "/admin/super/settings", icon: Settings, group: "Operations" },
];
