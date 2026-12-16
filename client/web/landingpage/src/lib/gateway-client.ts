import { gatewayUrl } from "./config";
import type {
  GatewayErrorEnvelope,
  MediaUploadResponse,
  SellerApplicationInput as ContractSellerApplicationInput,
} from "@contracts/gateway-contracts";

/**
 * The gateway's error envelope as this client reads it: the generated contract
 * (`@contracts/gateway-contracts.ts`, generated from the Go `httpx.Error`) is the wire truth; this
 * view keeps the two shapes a legacy gateway may still answer with — the flat `httpx.Fail` form and
 * the duplicate-application 409 that nests `{code, message}` inside `error`.
 */
export type GatewayErrorBody = Omit<Partial<GatewayErrorEnvelope>, "error"> & {
  /** Two shapes reach this field: `httpx.Fail` writes the message as a string
   *  (`{"error":"…","message":"…","code":"…"}`), and the duplicate 409 nests `{code, message}`. */
  error?: string | { code?: string; message?: string };
  status?: string;
  businessName?: string;
  maskedPhone?: string;
  /** The input a duplicate application collided on: "shop_phone", "email", "login_email" or
   *  "both" (shop phone + email). Since 0233 the owner phone is never a collision: one owner
   *  number may own many shops. */
  matchedField?: "shop_phone" | "email" | "both" | "login_email";
  /** True when the email already owns a live portal login (code login_email_in_use). */
  portalLoginExists?: boolean;
  /** The account the live portal login belongs to, on a login_email_in_use conflict. */
  existingSellerId?: string;
  existingUserId?: string;
};

/** Which submitted field the gateway says is already taken, or "" when it did not say. */
export type MatchedField =
  | "shop_phone"
  | "email"
  | "both"
  | "login_email"
  | "";

/** The application a merchant already holds, returned by a 409 application_already_exists — or the
 *  live portal login their email already owns, returned by 409 login_email_in_use. */
export interface ExistingApplication {
  status: string;
  businessName: string;
  maskedPhone: string;
  /** The field that collided, so the card names the identifier that is actually taken. */
  matchedField: MatchedField;
  /** True when the email already owns a portal login: the merchant signs in to the console. */
  portalLoginExists: boolean;
  /** The account that already owns the email, when a portal login holds it. */
  existingSellerId: string;
}

export class GatewayError extends Error {
  readonly status: number;
  readonly code: string;
  readonly application?: ExistingApplication | undefined;

  constructor(status: number, code: string, message: string, application?: ExistingApplication) {
    super(message);
    this.name = "GatewayError";
    this.status = status;
    this.code = code;
    this.application = application;
  }
}

/** Keep only the field names the gateway may answer with; anything else means "not said". */
function readMatchedField(value: string | undefined): MatchedField {
  return value === "shop_phone" ||
    value === "email" ||
    value === "both" ||
    value === "login_email"
    ? value
    : "";
}

/**
 * The 409 codes that mean "this merchant already has an application", with the input each one names
 * when the body does not carry `matchedField`. `application_already_exists` is what the public route
 * answers; `login_email_in_use` is the email already owning a live portal login; `email_taken` /
 * `phone_taken` are the app's codes, which a build of the landing page can still meet from an older
 * gateway — `phone_taken` is the shop number (0233).
 */
const conflictCodes: Record<string, MatchedField> = {
  application_already_exists: "",
  login_email_in_use: "login_email",
  email_taken: "email",
  phone_taken: "shop_phone",
};

async function readError(res: Response): Promise<GatewayError> {
  let body: GatewayErrorBody = {};
  try {
    body = (await res.json()) as GatewayErrorBody;
  } catch {
    // Non-JSON error bodies keep the status as the message.
  }
  const nested = typeof body.error === "object" && body.error !== null ? body.error : undefined;
  const flat = typeof body.error === "string" ? body.error : undefined;
  const code = body.code ?? nested?.code ?? `http_${res.status}`;
  const message = body.message ?? nested?.message ?? flat ?? `Request failed (${res.status}).`;
  const matchedField = readMatchedField(body.matchedField);
  // Every refused public call is recorded with its status and the gateway's code, so a merchant report
  // ("it just says no") can be matched to the gateway's own log line. The verdict only — never a body,
  // which carries the applicant's contact details.
  console.error("[sell-with-us]", { status: res.status, code, matchedField });
  // A duplicate submission is not a failure the merchant can retry away: the gateway answers with the
  // application they already hold so the form can say where to look instead of showing an error. A
  // login_email_in_use conflict is the same card: the merchant already has a sign-in to use.
  const conflict = res.status === 409 ? conflictCodes[code] : undefined;
  const application =
    conflict !== undefined
      ? {
          status: body.status ?? "",
          businessName: body.businessName ?? "",
          maskedPhone: body.maskedPhone ?? "",
          matchedField: matchedField || conflict,
          portalLoginExists: body.portalLoginExists === true || conflict === "login_email",
          existingSellerId: body.existingSellerId ?? "",
        }
      : undefined;
  return new GatewayError(res.status, code, message, application);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (init?.body !== undefined && typeof init.body === "string") {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(`${gatewayUrl()}${path}`, {
    ...init,
    headers: { ...headers, ...init?.headers },
  });
  if (!res.ok) throw await readError(res);
  return (await res.json()) as T;
}

export interface SellerApplication {
  sellerId: string;
  status: string;
  source?: string;
  ownerName?: string;
  shopName?: string;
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
  /** District-master centroid — the bounded fallback when a pinned address names no district. */
  latitude?: number;
  longitude?: number;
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
  settlementDays: number;
  settlementTerms: string;
  rateCardVersion: string;
}

/** One versioned legal document from `GET /public/legal/{slug}` (0232). */
export interface PublicLegalDocument {
  slug: string;
  audience: "SELLER" | "CUSTOMER" | "ALL";
  title: string;
  summary: string;
  bodyMd: string;
  version: number;
  updatedAt: string;
}

/** The live text Super Admin manages at /admin/super/legal. */
export function fetchPublicLegal(slug: string): Promise<PublicLegalDocument> {
  return request<PublicLegalDocument>(`/public/legal/${encodeURIComponent(slug)}`);
}

export interface UploadedDocument {
  key: string;
  assetId: string;
}

/** The shop-photo upload response: the wire truth is the generated contract's `MediaUploadResponse`
 *  (Go `contracts.MediaAsset` via `media/handler.go respondAsset`); the AVIF route always answers a
 *  URL, so it is required here — `PhotoRef` (seller-registration.ts) keeps its own declaration. */
export type ShopPhoto = MediaUploadResponse & { url: string };

/** Re-declared from the generated contract: the landing page narrows `source` to the one value the
 *  public route accepts, so the form cannot send an app the gateway would refuse. */
export type SellerApplicationInput = Omit<ContractSellerApplicationInput, "source"> & {
  source: "web";
};

export function fetchStates(): Promise<StateRow[]> {
  return request<StateRow[]>("/public/geo/states");
}

export function fetchDistricts(stateCode?: string): Promise<DistrictRow[]> {
  const params = stateCode ? `?state=${encodeURIComponent(stateCode)}` : "";
  return request<DistrictRow[]>(`/public/geo/districts${params}`);
}

export function fetchContractTiers(): Promise<ContractTier[]> {
  return request<ContractTier[]>("/public/sellers/contract-tiers");
}

export function fetchCategories(
  app: string,
  parentId?: string,
  signal?: AbortSignal,
): Promise<Category[]> {
  const params = new URLSearchParams({ app });
  if (parentId) params.set("parent_id", parentId);
  else params.set("top_level", "true");
  return request<Category[]>(
    `/public/categories?${params.toString()}`,
    signal ? { signal } : undefined,
  );
}

export async function uploadKycDocument(file: File): Promise<UploadedDocument> {
  const res = await fetch(`${gatewayUrl()}/public/media/kyc`, {
    method: "POST",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file,
  });
  if (!res.ok) throw await readError(res);
  const body = (await res.json()) as { key?: string; assetId?: string };
  if (!body.key || !body.assetId) {
    throw new GatewayError(502, "bad_response", "The document upload returned no file reference.");
  }
  return { key: body.key, assetId: body.assetId };
}

/**
 * Upload one shop photo: the bytes are converted to AVIF and registered as an unclaimed `DRAFT` the
 * seller application claims when it is submitted.
 *
 * A photo the registry did not answer as a `DRAFT` can never be attached — the claim only accepts a
 * `DRAFT` — so the refusal belongs here, on the photo the merchant just picked, and not to the
 * submission they reach two steps later. A photo that is not a `DRAFT` is retried, not submitted.
 */
export async function uploadShopPhoto(file: File): Promise<ShopPhoto> {
  const res = await fetch(`${gatewayUrl()}/media/avif`, {
    method: "POST",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file,
  });
  if (!res.ok) throw await readError(res);
  const photo = (await res.json()) as ShopPhoto;
  if (!photo.assetId || !photo.key) {
    const message = "The photo upload returned no file reference.";
    throw new GatewayError(502, "bad_response", message);
  }
  if (photo.status && photo.status !== "DRAFT") {
    const message = "That photo could not be uploaded as a new draft — pick it again.";
    throw new GatewayError(409, "shop_photo_unavailable", message);
  }
  return photo;
}

export function submitSellerApplication(input: SellerApplicationInput): Promise<SellerApplication> {
  return request<SellerApplication>("/public/sellers", {
    method: "POST",
    body: JSON.stringify(input),
  });
}
