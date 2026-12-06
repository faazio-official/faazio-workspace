import { gatewayUrl } from "./config";

/**
 * Browser client for the Faazio Gateway's seller-registration surface.
 *
 * Every call goes to the real Go gateway: phone sign-in produces a Firebase ID token which is sent
 * as the bearer, and the gateway verifies it (auth.Middleware) before answering `/sellers/*`.
 */

export interface GatewayErrorBody {
  code?: string;
  message?: string;
}

export class GatewayError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "GatewayError";
    this.status = status;
    this.code = code;
  }
}

async function readError(res: Response): Promise<GatewayError> {
  let body: GatewayErrorBody = {};
  try {
    body = (await res.json()) as GatewayErrorBody;
  } catch {
    // Non-JSON error bodies (edge/proxy pages) keep the status as the message.
  }
  const code = body.code ?? `http_${res.status}`;
  return new GatewayError(res.status, code, body.message ?? `Request failed (${res.status}).`);
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH";
  body?: unknown;
  token?: string;
  signal?: AbortSignal;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.token) headers["Authorization"] = `Bearer ${options.token}`;
  const init: RequestInit = { method: options.method ?? "GET", headers };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  if (options.signal) init.signal = options.signal;
  const res = await fetch(`${gatewayUrl()}${path}`, init);
  if (!res.ok) throw await readError(res);
  return (await res.json()) as T;
}

export interface SellerApplication {
  sellerId: string;
  status: string;
  source?: string;
  ownerName?: string;
  shopName?: string;
  shops?: { app: string; name: string }[];
}

export interface DocumentRequest {
  id: string;
  kind: string;
  status: string;
  note?: string;
  createdAt?: string;
}

export interface StateRow {
  stateCode: string;
  name: string;
  kind?: string;
}

export interface DistrictRow {
  districtCode: string;
  name: string;
  stateCode: string;
}

export interface Category {
  id: string;
  app: string;
  name: string;
  slug: string;
  parentId: string | null;
  isActive: boolean;
}

export interface ContractTier {
  tierCode: string;
  name: string;
  description: string;
  commissionPct: number;
}

export interface UploadTicket {
  assetId: string;
  key: string;
  uploadUrl: string;
}

export interface UploadedDocument {
  key: string;
  assetId: string;
}

export interface ShopPhoto {
  assetId: string;
  key: string;
  url: string;
}

export interface SellerApplicationInput {
  ownerName: string;
  gstin: string;
  pan: string;
  businessAddress: string;
  contactPhone: string;
  contactEmail: string;
  stateCode: string;
  districtCode?: string;
  latitude?: number;
  longitude?: number;
  otpVerified: boolean;
  source: "web";
  vendors: {
    name: string;
    app: string;
    categoryId?: string;
    subCategoryId?: string;
    platformFeePct: number;
    address: string;
    phone: string;
    latitude: number;
    longitude: number;
    fssaiNumber?: string;
    fssaiFileKey?: string;
    fssaiAssetId?: string;
    drugLicenseNumber?: string;
    drugLicenseFileKey?: string;
    drugLicenseAssetId?: string;
    shopPhotoIds: string[];
  }[];
  bankName: string;
  bankAccountNumber: string;
  bankIfsc: string;
  bankBeneficiary: string;
  passbookFileKey: string;
  passbookAssetId?: string;
  contractTier: string;
  termsAccepted: boolean;
  partnerAgreementAccepted: boolean;
  ipLicenseGranted: boolean;
}

/** GET /sellers/me — 404 means "no application yet"; anything else is a real failure. */
export async function fetchMyApplication(token: string): Promise<SellerApplication | null> {
  try {
    return await request<SellerApplication>("/sellers/me", { token });
  } catch (err) {
    if (err instanceof GatewayError && err.status === 404) return null;
    throw err;
  }
}

/** GET /sellers/me/document-requests — admin-requested re-uploads, shown above the form. */
export function fetchDocumentRequests(token: string): Promise<DocumentRequest[]> {
  return request<DocumentRequest[]>("/sellers/me/document-requests", { token });
}

/** GET /geo/states — the active state/UT master. */
export function fetchStates(): Promise<StateRow[]> {
  return request<StateRow[]>("/geo/states");
}

/** GET /geo/districts?state=XX — active districts for a state, the picker projection. */
export function fetchDistricts(stateCode: string): Promise<DistrictRow[]> {
  return request<DistrictRow[]>(`/geo/districts?state=${encodeURIComponent(stateCode)}`);
}

/** GET /sellers/contract-tiers — the server-owned rate card. */
export function fetchContractTiers(): Promise<ContractTier[]> {
  return request<ContractTier[]>("/sellers/contract-tiers");
}

/** GET /categories?app=… — the admin-owned category tree (top level or one parent's children). */
export function fetchCategories(app: string, parentId?: string): Promise<Category[]> {
  const params = new URLSearchParams({ app });
  if (parentId) params.set("parent_id", parentId);
  else params.set("top_level", "true");
  return request<Category[]>(`/categories?${params.toString()}`);
}

/**
 * POST /media/upload-url → PUT the bytes to the presigned R2 URL → POST /media/confirm.
 * Mirrors the mobile app's uploadSellerDocument; the ticket is minted against the Firebase uid.
 */
export async function uploadSellerDocument(
  token: string,
  file: File,
  ownerId: string,
): Promise<UploadedDocument> {
  const ticket = await request<UploadTicket>("/media/upload-url", {
    method: "POST",
    token,
    body: {
      kind: "PRIVATE",
      ownerType: "KYC",
      ownerId,
      mime: file.type || "application/octet-stream",
      bytes: file.size,
    },
  });
  const put = await fetch(ticket.uploadUrl, {
    method: "PUT",
    body: file,
    headers: { "Content-Type": file.type || "application/octet-stream" },
  });
  if (!put.ok) {
    throw new GatewayError(put.status, "document_upload_failed", "could not upload the document to storage");
  }
  await request<unknown>("/media/confirm", {
    method: "POST",
    token,
    body: { assetId: ticket.assetId, ownerType: "KYC", ownerId },
  });
  return { key: ticket.key, assetId: ticket.assetId };
}

/**
 * POST /media/avif — the server converts and stores a PUBLIC shop-front draft; the seller create
 * call claims the asset ids. Public by design, rate-limited per IP.
 */
export async function uploadShopPhoto(file: File): Promise<ShopPhoto> {
  const res = await fetch(`${gatewayUrl()}/media/avif`, {
    method: "POST",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file,
  });
  if (!res.ok) throw await readError(res);
  return (await res.json()) as ShopPhoto;
}

/** POST /sellers — the 2-step application, authenticated by the phone-verified Firebase token. */
export function submitSellerApplication(
  token: string,
  input: SellerApplicationInput,
): Promise<SellerApplication> {
  return request<SellerApplication>("/sellers", {
    method: "POST",
    token,
    body: input,
  });
}
