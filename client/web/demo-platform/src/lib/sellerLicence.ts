import type { KycDocument, SellerVendorRecord } from "@/data/types";

/**
 * The shop licence a brand carries. One licence per shop: FOOD → FSSAI, MART → its shop-registration
 * certificate, PHARMA → the drug licence. The gateway stores the Mart certificate in the shop's
 * fssai_* columns (0068 keeps its number in fssai_number), so only the document class and label differ.
 */
export type LicenceDocType = Extract<KycDocument["docType"], "FSSAI" | "SHOP_LICENSE" | "DRUG_LICENSE">;

export function licenceDocType(app: string): LicenceDocType {
  if (app === "PHARMA") return "DRUG_LICENSE";
  if (app === "MART") return "SHOP_LICENSE";
  return "FSSAI";
}

export function licenceLabel(docType: LicenceDocType): string {
  switch (docType) {
    case "DRUG_LICENSE":
      return "Drug licence";
    case "SHOP_LICENSE":
      return "Shop registration certificate";
    default:
      return "FSSAI licence";
  }
}

/** The licence number + previewable media asset the review card renders for one shop. */
export function licenceForVendor(vendor: SellerVendorRecord): {
  docType: LicenceDocType;
  label: string;
  number: string;
  assetId: string;
} {
  const docType = licenceDocType(vendor.app);
  const drug = docType === "DRUG_LICENSE";
  return {
    docType,
    label: licenceLabel(docType),
    number: (drug ? vendor.drugLicenseNumber : vendor.fssaiNumber) ?? "",
    assetId: (drug ? vendor.drugLicenseCertAssetId : vendor.fssaiCertAssetId) ?? "",
  };
}
