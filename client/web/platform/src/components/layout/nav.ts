import type { LucideIcon } from "lucide-react";
import type { Sector } from "@/data/types";
import type { CapabilityKey } from "@/lib/auth/capabilities.generated";
import {
  Activity,
  BadgePercent,
  Banknote,
  BarChart3,
  BookOpen,
  CheckSquare,
  ClipboardList,
  Coins,
  Droplet,
  Eye,
  FileSearch,
  FileText,
  Gauge,
  GalleryHorizontal,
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
  RotateCcw,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  ShoppingCart,
  Tags,
  Ticket,
  Truck,
  UserCog,
  Users,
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
 * Seller console sidebar. Food shops get the dish-menu editor; Mart and Pharmacy shops get the
 * product-first offers surface instead, so a non-food shop never sees a "Menu" entry that leads to
 * a food-only editor.
 */
export function sellerNavItems(sector?: Sector | null): NavItem[] {
  const catalogMenu: NavItem =
    sector === "FOOD"
      ? { label: "Menu", to: "/seller/menus", icon: BookOpen, group: "Catalog" }
      : { label: "Offers", to: "/seller/offers", icon: BadgePercent, group: "Catalog" };
  const items: NavItem[] = [
    { label: "Products", to: "/seller/products", icon: Package, group: "Catalog" },
    { label: "Price history", to: "/seller/pricing", icon: Tags, group: "Catalog" },
    catalogMenu,
    { label: "Orders", to: "/seller/orders", icon: ShoppingCart, group: "Operations" },
    { label: "Returns", to: "/seller/returns", icon: RotateCcw, group: "Operations" },
    ...(sector === "PHARMA"
      ? [
          {
            label: "Prescriptions",
            to: "/seller/prescriptions",
            icon: FileText,
            group: "Operations",
          } satisfies NavItem,
        ]
      : []),
    { label: "Payments", to: "/seller/payments", icon: Receipt, group: "Operations" },
    { label: "Ads", to: "/seller/ads", icon: Megaphone, group: "Growth" },
    { label: "Reviews", to: "/seller/reviews", icon: MessageSquare, group: "Account" },
    { label: "Settings", to: "/seller/settings", icon: Settings, group: "Account" },
    { label: "Support", to: "/seller/support", icon: LifeBuoy, group: "Account" },
  ];
  return items;
}

export const DISTRICT_ADMIN_NAV: NavItem[] = [
  { label: "Dashboard", to: "/admin/district", icon: Gauge, group: "Overview", exact: true },
  { label: "Team", to: "/admin/district/team", icon: UserCog, group: "Overview", capability: "portalUsers.read" },
  { label: "Sellers", to: "/admin/district/sellers", icon: Users, group: "Supply", capability: "sellers.read" },
  { label: "Seller enquiries", to: "/admin/district/seller-inquiries", icon: Inbox, group: "Supply", capability: "enquiries.read" },
  { label: "Customers", to: "/admin/district/customers", icon: Users, group: "Supply", capability: "orders.read" },
  { label: "Delivery partners", to: "/admin/district/delivery-boys", icon: Truck, group: "Supply", capability: "riders.read" },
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
  { label: "Hierarchy", to: "/admin/super/hierarchy", icon: UserCog, group: "Governance", capability: "portalUsers.read" },
  { label: "Approvals", to: "/admin/super/approvals", icon: CheckSquare, group: "Governance", capability: "approvals.read" },
  { label: "District admins", to: "/admin/super/district-admins", icon: UserCog, group: "Governance", capability: "districtAdmins.read" },
  { label: "Credentials", to: "/admin/super/credentials", icon: KeyRound, group: "Governance", capability: "portalUsers.read" },
  { label: "App config", to: "/admin/super/app-config", icon: SlidersHorizontal, group: "Governance", capability: "appConfig.read" },
  { label: "Users", to: "/admin/super/users", icon: Users, group: "Governance", capability: "portalUsers.read" },
  { label: "District coverage", to: "/admin/super/districts", icon: Grid2x2, group: "Governance", capability: "districts.read" },
  { label: "Sellers", to: "/admin/super/sellers", icon: Users, group: "Supply", capability: "sellers.read" },
  { label: "Seller enquiries", to: "/admin/super/seller-inquiries", icon: Inbox, group: "Supply", capability: "enquiries.read" },
  { label: "Sell with us drafts", to: "/admin/super/sell-with-us-drafts", icon: Inbox, group: "Supply", capability: "sellerDrafts.manage" },
  { label: "Fee change requests", to: "/admin/super/fee-change-requests", icon: Receipt, group: "Supply", capability: "sellers.read" },
  { label: "Delivery partners", to: "/admin/super/delivery-boys", icon: Truck, group: "Supply", capability: "riders.read" },
  { label: "Products", to: "/admin/super/products", icon: Package, group: "Supply", capability: "catalog.read" },
  { label: "GST rates", to: "/admin/super/gst-rates", icon: Tags, group: "Supply", capability: "tax.read" },
  { label: "Order pricing", to: "/admin/super/pricing", icon: Receipt, group: "Supply", capability: "pricing.read" },
  { label: "Categories", to: "/admin/super/categories", icon: Tags, group: "Supply", capability: "catalog.read" },
  { label: "Food master", to: "/admin/super/food-master", icon: BookOpen, group: "Supply", capability: "catalog.read" },
  { label: "Festival", to: "/admin/super/festival", icon: PartyPopper, group: "Growth", capability: "festival.read" },
  { label: "Coupons", to: "/admin/super/coupons", icon: Ticket, group: "Growth", capability: "promo.read" },
  { label: "Ads", to: "/admin/super/ads", icon: Megaphone, group: "Growth", capability: "ads.read" },
  { label: "Banners", to: "/admin/super/banners", icon: GalleryHorizontal, group: "Growth", capability: "content.read" },
  { label: "App layout", to: "/admin/super/sdui", icon: LayoutTemplate, group: "Growth", capability: "sdui.read" },
  { label: "Layout history", to: "/admin/super/layouts", icon: Layers, group: "Growth", capability: "sdui.read" },
  { label: "Analytics", to: "/admin/super/analytics", icon: BarChart3, group: "Operations", capability: "analytics.read" },
  { label: "Product visits", to: "/admin/super/product-views", icon: Eye, group: "Operations", capability: "productViews.read" },
  { label: "All orders", to: "/admin/super/orders", icon: Activity, group: "Operations", capability: "orders.read" },
  { label: "Manual allocation", to: "/admin/super/delivery/manual-allocation", icon: Truck, group: "Operations", capability: "delivery.dispatch" },
  { label: "Manual payouts", to: "/admin/super/payouts", icon: Banknote, group: "Operations", capability: "payouts.read" },
  { label: "Delivery payouts", to: "/admin/super/delivery/payouts", icon: Receipt, group: "Operations", capability: "deliveryPayouts.read" },
  { label: "Audit log", to: "/admin/super/audit", icon: ShieldCheck, group: "Operations", capability: "audit.read" },
  { label: "Coverage", to: "/admin/super/coverage", icon: LayoutGrid, group: "Operations", capability: "coverage.read" },
  { label: "Rewards", to: "/admin/super/rewards", icon: Coins, group: "Operations", capability: "rewards.manage" },
  { label: "Settings", to: "/admin/super/settings", icon: Settings, group: "Operations" },
];
