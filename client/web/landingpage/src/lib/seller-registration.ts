import { isValidPhone, toE164 } from "./phone";
import type { SellerApplicationInput, UploadedDocument } from "./gateway-client";

export type ShopApp = "MART" | "FOOD" | "PHARMA";

export interface PhotoRef {
  assetId: string;
  key: string;
  url: string;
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
  if (!vendor.categoryId) return "Pick the shop's category.";
  if (!vendor.subCategoryId) return "Pick the shop's sub-category.";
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
        categoryId: vendor.categoryId,
        subCategoryId: vendor.subCategoryId,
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
