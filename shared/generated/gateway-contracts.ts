// GENERATED FILE — do not edit. `make contracts` regenerates this from the
// gateway's Go wire structs (server/gateway/cmd/contractgen); a hand edit fails that check. The Go
// struct is the source of truth: change it, regenerate, commit both.

/** Mirrors Go `Error`. */
export interface GatewayErrorEnvelope {
  error: string;
  message: string;
  code: string;
  conflictingRole?: string;
  conflictingId?: string;
  details?: Record<string, string>;
}

/** Mirrors Go `vendorApplication`. */
export interface VendorApplicationInput {
  name: string;
  app: string;
  categoryId: string;
  subCategoryId?: string;
  subCategoryIds?: string[];
  categoryIds?: string[];
  dietaryMode?: string;
  platformFeePct: number;
  fssaiNumber?: string;
  fssaiFileKey?: string;
  fssaiAssetId?: string;
  drugLicenseNumber?: string;
  drugLicenseFileKey?: string;
  drugLicenseAssetId?: string;
  pharmacistName?: string;
  pharmacistRegNo?: string;
  bankName?: string;
  bankAccountNumber?: string;
  bankIfsc?: string;
  bankBeneficiary?: string;
  address: string;
  phone: string;
  hours?: string;
  openTime?: string;
  closeTime?: string;
  latitude?: number;
  longitude?: number;
  shopPhotoIds: string[];
}

/** Mirrors Go `createSellerRequest`. */
export interface SellerApplicationInput {
  ownerName: string;
  gstin: string;
  pan: string;
  businessAddress: string;
  contactPhone: string;
  contactEmail: string;
  stateCode: string;
  districtCode: string;
  latitude?: number;
  longitude?: number;
  vendors: VendorApplicationInput[];
  bankName: string;
  bankAccountNumber: string;
  bankIfsc: string;
  bankBeneficiary: string;
  passbookFileKey: string;
  passbookAssetId?: string;
  otpVerified: boolean;
  termsAccepted: boolean;
  partnerAgreementAccepted: boolean;
  ipLicenseGranted: boolean;
  contractTier: string;
  source?: string;
}

/** Mirrors Go `ShopPhoto`. */
export interface SellerShopPhoto {
  assetId: string;
  key: string;
  url?: string;
}

/** Mirrors Go `SellerReadiness`. */
export interface SellerReadiness {
  setupComplete: boolean;
  creationReady: boolean;
  missingFields: string[];
  missingDocuments: string[];
  phoneVerified: boolean;
  targetPhone: string;
  agreementsSigned: boolean;
  pendingAgreementSlugs: string[];
}

/** Mirrors Go `Seller`. */
export interface SellerAccount {
  sellerId: string;
  shopName?: string;
  ownerName: string;
  gstin: string;
  pan: string;
  businessAddress: string;
  contactPhone?: string;
  contactEmail?: string;
  stateCode: string;
  districtCode?: string;
  status: string;
  rating: number;
  activeOrderCount?: number;
  latitude?: number;
  longitude?: number;
  otpVerified?: boolean;
  otpVerifiedAt?: string;
  rejectionReason?: string;
  rejectionHistory?: unknown;
  createdAt: string;
  termsAcceptedAt?: string;
  termsAcceptedIp?: string;
  termsAcceptedAccountId?: string;
  partnerAgreementAcceptedAt?: string;
  partnerAgreementAcceptedIp?: string;
  partnerAgreementAcceptedAccountId?: string;
  ipLicenseGrantedAt?: string;
  ipLicenseGrantedIp?: string;
  ipLicenseGrantedAccountId?: string;
  contractTier?: string;
  rateCardVersion?: string;
  commissionPct?: number;
  settlementTerms?: string;
  complianceStatus?: string;
  complianceNote?: string;
  validatedAt?: string;
  validatedBy?: string;
  source?: string;
  inquiryCategory?: string;
  inquiryPlatformFeePct?: number;
  inquiryNotes?: string;
  shopPhotos?: SellerShopPhoto[];
  inquiryStage?: string;
  inquiryAssignedTo?: string;
  inquiryAssignedAt?: string;
  vendorCount?: number;
  vendorApps?: string[];
  storeId?: string;
  showSellerName: boolean;
  showAddress: boolean;
  shopPhone?: string;
  storeApprovalStatus?: string;
  storeIsLive: boolean;
  vendorCategoryName?: string;
  vendorSubCategoryName?: string;
  vendorSubCategoryIds?: string[];
  vendorDietaryMode?: string;
  vendorCategoryIds?: string[];
  vendorCategoryNames?: string[];
  loginState?: string;
  loginBlockReason?: string;
  userId?: string;
  approvedAt?: string;
  approvedBy?: string;
  deletionRequestedAt?: string;
  deletionRequestedBy?: string;
  legalVersionsAccepted?: Record<string, number>;
  setupCompletedAt?: string;
  readiness?: SellerReadiness;
}

/** Mirrors Go `BankAccount`. */
export interface SellerBankAccount {
  bankAccountId: string;
  sellerId: string;
  bankName: string;
  accountNumberMasked: string;
  ifsc: string;
  beneficiaryName: string;
  upiId: string;
}

/** Mirrors Go `KycDocument`. */
export interface SellerKycDocument {
  kycId: string;
  sellerId: string;
  docType: string;
  fileKey: string;
  assetId?: string;
  verified: boolean;
  uploadedAt: string;
}

/** Mirrors Go `VerificationLog`. */
export interface SellerVerificationLog {
  logId: string;
  sellerId: string;
  docType: string;
  verifiedBy: string;
  verifiedAt: string;
  notes?: string;
}

/** Mirrors Go `Vendor`. */
export interface Vendor {
  storeId: string;
  name: string;
  app: string;
  isLive: boolean;
  platformFeePct: number;
  sellerCategoryId?: string;
  sellerSubCategoryId?: string;
  sellerCategoryName?: string;
  sellerSubCategoryName?: string;
  sellerSubCategoryIds?: string[];
  dietaryMode?: string;
  sellerSubCategoryNames?: string[];
  sellerCategoryIds?: string[];
  sellerCategoryNames?: string[];
  approvalStatus?: string;
  openTime?: string;
  closeTime?: string;
  showSellerName: boolean;
  showAddress: boolean;
  fssaiNumber?: string;
  fssaiCertKey?: string;
  fssaiCertAssetId?: string;
  drugLicenseNumber?: string;
  drugLicenseCertKey?: string;
  drugLicenseCertAssetId?: string;
  pharmacistName?: string;
  pharmacistRegNo?: string;
  stateCode?: string;
  districtCode?: string;
  address?: string;
  phone?: string;
  hours?: string;
  latitude?: number;
  longitude?: number;
  photoKeys?: string[];
  photoAssetIds?: string[];
  photoUrls?: string[];
}

/** Mirrors Go `DocumentRequest`. */
export interface SellerDocumentRequest {
  requestId: string;
  sellerId: string;
  docType: string;
  status: string;
  note?: string;
  requestedBy?: string;
  requestedAt: string;
  fulfilledAt?: string;
  storeId?: string;
}

/** Mirrors Go `Detail`. */
export interface SellerDetailResponse {
  sellerId: string;
  shopName?: string;
  ownerName: string;
  gstin: string;
  pan: string;
  businessAddress: string;
  contactPhone?: string;
  contactEmail?: string;
  stateCode: string;
  districtCode?: string;
  status: string;
  rating: number;
  activeOrderCount?: number;
  latitude?: number;
  longitude?: number;
  otpVerified?: boolean;
  otpVerifiedAt?: string;
  rejectionReason?: string;
  rejectionHistory?: unknown;
  createdAt: string;
  termsAcceptedAt?: string;
  termsAcceptedIp?: string;
  termsAcceptedAccountId?: string;
  partnerAgreementAcceptedAt?: string;
  partnerAgreementAcceptedIp?: string;
  partnerAgreementAcceptedAccountId?: string;
  ipLicenseGrantedAt?: string;
  ipLicenseGrantedIp?: string;
  ipLicenseGrantedAccountId?: string;
  contractTier?: string;
  rateCardVersion?: string;
  commissionPct?: number;
  settlementTerms?: string;
  complianceStatus?: string;
  complianceNote?: string;
  validatedAt?: string;
  validatedBy?: string;
  source?: string;
  inquiryCategory?: string;
  inquiryPlatformFeePct?: number;
  inquiryNotes?: string;
  shopPhotos?: SellerShopPhoto[];
  inquiryStage?: string;
  inquiryAssignedTo?: string;
  inquiryAssignedAt?: string;
  vendorCount?: number;
  vendorApps?: string[];
  storeId?: string;
  showSellerName: boolean;
  showAddress: boolean;
  shopPhone?: string;
  storeApprovalStatus?: string;
  storeIsLive: boolean;
  vendorCategoryName?: string;
  vendorSubCategoryName?: string;
  vendorSubCategoryIds?: string[];
  vendorDietaryMode?: string;
  vendorCategoryIds?: string[];
  vendorCategoryNames?: string[];
  loginState?: string;
  loginBlockReason?: string;
  userId?: string;
  approvedAt?: string;
  approvedBy?: string;
  deletionRequestedAt?: string;
  deletionRequestedBy?: string;
  legalVersionsAccepted?: Record<string, number>;
  setupCompletedAt?: string;
  readiness?: SellerReadiness;
  bankAccount?: SellerBankAccount;
  kycDocuments: SellerKycDocument[];
  verificationLog: SellerVerificationLog[];
  vendors: Vendor[];
  documentRequests: SellerDocumentRequest[];
}

/** Mirrors Go `Vendor`. */
export interface VendorDetail {
  storeId: string;
  name: string;
  app: string;
  isLive: boolean;
  platformFeePct: number;
  sellerCategoryId?: string;
  sellerSubCategoryId?: string;
  sellerCategoryName?: string;
  sellerSubCategoryName?: string;
  sellerSubCategoryIds?: string[];
  dietaryMode?: string;
  sellerSubCategoryNames?: string[];
  sellerCategoryIds?: string[];
  sellerCategoryNames?: string[];
  approvalStatus?: string;
  openTime?: string;
  closeTime?: string;
  showSellerName: boolean;
  showAddress: boolean;
  fssaiNumber?: string;
  fssaiCertKey?: string;
  fssaiCertAssetId?: string;
  drugLicenseNumber?: string;
  drugLicenseCertKey?: string;
  drugLicenseCertAssetId?: string;
  pharmacistName?: string;
  pharmacistRegNo?: string;
  stateCode?: string;
  districtCode?: string;
  address?: string;
  phone?: string;
  hours?: string;
  latitude?: number;
  longitude?: number;
  photoKeys?: string[];
  photoAssetIds?: string[];
  photoUrls?: string[];
}

/** Mirrors Go `MediaUploadResponse`. */
export interface MediaUploadResponse {
  assetId: string;
  key: string;
  bucket?: string;
  url?: string;
  uploadUrl?: string;
  publicUrl?: string;
  expiresIn?: number;
  width?: number;
  height?: number;
  bytes?: number;
  status?: string;
}

/** Mirrors the map written by Go `sellers/handler.go writeApplicationConflict` (the public
 * duplicate-application 409). The writer is the source of truth; change the two together. */
export interface DuplicateApplicationConflict {
  error: { code: "application_already_exists"; message: string };
  code: "application_already_exists";
  message: string;
  status: string;
  businessName: string;
  maskedPhone: string;
  /** The input a duplicate application collided on: "shop_phone", "email" or "both". */
  matchedField: "shop_phone" | "email" | "both";
}
