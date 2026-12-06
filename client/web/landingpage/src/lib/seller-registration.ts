import { isValidPhone, toE164 } from "./phone";
import type { SellerApplicationInput, UploadedDocument } from "./gateway-client";

/**
 * Seller registration state, validation and payload mapping for the public "Sell with us" page.
 *
 * Ported field-for-field from the mobile app's 2-step flow
 * (`client/mobile/src/features/seller-onboarding/SellerRegistrationScreen.tsx` +
 * `sellerSubmission.ts`), so a landing-page application and an app application are the same row in
 * `sellers.sellers` apart from `source`. The copy of each failure is the mobile copy.
 */

export type ShopApp = "MART" | "FOOD" | "PHARMA";

export interface PhotoRef {
  assetId: string;
  key: string;
  /** Public CDN URL the gateway returned for the stored photo. */
  url: string;
}

export interface AccountDraft {
  ownerName: string;
  /** As typed: national digits. Normalised to E.164 on submit. */
  contactPhone: string;
  contactEmail: string;
  pan: string;
  gstin: string;
  bankName: string;
  bankAccountNumber: string;
  bankIfsc: string;
  bankBeneficiary: string;
  passbook: UploadedDocument | null;
}

export interface ShopDraft {
  name: string;
  phone: string;
  address: string;
  app: ShopApp;
  categoryId: string;
  subCategoryId: string;
  platformFeePct: number;
  latitude: number | null;
  longitude: number | null;
  photos: PhotoRef[];
  fssaiNumber: string;
  fssaiDoc: UploadedDocument | null;
  drugLicenseNumber: string;
  drugLicenseDoc: UploadedDocument | null;
}

export interface GeoMatch {
  stateCode: string;
  districtCode: string;
}

export function newAccountDraft(): AccountDraft {
  return {
    ownerName: "",
    contactPhone: "",
    contactEmail: "",
    pan: "",
    gstin: "",
    bankName: "",
    bankAccountNumber: "",
    bankIfsc: "",
    bankBeneficiary: "",
    passbook: null,
  };
}

export function newShopDraft(): ShopDraft {
  return {
    name: "",
    phone: "",
    address: "",
    app: "MART",
    categoryId: "",
    subCategoryId: "",
    platformFeePct: 10,
    latitude: null,
    longitude: null,
    photos: [],
    fssaiNumber: "",
    fssaiDoc: null,
    drugLicenseNumber: "",
    drugLicenseDoc: null,
  };
}

export interface ShopLicence {
  name: string;
  number: string;
  doc: UploadedDocument | null;
  required: boolean;
}

/** Which licence a shop must supply, per app — the mobile `licenceFor`. */
export function licenceFor(shop: ShopDraft): ShopLicence {
  if (shop.app === "PHARMA") {
    return {
      name: "Pharma drug licence",
      number: shop.drugLicenseNumber,
      doc: shop.drugLicenseDoc,
      required: true,
    };
  }
  if (shop.app === "FOOD") {
    return {
      name: "FSSAI licence",
      number: shop.fssaiNumber,
      doc: shop.fssaiDoc,
      required: true,
    };
  }
  return {
    name: "Shop registration certificate",
    number: shop.fssaiNumber,
    doc: shop.fssaiDoc,
    required: false,
  };
}

/** Step 1 — the account: who you are, how to reach you, and where the money goes. */
export function validateAccount(form: AccountDraft): string | null {
  const required: [string, string][] = [
    [form.ownerName, "owner name"],
    [form.contactPhone, "owner number"],
    [form.contactEmail, "contact email"],
  ];
  const missing = required.filter(([value]) => !value.trim()).map(([, label]) => label);
  if (missing.length > 0) return `Please fill in: ${missing.join(", ")}.`;
  if (!isValidPhone(form.contactPhone)) return "Enter a valid 10-digit owner number.";
  if (!/^\S+@\S+\.\S+$/.test(form.contactEmail.trim())) return "Enter a valid contact email.";

  if (!form.pan.trim()) return "Enter the owner PAN number.";
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(form.pan.trim().toUpperCase())) {
    return "Enter a valid PAN (10 characters, e.g. ABCDE1234F).";
  }

  const payouts: [string, string][] = [
    [form.bankBeneficiary, "beneficiary name"],
    [form.bankName, "bank name"],
    [form.bankAccountNumber, "bank account number"],
    [form.bankIfsc, "IFSC code"],
  ];
  const missingPayout = payouts.filter(([value]) => !value.trim()).map(([, label]) => label);
  if (missingPayout.length > 0) return `Please fill in: ${missingPayout.join(", ")}.`;
  const accountDigits = form.bankAccountNumber.replace(/\D/g, "");
  if (accountDigits.length < 6 || accountDigits.length > 20) {
    return "Bank account number must be 6–20 digits (digits only).";
  }
  if (form.bankIfsc.trim().length !== 11) return "IFSC must be 11 characters.";
  if (!form.passbook) return "Capture your bank passbook photo.";
  return null;
}

/** Step 2 — the shop: what it is, where it is, its licence and its pictures. */
export function validateShop(shop: ShopDraft, geo: GeoMatch | null): string | null {
  const required: [string, string][] = [
    [shop.name, "shop name"],
    [shop.phone, "shop number"],
    [shop.address, "shop address"],
  ];
  const missing = required.filter(([value]) => !value.trim()).map(([, label]) => label);
  if (missing.length > 0) return `Please fill in: ${missing.join(", ")}.`;
  if (!isValidPhone(shop.phone)) return "Enter a valid 10-digit shop number.";
  if (!shop.categoryId) return "Pick the shop's category.";
  if (!shop.subCategoryId) return "Pick the shop's sub-category.";
  if (shop.photos.length === 0) {
    return "Add a shop photo — customers see it, and an admin cannot review a shop without one.";
  }
  if (shop.latitude == null || shop.longitude == null) {
    return "Pin the shop on the map so its location is shared with Faazio and customers.";
  }
  const licence = licenceFor(shop);
  if (licence.required && !licence.number.trim()) return `Enter the ${licence.name} number.`;
  if (licence.number.trim() && !licence.doc) return `Upload the ${licence.name} document.`;
  if (!geo) {
    return "We could not match the shop pin to a Faazio district. Search the shop address and pick the suggestion (or pin it inside the town), then submit again.";
  }
  return null;
}

/** The POST /sellers body — the mobile `submitSellerApplication` input, plus `source: "web"`. */
export function buildApplication(input: {
  account: AccountDraft;
  shop: ShopDraft;
  geo: GeoMatch;
  tierCode: string;
}): SellerApplicationInput {
  const { account, shop, geo, tierCode } = input;
  const licence = licenceFor(shop);
  const isDrug = shop.app === "PHARMA";
  const contactPhone = toE164(account.contactPhone);
  const pin =
    shop.latitude != null && shop.longitude != null
      ? { latitude: shop.latitude, longitude: shop.longitude }
      : null;
  return {
    ownerName: account.ownerName.trim(),
    gstin: account.gstin.trim().toUpperCase(),
    pan: account.pan.trim().toUpperCase(),
    businessAddress: shop.address.trim(),
    contactPhone,
    contactEmail: account.contactEmail.trim(),
    stateCode: geo.stateCode,
    districtCode: geo.districtCode,
    ...(pin ? pin : {}),
    otpVerified: true,
    source: "web",
    vendors: [
      {
        name: shop.name.trim(),
        app: shop.app,
        categoryId: shop.categoryId,
        subCategoryId: shop.subCategoryId,
        platformFeePct: shop.platformFeePct,
        address: shop.address.trim(),
        phone: toE164(shop.phone),
        latitude: shop.latitude ?? 0,
        longitude: shop.longitude ?? 0,
        ...(licence.number.trim()
          ? isDrug
            ? {
                drugLicenseNumber: licence.number.trim(),
                ...(licence.doc ? { drugLicenseFileKey: licence.doc.key } : {}),
              }
            : {
                fssaiNumber: licence.number.trim(),
                ...(licence.doc ? { fssaiFileKey: licence.doc.key } : {}),
              }
          : {}),
        shopPhotoIds: shop.photos.map((photo) => photo.assetId),
      },
    ],
    bankName: account.bankName.trim(),
    bankAccountNumber: account.bankAccountNumber.replace(/\D/g, ""),
    bankIfsc: account.bankIfsc.trim().toUpperCase(),
    bankBeneficiary: account.bankBeneficiary.trim(),
    passbookFileKey: account.passbook?.key ?? "",
    ...(account.passbook ? { passbookAssetId: account.passbook.assetId } : {}),
    contractTier: tierCode,
    // Submitting the KYC-complete application is the applicant's acceptance (mobile parity):
    // there is no signature step, and the gateway's required consent flags travel with it.
    termsAccepted: true,
    partnerAgreementAccepted: true,
    ipLicenseGranted: true,
  };
}
