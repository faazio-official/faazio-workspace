// Provenance: mirrors Faazio DB schema. TS camelCase <-> DB snake_case.
// money = integer paisa, ids = stable slugs, enums UPPERCASE, timestamps ISO.

import type { DishOptionGroupDto } from "@/lib/api";

// The gateway's error envelope and upload response are generated from the Go wire structs
// (server/gateway/cmd/contractgen) and re-exported here so portal code types against the real
// contract, not a hand copy.
export type {
  GatewayErrorEnvelope,
  MediaUploadResponse,
  SellerApplicationInput,
  VendorApplicationInput,
  SellerDetailResponse,
  VendorDetail,
  SellerAccount,
  SellerShopPhoto,
  DuplicateApplicationConflict,
} from "@contracts/gateway-contracts";

export type Sector = "MART" | "FOOD" | "PHARMA";
/**
 * Portal roles. SUPER_SUB_ADMIN / SUPER_ZONAL_ADMIN / DISTRICT_SUB_ADMIN are the delegated hierarchy
 * roles added by migration 0179. There is no state-wide admin role: a scoped admin is
 * DISTRICT_ADMIN with its district.
 */
export type Role =
  | "SELLER"
  | "DISTRICT_ADMIN"
  | "DISTRICT_SUB_ADMIN"
  | "JILLA_ADMIN"
  | "JILLA_SUB_ADMIN"
  | "ZONAL_ADMIN"
  | "ZONAL_SUB_ADMIN"
  | "SUPER_ZONAL_ADMIN"
  | "SUPER_SUB_ADMIN"
  | "SUPER_ADMIN";

export type SellerStatus =
  | "INQUIRY"
  | "PENDING_REVIEW"
  | "ACTIVE"
  | "SUSPENDED"
  | "REJECTED"
  /** Super Admin removal in flight: hidden and unable to sell, purged once live orders finish (0193). */
  | "PENDING_DELETION";

/** Public shop-front picture: media.assets id + its immutable R2 key. Bytes are always AVIF. */
export interface ShopPhoto {
  assetId: string;
  key: string;
  url?: string | undefined;
}
export type ProductStatus =
  | "DRAFT"
  | "PENDING_REVIEW"
  | "CHANGES_REQUESTED"
  | "ACTIVE"
  | "REJECTED"
  | "DELISTED";
export type OrderStatus =
  | "NEW"
  | "ACCEPTED"
  | "PACKED"
  | "OUT_FOR_DELIVERY"
  | "SHIPPED"
  | "DELIVERED"
  | "CANCELLED"
  | "RETURNED";
export type CampaignStatus = "DRAFT" | "SCHEDULED" | "LIVE" | "ENDED";
export type CampaignScope = "GLOBAL" | "STATE";
/** Ad lifecycle. `DRAFT` = saved in the seller console, never served; `LIVE` = served. `REJECTED` =
 * taken down for abuse (admin only). `REQUESTED`/`APPROVED` are deprecated (kept for old rows). */
export type AdStatus = "DRAFT" | "REQUESTED" | "APPROVED" | "REJECTED" | "LIVE";

/** auth.accounts */
export interface AuthUser {
  accountId: string; // account_id
  role: Role;
  name: string;
  email: string;
  /** Portal mode: the gateway requires a password change before normal use. */
  mustChange?: boolean | undefined;
  /** District scope for DISTRICT_ADMIN (3-letter code, e.g. TCH). */
  districtCode?: string | undefined; // district_code
  /** Legacy parent state scope (2-letter code); sellers still use it. */
  stateCode?: string | undefined; // state_code
  sellerId?: string | undefined; // seller_id
  /** Seller sub-user role; empty/undefined for the owner and admins. */
  subRole?: SubUserRole | undefined;
  /** 0179: effective capabilities (role baseline + live grant), sent by the gateway session DTO. */
  capabilities?: string[] | undefined;
  /** 0179: districts a SUPER_ZONAL_ADMIN is limited to. */
  scopeDistricts?: string[] | undefined;
  /** 0179: the district admin that created this delegated login. */
  parentUserId?: string | undefined;
  /** 0179: owner-set delegation policy on a district admin. */
  delegationFlags?: Record<string, boolean> | undefined;
  /** 0179: grant expiry (ISO); an expired grant keeps the role baseline only. */
  grantExpiresAt?: string | undefined;
}

/** sellers.sellers */
export interface SellerRecord {
  sellerId: string;
  /** The account's display name: its first shop's name (owner-name fallback), server-derived. */
  shopName: string;
  ownerName: string;
  gstin: string;
  pan: string;
  businessAddress: string;
  contactPhone: string;
  stateCode: string;
  /** 3-letter district code (TN/PY rollout). Optional on legacy rows. */
  districtCode?: string | undefined;
  status: SellerStatus;
  rating: number;
  createdAt: string;
  /** Private onboarding extensions (migration 0039). */
  contactEmail?: string | undefined;
  /** null = not recorded; app submissions no longer stamp this (migration 0158). */
  otpVerified?: boolean | null | undefined;
  otpVerifiedAt?: string | undefined;
  /** Shop pin captured in the app (public business location, not customer PII). */
  latitude?: number | undefined;
  longitude?: number | undefined;
  /** Contract acceptance audit the app records at submit (gateway migration 0100). */
  termsAcceptedAt?: string | undefined;
  partnerAgreementAcceptedAt?: string | undefined;
  ipLicenseGrantedAt?: string | undefined;
  /** Server-owned rate card the application was put on. */
  contractTier?: string | undefined;
  rateCardVersion?: string | undefined;
  commissionPct?: number | undefined;
  settlementTerms?: string | undefined;
  rejectionReason?: string | undefined;
  rejectionHistory?: unknown;
  /** Server-side compliance verdict recomputed from the stored KYC fields (PAN/GSTIN/IFSC/FSSAI). */
  complianceStatus?: "PENDING" | "VALIDATED" | "FAILED" | string | undefined;
  complianceNote?: string | undefined;
  /** Vendor rollup from GET /sellers (an account can own shops in several apps). */
  vendorCount?: number | undefined;
  vendorApps?: Sector[] | undefined;
  /** The account's first shop's Mart root + sub-category names (0192), joined server-side. */
  vendorCategoryName?: string | undefined;
  vendorSubCategoryName?: string | undefined;
  /** The account's (single) shop id + customer-visibility flags (0169), for the superadmin toggle. */
  storeId?: string | undefined;
  /** The first shop's own phone number (directory.stores.phone, 0233). The owner phone is
   *  `contactPhone`: one owner number may own many accounts, each with its own shop phone. */
  shopPhone?: string | undefined;
  /**
   * The account's first shop's own verdict and listing switch (0201/0213). An account can be ACTIVE
   * while the shop it registered still waits as PENDING_REVIEW, and the Super Admin list has to say
   * so: without these two the roster read "ACTIVE" while the seller console read "Not live yet".
   */
  storeApprovalStatus?: SellerStatus | undefined;
  storeIsLive?: boolean | undefined;
  /** Live orders still holding a PENDING_DELETION purge back (0193). Set on list reads only. */
  activeOrderCount?: number | undefined;
  showSellerName?: boolean | undefined;
  showAddress?: boolean | undefined;
  /** Where the row originated: a public landing-page enquiry ('web') or the app ('app'). */
  source?: "web" | "app" | undefined;
  /** Shop facts a web enquiry collects before any vendor row exists (INQUIRY rows only). */
  inquiryCategory?: Sector | undefined;
  inquiryPlatformFeePct?: number | undefined;
  inquiryNotes?: string | undefined;
  shopPhotos?: ShopPhoto[] | undefined;
  /** Operator call-back state on an open enquiry: NEW | CONTACTED | APPROVED | REJECTED. */
  inquiryStage?: InquiryStage | undefined;
  inquiryAssignedTo?: string | undefined;
  inquiryAssignedAt?: string | undefined;
  /** Portal-login provisioning verdict (0209): PENDING_APPROVAL until an approval mints a login,
   *  then PROVISIONED, or SKIPPED/FAILED with `loginBlockReason` saying why. */
  loginState?: SellerLoginState | undefined;
  loginBlockReason?: string | undefined;
  /** The customer-app account that filed the application (`sellers.user_id`, 0084). Empty on a
   *  landing-page submission, which the app claims by phone (0197). */
  userId?: string | undefined;
  /** When the application first reached ACTIVE, and the admin whose action approved it (0228).
   *  Empty for a row that never reached ACTIVE, or one approved before the column existed. */
  approvedAt?: string | undefined;
  approvedBy?: string | undefined;
  /** The Super Admin drain request that parked the account in PENDING_DELETION (0193). */
  deletionRequestedAt?: string | undefined;
  deletionRequestedBy?: string | undefined;
  /** 0232: the slug → version map of legal documents the seller last signed. */
  legalVersionsAccepted?: Record<string, number> | undefined;
  /** 0232: when "Set up your shop" first held in full. */
  setupCompletedAt?: string | undefined;
  /** 0232: computed "Set up your shop" state (GET /sellers/me and GET /sellers/{id}). */
  readiness?: SellerReadiness | undefined;
}

/** The computed "Set up your shop" state of one seller account (0232). */
export interface SellerReadiness {
  setupComplete: boolean;
  /** Phone verified and agreements signed — the product/dish creation gate, even with details missing. */
  creationReady: boolean;
  /** Missing business/shop fields, e.g. `gstin`, `pan`, `fssai_number`, `shop_pin`. */
  missingFields: string[];
  /** Missing documents, e.g. `PASSBOOK`, `FSSAI`, `DRUG_LICENSE`, `SHOP_PHOTO`. */
  missingDocuments: string[];
  phoneVerified: boolean;
  /** Canonical +91 number the Firebase phone OTP must verify. */
  targetPhone: string;
  agreementsSigned: boolean;
  pendingAgreementSlugs: string[];
}

/** admins.legal_documents — one versioned legal text (0232). */
export interface LegalDocument {
  slug: string;
  audience: "SELLER" | "CUSTOMER" | "ALL";
  title: string;
  summary: string;
  bodyMd: string;
  version: number;
  updatedBy?: string | undefined;
  updatedAt: string;
}

/** sellers.sellers.login_state (0209) — whether this account has a portal login to sign in with. */
export type SellerLoginState = "PENDING_APPROVAL" | "PROVISIONED" | "SKIPPED" | "FAILED";

export type InquiryStage = "NEW" | "CONTACTED" | "APPROVED" | "REJECTED";

/** sellers.kyc_documents */
export interface KycDocument {
  kycId: string;
  sellerId: string;
  docType:
    | "GSTIN"
    | "PAN"
    | "BANK_PROOF"
    | "SHOP_LICENSE"
    | "PASSBOOK"
    | "FSSAI"
    | "DRUG_LICENSE"
    | "SHOP_PHOTO";
  /** Fixture URL (seed mode). Live rows carry the private R2 key + media asset id instead. */
  fileUrl?: string | undefined;
  fileKey?: string | undefined;
  assetId?: string | undefined;
  verified: boolean;
  uploadedAt: string;
}

/** sellers.document_requests — an admin ask for the applicant to (re)upload a KYC document. */
export interface SellerDocumentRequest {
  requestId: string;
  sellerId: string;
  docType: KycDocument["docType"];
  status: "PENDING" | "FULFILLED" | "CANCELLED" | string;
  note?: string | undefined;
  requestedBy?: string | undefined;
  requestedAt: string;
  fulfilledAt?: string | undefined;
  /** directory.stores.id for a SHOP_PHOTO request; absent for KYC document requests. */
  storeId?: string | undefined;
}

/** sellers.bank_accounts */
export interface BankAccount {
  bankAccountId: string;
  sellerId: string;
  bankName?: string | undefined;
  accountNumberMasked: string;
  ifsc: string;
  beneficiaryName: string;
  /** Optional UPI VPA the seller can also be settled on; empty means bank-only. */
  upiId?: string | undefined;
}

/** Upsert input for `PUT /sellers/{id}/bank-account`. The gateway stores only the masked tail;
 *  `accountNumber` may be a full number (masked client-side) or an already-masked value. */
export interface BankAccountInput {
  bankName?: string | undefined;
  accountNumber: string;
  ifsc: string;
  beneficiaryName: string;
  /** Optional UPI VPA (name@bank); validated server-side. */
  upiId?: string | undefined;
}

/** Editable business-profile fields on `sellers.sellers`. KYC-bearing fields re-enter admin review.
 *  `contactEmail` is admin-only and must be free across every admin tier and seller account. */
export interface SellerProfilePatch {
  ownerName?: string;
  gstin?: string;
  pan?: string;
  businessAddress?: string;
  contactPhone?: string;
  contactEmail?: string | undefined;
}

export type SubUserRole = "STAFF" | "VIEWER";
export type SubUserStatus = "PENDING_INVITE" | "ACTIVE" | "REVOKED";

/** A seller staff login with limited console access (`sellers.sub_users`). */
export interface SubUser {
  subUserId: string;
  sellerId: string;
  /** One-time accept link expiry (set while PENDING_INVITE). */
  inviteExpiresAt?: string | undefined;
  /** When the invite was accepted and the credential minted. */
  acceptedAt?: string | undefined;
  name: string;
  email: string;
  role: SubUserRole;
  status: SubUserStatus;
  createdAt: string;
  lastLoginAt?: string | undefined;
}

/** Create/resend response: the roster row plus the one-time accept secret (shown once). */
export type SubUserInvite = SubUser & { inviteToken: string };

/** Which alerts a seller wants (`sellers.notification_preferences`). */
export type NotificationKind = "newOrder" | "lowStock" | "slaBreach" | "campaigns";
export type NotificationPreferences = Record<NotificationKind, boolean>;

/** One manual PAN/GSTIN/FSSAI/passbook verification decision (sellers.kyc_verification_log). */
export interface SellerVerificationLog {
  logId: string;
  sellerId: string;
  docType: string;
  verifiedBy: string;
  verifiedAt: string;
  notes?: string | undefined;
}

/** Admin review projection: seller + payout account + KYC documents + verification log. */
/** One vendor (directory.stores row) owned by an account. Commercial terms live here. */
export interface SellerVendorRecord {
  storeId: string;
  name: string;
  app: Sector;
  isLive: boolean;
  platformFeePct: number;
  sellerCategoryId?: string | undefined;
  sellerSubCategoryId?: string | undefined;
  /** 0211: every leaf the shop is bound to (`sellerSubCategoryId` is still the first one). */
  sellerSubCategoryIds?: string[] | undefined;
  /** The leaves' names in the shop's own order, resolved from taxonomy.categories on read. */
  sellerSubCategoryNames?: string[] | undefined;
  /** This shop's OWN approval verdict (0192): a second shop on an approved account still waits
   *  as PENDING_REVIEW, so the verdict is never taken from the account-level rollup. */
  approvalStatus?: SellerStatus | undefined;
  /** 0211: a Food shop's declared diet; every other vertical is BOTH. */
  dietaryMode?: string | undefined;
  /** The shop's IST selling window (0155); `hours` is the display copy of the same two clocks. */
  openTime?: string | undefined;
  closeTime?: string | undefined;
  /** This shop's own customer-visibility flags (0169): the account rollup is the AND over its
   *  shops, so one hidden shop cannot be read from the account-level value. */
  showSellerName?: boolean | undefined;
  showAddress?: boolean | undefined;
  /** Names resolved from taxonomy.categories on the gateway read (never re-derived client-side). */
  sellerCategoryName?: string | undefined;
  sellerSubCategoryName?: string | undefined;
  fssaiNumber?: string | undefined;
  fssaiCertKey?: string | undefined;
  fssaiCertAssetId?: string | undefined;
  drugLicenseNumber?: string | undefined;
  drugLicenseCertKey?: string | undefined;
  drugLicenseCertAssetId?: string | undefined;
  stateCode?: string | undefined;
  districtCode?: string | undefined;
  /** Shop identity + map pin captured during onboarding (directory.stores). */
  address?: string | undefined;
  phone?: string | undefined;
  hours?: string | undefined;
  latitude?: number | undefined;
  longitude?: number | undefined;
  /** Public shop-front gallery (AVIF keys + media ids, parallel arrays). */
  photoKeys?: string[] | undefined;
  photoAssetIds?: string[] | undefined;
  /** CDN URLs resolved from photoKeys by the gateway on read. */
  photoUrls?: string[] | undefined;
}

/** One-time SELLER portal login minted when an application is approved (never persisted client-side). */
export interface SellerLoginCredential {
  userId?: string | undefined;
  email?: string | undefined;
  temporaryPassword?: string | undefined;
  created: boolean;
  skipped?: boolean | undefined;
  reason?: string | undefined;
  /** The other seller whose live login owns the address — set on an overridable refusal (0209). */
  existingSellerId?: string | undefined;
  /** That login's user id, so the console can offer the one-click override. */
  existingUserId?: string | undefined;
  /** Set when a force override moved that login to this seller and reset its password. */
  reassignedFromSellerId?: string | undefined;
}

/**
 * The store merge behind the login-collision dialog (`POST /sellers/{id}/merge-into/{target}`): the
 * source account retired in favour of the one that already owns the login email, and the shops it
 * moved — they appear under that login in the Store Switcher.
 */
export interface SellerMergeResult {
  sourceSellerId: string;
  targetSellerId: string;
  storeIds: string[];
  /** The target account AFTER the move, so the dialog can name the login the shops now sit under. */
  targetBusinessName?: string | undefined;
  targetStoreCount: number;
}

export interface SellerDetail extends SellerRecord {
  bankAccount?: BankAccount | undefined;
  kycDocuments: KycDocument[];
  verificationLog: SellerVerificationLog[];
  vendors: SellerVendorRecord[];
  /** Admin document-request trail (newest first). PENDING rows awaiting the applicant's upload. */
  documentRequests?: SellerDocumentRequest[] | undefined;
  /** Present on the approval response: the auto-provisioned login, shown once to the admin. */
  credential?: SellerLoginCredential | undefined;
}

/** directory.stores */
export interface StoreRecord {
  storeId: string;
  sellerId: string;
  name: string;
  /** Tamil display copy (0108). Empty → the app falls back to `name`/`description`. */
  nameTa?: string | undefined;
  descriptionTa?: string | undefined;
  sector: Sector;
  addressLine: string;
  city: string;
  stateCode: string;
  deliveryTime: string;
  hours: string;
  isVeg: boolean;
  isLive: boolean;
  rating: number;
}

export type PackType =
  | "PIECE"
  | "PACKET"
  | "BUNDLE"
  | "BOX"
  | "KG"
  | "G"
  | "L"
  | "ML"
  | "STRIP"
  | "DOZEN"
  | "SET";

export type NetUnit = "g" | "kg" | "ml" | "l" | "piece" | "tablet" | "sheet" | "pack";

/** Vertical-specific product depth rendered on the PDP (0137). Sparse by design. */
export interface ProductAttributes {
  brand?: string;
  highlights?: string[];
  ingredients?: string;
  saltComposition?: string;
  [key: string]: unknown;
}

/** catalog.products */
export interface ProductRecord {
  productId: string;
  sellerId: string;
  storeId: string;
  /** Store display name from directory.stores (seller pricing projection). */
  storeName?: string;
  /** Seller account display name (owner_name); the store name is the shop-level label. */
  sellerName?: string;
  name: string;
  description: string;
  /** Tamil display name (0107). Empty → the app falls back to `name`. */
  nameTa?: string;
  /** Tamil display description (0107). Empty → the app falls back to `description`. */
  descriptionTa?: string;
  sector: Sector;
  category: string;
  /** Active taxonomy leaf the listing is filed under (0137 seller projection). */
  taxonomyCategoryId?: string;
  /** Item's own IST selling windows (0195); `[]`/absent inherits the store's open/close hours. */
  availabilitySlots?: { start: string; end: string }[];
  /** True → orderable strictly inside `availabilitySlots`, ignoring store hours (0224). */
  timingOnlyMode?: boolean;
  /** Super-admin override lock: item is disabled and the seller cannot re-enable it (0224). */
  adminLockedDisabled?: boolean;
  adminLockReason?: string;
  emoji: string;
  /** Primary photo: seeded placeholder, remote URL, or seller-uploaded data URL. */
  imageUrl: string;
  /** Extra photos shown in the app gallery, after the primary one. */
  galleryUrls?: string[];
  unit: string;
  pricePaisa: number;
  /** Seller-declared list price (MRP) in paisa (0137). A discount renders only when > pricePaisa. */
  mrpPaisa?: number;
  /** Actual product brand shown above the PDP title (0137). */
  brand?: string;
  /** Structured pack size (0137). `unit` remains the derived display string. */
  packType?: PackType;
  netQty?: number;
  netUnit?: NetUnit;
  /** Grouped sibling SKUs (sizes/shades); siblings remain separate products (0137). */
  variantGroupId?: string;
  variantLabel?: string;
  variantOrder?: number;
  /** Live store availability (gateway inventory join). Absent means unknown, never "out". */
  inStock?: boolean;
  /** Vertical-specific + legal-metrology attributes stored as JSONB (0137). */
  attributes?: ProductAttributes;
  isVeg: boolean;
  isPrescription: boolean;
  /** CDSCO drug schedule (0265): OTC | H | H1 | X. */
  drugSchedule?: string | undefined;
  /** GST HSN/SAC code (0265), 4-8 digits. */
  hsnCode?: string | undefined;
  status: ProductStatus;
  /** Admin moderation note when status is REJECTED (migration 0087). */
  reviewReason?: string | undefined;
  /** When the listing last entered PENDING_REVIEW (create or seller resubmission, 0190). */
  submittedAt?: string | undefined;
  createdAt: string;
}

/** inventory.stock */
export interface StockRecord {
  productId: string;
  /** The seller's In stock / Out of stock toggle. */
  inStock: boolean;
  etaMinutes: number;
  updatedAt: string;
  /** Regulated/perishable lot (0123). Absent when the SKU carries none. */
  batchNo?: string | undefined;
  /** `YYYY-MM-DD`. A past date makes the row unavailable on every server read. */
  expiryDate?: string | undefined;
  /** Wave 3 unit-count fields (null when the SKU is unlimited/legacy). */
  stockQty?: number | null | undefined;
  lowStockThreshold?: number | null | undefined;
  minQty?: number | null | undefined;
  maxQty?: number | null | undefined;
}

/** checkout.orders */
/** Server-projected direct-call contact (same contract as the mobile client). */
export interface DirectContactView {
  label?: string | undefined;
  phone_display?: string | undefined;
  phone_e164?: string | undefined;
  available: boolean;
  unavailable_reason?: string | undefined;
}

export interface OrderRecord {
  orderId: string;
  /** Human order number (admin boards). Optional: the seller wire omits it. */
  orderNumber?: string | undefined;
  sellerId: string;
  storeId: string;
  customerName: string;
  /** Real customer phone, server-provided on the admin boards only. */
  customerPhone?: string | undefined;
  /** Direct-call contacts from the seller-scoped order detail (`GET /seller/orders/{id}`). */
  customerContact?: DirectContactView | undefined;
  riderContact?: DirectContactView | undefined;
  /** Vendor business name, server-provided on the admin boards only. */
  sellerName?: string | undefined;
  /**
   * Vendor revenue district name (admin boards). Orders carry no city column, so this is the
   * district — never label it "City".
   */
  districtName?: string | undefined;
  stateCode: string;
  /** Operational district of the vendor (admin boards). */
  districtCode?: string | undefined;
  /** Revenue jilla of the vendor's district (admin boards, 0222). */
  jillaCode?: string | undefined;
  /** City zone inside the district (admin boards, 0222). */
  zoneCode?: string | undefined;
  /** How the customer agreed to pay: UPI, COD_CASH or COD_UPI (0221). */
  paymentMode?: string | undefined;
  /** What the rider actually collected at the door: CASH or UPI_QR (0221). */
  collectedMode?: string | undefined;
  /** Customer tip on the order, in paisa (0225). */
  tipPaisa?: number | undefined;
  /** Number of per-seller splits on a multi-seller order (0221). */
  splitCount?: number | undefined;
  splits?: OrderSplitSummary[] | undefined;
  sector: Sector;
  itemsCount: number;
  amountPaisa: number;
  status: OrderStatus;
  placedAt: string;
  /** When the order last changed status (admin boards). */
  statusDate?: string | undefined;
  /** Server-side deadline for accepting a NEW seller order. */
  acceptExpiresAt?: string | undefined;
  slaDueAt: string;
  fulfillment?: string | undefined;
  /**
   * Ordered lines (seller board). `variant` is the pack label of the option the customer picked
   * ("250 g"), so a multi-pack order reads "Ghee · 250 g" per line instead of "Ghee" twice.
   */
  lineItems?: OrderLineSummary[] | undefined;
  /** Server-side fee snapshot, when the wire carries it (seller orders). */
  priceBreakdown?: OrderPriceBreakdown | undefined;
}

export interface OrderPriceBreakdown {
  itemsPaisa: number;
  productTaxPaisa: number;
  platformFeePaisa: number;
  platformGstPaisa: number;
  deliveryFeePaisa: number;
  totalChargedPaisa: number;
}

export interface OrderLineSummary {
  /** Catalog product id (checkout.order_items.product_id) for the order-card stock toggle. */
  productId?: string | undefined;
  /** checkout.order_items.line_id — used by the Wave 3 out-of-stock toggle. */
  lineId?: string | undefined;
  /** True once the seller marked this line out of stock (totals already recomputed). */
  isOos?: boolean | undefined;
  name: string;
  variant?: string | undefined;
  qty: number;
  /** Whole rupees per unit, as the seller wire sends it. */
  unitPrice: number;
}

/** One seller's pickup leg on a multi-seller order (checkout.order_splits, 0221). */
export interface OrderSplitSummary {
  splitId: string;
  storeId: string;
  storeName?: string | undefined;
  sellerId?: string | undefined;
  sellerName?: string | undefined;
  status: string;
  pickupOtp?: string | undefined;
  amountPaisa?: number | undefined;
}

/** payments.settlement_ledger */
export interface LedgerEntry {
  entryId: string;
  sellerId: string;
  cycle: string;
  orderValuePaisa: number;
  commissionPaisa: number;
  tcsPaisa: number;
  tdsPaisa: number;
  productTaxPaisa: number;
  platformGstPaisa: number;
  netPayoutPaisa: number;
}

/** payments.payouts (manual payouts, migration 0077) */
export interface PayoutRecord {
  payoutId: string;
  sellerId: string;
  cycle: string;
  amountPaisa: number;
  status: "SCHEDULED" | "PARTIAL" | "PAID" | "ON_HOLD" | string;
  scheduledFor: string;
  /** Accumulated manual "Mark as Paid" entries; the difference from amountPaisa carries forward. */
  paidAmountPaisa?: number;
  balancePaisa?: number;
  paidAt?: string;
  paidBy?: string;
}

/** promo.festival_sector_caps */
export interface SectorCap {
  capId: string;
  sector: Sector;
  maxDiscountPercent: number;
  stateCode?: string | undefined; // override
  updatedAt: string;
}

/** promo.festival_campaigns */
export interface FestivalCampaign {
  campaignId: string;
  name: string;
  scope: CampaignScope;
  stateCode?: string | undefined;
  /** Vertical the campaign is limited to (0123). Absent = every vertical. */
  sector?: Sector | undefined;
  startsAt: string;
  endsAt: string;
  bannerUrl: string;
  status: CampaignStatus;
  createdBy: string;
}

/** promo.festival_optins */
export interface SellerOptin {
  optinId: string;
  campaignId: string;
  sellerId: string;
  productId: string;
  discountPercent: number;
  status: "PENDING" | "APPROVED" | "REJECTED";
}

/** promo.coupons */
export interface CouponRecord {
  couponId: string;
  code: string;
  scope: "GLOBAL" | "STATE";
  stateCode?: string | undefined;
  sector?: Sector | undefined;
  valuePercent: number;
  maxDiscountPaisa: number;
  validTill: string;
  active: boolean;
  /** Per-customer usage cap (0233/0223): 1 = one use per account. */
  perUserLimit?: number | undefined;
  /** Total platform usage ceiling; null/absent = unlimited. */
  maxTotalUses?: number | null | undefined;
  currentUses?: number | undefined;
  /** Store-scoped seller offer when present (0223); null = platform-wide. */
  storeId?: string | undefined;
  createdByRole?: "SUPER_ADMIN" | "SELLER" | undefined;
}

/** ads.sponsored_slots */
export interface AdSlot {
  slotId: string;
  sellerId: string;
  productId: string;
  placement: "HOME_TOP" | "SPONSORED_SHOWCASE" | "SECTOR_RAIL";
  stateCode?: string | undefined;
  status: AdStatus;
  impressions: number;
  clicks: number;
  ordersAttributed: number;
  requestedAt: string;
}

/** ads.campaigns (0027) — the hero creative placements a seller can buy (poster + deep-link).
 *  `CATEGORY_TOP` and `STORE_TOP` are RETIRED (migration `0152`): no new row can be created for them
 *  and no surface serves them, but historical rows still read back with these values, so they stay in
 *  the union. Never offer them in a create form. */
export type HeroPlacement =
  | "HOME_HERO"
  | "MART_HERO"
  | "PHARMA_HERO"
  | "FOOD_HERO"
  | "CATEGORY_TOP"
  | "STORE_TOP";

/** ads.campaigns.target_type — what a hero click opens (an item the seller owns). */
export type AdTargetType = "PRODUCT" | "DISH" | "STORE" | "VENUE";

/**
 * ads.campaigns (0027) — one row per (campaign, placement). The seller owns the target + creative;
 * admins moderate each placement independently. `imageUrl` is a bounded, already-resolved URL
 * (mirrors the SDUI banner leaf) rendered by the app as-is.
 */
export interface HeroCampaign {
  placementId: string;
  campaignId: string;
  sellerId: string;
  creativeType: "RAIL" | "HERO";
  placement: HeroPlacement;
  targetType: AdTargetType;
  targetId: string;
  targetApp: Sector;
  category?: string | undefined;
  storeId?: string | undefined;
  title: string;
  subtitle?: string | undefined;
  imageUrl?: string | undefined;
  cta?: string | undefined;
  stateCode?: string | undefined;
  status: AdStatus;
  /** User "Report ad" taps; surfaced in the admin live monitor (no reporter PII). */
  reports?: number | undefined;
  takedownReason?: string | undefined;
  impressions: number;
  clicks: number;
  ordersAttributed: number;
  /** Play order within a store's carousel (lower plays first, `0134`). DEAD since `0152` — only
   *  historical `STORE_TOP` rows carry a meaningful value. */
  sortOrder: number;
  startsAt: string;
  endsAt: string;
  requestedAt: string;
}

/** Per-vertical access a district admin can be granted at creation time (0130). */
export interface DistrictAdminVerticalScope {
  martAccess: boolean;
  foodAccess: boolean;
  pharmaAccess: boolean;
}

/** admins.district_admins */
export interface DistrictAdmin extends DistrictAdminVerticalScope {
  adminId: string;
  name: string;
  email: string;
  phone: string;
  /** 3-letter district scope (authoritative). */
  districtCode: string;
  /** Legacy parent state (kept for older rows / sorting). */
  stateCode?: string | undefined;
  active: boolean;
  createdAt: string;
  lastActiveAt: string;
  /**
   * Invite lifecycle of the linked DISTRICT_ADMIN login (0131): "pending" until the invitee sets a
   * password, then "active" (absent when no login has been issued). Mirrors portal_users.invite_status.
   */
  inviteStatus?: "pending" | "active" | "expired" | undefined;
  /** When a pending invite link stops working (invite_expires_at). */
  inviteExpiresAt?: string | undefined;
}

/** admins.portal_users — a portal login issued by a superadmin (never carries the hash). */
export interface PortalCredential {
  id: string;
  email: string;
  name: string;
  role: Role;
  sellerId?: string | undefined;
  districtCode?: string | undefined;
  stateCode?: string | undefined;
  active: boolean;
  mustChange: boolean;
  /** Set for a seller staff login (STAFF/VIEWER); empty for a seller owner and for admins. */
  subRole?: string | undefined;
  /** Invite lifecycle for an invite-mode login (0131): pending / active / expired. */
  inviteStatus?: "pending" | "active" | "expired" | undefined;
  /** When the pending invite link expires (portal_users.invite_expires_at). */
  inviteExpiresAt?: string | undefined;
  lastLoginAt?: string | undefined;
  createdAt?: string | undefined;
  /** Set when the credential is in the 7-day trash (0128); absent for a live row. */
  deletedAt?: string | undefined;
  deleteReason?: string | undefined;
  /** deletedAt + 7 days — when the purge removes the row for good. */
  purgeAt?: string | undefined;
  /** Seller identity, joined by the credentials board: the account's first shop (the same label
   *  GET /sellers/me derives). Empty for a login with no seller account. */
  shopName?: string | undefined;
  /** Every shop name on the seller account, comma-joined — the row's "all shops" detail. */
  storeNames?: string | undefined;
  ownerName?: string | undefined;
  contactPhone?: string | undefined;
  /** The shop's contact email (distinct from the login `email`). */
  contactEmail?: string | undefined;
  /** Where the seller applied from ('web' landing page / 'app', 0129). */
  source?: "web" | "app" | undefined;
  /** The seller account's status (PENDING_REVIEW / ACTIVE / …), joined for the row's badge. */
  status?: string | undefined;
  /** The account's portal-login provisioning verdict (0209); PROVISIONED for a live login. */
  loginState?: SellerLoginState | undefined;
  /** The exact verdict when the provisioning was skipped (e.g. "contact email already has a portal
   *  login"), so the board shows why instead of a generic "no login". */
  loginBlockReason?: string | undefined;
}

/**
 * sellers.sellers — an account the credentials board lists although it has no portal login yet (0209):
 * still PENDING_REVIEW (approving it mints the login) or ACTIVE with a skipped/failed provisioning.
 * Without it, the seller an operator had to fix was exactly the row the board never showed.
 */
export interface SellerCredentialGap {
  sellerId: string;
  /** What the row needs: AWAITING_APPROVAL (approve it) or PROVISION_SKIPPED (retry the login). */
  credentialState: "AWAITING_APPROVAL" | "PROVISION_SKIPPED";
  source: "web" | "app";
  status: string;
  shopName?: string | undefined;
  ownerName: string;
  contactPhone?: string | undefined;
  contactEmail?: string | undefined;
  stateCode?: string | undefined;
  districtCode?: string | undefined;
  loginState: SellerLoginState;
  loginBlockReason?: string | undefined;
  createdAt?: string | undefined;
}

/** admins.app_config category allowlist (checked in the DB constraint). */
export type AppConfigCategory = "brand" | "maps" | "region" | "feature" | "maintenance" | "limits";

/** admins.app_config app_variant allowlist — "all" applies to every product. */
export type AppConfigVariant = "customer" | "delivery" | "seller" | "all";

/**
 * admins.app_config — the central remote config ("Central Digital Menu"). A SUPER_ADMIN-edited
 * key/value set that the mobile apps fetch on cold boot (GET /app-config) to override their
 * build-time baked defaults with no app-store release. In the admin API a secret row's `value`
 * comes back as `null` (masked); send `null` on PUT to keep the stored value.
 */
export interface AppConfigRow {
  key: string;
  category: AppConfigCategory;
  value: unknown;
  isPublic: boolean;
  appVariant: AppConfigVariant;
  valueSecret: boolean;
  description: string;
  updatedBy?: string | undefined;
  updatedAt: string;
}

/** sellers.seller_fee_change_requests */
export interface FeeChangeRequest {
  requestId: string;
  sellerId: string;
  /** The vendor (`directory.stores` id) the decision applies to (0072); empty on legacy account-level rows. */
  storeId?: string | undefined;
  shopName?: string | undefined;
  districtCode?: string | undefined;
  currentFeePct: number;
  requestedFeePct: number;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" | string;
  adminNote?: string | undefined;
  /** The seller's own "why" when filing the request (0106); empty on older rows. */
  sellerNote?: string | undefined;
  requestedAt: string;
  reviewedBy?: string | undefined;
  reviewedAt?: string | undefined;
  reviewReason?: string | undefined;
}

/**
 * sellers.seller_detail_change_requests (0212): a bank / COD / shop-detail change a seller filed.
 * Nothing on this row is live until a SUPER_ADMIN approves it; `currentSnapshot` is the value the
 * server captured when it was filed, so the review screen shows a real before/after.
 */
export interface SellerDetailChangeRequest {
  requestId: string;
  sellerId: string;
  /** The shop a COD / shop-detail change applies to; empty for a payout-account change. */
  storeId?: string | undefined;
  requestType: "BANK_ACCOUNT" | "COD_SETTINGS" | "SHOP_DETAILS" | string;
  currentSnapshot?: Record<string, unknown> | undefined;
  requestedPayload?: Record<string, unknown> | undefined;
  sellerNote?: string | undefined;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" | string;
  /** Joined for the review queue: who filed it and which shop it names. */
  ownerName?: string | undefined;
  sellerPhone?: string | undefined;
  shopName?: string | undefined;
  reviewedBy?: string | undefined;
  reviewedAt?: string | undefined;
  reviewReason?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

/** The body of `POST /sellers/{id}/change-requests`; only the named type's fields are read. */
export interface SellerDetailChangeInput {
  requestType: "BANK_ACCOUNT" | "COD_SETTINGS" | "SHOP_DETAILS";
  storeId?: string | undefined;
  sellerNote?: string | undefined;
  // BANK_ACCOUNT
  bankName?: string | undefined;
  accountNumberMasked?: string | undefined;
  ifsc?: string | undefined;
  beneficiaryName?: string | undefined;
  upiId?: string | undefined;
  // COD_SETTINGS
  acceptsCod?: boolean | undefined;
  // SHOP_DETAILS
  shopName?: string | undefined;
  shopAddress?: string | undefined;
  shopPhone?: string | undefined;
  openTime?: string | undefined;
  closeTime?: string | undefined;
  ownerName?: string | undefined;
  contactEmail?: string | undefined;
}

/** admins.audit_logs */
export interface AuditLog {
  logId: string;
  actorId: string;
  actorRole: Role;
  action: string;
  entity: string;
  entityId: string;
  before: string | null;
  after: string | null;
  createdAt: string;
}

/** reviews.reviews */
export interface ReviewRecord {
  reviewId: string;
  productId: string;
  sellerId: string;
  customerName: string;
  rating: number;
  body: string;
  flagged: boolean;
  sellerReply: string | null;
  createdAt: string;
}

export interface DailyPoint {
  date: string;
  gmvPaisa: number;
  orders: number;
  views: number;
  carts: number;
}

export interface StateInfo {
  stateCode: string;
  name: string;
}

export type PrescriptionStatus =
  | "RECEIVED"
  | "PROCESSING"
  | "QUOTED"
  | "READY"
  | "FULFILLED"
  | "CANCELLED";
export type PrescriptionFulfillment = "DELIVERY" | "PICKUP";

/** pharma.quote_items — one seller-entered quote line (money in integer paisa on the web). */
export interface QuoteItemRecord {
  /** Optional catalog SKU link so Rx order creation reserves that product's stock (FEFO). */
  productId?: string | undefined;
  name: string;
  qty: number;
  mrpPaisa: number;
  pricePaisa: number;
  discountPaisa: number;
}

/** pharma.status_history — one append-only Rx transition. */
export interface PrescriptionHistoryEntry {
  fromStatus?: string | undefined;
  toStatus: string;
  actorId: string;
  actorRole: string;
  createdAt: string;
}

/** pharma.prescriptions (image paths are Storage object keys, never URLs). */
export interface PrescriptionRecord {
  prescriptionId: string;
  /** Present only for admin/derived views; the seller projection is name-only until READY. */
  userId?: string | undefined;
  sellerId: string;
  storeId: string;
  vendorName: string;
  /** Seller-safe display name (no phone/address until READY/FULFILLED). */
  customerName?: string | undefined;
  customerPhone?: string | undefined;
  customerAddress?: string | undefined;
  pages: number;
  note: string;
  fulfillment: PrescriptionFulfillment;
  status: PrescriptionStatus;
  /** Storage object keys (private bucket) — resolve with fetchPrescriptionImages. */
  imagePaths?: string[] | undefined;
  quote?: QuoteItemRecord[] | undefined;
  quotedTotalPaisa?: number | undefined;
  revealedAt?: string | undefined;
  history?: PrescriptionHistoryEntry[] | undefined;
  createdAt: string;
  updatedAt: string;
}

export type BloodGroup = "A+" | "A-" | "B+" | "B-" | "O+" | "O-" | "AB+" | "AB-";

/** blood.requests */
export interface BloodRequestRecord {
  requestId: string;
  hospital: string;
  city: string;
  stateCode: string;
  bloodGroup: BloodGroup;
  unitsRequired: number;
  urgency: "normal" | "urgent" | "critical";
  patientContext: string;
  contact: string;
  postedAt: string;
  expiresAt: string;
}

/** admins.sdui_layout_versions payload (ID-only refs; the gateway joins the content). Mirrors the
 * gateway contracts.SduiSection/SduiChip so a published layout round-trips without remapping. */
export interface SduiChip {
  id: string;
  label: string;
  accent: string;
  productIds: string[];
}

export interface SduiSection {
  id: string;
  title: string;
  subtitle?: string | undefined;
  accent: string;
  /** How the compile pass fills the rail: "pinned" (ids exactly), "pinned_auto" (ids first, then
   * newest approved), "auto" (newest approved only). Empty means "pinned". */
  fillMode?: "pinned" | "pinned_auto" | "auto" | undefined;
  /** Upper bound for an auto-filled rail; 0 means the rail's own default. */
  limit?: number | undefined;
  /** Locked native widget preset this section renders as (see `lib/sdui/studio.ts`). */
  kind?: string | undefined;
  /** Locked geometry metadata published with the kind (columns, ratio, card width …). */
  preset?: Record<string, unknown> | undefined;
  /** Live taxonomy rows an auto-filled rail resolves from; drops the pinned ids. A root category
   * matches its whole subtree, so both a root and a leaf are canonical here. */
  taxonomyCategoryIds?: string[] | undefined;
  /** Collapse to 0px when the shopper's district resolves no rows (defaults true for dynamic rails). */
  hideWhenEmpty?: boolean | undefined;
  /** Trailing section CTA — an authored label plus the route it opens. Empty renders no CTA. */
  seeAllLabel?: string | undefined;
  seeAllRoute?: string | undefined;
  /** Row order the compile pass applies to the resolved rows. */
  sort?: "newest" | "discount" | "top_rated" | "price_asc" | "most_bought" | undefined;
  /** IST dayparting window ("HH:MM"); the section is omitted outside it. */
  activeFrom?: string | undefined;
  activeTo?: string | undefined;
  /** IST selling windows ("HH:MM" pairs). Empty = all day; non-empty = live inside any one window.
   * Replaces activeFrom/activeTo for liveness when present. Mirrors contracts.SduiSection. */
  activeWindows?: { start: string; end: string }[] | undefined;
  /** Straight-line band (km) from the shopper's lat/lng; 0/absent means unbounded. */
  maxDistanceKm?: number | undefined;
  /** Inline sponsored ads inside this rail (0208). Absent = ON; the engine owns the count. */
  inlineAds?: boolean | undefined;
  /** District codes the section is restricted to; empty means every district. */
  districtIds?: string[] | undefined;
  /** Persisted visibility: the row stays in the document but leaves every compiled feed. */
  hidden?: boolean | undefined;
  vertical?: string | undefined;
  screen?: string | undefined;
  productIds: string[];
  storeIds?: string[] | undefined;
  chips?: SduiChip[] | undefined;
  campaigns?: SduiCampaign[] | undefined;
}

/** One editorial vendor campaign (ID-only: a directory store + its catalog products). Mirrors
 * contracts.SduiCampaign; compiled by the gateway into `GET /home/campaigns(/{id})`. */
export interface SduiCampaign {
  id: string;
  storeId: string;
  productIds: string[];
  carousel: 1 | 2;
}

export interface SduiLayout {
  layoutId: string;
  locale: string;
  districtId?: string | undefined;
  scopeKey?: string | undefined;
  version: number;
  sections: SduiSection[];
  updatedAt: string;
}

/**
 * checkout.users_admin — admin customer directory projection. Carries the server-verified phone
 * (0110) and the app-reported district/pincode + derived customer code (0132) for search/support;
 * addresses and email stay out of the projection.
 */
export interface CustomerRecord {
  userId: string;
  name: string;
  stateCode?: string | undefined;
  districtCode?: string | undefined;
  pincode?: string | undefined;
  /** Public unique id `fa<pincode><phone>`; absent until the app reports a covered location. */
  customerCode?: string | undefined;
  phone?: string | undefined;
  ordersCount: number;
  spendPaisa: number;
  lastOrderAt?: string | undefined;
  createdAt: string;
}


/** directory.menus — seller-scoped, state-moderated vendor menu item. */
export interface MenuItemRecord {
  venueId: string;
  dishId: string;
  name: string;
  /** Tamil display copy (0108). Empty → the app falls back to `name`. */
  nameTa?: string | undefined;
  /** Kannada / Hindi / Malayalam display names (0214). Empty → the app falls back to `name`. */
  nameKn?: string | undefined;
  nameHi?: string | undefined;
  nameMl?: string | undefined;
  /** The same four spellings of the description, keyed by language on the wire. */
  descriptionTa?: string | undefined;
  /** English description for the dish. */
  description?: string | undefined;
  pricePaisa: number;
  /** List price (MRP) in paisa for the strike-through. Absent = no offer; never below pricePaisa. */
  mrpPaisa?: number | undefined;
  isVeg?: boolean | undefined;
  cuisine?: string | undefined;
  rating?: number | undefined;
  /** Image key stored in media service (e.g., "r2:abc123"). */
  imageKey?: string | undefined;
  /** The dish photo as an absolute media URL (read-only; the gateway resolves the key). */
  imageUrl?: string | undefined;
  /** Section (parent category) identifier. */
  sectionId?: string | undefined;
  /** Leaf sub-category identifier. */
  subCategoryId?: string | undefined;
  /** Section display name resolved from the taxonomy tree (read-only, for grouping). */
  sectionName?: string | undefined;
  /** Sub-category display name resolved from the taxonomy tree (read-only, for grouping). */
  subCategoryName?: string | undefined;
  /** Dietary classification. */
  dietaryType?: "VEG" | "NON_VEG" | "EGG" | undefined;
  /** Optional facet tags applied to the dish (superadmin-defined attribute options). */
  attributeOptionIds?: string[] | undefined;
  /** Seller-owned storefront section the dish sits under (0233, read-only on the record). */
  storeSectionId?: string | undefined;
  storeSectionName?: string | undefined;
  /** The dish's variant and modifier groups as stored (0233). */
  variantGroups?: DishOptionGroupDto[] | undefined;
  modifierGroups?: DishOptionGroupDto[] | undefined;
  /** Dish's own IST selling windows (0195); empty/absent means it inherits the shop's hours. */
  availabilitySlots?: { start: string; end: string }[] | undefined;
  /** True → orderable strictly inside availabilitySlots, ignoring shop hours (0224). */
  timingOnlyMode?: boolean | undefined;
  /** The seller's In stock / Out of stock toggle for this dish. */
  inStock?: boolean | undefined;
  sellerId?: string | undefined;
  /** The admin's note on the last decision; cleared by an approval or a resubmission (0240). */
  reviewReason?: string | undefined;
  /** When the dish entered PENDING_REVIEW — the review queue's ordering column (0240). */
  submittedAt?: string | undefined;
  /** When an admin last approved the dish (0191). */
  approvedAt?: string | undefined;
  /** The shop the dish belongs to (read-only, for the review queue row). */
  storeName?: string | undefined;
  status: ProductStatus;
}

export interface MenuSection {
  id: string;
  name: string;
  subCategories: SubCategory[];
}

export interface SubCategory {
  id: string;
  name: string;
  parentId: string;
}

/** directory.addons — venue-scoped paid extras with the same moderation lifecycle as menus. */
export interface AddonRecord {
  addonId: string;
  venueId: string;
  name: string;
  groupName: string;
  /** Tamil display copy (0108). Empty → the app falls back to `name`/`groupName`. */
  nameTa?: string | undefined;
  groupNameTa?: string | undefined;
  pricePaisa: number;
  isVeg: boolean;
  status: ProductStatus;
  /** Admin note when a submitted add-on is returned to DRAFT. */
  reviewReason?: string | undefined;
  updatedAt?: string | undefined;
}

/** directory.menu_addon_links joined with the add-on fields the inventory tab renders. */
export interface MenuAddonRecord extends AddonRecord {
  dishId: string;
  enabled: boolean;
}

export type TicketStatus = "OPEN" | "IN_PROGRESS" | "RESOLVED" | "CLOSED";

/** support.tickets */
export interface TicketRecord {
  ticketId: string;
  userId?: string | undefined;
  sellerId?: string | undefined;
  stateCode?: string | undefined;
  subject: string;
  body: string;
  status: TicketStatus;
  createdAt: string;
}

/** rewards.rates — the single admin-tunable rewards program row. */
export interface RewardsRates {
  /** Legacy global rupees-per-coin rate, used only when an order has no app_brand snapshot. */
  coinEarnRate: number;
  /** Rupees spent per coin earned on Mart orders. */
  earnMartRate: number;
  /** Rupees spent per coin earned on Food orders. */
  earnFoodRate: number;
  /** Rupees spent per coin earned on Pharma orders. */
  earnPharmaRate: number;
  /** The one app_brand where coins may be spent (checkout rejects redemption anywhere else). */
  redeemApp: string;
  coinRedeemRate: number;
  streakTargetDays: number;
  /** Percent off granted when the streak reaches day 6 (the day-7 grant is the discount card). */
  milestone6Percent: number;
  discountCardPercent: number;
  cardValidityDays: number;
  updatedAt?: string | undefined;
}

/** A customer who reached a streak milestone (GET /rewards/achievers) with directory details. */
export interface StreakAchiever {
  userId: string;
  name: string;
  phone?: string | undefined;
  email?: string | undefined;
  ordersCount: number;
  spendRupees: number;
  bestStreak: number;
  reachedAt?: string | undefined;
}

/** A half-filled "Sell with us" form mirrored from the app (GET /seller-drafts). */
/**
 * The "Sell with us" form as the merchant typed it on the customer app (migration 0184). Attachment
 * slots are a status only — draft image/PDF bytes stay on the merchant's device until they submit.
 */
export interface SellerDraftDetails {
  ownerName?: string | undefined;
  ownerPhone?: string | undefined;
  ownerPhoneCountry?: string | undefined;
  contactEmail?: string | undefined;
  pan?: string | undefined;
  gstin?: string | undefined;
  businessAddress?: string | undefined;
  shopName?: string | undefined;
  shopPhone?: string | undefined;
  shopPhoneSameAsOwner?: boolean | undefined;
  shopAddress?: string | undefined;
  category?: string | undefined;
  categoryLabel?: string | undefined;
  categoryPath?: string | undefined;
  /** 0211: every leaf the merchant picked, with the labels they saw, plus the Food diet. */
  subCategoryIds?: string[] | undefined;
  subCategoryLabels?: string[] | undefined;
  /** 0229: every restaurant type a FOOD shop picked, with the labels they saw. */
  categoryIds?: string[] | undefined;
  categoryLabels?: string[] | undefined;
  dietaryMode?: string | undefined;
  stateCode?: string | undefined;
  districtCode?: string | undefined;
  pinAddress?: string | undefined;
  latitude?: number | undefined;
  longitude?: number | undefined;
  pinned?: boolean | undefined;
  licenceLabel?: string | undefined;
  licenceNumber?: string | undefined;
  platformFee?: string | undefined;
  tierCode?: string | undefined;
  bankBeneficiary?: string | undefined;
  bankName?: string | undefined;
  bankAccount?: string | undefined;
  bankIfsc?: string | undefined;
  photos?: { shop?: string | undefined; licence?: string | undefined; passbook?: string | undefined } | undefined;
}

export interface SellerDraftRecord {
  userId: string;
  ownerName: string;
  contactPhone: string;
  shopName: string;
  step: number;
  /** Full form snapshot (migration 0184); absent on rows written before it. */
  details?: SellerDraftDetails | undefined;
  updatedAt: string;
}

/** rewards.ledger — append-only coin ledger (server is the only writer; userId stays off the wire). */
export interface RewardLedgerEntry {
  entryId: string;
  type: "EARN" | "REDEEM" | "STREAK";
  coins: number;
  rupees: number;
  orderId?: string | undefined;
  at: string;
}
