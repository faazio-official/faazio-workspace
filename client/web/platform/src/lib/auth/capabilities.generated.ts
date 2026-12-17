// GENERATED FILE — do not edit. Source of truth: server/gateway/internal/platform/auth/capabilities.json
// Regenerate with: node scripts/gen-capabilities.mjs (or npm run gen:capabilities)

export const CAPABILITIES = [
  {
    "key": "hierarchy.subAdmins.manage",
    "label": "Manage super sub admins",
    "description": "Create, pause, edit and remove super sub admins (global scope).",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "hierarchy.zonalAdmins.manage",
    "label": "Manage super zonal admins",
    "description": "Create, pause, edit and remove super zonal admins.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "hierarchy.zonalDistricts.assign",
    "label": "Assign zonal districts",
    "description": "Choose which districts a super zonal admin covers.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "hierarchy.districtTeam.allow",
    "label": "Allow district sub-admins",
    "description": "Let a district admin create and manage their own district sub-admins.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "hierarchy.delegation.manage",
    "label": "Manage delegation policy",
    "description": "Owner-only: edit which capabilities and delegation flags may be delegated.",
    "scope": "global",
    "risk": "owner-only"
  },
  {
    "key": "approvals.read",
    "label": "View approvals",
    "description": "See the maker–checker approval queue.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "approvals.decide",
    "label": "Decide approvals",
    "description": "Approve or reject a parked destructive action (never your own).",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "portalUsers.read",
    "label": "View credentials",
    "description": "View portal logins.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "portalUsers.manage",
    "label": "Manage credentials",
    "description": "Create, edit, pause and delete portal logins.",
    "scope": "global",
    "risk": "destructive"
  },
  {
    "key": "districtAdmins.read",
    "label": "View district admins",
    "description": "View district admin logins and their districts.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "districtAdmins.manage",
    "label": "Manage district admins",
    "description": "Create and manage district admin logins.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "appConfig.read",
    "label": "View app config",
    "description": "View platform app configuration.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "appConfig.manage",
    "label": "Edit app config",
    "description": "Owner-only: edit platform app configuration.",
    "scope": "global",
    "risk": "owner-only"
  },
  {
    "key": "audit.read",
    "label": "View audit log",
    "description": "Read the audit trail within scope.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "audit.purge",
    "label": "Purge audit log",
    "description": "Owner-only: purge audit rows.",
    "scope": "global",
    "risk": "owner-only"
  },
  {
    "key": "districts.read",
    "label": "View districts",
    "description": "View district master data.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "districts.manage",
    "label": "Manage districts",
    "description": "Create, toggle and retire districts.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "coverage.read",
    "label": "View coverage",
    "description": "View district vertical availability.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "coverage.manage",
    "label": "Manage coverage",
    "description": "Edit district vertical availability.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "orders.read",
    "label": "View orders",
    "description": "View orders in scope.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "orders.manage",
    "label": "Manage orders",
    "description": "Advance order status and review pricing.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "customers.read",
    "label": "View customers",
    "description": "View the customer directory in scope.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "delivery.read",
    "label": "View delivery",
    "description": "View rider dispatch and delivery operations.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "delivery.dispatch",
    "label": "Dispatch riders",
    "description": "Allocate orders to riders manually.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "riders.read",
    "label": "View riders",
    "description": "View rider profiles and live status.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "riders.manage",
    "label": "Manage riders",
    "description": "Activate, suspend and verify rider registrations.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "riders.blacklist",
    "label": "Blacklist riders",
    "description": "Blacklist a rider. Dual control required.",
    "scope": "district",
    "risk": "destructive"
  },
  {
    "key": "deliveryPayouts.read",
    "label": "View delivery payouts",
    "description": "View rider payout queues and summaries.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "deliveryPayouts.markPaid",
    "label": "Mark delivery payouts paid",
    "description": "Mark a rider payout paid. Dual control required.",
    "scope": "district",
    "risk": "destructive"
  },
  {
    "key": "sellers.read",
    "label": "View sellers",
    "description": "View sellers, KYC and ledgers in scope.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "sellers.review",
    "label": "Review sellers",
    "description": "Verify KYC/documents and approve seller fee requests.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "sellers.manage",
    "label": "Manage sellers",
    "description": "Edit seller records, status and platform fees.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "items.override",
    "label": "Override item listings",
    "description": "Disable or re-enable a seller's listed item platform-wide; sellers cannot undo it.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "sellers.delete",
    "label": "Delete sellers",
    "description": "Delete a seller. Dual control required.",
    "scope": "district",
    "risk": "destructive"
  },
  {
    "key": "payouts.read",
    "label": "View seller payouts",
    "description": "View seller payout cycles and invoices.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "payouts.markPaid",
    "label": "Mark seller payouts paid",
    "description": "Mark a seller payout paid. Dual control required.",
    "scope": "district",
    "risk": "destructive"
  },
  {
    "key": "enquiries.read",
    "label": "View seller enquiries",
    "description": "View sell-with-us enquiries.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "enquiries.manage",
    "label": "Manage seller enquiries",
    "description": "Assign and update sell-with-us enquiries.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "support.read",
    "label": "View support",
    "description": "View support calls and tickets.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "support.manage",
    "label": "Manage support",
    "description": "Join, end and fall back support calls.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "sellers.activity.read",
    "label": "View seller activity",
    "description": "View seller draft activity.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "catalog.read",
    "label": "View catalog",
    "description": "View products, categories and listings in scope.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "catalog.manage",
    "label": "Manage catalog",
    "description": "Edit products and listings in scope.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "catalog.delete",
    "label": "Delete listings",
    "description": "Delete a listing permanently. Dual control required.",
    "scope": "district",
    "risk": "destructive"
  },
  {
    "key": "categories.manage",
    "label": "Manage categories",
    "description": "Create and edit the global category tree.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "pricing.read",
    "label": "View pricing",
    "description": "View pricing and platform fee history.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "pricing.manage",
    "label": "Manage pricing",
    "description": "Edit order pricing and GST configuration.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "tax.read",
    "label": "View tax",
    "description": "View GST rates.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "tax.manage",
    "label": "Manage tax",
    "description": "Edit GST rates and tax categories.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "promo.read",
    "label": "View promotions",
    "description": "View coupons and campaigns.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "promo.manage",
    "label": "Manage promotions",
    "description": "Create and edit coupons and campaigns.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "ads.read",
    "label": "View ads",
    "description": "View ad slots, orders and the rate card.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "ads.manage",
    "label": "Manage ads",
    "description": "Edit ad slots, orders and the rate card.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "festival.read",
    "label": "View festival",
    "description": "View the festival calendar.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "festival.manage",
    "label": "Manage festival",
    "description": "Edit the festival calendar.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "reviews.moderate",
    "label": "Moderate reviews",
    "description": "Moderate product and store reviews.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "content.read",
    "label": "View content",
    "description": "View banners and district content.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "content.manage",
    "label": "Manage content",
    "description": "Publish banners and district content.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "sdui.read",
    "label": "View app layout",
    "description": "View SDUI layouts and versions.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "sdui.manage",
    "label": "Manage app layout",
    "description": "Publish or roll back SDUI layouts.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "rewards.manage",
    "label": "Manage rewards",
    "description": "Manage FaazioCoins reward configuration.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "reports.read",
    "label": "View reports",
    "description": "View analytics and reports in scope.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "analytics.read",
    "label": "View analytics",
    "description": "View analytics series and ranks in scope.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "userTrail.read",
    "label": "View user trail",
    "description": "View the customer activity trail.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "productViews.read",
    "label": "View product visits",
    "description": "View product view counters.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "alerts.read",
    "label": "View alerts",
    "description": "View the admin alert feed.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "alerts.manage",
    "label": "Acknowledge alerts",
    "description": "Acknowledge admin alerts.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "notifications.manage",
    "label": "Manage notifications",
    "description": "Send and inspect portal notifications.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "weather.read",
    "label": "View weather usage",
    "description": "View weather API usage.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "weather.manage",
    "label": "Override weather",
    "description": "Set a manual weather override.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "geo.read",
    "label": "View geography",
    "description": "View states, districts and apps.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "blood.manage",
    "label": "Manage blood bank",
    "description": "Manage donor requests in scope.",
    "scope": "district",
    "risk": "normal"
  },
  {
    "key": "storefronts.manage",
    "label": "Manage storefront visibility",
    "description": "Toggle seller storefront customer visibility.",
    "scope": "global",
    "risk": "normal"
  },
  {
    "key": "sellerDrafts.manage",
    "label": "Manage sell-with-us drafts",
    "description": "View and dismiss seller application drafts.",
    "scope": "global",
    "risk": "normal"
  }
] as const;

export type CapabilityKey = (typeof CAPABILITIES)[number]["key"];

export const CAPABILITY_KEYS = CAPABILITIES.map((c) => c.key) as CapabilityKey[];

/** Role baseline resolved by the gateway (internal/platform/auth); "*" means every capability. */
export const ROLE_BASELINE = {
  "SUPER_ADMIN": [
    "*"
  ],
  "SUPER_SUB_ADMIN": [
    "approvals.read",
    "approvals.decide",
    "portalUsers.read",
    "districtAdmins.read",
    "districts.read",
    "audit.read",
    "coverage.read",
    "coverage.manage",
    "orders.read",
    "orders.manage",
    "customers.read",
    "delivery.read",
    "delivery.dispatch",
    "riders.read",
    "riders.manage",
    "riders.blacklist",
    "deliveryPayouts.read",
    "deliveryPayouts.markPaid",
    "sellers.read",
    "sellers.review",
    "sellers.manage",
    "sellers.delete",
    "payouts.read",
    "payouts.markPaid",
    "enquiries.read",
    "enquiries.manage",
    "support.read",
    "support.manage",
    "sellers.activity.read",
    "catalog.read",
    "catalog.manage",
    "catalog.delete",
    "categories.manage",
    "pricing.read",
    "pricing.manage",
    "tax.read",
    "tax.manage",
    "promo.read",
    "promo.manage",
    "ads.read",
    "ads.manage",
    "festival.read",
    "festival.manage",
    "reviews.moderate",
    "content.read",
    "content.manage",
    "sdui.read",
    "sdui.manage",
    "rewards.manage",
    "reports.read",
    "analytics.read",
    "userTrail.read",
    "productViews.read",
    "alerts.read",
    "alerts.manage",
    "notifications.manage",
    "weather.read",
    "weather.manage",
    "geo.read",
    "blood.manage",
    "storefronts.manage",
    "sellerDrafts.manage",
    "appConfig.read"
  ],
  "SUPER_ZONAL_ADMIN": [
    "approvals.read",
    "approvals.decide",
    "audit.read",
    "coverage.read",
    "orders.read",
    "orders.manage",
    "customers.read",
    "delivery.read",
    "delivery.dispatch",
    "riders.read",
    "riders.manage",
    "riders.blacklist",
    "deliveryPayouts.read",
    "deliveryPayouts.markPaid",
    "sellers.read",
    "sellers.review",
    "sellers.manage",
    "sellers.delete",
    "payouts.read",
    "payouts.markPaid",
    "enquiries.read",
    "enquiries.manage",
    "support.read",
    "support.manage",
    "sellers.activity.read",
    "catalog.read",
    "catalog.manage",
    "catalog.delete",
    "pricing.read",
    "pricing.manage",
    "tax.read",
    "tax.manage",
    "promo.read",
    "promo.manage",
    "festival.read",
    "festival.manage",
    "reviews.moderate",
    "content.read",
    "content.manage",
    "reports.read",
    "analytics.read",
    "blood.manage"
  ],
  "DISTRICT_ADMIN": [
    "orders.read",
    "customers.read",
    "delivery.read",
    "delivery.dispatch",
    "riders.read",
    "sellers.read",
    "sellers.review",
    "enquiries.read",
    "enquiries.manage",
    "support.read",
    "support.manage",
    "catalog.read",
    "pricing.read",
    "tax.read",
    "promo.read",
    "festival.read",
    "content.read",
    "reports.read",
    "analytics.read",
    "audit.read",
    "coverage.read",
    "blood.manage"
  ],
  "DISTRICT_SUB_ADMIN": [],
  "JILLA_ADMIN": [
    "orders.read",
    "customers.read",
    "delivery.read",
    "delivery.dispatch",
    "riders.read",
    "sellers.read",
    "sellers.review",
    "enquiries.read",
    "enquiries.manage",
    "support.read",
    "support.manage",
    "catalog.read",
    "pricing.read",
    "tax.read",
    "promo.read",
    "festival.read",
    "content.read",
    "reports.read",
    "analytics.read",
    "audit.read",
    "coverage.read",
    "coverage.manage",
    "blood.manage",
    "geo.read",
    "districtAdmins.read"
  ],
  "JILLA_SUB_ADMIN": [],
  "ZONAL_ADMIN": [
    "orders.read",
    "customers.read",
    "delivery.read",
    "riders.read",
    "sellers.read",
    "enquiries.read",
    "support.read",
    "catalog.read",
    "pricing.read",
    "reports.read",
    "analytics.read"
  ],
  "ZONAL_SUB_ADMIN": [],
  "SELLER": []
} as const;

export type PortalRole = keyof typeof ROLE_BASELINE;

/** Canonical capability keys, deduped and sorted, for menus and permission matrices. */
export const OWNER_ONLY_CAPABILITIES = CAPABILITIES.filter((c) => c.risk === "owner-only").map((c) => c.key);
