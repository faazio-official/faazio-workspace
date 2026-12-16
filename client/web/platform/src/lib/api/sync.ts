"use client";
// One-shot hydration of the portal store from the Go Chi gateway. Every slice
// is best-effort: a failed endpoint leaves the existing (seed) slice untouched.
// When `NEXT_PUBLIC_GATEWAY_URL` is unset this is a no-op.
import { remoteConfigured } from "@/lib/config";
import { remote, toCamel } from "@/lib/api/http";
import { activeAccountSlot, recordActiveStore } from "@/lib/portal/accountSlots";
import {
  fetchNotificationPreferences,
  fetchSellerInventory,
  fetchSellerPricing,
  fetchSellerStores,
  fetchSubUsers,
  mapAdminOrderRow,
  type SellerConsoleRow,
} from "@/lib/api";
import { usePortalStore } from "@/lib/api/store";
import type {
  AdSlot,
  AuditLog,
  BloodRequestRecord,
  CampaignScope,
  CampaignStatus,
  CouponRecord,
  FestivalCampaign,
  LedgerEntry,
  MenuItemRecord,
  OrderRecord,
  OrderStatus,
  PayoutRecord,
  PrescriptionHistoryEntry,
  PrescriptionRecord,
  ProductRecord,
  QuoteItemRecord,
  RewardLedgerEntry,
  Role,
  Sector,
  SellerOptin,
  SellerRecord,
  SellerStatus,
  SduiLayout,
  StockRecord,
  StoreRecord,
  DistrictAdmin,
  NotificationPreferences,
  SubUser,
  TicketRecord,
} from "@/data/types";

type Raw = Record<string, unknown>;

/** True when a gateway list slice should replace local state (including an intentionally empty one). */
function hasSlice<T>(v: T[] | undefined | null): v is T[] {
  return Array.isArray(v);
}

interface RawSeller {
  sellerId: string;
  shopName: string;
  ownerName: string;
  gstin: string;
  pan: string;
  businessAddress: string;
  contactPhone?: string;
  stateCode: string;
  districtCode?: string;
  status: string;
  rating: number;
  createdAt: string;
  contactEmail?: string;
  otpVerified?: boolean | null;
  otpVerifiedAt?: string;
  rejectionReason?: string;
  rejectionHistory?: unknown;
  source?: "web" | "app";
  inquiryCategory?: SellerRecord["inquiryCategory"];
  inquiryPlatformFeePct?: number;
  inquiryNotes?: string;
  shopPhotos?: { assetId: string; key: string; url?: string }[];
  inquiryStage?: SellerRecord["inquiryStage"];
  inquiryAssignedTo?: string;
  inquiryAssignedAt?: string;
  storeId?: string;
  shopPhone?: string;
  showSellerName?: boolean;
  showAddress?: boolean;
}

interface RawLedgerEntry {
  entryId: string;
  sellerId: string;
  cycle: string;
  orderValue: number;
  commission: number;
  tcs: number;
  tds: number;
  productTax: number;
  platformGst: number;
  netPayout: number;
}

interface RawPayout {
  payoutId: string;
  sellerId: string;
  cycle: string;
  amount: number;
  status: string;
  scheduledFor: string;
  paidAmount?: number;
  balance?: number;
  paidAt?: string;
  paidBy?: string;
}

interface RawCoupon extends Omit<CouponRecord, "maxDiscountPaisa"> {
  maxDiscount: number;
}

/** rupees -> paisa (the gateway speaks whole rupees; the portal stores paisa). */
function toPaisa(rupees: number): number {
  return Math.round(rupees * 100);
}

function str(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : v == null ? fallback : String(v);
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Gateway quote lines expose money in whole rupees; the portal stores paisa. */
function mapRxQuote(v: unknown): QuoteItemRecord[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.map((raw): QuoteItemRecord => {
    const it = raw as Raw;
    return {
      name: str(it["name"]),
      qty: num(it["qty"], 1),
      mrpPaisa: toPaisa(num(it["mrp"])),
      pricePaisa: toPaisa(num(it["price"])),
      discountPaisa: toPaisa(num(it["discount"])),
    };
  });
}

function mapRxHistory(v: unknown): PrescriptionHistoryEntry[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.map((raw): PrescriptionHistoryEntry => {
    const h = raw as Raw;
    return {
      fromStatus: h["fromStatus"] ? str(h["fromStatus"]) : undefined,
      toStatus: str(h["toStatus"]),
      actorId: str(h["actorId"]),
      actorRole: str(h["actorRole"]),
      createdAt: str(h["createdAt"]),
    };
  });
}

async function safe<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch {
    return undefined;
  }
}

function mergeById<T>(incoming: T[], _existing: T[], _id: (x: T) => string): T[] {
  // The gateway is the only source: never merge phantom local fixtures into a live response.
  return incoming;
}

/** inventory.stock.eta is free text; the portal models it as whole minutes (default 30). */
function parseEtaMinutes(v: unknown): number {
  const m = String(v ?? "").match(/\d+/);
  return m ? Number(m[0]) : 30;
}

/**
 * Maps a gateway seller-product row (`GET /seller/inventory` | `/seller/pricing`) to the portal
 * ProductRecord. Body/identity fields are shared by both endpoints; the wire carries exact
 * `pricePaisa`/`mrpPaisa` and falls back to the legacy rupee fields only when they are absent.
 * Exported so a live read (not the hydrated slice) keeps the exact same shape.
 */
export function mapSellerProductRow(raw: SellerConsoleRow): ProductRecord {
  const pricePaisa = typeof raw.pricePaisa === "number" ? raw.pricePaisa : toPaisa(raw.price);
  const mrpPaisa =
    typeof raw.mrpPaisa === "number"
      ? raw.mrpPaisa
      : raw.mrp !== undefined && raw.mrp > 0
        ? toPaisa(raw.mrp)
        : undefined;
  return {
    productId: raw.id,
    sellerId: raw.sellerId ?? "",
    storeId: raw.storeId ?? "",
    ...(raw.storeName ? { storeName: raw.storeName } : {}),
    ...(raw.sellerName ? { sellerName: raw.sellerName } : {}),
    name: raw.name,
    description: raw.description ?? "",
    ...(raw.nameTa ? { nameTa: raw.nameTa } : {}),
    ...(raw.descriptionTa ? { descriptionTa: raw.descriptionTa } : {}),
    sector: (raw.app || "MART") as Sector,
    category: raw.category,
    ...(raw.taxonomyCategoryId ? { taxonomyCategoryId: raw.taxonomyCategoryId } : {}),
    emoji: raw.emoji ?? "",
    imageUrl: raw.imageUrl || (raw.imageKey ? `r2:${raw.imageKey}` : ""),
    galleryUrls: (raw.galleryKeys ?? []).map((key) => `r2:${key}`),
    unit: raw.unit ?? "",
    pricePaisa,
    ...(mrpPaisa !== undefined && mrpPaisa > 0 ? { mrpPaisa } : {}),
    ...(raw.availabilitySlots ? { availabilitySlots: raw.availabilitySlots } : {}),
    ...(raw.packType ? { packType: raw.packType } : {}),
    ...(typeof raw.netQty === "number" ? { netQty: raw.netQty } : {}),
    ...(raw.netUnit ? { netUnit: raw.netUnit } : {}),
    ...(raw.variantGroupId ? { variantGroupId: raw.variantGroupId } : {}),
    ...(raw.variantLabel ? { variantLabel: raw.variantLabel } : {}),
    ...(typeof raw.variantOrder === "number" ? { variantOrder: raw.variantOrder } : {}),
    ...(raw.attributes ? { attributes: raw.attributes } : {}),
    isVeg: raw.isVeg === true,
    isPrescription: raw.isPrescription === true,
    inStock: raw.inStock,
    status: raw.status as ProductRecord["status"],
    reviewReason: raw.reviewReason || undefined,
    ...(raw.submittedAt ? { submittedAt: raw.submittedAt } : {}),
    createdAt: raw.updatedAt,
  };
}

/**
 * Which seller-console slices the current caller may hydrate.
 *
 * `GET /seller/pricing`, `GET /seller/inventory` and the prescription list are scoped to a seller
 * (or to an admin's district). A super-console session (`/admin/super/*`) carries neither a
 * `seller_id` nor a customer identity, so it has nothing to scope those reads to — loading the SDUI
 * studio used to fire all three on mount anyway and every one of them came back as a failing
 * gateway request (the reported `/prescriptions` and `/seller/inventory` 502s). The super console is
 * therefore never a seller-console surface, whatever the role.
 */
function sellerScopeOf(
  role: string | undefined,
  pathname: string = typeof window === "undefined" ? "" : window.location.pathname,
): "seller" | "district" | "none" {
  if (pathname.startsWith("/admin/super")) return "none";
  if (role === "SELLER") return "seller";
  if (role === "DISTRICT_ADMIN") return "district";
  return "none";
}

/**
 * Re-fetches the seller catalog (`GET /seller/pricing`) and replaces the `products` slice, reusing
 * the canonical hydration mapping so live rows keep the exact same shape. Throws on a
 * gateway/transport failure; the slice is only written after a successful fetch, so the caller
 * keeps the last-loaded rows. When the gateway is unconfigured this is a no-op that returns the
 * current slice, so local dev never blanks the store.
 */
export async function refreshSellerProducts(): Promise<ProductRecord[]> {
  if (!remoteConfigured()) return usePortalStore.getState().products;
  const rows = (await fetchSellerPricing()).map(mapSellerProductRow);
  usePortalStore.getState().set(() => ({ products: rows }));
  return rows;
}

/**
 * Fetches every gateway-owned slice and writes it into the store. Returns true
 * when at least one slice was hydrated.
 */
export async function hydrateFromGateway(): Promise<boolean> {
  if (!remoteConfigured()) {
    usePortalStore.getState().set(() => ({ hydrated: true }));
    return false;
  }
  const cur = usePortalStore.getState();
  const role = cur.session?.role;
  const isAdmin = role === "DISTRICT_ADMIN" || role === "SUPER_ADMIN";
  const canReadPayouts = role === "SELLER" || role === "SUPER_ADMIN";
  // Seller-console slices (/seller/pricing, /seller/inventory, prescriptions) require a seller scope;
  // the super console at /admin/super/* has none, so it never asks for them (see sellerScopeOf).
  const consoleScope = sellerScopeOf(role);
  // The account settings (alert prefs + staff roster) are owner-only; a seller sub-user would get 403s.
  const isSellerOwner = role === "SELLER" && !cur.session?.subRole;
  // The account and the shop this pass reads for, captured before any request leaves: a response that
  // lands after the seller added or switched account can never stamp the new account's switcher card —
  // or the wrong shop — with the account that has just left.
  const reqSlot = activeAccountSlot();
  const reqStoreId = cur.activeStoreId;

  const [sellers, campaigns, coupons, caps, optins, slots, admins, logs, ledger, payouts, rx, blood, sdui, menus, tickets, rates, rewardLedger, orders, inventory, pricing, stores, prefs, subUsers] =
    await Promise.all([
      safe(() => remote.get<RawSeller[]>("/sellers").then(toCamel)),
      safe(() => remote.get<FestivalCampaign[]>("/promo/campaigns").then(toCamel)),
      safe(() =>
        isAdmin
          ? remote.get<RawCoupon[]>("/promo/coupons").then(toCamel)
          : Promise.resolve<RawCoupon[] | undefined>(undefined),
      ),
      safe(() =>
        isAdmin || role === "SELLER"
          ? remote.get<Raw[]>("/promo/sector-caps").then(toCamel)
          : Promise.resolve<Raw[] | undefined>(undefined),
      ),
      safe(() => remote.get<SellerOptin[]>("/promo/optins").then(toCamel)),
      safe(() => remote.get<AdSlot[]>("/ads/slots").then(toCamel)),
      safe(() =>
        role === "SUPER_ADMIN"
          ? remote.get<DistrictAdmin[]>("/district-admins").then(toCamel)
          : Promise.resolve<DistrictAdmin[] | undefined>(undefined),
      ),
      safe(() =>
        isAdmin
          ? remote.get<AuditLog[]>("/audit-logs").then(toCamel)
          : Promise.resolve<AuditLog[] | undefined>(undefined),
      ),
      safe(() =>
        canReadPayouts
          ? remote.get<RawLedgerEntry[]>("/settlements").then(toCamel)
          : Promise.resolve<RawLedgerEntry[] | undefined>(undefined),
      ),
      safe(() =>
        canReadPayouts
          ? remote.get<RawPayout[]>("/payouts").then(toCamel)
          : Promise.resolve<RawPayout[] | undefined>(undefined),
      ),
      safe(() =>
        consoleScope === "seller"
          ? remote.get<Raw[]>("/seller/prescriptions").then(toCamel)
          : Promise.resolve<Raw[]>([]),
      ),
      safe(() => remote.get<Raw[]>("/blood-requests").then(toCamel)),
      // The authoring document (sections, hidden rails, district targeting) is a super-admin read:
      // the public `GET /sdui/layout` refuses `include=sections` outright (docs/architecture/data-layer-sdui.md),
      // so hydration asks the admin route the Studio itself reads.
      safe(() =>
        role === "SUPER_ADMIN"
          ? remote
              .get<Raw>("/admin/sdui/layout", {
                query: { vertical: "home", screen: "home" },
                cache: "no-store",
              })
              .then(toCamel)
          : Promise.resolve<Raw | undefined>(undefined),
      ),
      // Partner-completion (0017). Tickets are an admin surface; menus/rates are partner-wide.
      // (The customer directory is read live + paginated by the Users page, not hydrated here.)
      safe(() => remote.get<Raw[]>("/seller/menus").then(toCamel)),
      safe(() =>
        role === "SELLER" ? Promise.resolve<Raw[]>([]) : remote.get<Raw[]>("/support/tickets").then(toCamel),
      ),
      safe(() =>
        isAdmin
          ? remote.get<Raw>("/rewards/rates").then(toCamel)
          : Promise.resolve<Raw | undefined>(undefined),
      ),
      safe(() =>
        role === "SELLER" ? Promise.resolve<Raw[]>([]) : remote.get<Raw[]>("/rewards/ledger").then(toCamel),
      ),
      // Role-isolated order boards: a seller reads their own orders; a district admin their district;
      // a super admin every order. Each hydrates the shared `orders` slice with real customer
      // identity (no hardcoded "Customer"). Admins ask for the board's max page (200).
      safe(() =>
        remote
          .get<Raw[]>(
            role === "SUPER_ADMIN"
              ? "/admin/orders"
              : role === "DISTRICT_ADMIN"
                ? "/admin/district/orders"
                : "/seller/orders",
            role === "SELLER" ? undefined : { query: { limit: 200 } },
          )
          .then(toCamel),
      ),
      // Seller console: pricing feeds the products slice, inventory feeds the stock slice. Both carry
      // the shared seller-product projection, so either could hydrate products; keep the split
      // semantic. Admins read the same routes (the gateway scopes them to their district), which is
      // what populates the admin product/moderation queues.
      safe(() =>
        consoleScope === "seller" || consoleScope === "district"
          ? fetchSellerPricing()
          : Promise.resolve<SellerConsoleRow[] | undefined>(undefined),
      ),
      safe(() =>
        consoleScope === "seller" || consoleScope === "district"
          ? fetchSellerInventory()
          : Promise.resolve<SellerConsoleRow[] | undefined>(undefined),
      ),
      // The seller's own directory store rows (`accounts.stores` via GET /seller/stores). Hydrating
      // them lets seller order/product rows resolve sector and keeps the console scoped the same way
      // the gateway scopes it. Admins are unaffected (their stores stay seed-empty, as today).
      // `StoreRecord.city` stays empty: the store wire carries no city column.
      safe(() =>
        role === "SELLER"
          ? fetchSellerStores().then((rows) => {
              const stores = rows.map(
                (r): StoreRecord => ({
                  storeId: r.storeId,
                  // The row's own seller wins: a shop that names its owner can never be filed
                  // under the session's account just because the read landed at the wrong moment.
                  sellerId: r.sellerId || (cur.session?.sellerId ?? ""),
                  name: r.name,
                  sector: r.sector,
                  addressLine: r.address ?? "",
                  city: "",
                  stateCode: cur.session?.stateCode ?? "",
                  deliveryTime: r.deliveryTime ?? "",
                  hours: r.hours ?? "",
                  isVeg: r.isVeg,
                  isLive: r.isLive,
                  rating: 0,
                }),
              );
              // Keep the active account's switcher card current (shop name + sector pill) right
              // after a sign-in, before any console page has read /seller/stores itself. The card
              // names the shop the console is scoped to — never just the first shop the seller owns,
              // and never a shop another seller owns (the row and the session must agree).
              const shop = rows.find((r) => r.storeId === reqStoreId) ?? rows[0];
              if (shop) {
                recordActiveStore(
                  { name: shop.name, sector: shop.sector, sellerId: shop.sellerId },
                  reqSlot,
                  cur.session?.sellerId ?? "",
                );
              }
              return stores;
            })
          : Promise.resolve<StoreRecord[] | undefined>(undefined),
      ),
      // Seller self-service settings (0097): alert preferences + staff sub-users. Owner only.
      safe(() =>
        isSellerOwner
          ? fetchNotificationPreferences()
          : Promise.resolve<NotificationPreferences | null>(null),
      ),
      safe(() =>
        isSellerOwner ? fetchSubUsers() : Promise.resolve<SubUser[] | undefined>(undefined),
      ),
    ]);

  const patch: Record<string, unknown> = {};
  let touched = false;

  if (hasSlice(sellers)) {
    patch["sellers"] = sellers.map(
      (s): SellerRecord => ({
        ...s,
        status: s.status as SellerStatus,
        contactPhone: s.contactPhone ?? "",
      }),
    );
    touched = true;
  }
  if (hasSlice(stores)) {
    patch["stores"] = stores;
    touched = true;
  }
  if (hasSlice(campaigns)) {
    patch["campaigns"] = campaigns.map(
      (c): FestivalCampaign => ({
        ...c,
        scope: c.scope as CampaignScope,
        status: c.status as CampaignStatus,
        sector: (c.sector as Sector | undefined) ?? undefined,
      }),
    );
    touched = true;
  }
  if (hasSlice(coupons)) {
    patch["coupons"] = coupons.map(
      (c): CouponRecord => ({
        ...c,
        maxDiscountPaisa: toPaisa(c.maxDiscount),
        sector: (c.sector as Sector | undefined) ?? undefined,
      }),
    );
    touched = true;
  }
  if (hasSlice(caps)) {
    patch["sectorCaps"] = caps.map((c) => ({
      capId: str(c["capId"]),
      sector: str(c["sector"]) as Sector,
      stateCode: c["stateCode"] ? str(c["stateCode"]) : undefined,
      maxDiscountPercent: num(c["maxDiscountPercent"]),
      updatedAt: str(c["updatedAt"]),
    }));
    touched = true;
  }
  if (hasSlice(optins)) {
    patch["optins"] = optins;
    touched = true;
  }
  if (hasSlice(slots)) {
    patch["adSlots"] = slots;
    touched = true;
  }
  if (hasSlice(admins)) {
    patch["districtAdmins"] = admins;
    touched = true;
  }
  if (hasSlice(logs)) {
    patch["auditLogs"] = logs.map(
      (l): AuditLog => ({
        ...l,
        actorRole: l.actorRole as Role,
        before: l.before == null ? null : JSON.stringify(l.before),
        after: l.after == null ? null : JSON.stringify(l.after),
      }),
    );
    touched = true;
  }
  if (hasSlice(ledger)) {
    patch["ledger"] = ledger.map(
      (l): LedgerEntry => ({
        entryId: l.entryId,
        sellerId: l.sellerId,
        cycle: l.cycle,
        orderValuePaisa: toPaisa(l.orderValue),
        commissionPaisa: toPaisa(l.commission),
        tcsPaisa: toPaisa(l.tcs),
        tdsPaisa: toPaisa(l.tds),
        productTaxPaisa: toPaisa(l.productTax),
        platformGstPaisa: toPaisa(l.platformGst),
        netPayoutPaisa: toPaisa(l.netPayout),
      }),
    );
    touched = true;
  }
  if (hasSlice(payouts)) {
    patch["payouts"] = payouts.map(
      (p): PayoutRecord => ({
        payoutId: p.payoutId,
        sellerId: p.sellerId,
        cycle: p.cycle,
        amountPaisa: toPaisa(p.amount),
        status: p.status as PayoutRecord["status"],
        scheduledFor: p.scheduledFor,
        ...(p.paidAmount != null ? { paidAmountPaisa: toPaisa(p.paidAmount) } : {}),
        ...(p.balance != null ? { balancePaisa: toPaisa(p.balance) } : {}),
        ...(p.paidAt ? { paidAt: p.paidAt } : {}),
        ...(p.paidBy ? { paidBy: p.paidBy } : {}),
      }),
    );
    touched = true;
  }
  if (hasSlice(rx)) {
    // Gateway prescription rows are thin; merge onto seeded rows for display fields. The seller
    // projection is name-only until READY/FULFILLED — phone/address stay empty before the reveal.
    const mapped = rx.map(
      (r): PrescriptionRecord => ({
        prescriptionId: str(r["prescriptionId"] ?? r["id"]),
        userId: r["userId"] ? str(r["userId"]) : undefined,
        sellerId: str(r["sellerId"]),
        storeId: str(r["storeId"] ?? r["vendorId"]),
        vendorName: str(r["vendorName"]),
        customerName: r["customerName"] ? str(r["customerName"]) : undefined,
        customerPhone: r["customerPhone"] ? str(r["customerPhone"]) : undefined,
        customerAddress: r["customerAddress"] ? str(r["customerAddress"]) : undefined,
        pages: num(r["pages"], 1),
        note: str(r["note"]),
        fulfillment: r["fulfillment"] === "PICKUP" ? "PICKUP" : "DELIVERY",
        status: str(r["status"], "RECEIVED") as PrescriptionRecord["status"],
        imagePaths: Array.isArray(r["imagePaths"])
          ? (r["imagePaths"] as unknown[]).map((x) => String(x))
          : undefined,
        quote: mapRxQuote(r["quote"]),
        quotedTotalPaisa: toPaisa(num(r["quotedTotal"])),
        revealedAt: r["revealedAt"] ? str(r["revealedAt"]) : undefined,
        history: mapRxHistory(r["history"]),
        createdAt: str(r["createdAt"]),
        updatedAt: str(r["updatedAt"] ?? r["createdAt"]),
      }),
    );
    patch["prescriptions"] = mergeById(mapped, cur.prescriptions, (x) => x.prescriptionId);
    touched = true;
  }
  if (hasSlice(blood)) {
    patch["bloodRequests"] = blood.map(
      (r): BloodRequestRecord => ({
        requestId: str(r["requestId"] ?? r["id"]),
        hospital: str(r["hospital"]),
        city: str(r["city"]),
        stateCode: str(r["stateCode"] ?? r["state"]),
        bloodGroup: str(r["bloodGroup"], "O+") as BloodRequestRecord["bloodGroup"],
        unitsRequired: num(r["unitsRequired"], 1),
        urgency: str(r["urgency"], "normal") as BloodRequestRecord["urgency"],
        patientContext: str(r["patientContext"]),
        contact: str(r["contact"]),
        postedAt: str(r["postedAt"]),
        expiresAt: str(r["expiresAt"]),
      }),
    );
    touched = true;
  }
  // The read answers the shipped sections with `sectionsPublished: false` when no scope is published,
  // so only a real admin document is recorded — the shipped sections are never painted as a publish.
  if (sdui && sdui["sectionsPublished"] === true && sdui["versionNum"] != null) {
    const districtId = str(sdui["districtId"]);
    const layout: SduiLayout = {
      layoutId: "home",
      locale: "en",
      districtId,
      scopeKey: `home:${districtId || "GLOBAL"}`,
      version: num(sdui["versionNum"]),
      sections: (Array.isArray(sdui["sections"]) ? sdui["sections"] : []) as SduiLayout["sections"],
      updatedAt: new Date().toISOString(),
    };
    patch["sduiLayouts"] = [
      layout,
      ...usePortalStore.getState().sduiLayouts.filter((existing: SduiLayout) => existing.scopeKey !== layout.scopeKey),
    ];
    touched = true;
  }
  if (hasSlice(menus)) {
    patch["menus"] = menus.map(
      (m): MenuItemRecord => ({
        venueId: str(m["venueId"]),
        dishId: str(m["dishId"]),
        name: str(m["name"]),
        ...(m["nameTa"] ? { nameTa: str(m["nameTa"]) } : {}),
        ...(m["descriptionTa"] ? { descriptionTa: str(m["descriptionTa"]) } : {}),
        ...(m["description"] ? { description: str(m["description"]) } : {}),
        ...(m["sectionId"] ? { sectionId: str(m["sectionId"]) } : {}),
        ...(m["subCategoryId"] ? { subCategoryId: str(m["subCategoryId"]) } : {}),
        ...(m["sectionName"] ? { sectionName: str(m["sectionName"]) } : {}),
        ...(m["subCategoryName"] ? { subCategoryName: str(m["subCategoryName"]) } : {}),
        ...(m["dietaryType"] ? { dietaryType: str(m["dietaryType"]) as MenuItemRecord["dietaryType"] } : {}),
        pricePaisa: toPaisa(num(m["price"])),
        mrpPaisa: m["mrp"] == null ? undefined : toPaisa(num(m["mrp"])),
        isVeg: typeof m["isVeg"] === "boolean" ? m["isVeg"] : undefined,
        cuisine: m["cuisine"] ? str(m["cuisine"]) : undefined,
        rating: m["rating"] == null ? undefined : num(m["rating"]),
        ...(m["imageKey"] ? { imageKey: str(m["imageKey"]) } : {}),
        ...(Array.isArray(m["attributeOptionIds"])
          ? { attributeOptionIds: (m["attributeOptionIds"] as unknown[]).map((v) => str(v)) }
          : {}),
        ...(Array.isArray(m["availabilitySlots"])
          ? {
              availabilitySlots: (m["availabilitySlots"] as Record<string, unknown>[]).map((s) => ({
                start: str(s["start"]),
                end: str(s["end"]),
              })),
            }
          : {}),
        ...(typeof m["timingOnlyMode"] === "boolean" ? { timingOnlyMode: m["timingOnlyMode"] } : {}),
        sellerId: m["sellerId"] ? str(m["sellerId"]) : undefined,
        status: str(m["status"], "DRAFT") as MenuItemRecord["status"],
      }),
    );
    touched = true;
  }
  if (hasSlice(orders)) {
    const sellerId = cur.session?.sellerId ?? "";
    const seller = cur.sellers.find((row) => row.sellerId === sellerId);
    const storeById = new Map(
      [...cur.stores, ...(Array.isArray(stores) ? stores : [])].map((store) => [store.storeId, store]),
    );
    patch["orders"] = mergeById(
      orders.map((raw): OrderRecord => {
        // Admin boards (`/admin/orders`, `/admin/district/orders`) carry `orderId` and the real
        // customer identity; the seller wire carries `id` + lineItems and masks the customer.
        if (str(raw["orderId"])) {
          const rec = mapAdminOrderRow(raw);
          return { ...rec, stateCode: rec.stateCode || cur.session?.stateCode || "" };
        }
        return mapSellerOrderRow(raw, {
          sellerId,
          sessionStateCode: cur.session?.stateCode ?? "",
          sellerStateCode: seller?.stateCode ?? "",
          storeById,
          ownedStoreIds: Array.isArray(stores) ? stores.map((s) => s.storeId) : [],
        });
      }),
      cur.orders,
      (order) => order.orderId,
    );
    touched = true;
  }
  if (hasSlice(pricing)) {
    patch["products"] = pricing.map(mapSellerProductRow);
    touched = true;
  }
  if (hasSlice(inventory)) {
    patch["stock"] = inventory.map(
      (raw): StockRecord => ({
        productId: raw.id,
        inStock: raw.inStock,
        etaMinutes: parseEtaMinutes(raw.eta),
        ...(raw.batchNo ? { batchNo: raw.batchNo } : {}),
        ...(raw.expiryDate ? { expiryDate: raw.expiryDate } : {}),
        updatedAt: raw.updatedAt,
      }),
    );
    touched = true;
  }
  if (hasSlice(tickets)) {
    patch["tickets"] = tickets.map(
      (t): TicketRecord => ({
        ticketId: str(t["ticketId"]),
        userId: t["userId"] ? str(t["userId"]) : undefined,
        sellerId: t["sellerId"] ? str(t["sellerId"]) : undefined,
        stateCode: t["stateCode"] ? str(t["stateCode"]) : undefined,
        subject: str(t["subject"]),
        body: str(t["body"]),
        status: str(t["status"], "OPEN") as TicketRecord["status"],
        createdAt: str(t["createdAt"]),
      }),
    );
    touched = true;
  }
  if (rates && rates["coinEarnRate"] != null) {
    patch["rewardRates"] = {
      coinEarnRate: num(rates["coinEarnRate"], 1000),
      earnMartRate: num(rates["earnMartRate"], 100),
      earnFoodRate: num(rates["earnFoodRate"], 50),
      earnPharmaRate: num(rates["earnPharmaRate"], 50),
      redeemApp: rates["redeemApp"] ? str(rates["redeemApp"]) : "FOOD",
      coinRedeemRate: num(rates["coinRedeemRate"], 100),
      streakTargetDays: num(rates["streakTargetDays"], 7),
      milestone6Percent: num(rates["milestone6Percent"], 5),
      discountCardPercent: num(rates["discountCardPercent"], 10),
      cardValidityDays: num(rates["cardValidityDays"], 5),
      updatedAt: rates["updatedAt"] ? str(rates["updatedAt"]) : undefined,
    };
    touched = true;
  }
  if (hasSlice(rewardLedger)) {
    patch["rewardLedger"] = rewardLedger.map(
      (e): RewardLedgerEntry => ({
        entryId: str(e["entryId"]),
        type: str(e["type"], "EARN") as RewardLedgerEntry["type"],
        coins: num(e["coins"]),
        rupees: num(e["rupees"]),
        orderId: e["orderId"] ? str(e["orderId"]) : undefined,
        at: str(e["at"]),
      }),
    );
    touched = true;
  }

  if (prefs) {
    patch["notificationPreferences"] = prefs;
    touched = true;
  }
  if (hasSlice(subUsers)) {
    patch["subUsers"] = subUsers;
    touched = true;
  }

  if (touched) usePortalStore.getState().set(() => patch);
  usePortalStore.getState().set(() => ({ hydrated: true }));
  return touched;
}

/**
 * Maps one gateway seller-order row (`GET /seller/orders`) to the portal OrderRecord. The admin
 * boards use `mapAdminOrderRow` instead; this is the seller wire (`id` + lineItems, masked buyer).
 * Exported so a live poll can refresh the orders slice without a full re-hydration.
 */
export function mapSellerOrderRow(
  raw: Raw,
  ctx: {
    sellerId: string;
    sessionStateCode: string;
    sellerStateCode: string;
    storeById: Map<string, { stateCode?: string; sector?: string }>;
    ownedStoreIds: string[];
  },
): OrderRecord {
  const vendorStoreIds = Array.isArray(raw["vendorStoreIds"])
    ? raw["vendorStoreIds"].map((id) => str(id)).filter(Boolean)
    : [];
  const storeId =
    str(raw["storeId"]) || vendorStoreIds[0] || (ctx.ownedStoreIds.length === 1 ? ctx.ownedStoreIds[0]! : "") || "";
  const store = ctx.storeById.get(storeId);
  const placedAt = str(raw["placedAt"]);
  const placed = Date.parse(placedAt);
  const lineItems = Array.isArray(raw["lineItems"]) ? raw["lineItems"] : [];
  const itemsCount = lineItems.reduce((sum, line) => sum + num((line as Raw)["qty"], 1), 0);
  const lineTotalPaisa = lineItems.reduce(
    (sum, line) => {
      const item = line as Raw;
      return sum + num(item["unitPrice"]) * 100 * num(item["qty"], 1);
    },
    0,
  );
  const status = str(raw["status"]).toUpperCase();
  const mappedStatus: OrderStatus =
    status === "REJECTED"
      ? "CANCELLED"
      : status === "NEW" ||
          status === "ACCEPTED" ||
          status === "PACKED" ||
          status === "OUT_FOR_DELIVERY" ||
          status === "SHIPPED" ||
          status === "DELIVERED" ||
          status === "CANCELLED" ||
          status === "RETURNED"
        ? status
        : "NEW";
  return {
    orderId: str(raw["id"]),
    sellerId: ctx.sellerId,
    storeId,
    customerName: str(raw["customerName"]) || "Customer",
    // The seller order wire carries no city/district; leave it absent rather than inventing one.
    stateCode: store?.stateCode ?? ctx.sessionStateCode ?? ctx.sellerStateCode ?? "",
    sector: (store?.sector ?? "MART") as OrderRecord["sector"],
    itemsCount,
    amountPaisa: num(raw["totalChargedPaisa"]) || lineTotalPaisa,
    status: mappedStatus,
    placedAt,
    slaDueAt: Number.isFinite(placed) ? new Date(placed + 4 * 60 * 60 * 1000).toISOString() : placedAt,
    // The line's `variant` is the option label the customer actually bought (checkout.order_items.variant),
    // so the packing list can tell 250 g from 500 g.
    lineItems: lineItems.map((line) => {
      const item = line as Raw;
      return {
        name: str(item["name"]),
        variant: str(item["variant"]) || undefined,
        qty: num(item["qty"], 1),
        unitPrice: num(item["unitPrice"]),
      };
    }),
  };
}

/**
 * Merges live `GET /seller/orders` rows into the hydrated orders slice. Called by the seller board's
 * 6 s live poll so a new order appears without a manual reload; the slice is only replaced after a
 * successful fetch.
 */
export function applyLiveSellerOrders(rows: Raw[]): void {
  const cur = usePortalStore.getState();
  const sellerId = cur.session?.sellerId ?? "";
  const seller = cur.sellers.find((row) => row.sellerId === sellerId);
  const storeById = new Map(
    cur.stores.map((store) => [store.storeId, { stateCode: store.stateCode, sector: store.sector } as const]),
  );
  const mapped = rows
    .filter((raw) => !str(raw["orderId"]))
    .map((raw) =>
      mapSellerOrderRow(raw, {
        sellerId,
        sessionStateCode: cur.session?.stateCode ?? "",
        sellerStateCode: seller?.stateCode ?? "",
        storeById,
        ownedStoreIds: cur.stores.map((s) => s.storeId),
      }),
    );
  if (mapped.length === 0) return;
  usePortalStore.setState((s) => ({ orders: mergeById(mapped, s.orders, (order) => order.orderId) }));
}