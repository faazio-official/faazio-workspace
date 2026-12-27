"use client";
// Delivery-partner control plane. All calls are role-gated server-side (DISTRICT_ADMIN is scoped to
// its own district; SUPER_ADMIN may act anywhere). No PII is cached client-side beyond the response.
import { remote } from "./http";
import { remoteConfigured } from "@/lib/config";
import { fileToProductImage, uploadMimeFor } from "@/lib/media/imageCompression";

export type DeliveryStatus =
  | "APPLIED"
  | "PENDING_REVIEW"
  | "CHANGES_REQUESTED"
  | "VERIFIED"
  | "ACTIVE"
  | "SUSPENDED"
  | "BLACKLISTED"
  | "REJECTED";

export type DeliveryVehicle = "BICYCLE" | "TWO_WHEELER" | "FOUR_WHEELER";
export type DeliveryDocStatus = "PENDING" | "VERIFIED" | "REJECTED" | "REUPLOAD_REQUESTED";

export interface DeliveryDocument {
  docId: string;
  riderId: string;
  docType: string;
  fileKey: string;
  assetId?: string;
  status: DeliveryDocStatus;
  rejectionReason?: string;
  uploadedAt: string;
}

export interface DeliveryBankAccount {
  bankAccountId: string;
  riderId: string;
  accountName: string;
  accountNumberMasked: string;
  ifsc: string;
  chequeKey?: string;
  chequeAssetId?: string;
  status: "PENDING" | "VERIFIED" | "REJECTED";
  rejectionReason?: string;
  createdAt: string;
}

export interface DeliveryRider {
  riderId: string;
  phone?: string;
  /** Contact email the rider submitted with the application (shown in the review dialog). */
  email?: string;
  fullName: string;
  stateCode: string;
  hubZone: string;
  /** admins.district_master code resolved at registration (0241); legacy rows may omit it. */
  districtCode?: string;
  address?: string;
  city: string;
  pincode: string;
  emergencyContact?: string;
  vehicleType: DeliveryVehicle;
  maxCapacity: number;
  status: DeliveryStatus;
  isAvailable: boolean;
  currentLoad: number;
  /** Admin projection from the rider's next open stop (Available / At Pickup / At Delivery / Busy). */
  currentCategory?: DeliveryRiderCategory;
  rating: number;
  completedOrders: number;
  lastHeartbeatAt?: string;
  rejectionReason?: string;
  healthScore?: number;
  orderBlockedUntil?: string;
  incentiveRestrictedUntil?: string;
  upiQrUrl?: string;
  createdAt: string;
}

export type DeliveryRiderCategory =
  | "AVAILABLE"
  | "AT_PICKUP"
  | "AT_DELIVERY"
  | "BUSY"
  | "OFFLINE";

export interface DeliveryDetail extends DeliveryRider {
  documents: DeliveryDocument[];
  bankAccount?: DeliveryBankAccount;
}

export interface DeliveryBoyLocation {
  riderId: string;
  latitude?: number;
  longitude?: number;
  updatedAt?: string;
  source: "valkey" | "mirror" | "none";
}

export async function listDeliveryApplications(
  filter: { state?: string | undefined; status?: string | undefined } = {},
) {
  return (await remote.get<DeliveryRider[]>("/delivery/register/pending", { query: filter })) ?? [];
}

export function getDeliveryApplication(id: string) {
  return remote.get<DeliveryDetail>(`/delivery/register/${encodeURIComponent(id)}`);
}

export function verifyDeliveryDocument(id: string, docType: string) {
  return remote.put<DeliveryDetail>(`/delivery/register/${encodeURIComponent(id)}/verify`, {
    docType,
  });
}

export function approveDeliveryProfile(id: string) {
  return remote.put<DeliveryDetail>(`/delivery/register/${encodeURIComponent(id)}/verify`, {
    approveProfile: true,
  });
}

export function rejectDeliveryApplication(id: string, reason: string) {
  return remote.put<DeliveryDetail>(`/delivery/register/${encodeURIComponent(id)}/reject`, {
    reason,
  });
}

/**
 * Send an application back to the rider for a fix-and-resubmit (CHANGES_REQUESTED) instead of
 * rejecting it. `docTypes` names the flagged documents (`"BANK"` flags the payout account); an
 * empty list flags every document that is not VERIFIED yet.
 */
export function requestDeliveryChanges(id: string, reason: string, docTypes: string[] = []) {
  return remote.put<DeliveryDetail>(
    `/delivery/register/${encodeURIComponent(id)}/reupload-request`,
    { reason, ...(docTypes.length > 0 ? { docTypes } : {}) },
  );
}

/**
 * Admin-side replacement for a rejected/re-upload-requested document. The caller uploads the file
 * to the private R2 bucket first; the document returns to PENDING for normal review.
 */
export function replaceDeliveryDocument(
  id: string,
  docType: string,
  fileKey: string,
  assetId: string,
  notes = "",
) {
  return remote.put<DeliveryDetail>(
    `/delivery/register/${encodeURIComponent(id)}/documents/${encodeURIComponent(docType)}/reupload`,
    { fileKey, assetId, notes },
  );
}

/** Compress + upload a replacement KYC photo to R2, then attach it to the rider document. */
export async function uploadDeliveryDocumentReplacement(
  id: string,
  docType: string,
  file: File,
  notes = "",
) {
  if (!remoteConfigured()) {
    throw new Error("Set GATEWAY_URL to upload a replacement document.");
  }
  const dataUrl = await fileToProductImage(file);
  const blob = await (await fetch(dataUrl)).blob();
  // Compression normally returns JPEG, but the helper falls back to the original data URL when the
  // browser cannot decode it. Keep the declared MIME aligned with the bytes we actually upload.
  const mime = uploadMimeFor(blob);
  if (!mime) {
    throw new Error("Use a JPG, PNG, WebP or AVIF photo for the replacement document.");
  }
  const signed = await remote.postBinary<{ assetId: string; key: string }>(
    `/media/upload?${new URLSearchParams({ kind: "PRIVATE", ownerType: "KYC", ownerId: id })}`,
    blob,
    mime,
  );
  return replaceDeliveryDocument(id, docType, signed.key, signed.assetId, notes);
}

export function activateDeliveryPartner(id: string) {
  return remote.put<DeliveryDetail>(`/delivery/register/${encodeURIComponent(id)}/activate`);
}

export async function listDeliveryRiders(
  filter: {
    state?: string | undefined;
    status?: string | undefined;
    available?: boolean | undefined;
  } = {},
) {
  return (await remote.get<DeliveryRider[]>("/admin/delivery-boys", { query: filter })) ?? [];
}

export function getDeliveryRiderLocation(id: string) {
  return remote.get<DeliveryBoyLocation>(`/admin/delivery-boys/${encodeURIComponent(id)}/location`);
}

export function suspendDeliveryPartner(id: string, reason: string) {
  return remote.put<DeliveryDetail>(`/delivery/boys/${encodeURIComponent(id)}/suspend`, { reason });
}

export function blacklistDeliveryPartner(id: string, reason: string) {
  return remote.put<DeliveryDetail>(`/delivery/boys/${encodeURIComponent(id)}/blacklist`, {
    reason,
  });
}

/* ------------------------ manual allocation + dual payouts ------------------------ */

export type DeliveryPayoutMode = "AUTOMATED" | "MANUAL";

export interface AdminDeliveryOrder {
  orderId: string;
  customerOrderId: string;
  storeId: string;
  storeName: string;
  storeAddress: string;
  storeLatitude?: number;
  storeLongitude?: number;
  districtCode?: string;
  stateCode?: string;
  /** Delivery zone the order belongs to (zone stamped on the job, else the zone that owns the
   *  priced H3 cell) — what the Zones inspector filters the board by. Empty before zoning. */
  zoneId?: string;
  zoneCode?: string;
  riderId?: string;
  riderName?: string;
  riderPhone?: string;
  status: "UNASSIGNED" | "ASSIGNED" | "REJECTED" | string;
  customerName?: string;
  customerPhone?: string;
  dropAddress?: string;
  dropLatitude?: number;
  dropLongitude?: number;
  orderValuePaisa: number;
  distanceMeters: number;
  payoutMode: DeliveryPayoutMode;
  calculatedFarePaisa?: number;
  manualDistanceKm?: number;
  manualFarePaisa?: number;
  fareOverrideReason?: string;
  readyAt?: string;
  assignedAt?: string;
  expiresAt?: string;
  completedAt?: string;
  createdAt?: string;
  /** Private R2 key of the optional contactless drop proof (0258); presigned on demand. */
  dropPhotoKey?: string;
}

export interface DeliveryRiderCandidate extends DeliveryRider {
  distanceMeters: number;
  online: boolean;
  /** The rider's delivery zone and its status, so the picker can warn before allocating into
   *  a zone the platform has not opened (anything other than LIVE / SOFT_LAUNCH). */
  zoneId?: string;
  zoneCode?: string;
  zoneStatus?: string;
}

export interface AdminDeliveryPayout {
  payoutId?: string;
  orderId: string;
  customerOrderId: string;
  riderId: string;
  riderName: string;
  districtCode?: string;
  distanceKm: number;
  payoutMode: DeliveryPayoutMode;
  calculatedFarePaisa: number;
  totalPaisa: number;
  status: "PENDING" | "PARTIAL" | "PAID" | string;
  manualDistanceKm?: number;
  manualFarePaisa?: number;
  fareOverrideReason?: string;
  paidAt?: string;
  paidBy?: string;
  paidAmountPaisa?: number;
  balancePaisa?: number;
  completedAt?: string;
  createdAt?: string;
}

export async function listAdminDeliveryOrders(
  filter: {
    district?: string | undefined;
    /** Narrows the board to one delivery zone; never widens the district scope. */
    zoneId?: string | undefined;
    status?: string | undefined;
    storeId?: string | undefined;
    from?: string | undefined;
    to?: string | undefined;
  } = {},
) {
  return (await remote.get<AdminDeliveryOrder[]>("/admin/delivery/orders", { query: filter })) ?? [];
}

export function getAdminDeliveryOrder(id: string) {
  return remote.get<AdminDeliveryOrder>(
    `/admin/delivery/orders/${encodeURIComponent(id)}`,
  );
}

/**
 * Short-lived presigned GET of the optional contactless drop proof photo (0258). The gateway only
 * signs a key under the drop-proof prefix, so the drawer never builds a public bucket URL.
 */
export function getAdminDeliveryOrderDropPhoto(id: string) {
  return remote.get<{ url: string; expiresIn: number }>(
    `/admin/delivery/orders/${encodeURIComponent(id)}/drop-photo`,
  );
}

export async function listAdminOrderRiders(id: string, includeOffline = false) {
  return (
    (await remote.get<DeliveryRiderCandidate[]>(
      `/admin/delivery/orders/${encodeURIComponent(id)}/riders`,
      { query: { includeOffline } },
    )) ?? []
  );
}

export function allocateDeliveryOrder(
  id: string,
  input: {
    riderId: string;
    payoutMode: DeliveryPayoutMode;
    /** The operator's explicit override for a rider whose zone is DRAFT, PAUSED or ARCHIVED. */
    allowInactiveZone?: boolean;
  },
) {
  return remote.post<{ orderId: string }>(
    `/admin/delivery/orders/${encodeURIComponent(id)}/allocate`,
    input,
  );
}

export function updateDeliveryPayoutMode(id: string, payoutMode: DeliveryPayoutMode) {
  return remote.put(`/admin/delivery/orders/${encodeURIComponent(id)}/payout-mode`, {
    payoutMode,
  });
}

export function recordDeliveryManualFare(
  id: string,
  input: { distanceKm: number; farePaisa?: number | undefined; reason?: string | undefined },
) {
  return remote.post(`/admin/delivery/orders/${encodeURIComponent(id)}/manual-fare`, input);
}

export async function listAdminDeliveryPayouts(
  filter: {
    district?: string | undefined;
    mode?: string | undefined;
    status?: string | undefined;
    riderId?: string | undefined;
    from?: string | undefined;
    to?: string | undefined;
  } = {},
) {
  return (await remote.get<AdminDeliveryPayout[]>("/admin/delivery/payouts", { query: filter })) ?? [];
}

/** Mark Paid. No Razorpay transfer is initiated; the admin settles the rider in person. */
export function settleDeliveryPayout(orderId: string) {
  return remote.post(`/delivery/payouts/${encodeURIComponent(orderId)}/settle`);
}

/** Manual "Mark as Paid" with a typed amount. A smaller amount leaves a balance that carries forward. */
export function markDeliveryPayoutPaid(
  orderId: string,
  input: { amountPaisa: number },
) {
  return remote.post(`/admin/delivery/payouts/${encodeURIComponent(orderId)}/mark-paid`, input);
}

/* ------------------------ rider health, blackmarks, incentives ------------------------ */

export type DeliveryBlackmarkReason = "DELAY" | "FACE_MISMATCH" | "OVERRIDE_ABUSE" | "ADMIN";

export interface DeliveryBlackmark {
  blackmarkId: string;
  riderId: string;
  orderId?: string;
  reason: DeliveryBlackmarkReason;
  note?: string;
  healthDelta: number;
  createdBy?: string;
  createdAt: string;
  revokedAt?: string;
  revokedBy?: string;
  revokeNote?: string;
}

export type DeliveryIncentiveMetric = "DAILY_ORDERS" | "WEEKLY_ORDERS" | "REFERRALS";

export interface DeliveryIncentiveRule {
  ruleId: string;
  title: string;
  metric: DeliveryIncentiveMetric;
  threshold: number;
  bonusPaisa: number;
  active: boolean;
  zoneId?: string;
  validFrom: string;
  validTo?: string;
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DeliveryIncentiveRuleInput {
  title: string;
  metric: DeliveryIncentiveMetric;
  threshold: number;
  bonusPaisa: number;
  active: boolean;
  zoneId?: string;
  validFrom: string;
  validTo?: string | null;
}

export interface DeliveryReferral {
  referralId: string;
  referrerRiderId: string;
  referredRiderId: string;
  code: string;
  status: string;
  qualifiedAt?: string;
  rewardPaisa: number;
}

export interface DeliveryRiderControls {
  orderBlockedUntil?: string | null;
  incentiveRestrictedUntil?: string | null;
  zoneHeadId?: string | null;
}

export function listDeliveryBlackmarks(filter: { riderId?: string | undefined } = {}) {
  return remote.get<{ blackmarks: DeliveryBlackmark[] }>("/admin/delivery/blackmarks", {
    query: filter,
  });
}

export function createDeliveryBlackmark(input: {
  riderId: string;
  orderId?: string;
  reason: DeliveryBlackmarkReason;
  note?: string;
}) {
  return remote.post<{ blackmark: DeliveryBlackmark; rider: DeliveryRider }>(
    "/admin/delivery/blackmarks",
    input,
  );
}

export function revokeDeliveryBlackmark(blackmarkId: string, note = "") {
  return remote.post<{ blackmark: DeliveryBlackmark; rider: DeliveryRider }>(
    `/admin/delivery/blackmarks/${encodeURIComponent(blackmarkId)}/revoke`,
    { note },
  );
}

export function updateDeliveryRiderControls(riderId: string, input: DeliveryRiderControls) {
  return remote.put<DeliveryRider>(
    `/admin/delivery-boys/${encodeURIComponent(riderId)}/controls`,
    input,
  );
}

export function listDeliveryIncentiveRules() {
  return remote.get<{ rules: DeliveryIncentiveRule[] }>("/admin/delivery/incentive-rules");
}

export function createDeliveryIncentiveRule(input: DeliveryIncentiveRuleInput) {
  return remote.post<DeliveryIncentiveRule>("/admin/delivery/incentive-rules", input);
}

export function updateDeliveryIncentiveRule(ruleId: string, input: DeliveryIncentiveRuleInput) {
  return remote.put<DeliveryIncentiveRule>(
    `/admin/delivery/incentive-rules/${encodeURIComponent(ruleId)}`,
    input,
  );
}

export function getDeliveryIncentiveRule(ruleId: string) {
  return remote.get<DeliveryIncentiveRule>(
    `/admin/delivery/incentive-rules/${encodeURIComponent(ruleId)}`,
  );
}

/** Soft-archives a rule: it stops accruing and vanishes from admin/rider reads; awards stay. */
export function archiveDeliveryIncentiveRule(ruleId: string) {
  return remote.delete<{ ruleId: string; archived: boolean }>(
    `/admin/delivery/incentive-rules/${encodeURIComponent(ruleId)}`,
  );
}

export function listDeliveryReferrals() {
  return remote.get<{ referrals: DeliveryReferral[] }>("/admin/delivery/referrals");
}


/** 0241: verify / reject the rider's payout account (the approval gate needs it VERIFIED). */
export function verifyDeliveryBank(id: string) {
  return remote.put<DeliveryDetail>(`/delivery/register/${encodeURIComponent(id)}/verify`, {
    docType: "BANK",
  });
}

/** 0241: Super Admin only — clears the enrolled face so the rider re-enrols three poses. */
export function resetDeliveryFace(id: string, reason: string) {
  return remote.post<DeliveryDetail>(`/admin/delivery/boys/${encodeURIComponent(id)}/reset-face`, {
    reason,
  });
}

/** 0241: returns a SUSPENDED rider to ACTIVE and clears an expired temporary block. */
export function unsuspendDeliveryPartner(id: string, reason: string) {
  return remote.put<DeliveryDetail>(`/admin/delivery/boys/${encodeURIComponent(id)}/unsuspend`, {
    reason,
  });
}

/** 0241: Super Admin only — returns a BLACKLISTED rider to VERIFIED. */
export function unblacklistDeliveryPartner(id: string, reason: string) {
  return remote.put<DeliveryDetail>(`/admin/delivery/boys/${encodeURIComponent(id)}/unblacklist`, {
    reason,
  });
}

/** 0241: applies a staged vehicle upgrade after the admin reviewed the new documents. */
export function approveDeliveryVehicleUpgrade(id: string) {
  return remote.put<DeliveryDetail>(`/admin/delivery/boys/${encodeURIComponent(id)}/approve-vehicle`);
}


/** Live rider ETA pill for the seller's active order card (0257). ₹0 projection from the
 * rider's Valkey heartbeat; `etaMinutes` is absent for STALE/NO_LOCATION/UNASSIGNED. */
export interface SellerRiderETA {
  orderId: string;
  status: "EN_ROUTE" | "STALE" | "NO_LOCATION" | "UNASSIGNED";
  riderName?: string;
  target?: "SHOP" | "CUSTOMER";
  /** Coarse seller-facing state: "Waiting at shop", "Arriving now" or "Rider N min away". */
  label?: string;
  etaMinutes?: number;
  distanceMeters?: number;
  locationUpdatedAt?: string;
}

export function getSellerRiderETA(orderId: string) {
  return remote.get<SellerRiderETA>(`/delivery/seller/orders/${encodeURIComponent(orderId)}/rider-eta`);
}

/* ------------------------ Wave 2A: COD deposits + payout batches ------------------------ */

export type CodDepositStatus = "PENDING" | "APPROVED" | "REJECTED";

export interface AdminCodDeposit {
  depositId: string;
  riderId: string;
  riderName?: string;
  riderPhone?: string;
  districtCode?: string;
  amountPaisa: number;
  method: "UPI" | "CASH_HEAD";
  utrRef?: string;
  proofMediaKey?: string;
  proofUrl?: string;
  status: CodDepositStatus;
  submittedAt: string;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewNote?: string;
}

/** District Admins are scoped server-side to their district; `district` only applies to Super Admin. */
export function listAdminCodDeposits(
  params: { district?: string | undefined; status?: string | undefined } = {},
) {
  const q = new URLSearchParams();
  if (params.district) q.set("district", params.district);
  if (params.status) q.set("status", params.status);
  const qs = q.toString();
  return remote.get<{ items: AdminCodDeposit[] }>(`/admin/delivery/cod-deposits${qs ? `?${qs}` : ""}`);
}

export function reviewAdminCodDeposit(
  depositId: string,
  action: "approve" | "reject",
  note: string,
) {
  return remote.post<AdminCodDeposit>(
    `/admin/delivery/cod-deposits/${encodeURIComponent(depositId)}/${action}`,
    { note },
  );
}

export type PayoutBatchStatus = "DRAFT" | "PROCESSING" | "PAID" | "ON_HOLD" | "FAILED";

export interface AdminPayoutBatch {
  batchId: string;
  riderId: string;
  riderName?: string;
  districtCode?: string;
  periodStart: string;
  periodEnd: string;
  status: PayoutBatchStatus;
  grossEarningsPaisa: number;
  bonusPaisa: number;
  heldCodDeductedPaisa: number;
  netPayablePaisa: number;
  carryForwardDebtPaisa: number;
  utrRef?: string;
  paidBy?: string;
  paidAt?: string;
  note?: string;
}

export function listAdminPayoutBatches(
  params: { district?: string | undefined; rider?: string | undefined } = {},
) {
  const q = new URLSearchParams();
  if (params.district) q.set("district", params.district);
  if (params.rider) q.set("rider", params.rider);
  const qs = q.toString();
  return remote.get<{ items: AdminPayoutBatch[] }>(`/admin/delivery/payout-batches${qs ? `?${qs}` : ""}`);
}

export function createAdminPayoutBatch(input: {
  riderId: string;
  periodStart: string;
  periodEnd: string;
}) {
  return remote.post<AdminPayoutBatch>("/admin/delivery/payout-batches", input);
}

export function markAdminPayoutBatchPaid(batchId: string, utrRef: string) {
  return remote.post<AdminPayoutBatch>(
    `/admin/delivery/payout-batches/${encodeURIComponent(batchId)}/mark-paid`,
    { utrRef },
  );
}

export function setAdminPayoutBatchStatus(
  batchId: string,
  input: { status: "ON_HOLD" | "FAILED"; note: string },
) {
  return remote.post<AdminPayoutBatch>(
    `/admin/delivery/payout-batches/${encodeURIComponent(batchId)}/status`,
    input,
  );
}
