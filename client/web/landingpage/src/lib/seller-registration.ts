import { isValidPhone, toE164 } from "./phone";
import type { SellerApplicationInput, UploadedDocument } from "./gateway-client";

export type ShopApp = "MART" | "FOOD" | "PHARMA";

/** The colliding field(s) a merchant must change to register a different shop after a 409. */
export type RecoverField = "shop_phone" | "email" | "both";

/**
 * The diet a shop declares. Food shops use all three (0211); every other vertical keeps BOTH,
 * which is what "not answered" means.
 */
export type ShopDiet = "VEG" | "NON_VEG" | "BOTH";

/** The three diet choices in the order the picker shows them (0211). */
export const DIET_OPTIONS: { value: ShopDiet; label: string }[] = [
  { value: "VEG", label: "Pure Veg" },
  { value: "NON_VEG", label: "Non-Veg" },
  { value: "BOTH", label: "Veg & Non-Veg" },
];

/** A stored diet code as the merchant-facing label; an unknown code reads as "Veg & Non-Veg". */
export function dietLabel(diet: ShopDiet | string): string {
  return DIET_OPTIONS.find((option) => option.value === diet)?.label ?? "Veg & Non-Veg";
}

/**
 * The leaves a shop is bound to: the picked set, falling back to the single field so a draft written
 * before 0211 (or a caller that only sets `subCategoryId`) still reads as one leaf.
 */
export function shopLeaves(vendor: Pick<VendorDraft, "subCategoryIds" | "subCategoryId">): string[] {
  if (vendor.subCategoryIds.length > 0) return vendor.subCategoryIds;
  return vendor.subCategoryId ? [vendor.subCategoryId] : [];
}

/** Store a picked leaf set, keeping the single field synced to the first leaf (0211). */
export function withShopLeaves(patch: { subCategoryIds: string[] }): Partial<VendorDraft> {
  const ids = patch.subCategoryIds.filter((id, index, all) => Boolean(id) && all.indexOf(id) === index);
  return { subCategoryIds: ids, subCategoryId: ids[0] ?? "" };
}

/**
 * The root categories a shop is bound to: the picked set, falling back to the single field so a draft
 * written before 0229 (or a caller that only sets `categoryId`) still reads as one category. A FOOD
 * shop picks several restaurant types; every other vertical picks exactly one.
 */
export function shopCategories(
  vendor: Pick<VendorDraft, "categoryIds" | "categoryId">,
): string[] {
  if (vendor.categoryIds.length > 0) return vendor.categoryIds;
  return vendor.categoryId ? [vendor.categoryId] : [];
}

/** Store a picked category set, keeping the single field synced to the first pick (0229). */
export function withShopCategories(patch: { categoryIds: string[] }): Partial<VendorDraft> {
  const ids = patch.categoryIds.filter((id, index, all) => Boolean(id) && all.indexOf(id) === index);
  return { categoryIds: ids, categoryId: ids[0] ?? "" };
}



export interface PhotoRef {
  assetId: string;
  key: string;
  url: string;
  /** The registry state `POST /media/avif` answered with; `DRAFT` is the one a claim accepts. */
  status?: string;
}

export interface BusinessDraft {
  ownerName: string;
  contactPhone: string;
  contactEmail: string;
}

export interface VendorDraft {
  key: string;
  app: ShopApp;
  name: string;
  phone: string;
  /** Shop number mirrors the owner number while the "Same as owner number" tick is on. */
  sameAsOwnerPhone: boolean;
  address: string;
  latitude: number | null;
  longitude: number | null;
  stateName: string;
  districtName: string;
  categoryId: string;
  subCategoryId: string;
  /** 0211: every leaf picked under `categoryId` (the picker's chips). `subCategoryId` mirrors the
   *  first one, which is what the gateway stores as the shop's catalog binding. */
  subCategoryIds: string[];
  /** 0229: every restaurant type a FOOD shop sells under (the multi-pick). `categoryId` mirrors the
   *  first one — the Food feed drills in under it — and a Mart/Pharma shop keeps one pick here and
   *  an empty list. */
  categoryIds: string[];
  /** A FOOD shop's diet (0211); every other vertical keeps BOTH. */
  dietaryMode: ShopDiet;
  photos: PhotoRef[];
  licenceNumber: string;
  licenceDocument: UploadedDocument | null;
}

export interface PayoutDraft {
  gstin: string;
  pan: string;
  stateCode: string;
  districtCode: string;
  bankBeneficiary: string;
  bankName: string;
  bankAccountNumber: string;
  bankIfsc: string;
  passbook: UploadedDocument | null;
}

export interface ShopLicence {
  name: string;
  number: string;
  document: UploadedDocument | null;
  required: boolean;
}

export function newBusinessDraft(): BusinessDraft {
  return { ownerName: "", contactPhone: "", contactEmail: "" };
}

export function newVendorDraft(): VendorDraft {
  return {
    key: `shop-${Math.random().toString(36).slice(2, 10)}`,
    app: "MART",
    name: "",
    phone: "",
    sameAsOwnerPhone: false,
    address: "",
    latitude: null,
    longitude: null,
    stateName: "",
    districtName: "",
    categoryId: "",
    subCategoryId: "",
    subCategoryIds: [],
    categoryIds: [],
    dietaryMode: "BOTH",
    photos: [],
    licenceNumber: "",
    licenceDocument: null,
  };
}

export function newPayoutDraft(): PayoutDraft {
  return {
    gstin: "",
    pan: "",
    stateCode: "",
    districtCode: "",
    bankBeneficiary: "",
    bankName: "",
    bankAccountNumber: "",
    bankIfsc: "",
    passbook: null,
  };
}

export function licenceFor(vendor: VendorDraft): ShopLicence {
  if (vendor.app === "PHARMA") {
    return {
      name: "Pharma drug licence",
      number: vendor.licenceNumber,
      document: vendor.licenceDocument,
      required: true,
    };
  }
  if (vendor.app === "FOOD") {
    return {
      name: "FSSAI licence",
      number: vendor.licenceNumber,
      document: vendor.licenceDocument,
      required: true,
    };
  }
  return {
    name: "Shop registration certificate",
    number: vendor.licenceNumber,
    document: vendor.licenceDocument,
    required: false,
  };
}

export function validateBusiness(business: BusinessDraft, vendor: VendorDraft): string | null {
  const required: [string, string][] = [
    [business.ownerName, "owner name"],
    [business.contactPhone, "owner number"],
    [business.contactEmail, "contact email"],
    [vendor.name, "shop name"],
    [vendor.phone, "shop number"],
    [vendor.address, "shop address"],
  ];
  const missing = required.filter(([, value]) => !value.trim()).map(([, label]) => label);
  if (missing.length > 0) return `Please fill in: ${missing.join(", ")}.`;
  if (!isValidPhone(business.contactPhone)) return "Enter a valid 10-digit owner number.";
  if (!isValidPhone(vendor.phone)) return "Enter a valid 10-digit shop number.";
  if (!/^\S+@\S+\.\S+$/.test(business.contactEmail.trim())) return "Enter a valid contact email.";
  // 0229: a Food shop picks several restaurant types and no leaf — the leaf picker is a Mart/Pharma
  // idea, so its rule only applies to them (and the gateway refuses a Food pick without a root).
  if (vendor.app === "FOOD") {
    if (shopCategories(vendor).length === 0) {
      return "Pick at least one restaurant type this shop sells.";
    }
  } else {
    if (!vendor.categoryId) return "Pick the shop's category.";
    if (shopLeaves(vendor).length === 0) return "Pick the shop's sub-category (one or more).";
  }
  if (!DIET_OPTIONS.some((option) => option.value === vendor.dietaryMode)) {
    return "Pick whether the shop is Pure Veg, Non-Veg or both.";
  }
  if (vendor.photos.length === 0) {
    return "Add a shop photo — customers see it, and an admin cannot review a shop without one.";
  }
  if (vendor.latitude == null || vendor.longitude == null) {
    return "Pin the shop on the map so its location is shared with Faazio and customers.";
  }
  return null;
}

export function validatePayout(
  payout: PayoutDraft,
  vendor: VendorDraft,
  tierCode: string,
): string | null {
  if (!payout.pan.trim()) return "Enter the owner PAN number.";
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(payout.pan.trim().toUpperCase())) {
    return "Enter a valid PAN (10 characters, e.g. ABCDE1234F).";
  }
  if (
    payout.gstin.trim() &&
    !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(payout.gstin.trim().toUpperCase())
  ) {
    return "Enter a valid 15-character GSTIN, or leave it blank.";
  }
  const licence = licenceFor(vendor);
  if (licence.required && !licence.number.trim()) return `Enter the ${licence.name} number.`;
  if (licence.required && !licence.document) return `Upload the ${licence.name} document.`;
  if (licence.number.trim() && !licence.document) return `Upload the ${licence.name} document.`;
  if (!licence.number.trim() && licence.document && licence.required) {
    return `Enter the ${licence.name} number.`;
  }
  const required: [string, string][] = [
    [payout.bankBeneficiary, "beneficiary name"],
    [payout.bankName, "bank name"],
    [payout.bankAccountNumber, "bank account number"],
    [payout.bankIfsc, "IFSC code"],
  ];
  const missing = required.filter(([, value]) => !value.trim()).map(([, label]) => label);
  if (missing.length > 0) return `Please fill in: ${missing.join(", ")}.`;
  const accountDigits = payout.bankAccountNumber.replace(/\D/g, "");
  if (accountDigits.length < 6 || accountDigits.length > 20) {
    return "Bank account number must be 6–20 digits (digits only).";
  }
  // Same pattern the gateway enforces (internal/sellers/compliance.go): rejecting here avoids a 400
  // round trip the user cannot decode from the server's combined bank message.
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(payout.bankIfsc.trim().toUpperCase())) {
    return "IFSC must be 11 characters in the bank format, e.g. HDFC0001234.";
  }
  if (!payout.passbook) return "Upload your bank passbook photo.";
  if (!tierCode) return "Could not load the rate card. Reconnect and try again.";
  if (!/^[A-Z]{2}$/.test(payout.stateCode.trim().toUpperCase())) {
    return "Pick the state of your pinned shop under the map and try again.";
  }
  if (!payout.districtCode.trim()) {
    return "Pick the district of your pinned shop under the map and try again.";
  }
  return null;
}

export function buildApplication(input: {
  business: BusinessDraft;
  vendor: VendorDraft;
  payout: PayoutDraft;
  tierCode: string;
  commissionPct: number;
}): SellerApplicationInput {
  const { business, vendor, payout, tierCode, commissionPct } = input;
  const licence = licenceFor(vendor);
  const isDrug = vendor.app === "PHARMA";
  const hasLicence = licence.number.trim().length > 0;
  const leaves = shopLeaves(vendor);
  // 0229: a Food shop sends every restaurant type it picked (and no leaf); the single `categoryId`
  // mirrors the first pick so the gateway's single-field read still holds. Mart/Pharma keep the one
  // category with its leaves.
  const categories = vendor.app === "FOOD" ? shopCategories(vendor) : [vendor.categoryId];
  return {
    ownerName: business.ownerName.trim(),
    gstin: payout.gstin.trim().toUpperCase(),
    pan: payout.pan.trim().toUpperCase(),
    businessAddress: vendor.address.trim(),
    contactPhone: toE164(business.contactPhone),
    contactEmail: business.contactEmail.trim(),
    stateCode: payout.stateCode.trim().toUpperCase(),
    districtCode: payout.districtCode.trim().toUpperCase(),
    ...(vendor.latitude != null && vendor.longitude != null
      ? { latitude: vendor.latitude, longitude: vendor.longitude }
      : {}),
    otpVerified: false,
    source: "web",
    vendors: [
      {
        name: vendor.name.trim(),
        app: vendor.app,
        categoryId: categories[0] ?? "",
        subCategoryId: leaves[0] ?? "",
        subCategoryIds: leaves,
        ...(vendor.app === "FOOD" ? { categoryIds: categories } : {}),
        dietaryMode: vendor.dietaryMode,
        platformFeePct: commissionPct,
        address: vendor.address.trim(),
        phone: toE164(vendor.phone),
        latitude: vendor.latitude ?? 0,
        longitude: vendor.longitude ?? 0,
        ...(hasLicence
          ? isDrug
            ? {
                drugLicenseNumber: licence.number.trim(),
                ...(licence.document
                  ? {
                      drugLicenseFileKey: licence.document.key,
                      drugLicenseAssetId: licence.document.assetId,
                    }
                  : {}),
              }
            : {
                fssaiNumber: licence.number.trim(),
                ...(licence.document
                  ? {
                      fssaiFileKey: licence.document.key,
                      fssaiAssetId: licence.document.assetId,
                    }
                  : {}),
              }
          : {}),
        shopPhotoIds: vendor.photos.map((photo) => photo.assetId),
      },
    ],
    bankName: payout.bankName.trim(),
    bankAccountNumber: payout.bankAccountNumber.replace(/\D/g, ""),
    bankIfsc: payout.bankIfsc.trim().toUpperCase(),
    bankBeneficiary: payout.bankBeneficiary.trim(),
    passbookFileKey: payout.passbook?.key ?? "",
    ...(payout.passbook ? { passbookAssetId: payout.passbook.assetId } : {}),
    contractTier: tierCode,
    // Submitting the application is the acceptance of the terms, the seller agreement and the content
    // licence (FAAZIO_USER_FLOW_GUIDE.md, change-log 1.15); the gateway still requires all three flags.
    termsAccepted: true,
    partnerAgreementAccepted: true,
    ipLicenseGranted: true,
  };
}


/* --------------------------- local draft (accidental back / reload) --------------------------- */

/**
 * Where the "Sell with us" form keeps its own progress. A merchant who hits Back, reloads or follows
 * a link mid-application comes back to the same answers instead of an empty form. Only what the form
 * holds is stored: an uploaded document keeps its Storage key and asset id (never the File bytes), and
 * a shop photo keeps the media asset id, key and preview URL the upload answered with (never the
 * photo). Those ids live only as long as the unclaimed DRAFT they name does, so a draft older than
 * `WEB_DRAFT_PHOTO_TTL_MS` restores without them and asks for the photo again (`readWebDraft`).
 * Nothing here is sent anywhere.
 */
export const WEB_DRAFT_KEY = "faazio:web:sell-with-us:draft:v1";

const WEB_DRAFT_VERSION = 1;

export interface WebDraft {
  version: number;
  updatedAt: number;
  step: 1 | 2;
  business: BusinessDraft;
  vendor: VendorDraft;
  payout: PayoutDraft;
  tierCode: string;
}

/** True when the form holds anything worth restoring (an untouched form never writes a draft). */
export function hasWebDraftContent(
  draft: Pick<WebDraft, "business" | "vendor" | "payout" | "tierCode">,
): boolean {
  const filled = (v: string): boolean => typeof v === "string" && v.trim().length > 0;
  const { business: b, vendor: v, payout: p } = draft;
  if (
    filled(b.ownerName) ||
    filled(b.contactPhone) ||
    filled(b.contactEmail) ||
    filled(p.pan) ||
    filled(p.gstin) ||
    filled(p.bankBeneficiary) ||
    filled(p.bankName) ||
    filled(p.bankAccountNumber) ||
    filled(p.bankIfsc) ||
    p.passbook !== null ||
    filled(draft.tierCode)
  ) {
    return true;
  }
  return (
    filled(v.name) ||
    filled(v.phone) ||
    filled(v.address) ||
    filled(v.licenceNumber) ||
    v.licenceDocument !== null ||
    v.photos.length > 0 ||
    v.latitude != null ||
    v.longitude != null ||
    filled(v.categoryId) ||
    shopCategories(v).length > 0 ||
    shopLeaves(v).length > 0
  );
}

export function buildWebDraft(input: {
  step: 1 | 2;
  business: BusinessDraft;
  vendor: VendorDraft;
  payout: PayoutDraft;
  tierCode: string;
}): WebDraft {
  return { version: WEB_DRAFT_VERSION, updatedAt: Date.now(), ...input };
}

/**
 * How long a stored draft may still send its shop photos. `POST /media/avif` leaves a `DRAFT` asset
 * that the media GC sweeper reclaims 24 h after the upload, so a draft older than half that window
 * cannot rely on its asset ids: they are dropped, and the merchant is asked for the photo again
 * instead of resubmitting a reference the gateway can only refuse with
 * `409 shop_photo_unavailable`.
 */
export const WEB_DRAFT_PHOTO_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * The shop photos a restored draft may still submit: a photo that carries an asset id, inside the
 * draft-photo window. An older draft or a half-written photo entry restores without it, so Step 1
 * shows the field empty rather than a preview of an asset the claim may have to refuse.
 */
function restorablePhotos(vendor: VendorDraft, updatedAt: number, now: number): PhotoRef[] {
  if (now - updatedAt > WEB_DRAFT_PHOTO_TTL_MS) return [];
  const photos = Array.isArray(vendor.photos) ? vendor.photos : [];
  const keepable = (photo: PhotoRef): boolean =>
    typeof photo?.assetId === "string" && photo.assetId.trim().length > 0;
  return photos.filter(keepable);
}

/** Read the stored draft. Corrupt, older-version or half-written data is ignored rather than restored
 *  into the form, and the two fields 0211 added are coerced so a draft saved before them still loads. */
export function readWebDraft(): WebDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(WEB_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WebDraft>;
    if (!parsed || parsed.version !== WEB_DRAFT_VERSION) return null;
    if (!parsed.business || !parsed.vendor || !parsed.payout) return null;
    const vendor = parsed.vendor as VendorDraft;
    const updatedAt = typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now();
    // 0229: the restaurant types a FOOD draft was holding; a draft saved before the multi-pick keeps
    // an empty list and its single `categoryId`, which is what the picker then reads.
    const categories = Array.isArray(vendor.categoryIds)
      ? vendor.categoryIds.filter((id): id is string => typeof id === "string")
      : [];
    return {
      version: WEB_DRAFT_VERSION,
      updatedAt,
      step: parsed.step === 2 ? 2 : 1,
      business: parsed.business,
      vendor: {
        ...vendor,
        categoryIds: categories,
        categoryId: categories[0] ?? vendor.categoryId,
        subCategoryIds: Array.isArray(vendor.subCategoryIds)
          ? vendor.subCategoryIds.filter((id): id is string => typeof id === "string")
          : [],
        dietaryMode: DIET_OPTIONS.some((option) => option.value === vendor.dietaryMode)
          ? vendor.dietaryMode
          : "BOTH",
        // A stored asset id outlives the upload that minted it (the DRAFT is swept after 24 h),
        // so the photos are only restored while the draft can still own them.
        photos: restorablePhotos(vendor, updatedAt, Date.now()),
      },
      payout: parsed.payout,
      tierCode: typeof parsed.tierCode === "string" ? parsed.tierCode : "",
    };
  } catch {
    return null;
  }
}

/** Persist a draft. Best-effort: a browser with storage disabled must never block the form. */
export function writeWebDraft(draft: WebDraft): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(WEB_DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Storage full or blocked (private mode) — the form still works in memory.
  }
}

/** Drop the draft: after a successful submit, or when the merchant starts fresh. */
export function clearWebDraft(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(WEB_DRAFT_KEY);
  } catch {
    // ignore
  }
}

/* --------------------------- cross-tab submit lock --------------------------- */

/**
 * The half of the submit guard the tabs share. Two tabs that restored the same draft each hold their
 * own `submitting` state, so neither can see the other about to POST the same application; this key
 * is the only thing they have in common (localStorage is per origin, not per tab).
 */
export const WEB_SUBMIT_LOCK_KEY = `${WEB_DRAFT_KEY}:submit`;

/** How long a lock outlives the tab that took it: a submit answers inside the gateway's 10 s budget. */
const SUBMIT_LOCK_TTL_MS = 60_000;

/**
 * Take the submit lock and return its token, or null when another tab holds a live one. `""` means
 * storage is unavailable (private mode, storage disabled): there is no cross-tab guard then, and the
 * caller's in-tab latch is the only one — the form must still work.
 *
 * localStorage has no compare-and-swap, so the token is written and then read back: a tab that no
 * longer reads its own token lost the race and stands down. That closes a double click in two tabs;
 * two writes landing inside one instant would both win, which the gateway's 409 then answers.
 */
export function acquireSubmitLock(now: number = Date.now()): string | null {
  if (typeof window === "undefined") return "";
  try {
    const raw = window.localStorage.getItem(WEB_SUBMIT_LOCK_KEY);
    if (raw) {
      const held = JSON.parse(raw) as { at?: number };
      if (typeof held.at === "number" && now - held.at < SUBMIT_LOCK_TTL_MS) return null;
    }
    const token = Math.random().toString(36).slice(2, 12);
    window.localStorage.setItem(WEB_SUBMIT_LOCK_KEY, JSON.stringify({ token, at: now }));
    const stored = window.localStorage.getItem(WEB_SUBMIT_LOCK_KEY);
    if (!stored) return token;
    const read = JSON.parse(stored) as { token?: string };
    return read.token === token ? token : null;
  } catch {
    return "";
  }
}

/** Release the lock this tab holds. A lock another tab took (an expired-and-retaken one) is left. */
export function releaseSubmitLock(token: string): void {
  if (!token || typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(WEB_SUBMIT_LOCK_KEY);
    if (!raw) return;
    const held = JSON.parse(raw) as { token?: string };
    if (held.token === token) window.localStorage.removeItem(WEB_SUBMIT_LOCK_KEY);
  } catch {
    // ignore
  }
}
